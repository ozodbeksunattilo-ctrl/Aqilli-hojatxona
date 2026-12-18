/**
 * USB adapter link (hardware/usb-adapter firmware) over a serial COM port.
 *
 * Adapter → PC lines:
 *   HELLO,SR-USB,<firmware>,<bootId>   on start / in reply to "?"
 *   PASS,<channel>,<seq>               turnstile reported a completed rotation
 *   BTN,<channel>                      release button pressed (logged, never counted)
 *   PING,<queued>                      heartbeat every 2 s
 * PC → adapter:
 *   ?            who are you
 *   ACK,<seq>    passage stored — the adapter re-sends PASS until it gets this
 */
import { EventEmitter } from 'node:events';
import type { Core, HardwareConfig } from './core';
import { DahuaAuthError, DahuaClient } from './dahua';

interface LanState {
  host: string;
  channel: number;
  client: DahuaClient;
  serial: string | null;
  model: string | null;
  ok: boolean;
  error: string | null;
  busy: boolean;
  namesAt: number;
  /** wrong password: stop until the settings are saved again */
  locked: boolean;
}

/**
 * Last handled record of a controller's log (keyed by serial number): its RecNo and controller
 * time, and the log size then (an unchanged size means nothing new). Older cursors had only `seen`.
 */
interface LanCursor { recNo?: number; time?: number; seen?: number }

export interface LinkStatus {
  mode: HardwareConfig['mode'];
  connected: boolean;
  port: string | null;
  firmware: string | null;
  lastMessageAt: string | null;
  error: string | null;
}

interface PortInfo { path: string; manufacturer?: string; vendorId?: string; productId?: string; friendlyName?: string }

// Arduino, CH340/CH341, FTDI, CP210x — the usual USB-serial chips on cheap boards.
const KNOWN_VENDORS = ['2341', '2a03', '1a86', '0403', '10c4', '067b'];

type SerialPortCtor = typeof import('serialport').SerialPort;

function loadSerial(): { SerialPort: SerialPortCtor; ReadlineParser: typeof import('serialport').ReadlineParser } | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('serialport');
  } catch {
    return null;
  }
}

export class TurnstileLink extends EventEmitter<{ status: [LinkStatus] }> {
  private port: InstanceType<SerialPortCtor> | null = null;
  private bootId: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private simTimer: NodeJS.Timeout | null = null;
  private stopped = true;
  private connecting = false;
  /** bumped on every restart so a poll still in flight from the old config does nothing */
  private generation = 0;
  status: LinkStatus = { mode: 'off', connected: false, port: null, firmware: null, lastMessageAt: null, error: null };

  constructor(private core: Core) {
    super();
  }

  static async listPorts(): Promise<PortInfo[]> {
    const serial = loadSerial();
    if (!serial) return [];
    return (await serial.SerialPort.list()) as PortInfo[];
  }

  private setStatus(patch: Partial<LinkStatus>) {
    this.status = { ...this.status, ...patch };
    this.emit('status', this.status);
  }

  /** (Re)applies the saved configuration. Safe to call any time. */
  async restart() {
    await this.stop();
    const cfg = this.core.hardware();
    this.stopped = false;
    this.setStatus({ mode: cfg.mode, connected: false, port: null, firmware: null, error: null });
    if (cfg.mode === 'simulator') {
      // No hardware: keep the devices "online" so the dashboard behaves like on site.
      this.setStatus({ connected: true, port: 'simulator', firmware: 'simulator' });
      this.core.heartbeat('simulator');
      this.simTimer = setInterval(() => this.core.heartbeat('simulator'), 5000);
      return;
    }
    if (cfg.mode === 'serial') {
      void this.connectLoop();
      this.timer = setInterval(() => void this.connectLoop(), 5000);
    }
    if (cfg.mode === 'lan') this.startLan(cfg);
  }

  async stop() {
    this.stopped = true;
    this.generation++;
    if (this.timer) clearInterval(this.timer);
    if (this.simTimer) clearInterval(this.simTimer);
    this.timer = this.simTimer = null;
    const port = this.port;
    this.port = null;
    if (port?.isOpen) await new Promise<void>((r) => port.close(() => r()));
  }

