/**
 * USB turnstile bridge for the WEB version (Chrome / Edge, Web Serial API).
 *
 * The cash-desk PC keeps the website open; the Arduino USB adapter
 * (hardware/usb-adapter) is plugged into that PC. Every completed passage is:
 *   1. stored in this browser's queue (localStorage) and only then ACKed to the adapter,
 *   2. sent to POST /api/turnstile-events with that turnstile's device token,
 *   3. removed from the queue once the server gives a final answer.
 * So a passage survives an internet outage, a reload, or a closed tab — the
 * server de-duplicates by (device_id, event_id), so re-sending is always safe.
 *
 * It runs outside React and outside the login, so counting continues on every
 * page and even when nobody is signed in.
 */
import { ADAPTER_USB_VENDORS, FINAL_STATUSES, LineSplitter, parseAdapterLine, passageEventId } from './protocol';
import type { WebSerial, WebSerialPort } from './serialTypes';

export type Channel = '1' | '2';

export interface ChannelConfig {
  deviceId: string;
  name: string;
  gender: 'male' | 'female';
  token: string;
}

export interface BridgeConfig {
  enabled: boolean;
  channels: Partial<Record<Channel, ChannelConfig>>;
}

export interface QueuedPassage {
  device_id: string;
  event_id: string;
  timestamp: string;
}

export type BridgeError =
  | 'unsupported'
  | 'no_tokens'
  | 'port_busy'
  | 'open_failed'
  | 'not_adapter'
  | 'disconnected'
  | 'unauthorized'
  | 'network';

export interface BridgeStatus {
  supported: boolean;
  enabled: boolean;
  channels: BridgeConfig['channels'];
  phase: 'off' | 'connecting' | 'connected' | 'disconnected';
  firmware: string | null;
  lastSignalAt: string | null;
  lastPassage: { at: string; deviceId: string; gender: 'male' | 'female' } | null;
  sentToday: number;
  pending: number;
  online: boolean;
  error: BridgeError | null;
  /** True once the automatic reconnect on page load has finished (avoids a flash of "not connected"). */
  settled: boolean;
}

export interface BridgeDeps {
  serial: WebSerial | undefined;
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  fetch: typeof fetch;
  endpoint: () => string;
  now: () => Date;
  /** Hooks for the page (wake lock, online event). Optional in tests. */
  onConnectedChange?: (connected: boolean) => void;
}

const CONFIG_KEY = 'sr.usb.config.v1';
const QUEUE_KEY = 'sr.usb.queue.v1';
const COUNTER_KEY = 'sr.usb.sent.v1';
const MAX_QUEUE = 20_000;
const BATCH = 100;
export const HEARTBEAT_MS = 30_000;
const HELLO_TIMEOUT_MS = 6_000;
const RECONNECT_MS = 10_000;
const RETRY_STEPS_MS = [2_000, 5_000, 10_000, 30_000, 60_000];

export class UsbTurnstileBridge {
  private config: BridgeConfig;
  private queue: QueuedPassage[];
  private port: WebSerialPort | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writeChain: Promise<void> = Promise.resolve();
  private bootId: string | null = null;
  private identified: ((ok: boolean) => void) | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setInterval> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryStep = 0;
  private flushing = false;
  private flushAgain = false;
  private opening = false;
  private listeners = new Set<() => void>();
  private status: BridgeStatus;

  constructor(private deps: BridgeDeps) {
    this.config = this.load<BridgeConfig>(CONFIG_KEY) ?? { enabled: false, channels: {} };
    this.queue = (this.load<QueuedPassage[]>(QUEUE_KEY) ?? []).filter((e) => e && e.device_id && e.event_id);
    const counter = this.load<{ day: string; n: number }>(COUNTER_KEY);
    this.status = {
      supported: Boolean(deps.serial),
      enabled: this.config.enabled,
      channels: this.config.channels,
      phase: 'off',
      firmware: null,
      lastSignalAt: null,
      lastPassage: null,
      sentToday: counter && counter.day === this.day() ? counter.n : 0,
      pending: this.queue.length,
      online: true,
      error: null,
      settled: !this.config.enabled,
    };
  }

  // ------------------------------------------------------------------ store
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getStatus = () => this.status;

  private set(patch: Partial<BridgeStatus>) {
    this.status = { ...this.status, ...patch };
    for (const fn of this.listeners) fn();
  }

