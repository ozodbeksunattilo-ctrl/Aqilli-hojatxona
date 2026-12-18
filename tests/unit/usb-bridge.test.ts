import { afterEach, describe, expect, it, vi } from 'vitest';
import { UsbTurnstileBridge, type BridgeConfig } from '../../src/lib/usbBridge/bridge';
import { LineSplitter, parseAdapterLine, passageEventId } from '../../src/lib/usbBridge/protocol';
import type { WebSerial } from '../../src/lib/usbBridge/serialTypes';

// ---------------------------------------------------------------- fakes
class FakePort extends EventTarget {
  readable: ReadableStream<Uint8Array> | null = null;
  writable: WritableStream<Uint8Array> | null = null;
  written: string[] = [];
  private ctrl: ReadableStreamDefaultController<Uint8Array> | null = null;

  constructor(private hello: string | null = 'HELLO,SR-USB,1.0.0,1A') {
    super();
  }

  async open() {
    this.readable = new ReadableStream<Uint8Array>({ start: (c) => { this.ctrl = c; } });
    this.writable = new WritableStream<Uint8Array>({ write: (chunk) => { this.written.push(new TextDecoder().decode(chunk)); } });
    if (this.hello) setTimeout(() => this.send(`${this.hello}\r\n`), 5);
  }

  send(text: string) {
    this.ctrl?.enqueue(new TextEncoder().encode(text));
  }

  unplug() {
    this.ctrl?.error(new Error('device lost'));
  }

  async close() {
    this.readable = null;
    this.writable = null;
  }

  getInfo() {
    return { usbVendorId: 0x1a86 };
  }

  acks() {
    return this.written.join('').split('\n').filter((l) => l.startsWith('ACK,'));
  }
}

function memoryStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
}

type Req = { token: string; body: any };
function fakeServer() {
  const s = {
    requests: [] as Req[],
    mode: 'ok' as 'ok' | 'offline' | 'unauthorized',
    fetch: vi.fn(async (_url: string, init: RequestInit) => {
      const token = (init.headers as Record<string, string>)['X-Device-Token'];
      const body = JSON.parse(String(init.body));
      s.requests.push({ token, body });
      if (s.mode === 'offline') throw new TypeError('Failed to fetch');
      if (s.mode === 'unauthorized') return new Response(JSON.stringify({ error: 'Invalid device credentials' }), { status: 401 });
      if (body.event_type === 'heartbeat') return new Response(JSON.stringify({ event_id: 'hb', status: 'ok' }), { status: 200 });
      const results = body.events.map((e: any) => ({ event_id: e.event_id, status: 'counted' }));
      return new Response(JSON.stringify({ results }), { status: 200 });
    }),
    passages: () => s.requests.filter((r) => r.body.events).flatMap((r) => r.body.events.map((e: any) => ({ ...e, token: r.token }))),
  };
  return s;
}

const CHANNELS: BridgeConfig['channels'] = {
  '1': { deviceId: 'MEN-001', name: 'Erkaklar', gender: 'male', token: 'tok-men' },
  '2': { deviceId: 'WOMEN-001', name: 'Ayollar', gender: 'female', token: 'tok-women' },
};

function setup(opts: { port?: FakePort; storage?: ReturnType<typeof memoryStorage>; server?: ReturnType<typeof fakeServer>; configured?: boolean } = {}) {
  const port = opts.port ?? new FakePort();
  const storage = opts.storage ?? memoryStorage();
  const server = opts.server ?? fakeServer();
  const serial = {
    getPorts: async () => [port],
    requestPort: async () => port,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => true,
  } as unknown as WebSerial;
  if (opts.configured !== false && !storage.getItem('sr.usb.config.v1')) {
    storage.setItem('sr.usb.config.v1', JSON.stringify({ enabled: true, channels: CHANNELS }));
  }
  const bridge = new UsbTurnstileBridge({
    serial,
    storage,
    fetch: server.fetch as unknown as typeof fetch,
    endpoint: () => 'https://example.test/api/turnstile-events',
    now: () => new Date('2026-12-18T13:00:00Z'),
  });
  bridges.push(bridge);
  return { bridge, port, storage, server };
}

const bridges: UsbTurnstileBridge[] = [];
afterEach(async () => {
  for (const b of bridges.splice(0)) await b.disable();
});

// ---------------------------------------------------------------- protocol
describe('usb adapter protocol', () => {
  it('parses adapter lines', () => {
    expect(parseAdapterLine('HELLO,SR-USB,1.0.0,1A2B')).toEqual({ kind: 'hello', firmware: '1.0.0', bootId: '1A2B' });
    expect(parseAdapterLine('PASS,2,17')).toEqual({ kind: 'pass', channel: 2, seq: '17' });
    expect(parseAdapterLine('PING,3')).toEqual({ kind: 'ping', queued: 3 });
    expect(parseAdapterLine('PASS,3,1')).toBeNull();
    expect(parseAdapterLine('PASS,1,abc')).toBeNull();
    expect(parseAdapterLine('HELLO,OTHER,1,2')).toBeNull();
    expect(parseAdapterLine('garbage')).toBeNull();
  });

  it('builds event ids accepted by the API', () => {
    const id = passageEventId('1A', '7');
    expect(id).toBe('usb-1A-7');
    expect(/^[A-Za-z0-9._:-]{6,128}$/.test(id)).toBe(true);
  });

  it('splits a byte stream into lines across chunks', () => {
    const s = new LineSplitter();
    expect(s.push('PA')).toEqual([]);
    expect(s.push('SS,1,1\r\nPI')).toEqual(['PASS,1,1']);
    expect(s.push('NG,0\n')).toEqual(['PING,0']);
  });
});

