/**
 * Keeps the 24/7 Telegram bot on Vercel fed: every few seconds the rendered bot snapshot is
 * uploaded to <CLOUD_URL>/api/sync, which answers with what the webhook queued for this PC
 * (close-shift commands, people who wrote to the bot).
 *
 * While uploads succeed the bot runs in cloud mode (webhook, no polling here). After a longer
 * failure it falls back to long polling, so the bot keeps answering while this PC is on.
 */
import https from 'node:https';
import type { TgUser } from '../shared/bot';
import type { Core } from './core';
import type { TelegramBot } from './telegram';

// Baked in at build time by scripts/build-electron.mjs (from .env); overridable via kv.
declare const __CLOUD_URL__: string;
declare const __SYNC_KEY__: string;

const INTERVAL_MS = 10_000;
/** Without a successful upload for this long the PC takes the bot back (long polling). */
const FALLBACK_MS = 2 * 60_000;

interface SyncReply {
  ok?: boolean;
  error?: string;
  commands?: { type: string; shiftId?: string; userId?: number; by: number }[];
  contacts?: (TgUser & { last_seen?: string })[];
}

const agent = new https.Agent({ keepAlive: true, keepAliveMsecs: 15_000, maxSockets: 2 });

export class CloudSync {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private lastOk = 0;
  error: string | null = null;

  constructor(private core: Core, private bot: TelegramBot) {}

  private get url() {
    return this.core.getKv<string>('cloud_url', __CLOUD_URL__).replace(/\/+$/, '');
  }

  private get key() {
    return this.core.getKv<string>('cloud_sync_key', __SYNC_KEY__);
  }

  get configured() {
    return Boolean(this.url && this.key);
  }

  start() {
    this.stop();
    if (!this.configured) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), INTERVAL_MS);
  }

  push() {
    if (this.configured) void this.tick();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async tick() {
    if (this.busy || !this.bot.token) return;
    this.busy = true;
    try {
      const reply = await this.post({ snapshot: this.bot.snapshot(), token: this.bot.token, ensure_webhook: !this.bot.cloudMode });
      this.lastOk = Date.now();
      this.error = null;
      for (const c of reply.contacts ?? []) this.bot.remember(c, c.last_seen);
      for (const cmd of reply.commands ?? []) {
        try {
          if (cmd.type === 'close_shift' && cmd.shiftId) this.bot.closeShiftFromBot(cmd.shiftId, cmd.by);
          else if (cmd.type === 'add_admin' && cmd.userId) this.core.addTelegramAdmin(cmd.userId, cmd.by);
        } catch (e) {
          console.error('[cloud]', cmd.type, 'failed', e);
        }
      }
      if (!this.bot.cloudMode) {
        this.bot.cloudMode = true;
        await this.bot.restart(); // stops long polling; the webhook owns incoming messages now
      }
    } catch (e) {
      this.error = (e as Error).message;
      if (this.bot.cloudMode && Date.now() - this.lastOk > FALLBACK_MS) {
        this.bot.cloudMode = false;
        await this.bot.restart(); // deleteWebhook + long polling until the cloud is back
      }
    } finally {
      this.busy = false;
    }
  }

  private post(body: unknown): Promise<SyncReply> {
    const payload = Buffer.from(JSON.stringify(body));
    const target = new URL(`${this.url}/api/sync`);
    return new Promise((resolve, reject) => {
      const req = https.request({
        host: target.host, path: target.pathname, method: 'POST', agent, timeout: 20_000,
        headers: { 'Content-Type': 'application/json', 'Content-Length': payload.length, Authorization: `Bearer ${this.key}` },
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('error', reject);
        res.on('end', () => {
          let data: SyncReply = {};
          try {
            data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch { /* not JSON */ }
          const status = res.statusCode ?? 0;
          if (status < 200 || status >= 300 || !data.ok) reject(new Error(data.error ?? `Bulut HTTP ${status}`));
          else resolve(data);
        });
      });
      req.on('timeout', () => req.destroy(new Error('Bulutga ulanib bo‘lmadi (vaqt tugadi)')));
      req.on('error', (e) => reject(new Error(e.message.startsWith('Bulut') ? e.message : 'Internet yo‘q yoki bulut ochilmayapti')));
      req.end(payload);
    });
  }
}