  private load<T>(key: string): T | null {
    try {
      const raw = this.deps.storage?.getItem(key);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      return null;
    }
  }

  private save(key: string, value: unknown) {
    try {
      this.deps.storage?.setItem(key, JSON.stringify(value));
    } catch {
      /* storage full or blocked — the adapter keeps un-ACKed passages, see onPass */
    }
  }

  private day() {
    const d = this.deps.now();
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  }

  // ------------------------------------------------------------------ configuration
  get configured() {
    return this.config.enabled && Boolean(this.config.channels['1'] || this.config.channels['2']);
  }

  configure(channels: BridgeConfig['channels']) {
    this.config = { enabled: true, channels };
    this.save(CONFIG_KEY, this.config);
    this.set({ enabled: true, channels, error: this.status.error === 'no_tokens' || this.status.error === 'unauthorized' ? null : this.status.error });
    this.start();
    void this.flush();
    void this.sendHeartbeats();
  }

  swapChannels() {
    const { '1': one, '2': two } = this.config.channels;
    const channels: BridgeConfig['channels'] = {};
    if (two) channels['1'] = two;
    if (one) channels['2'] = one;
    this.config = { ...this.config, channels };
    this.save(CONFIG_KEY, this.config);
    this.set({ channels });
  }

  async disable() {
    this.config = { enabled: false, channels: {} };
    this.deps.storage?.removeItem(CONFIG_KEY);
    this.stopTimers();
    await this.close();
    this.set({ enabled: false, channels: {}, phase: 'off', error: null, settled: true });
  }

  // ------------------------------------------------------------------ lifecycle
  /** Called once on page load: reconnects to an already-approved adapter without any click. */
  start() {
    if (!this.configured) {
      this.set({ settled: true });
      return;
    }
    if (!this.deps.serial) {
      this.set({ error: 'unsupported', settled: true });
      return;
    }
    if (!this.reconnectTimer) {
      this.reconnectTimer = setInterval(() => {
        if (!this.port) void this.autoConnect();
        if (this.queue.length && !this.flushing && !this.retryTimer) void this.flush();
      }, RECONNECT_MS);
    }
    void this.autoConnect().finally(() => this.set({ settled: true }));
    if (this.queue.length) void this.flush();
  }