// ---------------------------------------------------------------- bridge
describe('web USB bridge', () => {
  it('connects, counts a passage, ACKs it and sends it with the right token', async () => {
    const { bridge, port, server } = setup();
    expect(await bridge.connectWithPicker()).toBe(true);
    expect(bridge.getStatus().phase).toBe('connected');

    port.send('PASS,1,1\n');
    await vi.waitFor(() => expect(server.passages()).toHaveLength(1));
    const [p] = server.passages();
    expect(p).toMatchObject({ device_id: 'MEN-001', event_id: 'usb-1A-1', event_type: 'passage_confirmed', token: 'tok-men' });
    await vi.waitFor(() => expect(port.acks()).toEqual(['ACK,1']));
    await vi.waitFor(() => expect(bridge.getStatus()).toMatchObject({ pending: 0, sentToday: 1 }));
    // Both turnstiles report as online.
    const hb = server.requests.filter((r) => r.body.event_type === 'heartbeat').map((r) => r.body.device_id);
    expect(hb).toEqual(expect.arrayContaining(['MEN-001', 'WOMEN-001']));
  });

  it('routes input 2 to the women turnstile, and swaps inputs', async () => {
    const { bridge, port, server } = setup();
    await bridge.connectWithPicker();
    port.send('PASS,2,5\n');
    await vi.waitFor(() => expect(server.passages().map((p) => p.device_id)).toEqual(['WOMEN-001']));
    bridge.swapChannels();
    port.send('PASS,2,6\n');
    await vi.waitFor(() => expect(server.passages().map((p) => p.device_id)).toEqual(['WOMEN-001', 'MEN-001']));
    expect(server.passages()[1].token).toBe('tok-men');
  });

  it('keeps passages on this computer while offline and sends them later — even after a reload', async () => {
    const storage = memoryStorage();
    const server = fakeServer();
    server.mode = 'offline';
    const first = setup({ storage, server });
    await first.bridge.connectWithPicker();
    first.port.send('PASS,1,1\nPASS,1,2\n');
    await vi.waitFor(() => expect(first.port.acks()).toEqual(['ACK,1', 'ACK,2']));
    await vi.waitFor(() => expect(first.bridge.getStatus()).toMatchObject({ pending: 2, online: false, error: 'network' }));
    expect(JSON.parse(storage.getItem('sr.usb.queue.v1')!)).toHaveLength(2);

    // Page reload: a new bridge picks the queue up from storage.
    await first.bridge.close();
    server.mode = 'ok';
    const second = setup({ storage, server, port: new FakePort() });
    second.bridge.start();
    await vi.waitFor(() => expect(second.bridge.getStatus().pending).toBe(0));
    const ids = server.passages().filter((p, i, all) => all.findIndex((x) => x.event_id === p.event_id) === i).map((p) => p.event_id);
    expect(ids.sort()).toEqual(['usb-1A-1', 'usb-1A-2']);
  });

  it('does not queue the same passage twice when the adapter repeats it', async () => {
    const { bridge, port, server } = setup();
    server.mode = 'offline';
    await bridge.connectWithPicker();
    port.send('PASS,1,9\nPASS,1,9\nPASS,1,9\n');
    await vi.waitFor(() => expect(port.acks()).toHaveLength(3));
    expect(bridge.getStatus().pending).toBe(1);
  });

  it('never ACKs a passage it could not store (no HELLO yet, or no token for that input)', async () => {
    const port = new FakePort(null); // silent until asked
    const { bridge } = setup({ port });
    const opening = bridge.connectWithPicker();
    await vi.waitFor(() => expect(port.readable).not.toBeNull());
    port.send('PING,0\n');
    port.send('PASS,1,1\n');
    await new Promise((r) => setTimeout(r, 30));
    expect(port.acks()).toEqual([]);
    expect(port.written.join('')).toContain('?\n');
    port.send('HELLO,SR-USB,1.0.0,2B\n');
    expect(await opening).toBe(true);

    bridge.configure({ '1': CHANNELS['1'] }); // women input not configured
    port.send('PASS,2,3\n');
    await new Promise((r) => setTimeout(r, 30));
    expect(port.acks()).toEqual([]);
    expect(bridge.getStatus().error).toBe('no_tokens');
  });

  it('reports a rejected token and keeps the passages', async () => {
    const { bridge, port, server } = setup();
    server.mode = 'unauthorized';
    await bridge.connectWithPicker();
    port.send('PASS,1,4\n');
    await vi.waitFor(() => expect(bridge.getStatus()).toMatchObject({ error: 'unauthorized', pending: 1 }));
  });

  it('notices when the adapter is unplugged', async () => {
    const { bridge, port } = setup();
    await bridge.connectWithPicker();
    port.unplug();
    await vi.waitFor(() => expect(bridge.getStatus()).toMatchObject({ phase: 'disconnected', error: 'disconnected' }));
  });

  it('does nothing until this computer is set up', async () => {
    const { bridge } = setup({ configured: false });
    bridge.start();
    expect(bridge.getStatus()).toMatchObject({ enabled: false, phase: 'off', settled: true });
  });
});