  private async connectLoop() {
    if (this.stopped || this.connecting || this.port) return;
    const serial = loadSerial();
    if (!serial) {
      this.setStatus({ error: 'serialport moduli yuklanmadi' });
      return;
    }
    this.connecting = true;
    try {
      const cfg = this.core.hardware();
      let candidates: string[];
      if (cfg.port && cfg.port !== 'auto') {
        candidates = [cfg.port];
      } else {
        const ports = await TurnstileLink.listPorts();
        const known = ports.filter((p) => KNOWN_VENDORS.includes((p.vendorId ?? '').toLowerCase()));
        candidates = (known.length ? known : ports).map((p) => p.path);
      }
      if (candidates.length === 0) {
        this.setStatus({ connected: false, error: 'USB adapter topilmadi. Kabelni tekshiring.' });
        return;
      }
      for (const path of candidates) {
        if (this.stopped) return;
        const ok = await this.tryPort(serial, path, cfg.baud);
        if (ok) return;
      }
      this.setStatus({ connected: false, error: `Adapter javob bermadi (${candidates.join(', ')})` });
    } catch (err) {
      this.setStatus({ connected: false, error: String((err as Error).message ?? err) });
    } finally {
      this.connecting = false;
    }
  }

  /** Opens a port and waits for the adapter's HELLO; resolves false if it is not ours. */
  private tryPort(serial: NonNullable<ReturnType<typeof loadSerial>>, path: string, baudRate: number): Promise<boolean> {
    return new Promise((resolve) => {
      const port = new serial.SerialPort({ path, baudRate, autoOpen: false });
      const parser = port.pipe(new serial.ReadlineParser({ delimiter: '\n' }));
      let identified = false;
      const giveUp = setTimeout(() => {
        if (identified) return;
        parser.removeAllListeners();
        if (port.isOpen) port.close();
        resolve(false);
      }, 4000);

      parser.on('data', (raw: string) => {
        const line = raw.trim();
        if (!line) return;
        if (!identified) {
          if (!line.startsWith('HELLO,SR-USB')) return;
          identified = true;
          clearTimeout(giveUp);
          this.port = port;
          resolve(true);
        }
        try {
          this.onLine(line, path);
        } catch (err) {
          // Not ACKed → the adapter re-sends the passage in a second.
          console.error('[turnstile]', line, err);
        }
      });
      port.on('close', () => {
        if (this.port === port) {
          this.port = null;
          this.setStatus({ connected: false, error: 'Adapter uzildi' });
        }
      });
      port.on('error', (err) => {
        if (this.port === port) this.setStatus({ error: err.message });
      });
      port.open((err) => {
        if (err) {
          clearTimeout(giveUp);
          resolve(false);
          return;
        }
        // Most boards reset when the port opens; ask again once the bootloader is done.
        setTimeout(() => port.isOpen && port.write('?\n'), 1800);
      });
    });
  }

  private onLine(line: string, path: string) {
    const [kind, a, b, c] = line.split(',');
    this.status.lastMessageAt = new Date().toISOString();
    switch (kind) {
      case 'HELLO':
        this.bootId = c ?? b ?? 'x';
        this.setStatus({ connected: true, port: path, firmware: b ?? null, error: null });
        this.core.heartbeat(b ?? null);
        break;
      case 'PING':
        if (!this.status.connected) this.setStatus({ connected: true, port: path, error: null });
        this.core.heartbeat(null);
        break;
      case 'PASS': {
        const channel = Number(a);
        const seq = b ?? '';
        if (!channel || !seq) return;
        // The passage is committed to SQLite before the adapter is told to forget it.
        this.core.ingestPassage({ channel, eventId: `hw-${this.bootId ?? 'x'}-${seq}`, source: 'hardware', detail: { seq } });
        this.port?.write(`ACK,${seq}\n`);
        break;
      }
      case 'BTN':
        this.core.logSignal(Number(a), 'release_button');
        break;
      default:
        break;
    }
  }