  private stopTimers() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.reconnectTimer) clearInterval(this.reconnectTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.heartbeatTimer = this.reconnectTimer = this.retryTimer = null;
  }

  /** Re-opens a port the user already approved in this browser (no permission prompt). */
  async autoConnect(): Promise<boolean> {
    if (!this.deps.serial || !this.configured || this.port || this.opening) return Boolean(this.port);
    let ports: WebSerialPort[] = [];
    try {
      ports = await this.deps.serial.getPorts();
    } catch {
      return false;
    }
    if (!ports.length) {
      if (this.status.phase !== 'connected') this.set({ phase: 'disconnected', error: this.status.error ?? 'disconnected' });
      return false;
    }
    for (const p of ports) {
      if (await this.open(p)) return true;
    }
    return false;
  }

  /** Must be called from a click: Chrome shows its port picker. */
  async connectWithPicker(): Promise<boolean> {
    if (!this.deps.serial) {
      this.set({ error: 'unsupported' });
      return false;
    }
    if (this.port) return true;
    let port: WebSerialPort;
    try {
      port = await this.deps.serial.requestPort({ filters: ADAPTER_USB_VENDORS.map((usbVendorId) => ({ usbVendorId })) });
    } catch {
      return false; // picker closed without a choice
    }
    if (!this.reconnectTimer) this.start();
    return this.open(port);
  }

  /** Lets an unplug/replug or "Connect" click start over. */
  async reconnect() {
    await this.close();
    return this.autoConnect();
  }

  private async open(port: WebSerialPort): Promise<boolean> {
    if (this.port || this.opening) return Boolean(this.port);
    this.opening = true;
    this.set({ phase: 'connecting' });
    try {
      try {
        await port.open({ baudRate: 115200 });
      } catch (e) {
        const name = (e as { name?: string }).name;
        this.set({ phase: 'disconnected', error: name === 'InvalidStateError' || name === 'NetworkError' ? 'port_busy' : 'open_failed' });
        return false;
      }
      this.port = port;
      this.bootId = null;
      const ok = new Promise<boolean>((resolve) => {
        this.identified = resolve;
        setTimeout(() => resolve(false), HELLO_TIMEOUT_MS);
      });
      void this.readLoop(port);
      // Most boards reset when the port opens; ask again once the bootloader is done.
      setTimeout(() => this.port === port && !this.bootId && this.write('?\n'), 1_800);
      setTimeout(() => this.port === port && !this.bootId && this.write('?\n'), 4_000);
      const identified = await ok;
      this.identified = null;
      if (!identified) {
        await this.close();
        this.set({ phase: 'disconnected', error: 'not_adapter' });
        return false;
      }
      return true;
    } finally {
      this.opening = false;
    }
  }

  private async readLoop(port: WebSerialPort) {
    const splitter = new LineSplitter();
    const decoder = new TextDecoder();
    try {
      while (this.port === port && port.readable) {
        const reader = port.readable.getReader();
        this.reader = reader;
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value) for (const line of splitter.push(decoder.decode(value, { stream: true }))) this.onLine(line);
          }
        } finally {
          reader.releaseLock();
        }
        break;
      }
    } catch {
      /* unplugged or the port was closed */
    } finally {
      if (this.port === port) await this.handleLost(port);
    }
  }

  private async handleLost(port: WebSerialPort) {
    this.port = null;
    this.reader = null;
    this.bootId = null;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
    try {
      await port.close();
    } catch {
      /* already closed */
    }
    this.deps.onConnectedChange?.(false);
    if (this.config.enabled) this.set({ phase: 'disconnected', error: 'disconnected' });
  }

  async close() {
    const port = this.port;
    if (!port) return;
    this.port = null;
    try {
      await this.reader?.cancel();
    } catch {
      /* ignore */
    }
    this.reader = null;
    try {
      await port.close();
    } catch {
      /* ignore */
    }
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
    this.bootId = null;
    this.deps.onConnectedChange?.(false);
  }

  private write(text: string) {
    const port = this.port;
    if (!port?.writable) return;
    this.writeChain = this.writeChain
      .then(async () => {
        if (!port.writable) return;
        const writer = port.writable.getWriter();
        try {
          await writer.write(new TextEncoder().encode(text));
        } finally {
          writer.releaseLock();
        }
      })
      .catch(() => undefined);
  }

  // ------------------------------------------------------------------ adapter messages
  /** Exposed for tests. */
  onLine(raw: string) {
    const msg = parseAdapterLine(raw);
    if (!msg) return;
    const at = this.deps.now().toISOString();
    switch (msg.kind) {
      case 'hello': {
        const first = !this.bootId;
        this.bootId = msg.bootId;
        this.set({ phase: 'connected', firmware: msg.firmware, lastSignalAt: at, error: this.isLinkError() ? null : this.status.error });
        this.identified?.(true);
        if (first) {
          this.deps.onConnectedChange?.(true);
          if (!this.heartbeatTimer) this.heartbeatTimer = setInterval(() => void this.sendHeartbeats(), HEARTBEAT_MS);
          void this.sendHeartbeats();
        }
        break;
      }
      case 'ping':
        this.set({ lastSignalAt: at });
        if (!this.bootId) this.write('?\n');
        break;
      case 'pass':
        this.set({ lastSignalAt: at });
        this.onPass(msg.channel, msg.seq, at);
        break;
      default:
        break;
    }
  }

  private isLinkError() {
    const e = this.status.error;
    return e === 'disconnected' || e === 'not_adapter' || e === 'port_busy' || e === 'open_failed';
  }

  private onPass(channel: 1 | 2, seq: string, at: string) {
    if (!this.bootId) {
      this.write('?\n'); // not ACKed: the adapter repeats it after HELLO
      return;
    }
    const cfg = this.config.channels[String(channel) as Channel];
    if (!cfg) {
      this.set({ error: 'no_tokens' }); // not ACKed: kept in the adapter until tokens are set
      return;
    }
    const eventId = passageEventId(this.bootId, seq);
    if (!this.queue.some((e) => e.event_id === eventId && e.device_id === cfg.deviceId)) {
      this.queue.push({ device_id: cfg.deviceId, event_id: eventId, timestamp: at });
      if (this.queue.length > MAX_QUEUE) this.queue.splice(0, this.queue.length - MAX_QUEUE);
      this.save(QUEUE_KEY, this.queue);
      this.set({ pending: this.queue.length, lastPassage: { at, deviceId: cfg.deviceId, gender: cfg.gender } });
    }
    // Stored on this PC → the adapter may forget it.
    this.write(`ACK,${seq}\n`);
    void this.flush();
  }

  // ------------------------------------------------------------------ server
  private tokenFor(deviceId: string) {
    return Object.values(this.config.channels).find((c) => c?.deviceId === deviceId)?.token ?? null;
  }

  private async post(token: string, body: unknown) {
    const res = await this.deps.fetch(this.deps.endpoint(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Device-Token': token },
      body: JSON.stringify(body),
    });
    let data: unknown = null;
    try {
      data = await res.json();
    } catch {
      /* empty body */
    }
    return { status: res.status, ok: res.ok, data };
  }

  private bumpCounter(n: number) {
    const day = this.day();
    const prev = this.load<{ day: string; n: number }>(COUNTER_KEY);
    const next = { day, n: (prev && prev.day === day ? prev.n : 0) + n };
    this.save(COUNTER_KEY, next);
    this.set({ sentToday: next.n });
  }

  /** Sends queued passages; safe to call any time (single-flight). */
  async flush(): Promise<void> {
    if (this.flushing) {
      this.flushAgain = true;
      return;
    }
    this.flushing = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    let failed = false;
    try {
      do {
        this.flushAgain = false;
        while (this.queue.length) {
          const deviceId = this.queue[0].device_id;
          const token = this.tokenFor(deviceId);
          if (!token) {
            // Tokens were removed or swapped to other devices: keep everything until configured.
            this.set({ error: 'no_tokens' });
            return;
          }
          const batch = this.queue.filter((e) => e.device_id === deviceId).slice(0, BATCH);
          const res = await this.post(token, {
            events: batch.map((e) => ({
              device_id: e.device_id,
              event_id: e.event_id,
              event_type: 'passage_confirmed',
              timestamp: e.timestamp,
              meta: { via: 'web-usb' },
            })),
          });
          if (res.status === 401) {
            this.set({ online: true, error: 'unauthorized' });
            failed = true;
            return;
          }
          const results = ((res.data as { results?: { event_id?: string; status?: string }[] } | null)?.results ?? []);
          const done = new Set<string>();
          let counted = 0;
          for (const r of results) {
            if (r.event_id && r.status && FINAL_STATUSES.has(r.status)) {
              done.add(r.event_id);
              if (r.status === 'counted') counted++;
            }
          }
          if (res.status === 422) {
            // Malformed on our side — retrying can never succeed; drop the batch instead of blocking the queue.
            console.error('[usb-bridge] rejected batch', res.data);
            for (const e of batch) done.add(e.event_id);
          }
          if (!done.size) throw new Error(`HTTP ${res.status}`);
          this.queue = this.queue.filter((e) => !(e.device_id === deviceId && done.has(e.event_id)));
          this.save(QUEUE_KEY, this.queue);
          if (counted) this.bumpCounter(counted);
          this.retryStep = 0;
          this.set({
            pending: this.queue.length,
            online: true,
            error: this.status.error === 'network' || this.status.error === 'unauthorized' ? null : this.status.error,
          });
          if (done.size < batch.length) {
            failed = true; // server asked to retry the rest later
            return;
          }
        }
      } while (this.flushAgain);
    } catch {
      failed = true;
      this.set({ online: false, error: this.status.error === 'unauthorized' ? 'unauthorized' : 'network' });
    } finally {
      this.flushing = false;
      if (failed && this.queue.length) this.scheduleRetry();
      else if (this.flushAgain) void this.flush();
    }
  }

  private scheduleRetry() {
    if (this.retryTimer) return;
    const wait = RETRY_STEPS_MS[Math.min(this.retryStep, RETRY_STEPS_MS.length - 1)];
    this.retryStep++;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.flush();
    }, wait);
  }

  /** Keeps both turnstiles "Online" on the dashboards while the adapter is connected. */
  async sendHeartbeats() {
    if (!this.port || !this.bootId) return;
    for (const cfg of Object.values(this.config.channels)) {
      if (!cfg) continue;
      try {
        const res = await this.post(cfg.token, {
          device_id: cfg.deviceId,
          event_type: 'heartbeat',
          meta: { firmware: `web-usb ${this.status.firmware ?? ''}`.trim(), queue_depth: this.queue.length },
        });
        if (res.status === 401) this.set({ error: 'unauthorized' });
        else if (res.ok) this.set({ online: true, error: this.status.error === 'network' ? null : this.status.error });
      } catch {
        this.set({ online: false });
      }
    }
  }
}
