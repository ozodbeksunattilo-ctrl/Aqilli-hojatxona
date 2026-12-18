/**
 * Line protocol of the USB adapter (hardware/usb-adapter/usb-adapter.ino).
 *
 * Adapter → PC
 *   HELLO,SR-USB,<firmware>,<bootId>   at start and in reply to "?"
 *   PASS,<channel>,<seq>               one completed passage (re-sent every second until ACKed)
 *   BTN,<channel>                      operator release button (never counted)
 *   PING,<queued>                      heartbeat every 2 s
 * PC → adapter
 *   ?                                  identify
 *   ACK,<seq>                          passage stored — the adapter forgets it
 *
 * Pure functions only, so the same code is unit-tested in Node.
 */
export type AdapterLine =
  | { kind: 'hello'; firmware: string; bootId: string }
  | { kind: 'pass'; channel: 1 | 2; seq: string }
  | { kind: 'ping'; queued: number }
  | { kind: 'btn'; channel: number };

export function parseAdapterLine(raw: string): AdapterLine | null {
  const line = raw.trim();
  if (!line) return null;
  const [kind, a, b, c] = line.split(',');
  switch (kind) {
    case 'HELLO': {
      if (a !== 'SR-USB') return null;
      const bootId = (c ?? '').replace(/[^A-Za-z0-9]/g, '');
      return bootId ? { kind: 'hello', firmware: (b ?? '').slice(0, 40), bootId } : null;
    }
    case 'PASS': {
      const channel = Number(a);
      const seq = (b ?? '').trim();
      if ((channel !== 1 && channel !== 2) || !/^\d{1,10}$/.test(seq)) return null;
      return { kind: 'pass', channel, seq };
    }
    case 'PING':
      return { kind: 'ping', queued: Number(a) || 0 };
    case 'BTN':
      return { kind: 'btn', channel: Number(a) || 0 };
    default:
      return null;
  }
}

/** Stable id of one passage: the adapter's boot counter + its sequence number never repeat. */
export function passageEventId(bootId: string, seq: string): string {
  return `usb-${bootId}-${seq}`;
}

/** Splits a serial byte stream (already decoded to text) into complete lines. */
export class LineSplitter {
  private buf = '';

  push(chunk: string): string[] {
    this.buf += chunk;
    const parts = this.buf.split(/\r?\n|\r/);
    this.buf = parts.pop() ?? '';
    if (this.buf.length > 256) this.buf = ''; // garbage without a newline (wrong baud rate, noise)
    return parts.map((p) => p.trim()).filter(Boolean);
  }
}

/** USB-serial chips used on Arduino boards: Arduino, CH340/CH341, FTDI, CP210x, Prolific. */
export const ADAPTER_USB_VENDORS = [0x2341, 0x2a03, 0x1a86, 0x0403, 0x10c4, 0x067b];

/** Server statuses after which a queued passage can be forgotten (see api/_lib/events.ts). */
export const FINAL_STATUSES = new Set(['counted', 'duplicate', 'logged', 'ok', 'rejected', 'invalid']);