  // ------------------------------------------------------------------ LAN (Dahua controller)
  private startLan(cfg: HardwareConfig) {
    if (cfg.lan.length === 0) {
      this.setStatus({ error: 'Turniket IP manzili kiritilmagan' });
      return;
    }
    const gen = this.generation;
    const states: LanState[] = cfg.lan.map((c) => ({
      host: c.host, channel: c.channel, client: new DahuaClient(c.host, cfg.lanUser, cfg.lanPassword),
      serial: null, model: null, ok: false, error: null, busy: false, namesAt: 0, locked: false,
    }));
    this.setStatus({ port: states.map((s) => s.host).join(', ') });
    const tick = async (s: LanState) => {
      if (this.stopped || gen !== this.generation || s.busy || s.locked) return;
      s.busy = true;
      try {
        if (!s.serial) Object.assign(s, await s.client.systemInfo().then((i) => ({ serial: i.serial, model: i.model })));
        if (Date.now() - s.namesAt > 60_000) {
          // Names typed in on the controller (Person Management) are the card owners' names.
          this.core.setControllerCardNames(s.serial!, await s.client.cardNames());
          s.namesAt = Date.now();
        }
        await this.pullRecords(s, gen);
        s.ok = true;
        s.error = null;
        if (gen === this.generation) this.core.touchChannel(s.channel, s.model);
      } catch (err) {
        s.ok = false;
        s.locked = err instanceof DahuaAuthError;
        s.error = `${s.host}: ${String((err as Error).message ?? err)}`;
      } finally {
        s.busy = false;
      }
      if (gen !== this.generation) return;
      const connected = states.every((x) => x.ok);
      const error = states.find((x) => x.error)?.error ?? null;
      const firmware = [...new Set(states.map((x) => x.model).filter(Boolean))].join(', ') || null;
      if (s.ok) this.status.lastMessageAt = new Date().toISOString();
      if (connected !== this.status.connected || error !== this.status.error || firmware !== this.status.firmware) {
        this.setStatus({ connected, error, firmware });
      }
    };
    for (const s of states) void tick(s);
    this.timer = setInterval(() => states.forEach((s) => void tick(s)), 1500);
  }

  /**
   * Reads the controller's swipe log from the saved cursor on. A granted card swipe is one visitor;
   * denied cards and remote/button openings are only logged. Records made while the PC was off are
   * caught up on the next start; the event id makes a re-read harmless.
   */
  private async pullRecords(s: LanState, gen: number) {
    const key = `dahua_cursor:${s.serial}`;
    const cursor = this.core.getKv<LanCursor | null>(key, null);
    const total = await s.client.recordCount();
    if (!cursor) {
      // First contact: the controller's old history is not counted (RecNo runs 1..size).
      this.core.setKv(key, { recNo: total, time: Math.floor(Date.now() / 1000), seen: total });
      return;
    }
    if (cursor.seen === total && cursor.recNo != null) return;
    let recNo = cursor.recNo ?? cursor.seen ?? total;
    let time = cursor.time ?? 0;
    if (total < (cursor.seen ?? 0)) {
      recNo = 0; // the log was cleared on the controller: RecNo starts again from 1
      time = 0;
    }
    // Look back an hour from the last record for small clock corrections; a bigger jump back
    // (new records older than that) is caught by reading the whole log.
    let fresh = (await s.client.recordsSince(time - 3600)).filter((r) => r.recNo > recNo);
    if (fresh.length === 0 && total > recNo) fresh = (await s.client.recordsSince(0)).filter((r) => r.recNo > recNo);
    for (const r of fresh) {
      if (gen !== this.generation) return;
      const detail = { recNo: r.recNo, card: r.cardNo, user: r.userId, method: r.method, at: new Date(r.createTime * 1000).toISOString() };
      if (r.status === 1 && r.cardNo) {
        this.core.ingestPassage({ channel: s.channel, eventId: `dahua-${s.serial}-${r.recNo}-${r.createTime}`, source: 'hardware', cardNo: r.cardNo.toUpperCase(), detail });
      } else {
        this.core.logSignal(s.channel, r.status === 1 ? 'opened_without_card' : 'card_denied', detail);
      }
      recNo = r.recNo;
      time = r.createTime;
      this.core.setKv(key, { recNo, time, seen: cursor.seen });
    }
    // Size is remembered only once everything up to it is handled.
    if (fresh.length < 1000) this.core.setKv(key, { recNo, time, seen: total });
  }

  /** Simulator mode only: a test passage through channel 1 (men) or 2 (women). */
  simulate(channel: number) {
    if (this.core.hardware().mode !== 'simulator') throw new Error('Sinov tugmalari faqat “Simulyator” rejimida ishlaydi');
    return this.core.ingestPassage({ channel, eventId: `sim-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, source: 'simulated' });
  }
}
