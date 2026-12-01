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
  }

  async stop() {
    this.stopped = true;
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

  /** Simulator mode only: a test passage through channel 1 (men) or 2 (women). */
  simulate(channel: number) {
    if (this.core.hardware().mode !== 'simulator') throw new Error('Sinov tugmalari faqat “Simulyator” rejimida ishlaydi');
    return this.core.ingestPassage({ channel, eventId: `sim-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, source: 'simulated' });
  }
}
