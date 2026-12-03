/**
 * Telegram admin bot inside the desktop app. Two modes:
 *   • cloud set up (Sozlamalar → Telegram → Bulut): the Vercel webhook answers 24/7 from the
 *     snapshot this app uploads (electron/cloud.ts); here we only send notifications.
 *   • no cloud: long polling right here — answers only while this PC is on.
 * Notifications always go through the SQLite outbox, so an internet outage only delays them.
 */
import https from 'node:https';
import type { Shift } from '../src/types/domain';
import { BAR, esc, num, route, VIEW_KEYS, type BotAction, type BotSnapshot, type TgUpdate, type TgUser, type ViewKey } from '../shared/bot';
import type { Core } from './core';
import type { LinkStatus, TurnstileLink } from './turnstile';
import { addDays, dayOf, dayTime, hhmm, localParts, monthStart, uzDay, uzDuration, weekStart } from './time';

export interface BotStatus {
  configured: boolean;
  running: boolean;
  username: string | null;
  error: string | null;
  chats: number;
  /** true when the Vercel webhook answers messages (cloud mode) */
  cloud: boolean;
}

export interface TgContact { id: number; first_name: string | null; username: string | null; last_seen: string; is_admin: boolean }

class TgError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const nowIso = () => new Date().toISOString();

// A fresh TCP+TLS handshake to Telegram costs ~1.5 s on local links (vs ~0.5 s per request),
// so connections are kept open and reused; a warm-up call stops them from going idle.
const tgAgent = new https.Agent({ keepAlive: true, keepAliveMsecs: 15_000, maxSockets: 4 });

export class TelegramBot {
  private running = false;
  private offset = 0;
  private abort: AbortController | null = null;
  private dispatchTimer: NodeJS.Timeout | null = null;
  private scheduleTimer: NodeJS.Timeout | null = null;
  private warmTimer: NodeJS.Timeout | null = null;
  private username: string | null = null;
  private error: string | null = null;
  private lastUnassignedAlert = 0;
  private offlineSince: number | null = null;
  private generation = 0;
  /** Set by CloudSync: when true the webhook owns incoming messages and we must not poll. */
  cloudMode = false;

  constructor(private core: Core, private link: TurnstileLink) {
    core.on('shift_started', (s) => {
      if (this.core.settings().notify_shift_start) this.notify(this.shiftStartedText(s));
    });
    core.on('shift_ended', (s) => {
      if (this.core.settings().notify_shift_end) this.notify(this.shiftEndedText(s));
    });
    core.on('unassigned_passage', () => this.onUnassigned());
    link.on('status', (s) => this.onLinkStatus(s));
  }

  get token(): string {
    return this.core.getKv<string>('telegram_token', '');
  }

  status(): BotStatus {
    return {
      configured: Boolean(this.token),
      running: this.running && !this.error,
      username: this.username,
      error: this.error,
      chats: this.core.settings().telegram_admin_ids.length,
      cloud: this.cloudMode,
    };
  }

  contacts(): TgContact[] {
    const admins = new Set(this.core.settings().telegram_admin_ids);
    const rows = this.core.db.prepare('SELECT * FROM tg_users ORDER BY last_seen DESC LIMIT 50').all() as unknown as Omit<TgContact, 'is_admin'>[];
    return rows.map((r) => ({ ...r, is_admin: admins.has(r.id) }));
  }

  /** Validates a token with getMe, stores it and restarts polling. Empty string removes it. */
  async setToken(token: string) {
    const t = token.trim();
    if (t) {
      if (!/^\d{5,}:[\w-]{30,}$/.test(t)) throw new Error('Token formati noto‘g‘ri (masalan 123456789:AAE...)');
      const me = await this.call<{ username: string }>('getMe', {}, t).catch((e: Error) => {
        throw new Error(`Telegram tokenni qabul qilmadi: ${e.message}`);
      });
      this.username = me.username;
    } else {
      this.username = null;
    }
    this.core.setKv('telegram_token', t);
    await this.restart();
  }

  async restart() {
    this.stop();
    this.error = null;
    if (!this.token) return;
    this.running = true;
    const gen = ++this.generation;
    this.dispatchTimer = setInterval(() => void this.dispatch(), 3000);
    this.scheduleTimer = setInterval(() => this.schedule(), 30_000);
    // The long poll holds one connection; keep a second one open for instant replies.
    this.warmTimer = setInterval(() => void this.callOnce('getMe', {}, this.token, 8_000).catch(() => {}), 10_000);
    try {
      const me = await this.call<{ username: string }>('getMe', {});
      this.username = me.username;
      // No "≡ Menu" list — everything is in the button bar.
      await this.call('deleteMyCommands', {});
      await this.call('setChatMenuButton', { menu_button: { type: 'default' } });
      if (this.cloudMode) return; // the webhook receives messages
      await this.call('deleteWebhook', { drop_pending_updates: false });
    } catch (e) {
      this.error = (e as Error).message;
    }
    if (!this.cloudMode) void this.pollLoop(gen);
  }

  stop() {
    this.running = false;
    this.generation++;
    this.abort?.abort();
    if (this.dispatchTimer) clearInterval(this.dispatchTimer);
    if (this.scheduleTimer) clearInterval(this.scheduleTimer);
    if (this.warmTimer) clearInterval(this.warmTimer);
    this.dispatchTimer = this.scheduleTimer = this.warmTimer = null;
  }

  // ---------------------------------------------------------------- Telegram API
  private async call<T = unknown>(method: string, body: Record<string, unknown>, token = this.token, timeoutMs = 20_000): Promise<T> {
    // Connection resets are common on local links to Telegram; retry those, the poll loop retries itself.
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.callOnce<T>(method, body, token, timeoutMs);
      } catch (e) {
        if (method === 'getUpdates' || attempt >= 2 || (e as TgError).status !== 0) throw e;
        await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
      }
    }
  }

  private callOnce<T>(method: string, body: Record<string, unknown>, token: string, timeoutMs: number): Promise<T> {
    const ctrl = new AbortController();
    if (method === 'getUpdates') this.abort = ctrl;
    const payload = Buffer.from(JSON.stringify(body));
    return new Promise<T>((resolve, reject) => {
      let timedOut = false;
      const fail = () => reject(new TgError(0, timedOut ? 'Internetga ulanib bo‘lmadi (vaqt tugadi)' : 'Internet yo‘q yoki Telegram ochilmayapti'));
      const req = https.request({
        host: 'api.telegram.org', path: `/bot${token}/${method}`, method: 'POST', agent: tgAgent, signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', 'Content-Length': payload.length },
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('error', fail);
        res.on('end', () => {
          clearTimeout(timer);
          let data: { ok?: boolean; result?: T; description?: string } = {};
          try {
            data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch { /* not JSON */ }
          const status = res.statusCode ?? 0;
          if (status < 200 || status >= 300 || !data.ok) reject(new TgError(status, data.description ?? `HTTP ${status}`));
          else resolve(data.result as T);
        });
      });
      const timer = setTimeout(() => {
        timedOut = true;
        ctrl.abort();
      }, timeoutMs);
      req.on('error', () => {
        clearTimeout(timer);
        fail();
      });
      req.end(payload);
    });
  }

  private send(chatId: number, text: string, extra: Record<string, unknown> = {}) {
    return this.call('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra });
  }

  private async pollLoop(gen: number) {
    let backoff = 2000;
    while (this.running && gen === this.generation) {
      try {
        const updates = await this.call<TgUpdate[]>('getUpdates', {
          offset: this.offset, timeout: 25, allowed_updates: ['message', 'callback_query'],
        }, this.token, 35_000);
        this.error = null;
        backoff = 2000;
        // Replies go out in the background so the next long poll starts right away.
        for (const u of updates) {
          this.offset = u.update_id + 1;
          void this.handleUpdate(u).catch((e) => console.error('[telegram] update failed', e));
        }
      } catch (e) {
        if (!this.running || gen !== this.generation) return;
        const err = e as TgError;
        this.error = err.status === 401 ? 'Token noto‘g‘ri yoki bekor qilingan' : err.status === 409 ? 'Bu bot boshqa joyda ham ishlayapti (webhook yoki boshqa kompyuter)' : err.message;
        await new Promise((r) => setTimeout(r, backoff));
        backoff = Math.min(backoff * 2, 60_000);
      }
    }
  }

  // ---------------------------------------------------------------- outbox
  /** Queues a message for every authorised admin. */
  notify(text: string) {
    const s = this.core.settings();
    if (!s.telegram_enabled || !this.token) return;
    const ins = this.core.db.prepare('INSERT INTO outbox (chat_id, text, created_at, next_try) VALUES (?, ?, ?, ?)');
    for (const chat of s.telegram_admin_ids) ins.run(chat, text, nowIso(), nowIso());
    void this.dispatch();
  }

  private dispatching = false;

  private async dispatch() {
    if (this.dispatching || !this.token) return;
    this.dispatching = true;
    try {
      const db = this.core.db;
      const dayAgo = new Date(Date.now() - 86400_000).toISOString();
      db.prepare("UPDATE outbox SET sent_at = ?, error = 'expired' WHERE sent_at IS NULL AND created_at < ?").run(nowIso(), dayAgo);
      const jobs = db.prepare('SELECT * FROM outbox WHERE sent_at IS NULL AND next_try <= ? ORDER BY id LIMIT 20').all(nowIso()) as {
        id: number; chat_id: number; text: string; attempts: number;
      }[];
      for (const job of jobs) {
        try {
          await this.send(job.chat_id, job.text);
          db.prepare('UPDATE outbox SET sent_at = ?, error = NULL WHERE id = ?').run(nowIso(), job.id);
        } catch (e) {
          const err = e as TgError;
          if (err.status === 400 || err.status === 403) {
            // The chat does not exist or blocked the bot — retrying will not help.
            db.prepare('UPDATE outbox SET sent_at = ?, error = ? WHERE id = ?').run(nowIso(), err.message, job.id);
          } else {
            const delay = Math.min(300_000, 5000 * 2 ** job.attempts);
            db.prepare('UPDATE outbox SET attempts = attempts + 1, next_try = ?, error = ? WHERE id = ?')
              .run(new Date(Date.now() + delay).toISOString(), err.message, job.id);
            if (err.status === 0) break; // offline: try the rest later
          }
        }
      }
      db.prepare('DELETE FROM outbox WHERE sent_at IS NOT NULL AND sent_at < ?').run(new Date(Date.now() - 7 * 86400_000).toISOString());
    } finally {
      this.dispatching = false;
    }
  }

  /** Sends a test message to every admin right now (not via the outbox). */
  async test() {
    if (!this.token) throw new Error('Avval bot tokenini kiriting');
    const chats = this.core.settings().telegram_admin_ids;
    if (chats.length === 0) throw new Error('Hali admin qo‘shilmagan. Botga /start yozing va ro‘yxatdan qo‘shing.');
    const results = await Promise.allSettled(chats.map((c) => this.send(c, `✅ <b>Sinov xabari</b>\n${esc(this.core.settings().business_name)} dasturi Telegramga ulangan.`, { reply_markup: BAR })));
    const failed = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    if (failed.length) throw new Error(`${failed.length} ta adminga yuborilmadi: ${(failed[0].reason as Error).message}. Admin avval botga /start yozgan bo‘lishi kerak.`);
  }

  // ---------------------------------------------------------------- automatic alerts
  private schedule() {
    const s = this.core.settings();
    if (!s.notify_daily_report) return;
    const now = localParts(new Date(), s.timezone);
    const sentFor = this.core.getKv<string>('daily_report_sent_for', '');
    if (now.hour >= s.daily_report_hour && sentFor !== now.day) {
      this.core.setKv('daily_report_sent_for', now.day);
      this.notify(this.dayText(now.day, '🌙 <b>Kunlik hisobot</b>'));
    }
  }

  private onUnassigned() {
    if (Date.now() - this.lastUnassignedAlert < 15 * 60_000) return;
    this.lastUnassignedAlert = Date.now();
    const t = this.core.todaySummary();
    this.notify(`⚠️ <b>Smena ochilmagan!</b>\nTurniketdan odam o‘tdi, lekin hech kim smenada emas.\nBugun smenasiz o‘tganlar: <b>${num(t.unassigned)}</b>`);
  }

  // Stored in the database so an app restart does not repeat the "disconnected" alert.
  private get offlineAlerted() {
    return this.core.getKv('turnstile_offline_alerted', false);
  }

  private set offlineAlerted(v: boolean) {
    if (v !== this.offlineAlerted) this.core.setKv('turnstile_offline_alerted', v);
  }

  private onLinkStatus(s: LinkStatus) {
    if (s.mode !== 'serial') {
      this.offlineSince = null;
      return;
    }
    if (!s.connected) {
      this.offlineSince ??= Date.now();
      if (!this.offlineAlerted) {
        setTimeout(() => {
          if (this.offlineSince && !this.link.status.connected && !this.offlineAlerted && Date.now() - this.offlineSince >= 60_000) {
            this.offlineAlerted = true;
            this.notify(`🔌 <b>Turniket uzildi</b>\nKompyuter USB adapterni ko‘rmayapti. O‘tishlar sanalmayapti!\nSabab: ${esc(s.error ?? 'noma’lum')}`);
          }
        }, 61_000);
      }
    } else {
      if (this.offlineAlerted) this.notify('✅ <b>Turniket qayta ulandi</b>\nSanash davom etmoqda.');
      this.offlineSince = null;
      this.offlineAlerted = false;
    }
  }

  // ---------------------------------------------------------------- message texts
  private get tz() {
    return this.core.settings().timezone;
  }

  private header() {
    const s = this.core.settings();
    return s.business_name ? `🏢 ${esc(s.business_name)}\n` : '';
  }

  private counts(male: number, female: number) {
    return `👥 Jami: <b>${num(male + female)}</b>   🚹 ${num(male)}   🚺 ${num(female)}`;
  }

  shiftStartedText(s: Shift) {
    return [
      `🟢 <b>Smena boshlandi</b>`,
      this.header(),
      `👤 <b>${esc(s.employee_name)}</b> smenani ochdi`,
      `🕒 ${dayTime(s.start_time, this.tz)}`,
    ].join('\n');
  }

  shiftEndedText(s: Shift) {
    return [
      `🔴 <b>Smena yopildi</b>${s.end_reason === 'admin_forced' ? ' (admin yopdi)' : ''}`,
      this.header(),
      `👤 <b>${esc(s.employee_name)}</b> smenani yopdi`,
      `🕒 ${dayTime(s.start_time, this.tz)} → ${hhmm(s.end_time!, this.tz)}`,
      `⏱ Ishladi: <b>${uzDuration(s.duration_seconds ?? 0)}</b>`,
      '',
      `🚹 Erkaklar: <b>${num(s.male_count)}</b>`,
      `🚺 Ayollar: <b>${num(s.female_count)}</b>`,
      `👥 Jami kirdi: <b>${num(s.total_count)}</b>`,
    ].join('\n');
  }

  private shiftBlock(s: Shift, i?: number) {
    const live = s.status === 'active';
    const secs = live ? (Date.now() - Date.parse(s.start_time)) / 1000 : s.duration_seconds ?? 0;
    const when = live ? `${hhmm(s.start_time, this.tz)} dan · hozir ishlayapti` : `${hhmm(s.start_time, this.tz)} → ${hhmm(s.end_time!, this.tz)}`;
    return [
      `${live ? '🟢' : '✅'} ${i != null ? `${i}) ` : ''}<b>${esc(s.employee_name)}</b>`,
      `     🕒 ${when} · ⏱ ${uzDuration(secs)}`,
      `     👥 <b>${num(s.total_count)}</b>  (🚹 ${num(s.male_count)} · 🚺 ${num(s.female_count)})`,
    ].join('\n');
  }

  /** One day: totals plus every shift of that day (e.g. all 3 shifts). */
  dayText(day: string, title?: string) {
    const r = this.core.dailyReport(day);
    const shifts = this.core.listShifts(null, { from: day, to: day, limit: 50 }).reverse();
    const lines = [
      title ?? `📊 <b>${day === this.core.today() ? 'Bugun' : 'Kun'} · ${uzDay(day)}</b>`,
      this.header(),
      this.counts(r.male, r.female),
    ];
    if (r.unassigned) lines.push(`⚠️ Smenasiz o‘tganlar: <b>${num(r.unassigned)}</b>`);
    lines.push('', `<b>Smenalar (${shifts.length} ta)</b>`);
    if (shifts.length === 0) lines.push('Bu kunda smena bo‘lmagan.');
    shifts.forEach((s, i) => lines.push(this.shiftBlock(s, i + 1)));
    return lines.join('\n');
  }

  private periodText(from: string, to: string, title: string) {
    const days = this.core.dailyStats(from, to);
    const male = days.reduce((n, d) => n + d.male, 0);
    const female = days.reduce((n, d) => n + d.female, 0);
    const perf = this.core.employeePerformance(from, to).filter((p) => p.shifts > 0);
    const lines = [`📅 <b>${title}</b>`, `${uzDay(from, false)} — ${uzDay(to, false)}`, this.header(), this.counts(male, female)];
    const active = days.filter((d) => d.total > 0);
    if (active.length) lines.push(`📈 Kunlik o‘rtacha: ${num((male + female) / Math.max(1, active.length))}`);
    lines.push('', '<b>Xodimlar</b>');
    if (perf.length === 0) lines.push('Smenalar bo‘lmagan.');
    for (const p of perf) {
      lines.push(`👤 <b>${esc(p.full_name)}</b> — ${num(p.total)} kishi\n     ${p.shifts} smena · ${uzDuration(p.hours * 3600)} · 🚹 ${num(p.male)} · 🚺 ${num(p.female)}`);
    }
    if (days.length > 1) {
      lines.push('', '<b>Kunlar bo‘yicha</b>');
      for (const d of days) if (d.day <= this.core.today()) lines.push(`${uzDay(d.day, false)}: <b>${num(d.total)}</b> (🚹 ${num(d.male)} · 🚺 ${num(d.female)})`);
    }
    return lines.join('\n');
  }

  private reportFor(key: string) {
    const today = this.core.today();
    switch (key) {
      case 'yesterday':
        return this.dayText(addDays(today, -1));
      case 'week':
        return this.periodText(weekStart(today), today, 'Shu hafta');
      case 'month':
        return this.periodText(monthStart(today), today, 'Shu oy');
      case 'lastmonth': {
        const end = addDays(monthStart(today), -1);
        return this.periodText(monthStart(end), end, 'O‘tgan oy');
      }
      default:
        return this.dayText(today);
    }
  }

  private activeText() {
    const list = this.core.listShifts(null, { status: 'active', limit: 5 });
    if (list.length === 0) {
      const last = this.core.listShifts(null, { limit: 1 })[0];
      return `⚪️ <b>Hozir hech kim smenada emas</b>${last?.end_time ? `\n\nOxirgi smena: ${esc(last.employee_name)}, ${dayTime(last.end_time, this.tz)} da yopilgan.` : ''}`;
    }
    return ['🟢 <b>Hozirgi smena</b>', '', ...list.map((s) => this.shiftBlock(s))].join('\n');
  }

  private employeesText() {
    const today = this.core.today();
    const perf = new Map(this.core.employeePerformance(today, today).map((p) => [p.employee_id, p]));
    const active = new Set(this.core.activeShifts().map((s) => s.employee_id));
    const users = this.core.listUsers().filter((u) => u.role === 'employee');
    if (users.length === 0) return 'Hali xodim qo‘shilmagan. Dasturda Xodimlar bo‘limidan qo‘shing.';
    const lines = ['👥 <b>Xodimlar</b>', 'Batafsil ko‘rish uchun ismni bosing.', ''];
    for (const u of users) {
      const p = perf.get(u.id);
      const icon = active.has(u.id) ? '🟢' : u.is_active ? '⚪️' : '⛔️';
      lines.push(`${icon} <b>${esc(u.full_name)}</b>${active.has(u.id) ? ' — smenada' : u.is_active ? '' : ' — o‘chirilgan'}${p?.shifts ? `\n     bugun: ${num(p.total)} kishi` : ''}`);
    }
    return lines.join('\n');
  }

  private employeeText(id: string) {
    const u = this.core.userById(id);
    if (!u) return 'Xodim topilmadi.';
    const today = this.core.today();
    const row = (from: string, label: string) => {
      const p = this.core.employeePerformance(from, today).find((x) => x.employee_id === id);
      return `${label}: <b>${num(p?.total ?? 0)}</b> kishi · ${p?.shifts ?? 0} smena · ${uzDuration((p?.hours ?? 0) * 3600)}`;
    };
    const shifts = this.core.listShifts(null, { employeeId: id, limit: 7 });
    const lines = [
      `👤 <b>${esc(u.full_name)}</b>`,
      '',
      row(today, '📊 Bugun'),
      row(weekStart(today), '📅 Shu hafta'),
      row(monthStart(today), '🗓 Shu oy'),
      '',
      '<b>Oxirgi smenalari</b>',
    ];
    if (shifts.length === 0) lines.push('Hali smena yo‘q.');
    for (const s of shifts) lines.push(`${uzDay(dayOf(new Date(s.start_time), this.tz), false)}\n${this.shiftBlock(s)}`);
    return lines.join('\n');
  }

  private recentText() {
    const list = this.core.listShifts(null, { limit: 10 });
    if (list.length === 0) return 'Hali smenalar yo‘q.';
    const lines = ['🗂 <b>Oxirgi 10 ta smena</b>', ''];
    for (const s of list) lines.push(`${uzDay(dayOf(new Date(s.start_time), this.tz), false)}\n${this.shiftBlock(s)}`);
    return lines.join('\n');
  }

  private deviceText() {
    const s = this.core.settings();
    const link = this.link.status;
    const lines = ['⚙️ <b>Turniket holati</b>', ''];
    lines.push(link.mode === 'simulator' ? '🧪 Simulyator rejimi (haqiqiy turniket ulanmagan)'
      : link.mode === 'off' ? '⛔️ Turniket o‘chirilgan (sozlamalarda)'
      : link.connected ? `🔌 USB adapter ulangan (${esc(link.port ?? '')})` : `🔴 USB adapter ulanmagan${link.error ? `\n${esc(link.error)}` : ''}`);
    lines.push('');
    for (const d of this.core.listDevices()) {
      const online = d.last_seen && Date.now() - Date.parse(d.last_seen) < s.device_offline_after_seconds * 1000;
      const state = d.status !== 'active' ? (d.status === 'maintenance' ? '🛠 ta’mirda' : '⛔️ o‘chirilgan') : online ? '🟢 ishlayapti' : '🔴 aloqa yo‘q';
      lines.push(`${d.restroom_type === 'male' ? '🚹' : '🚺'} <b>${esc(d.device_name)}</b> — ${state}${d.last_event_at ? `\n     oxirgi o‘tish: ${dayTime(d.last_event_at, s.timezone)}` : ''}`);
    }
    return lines.join('\n');
  }

  // ---------------------------------------------------------------- snapshot & incoming
  /** Everything the bot can answer, rendered now. Uploaded to the cloud and used for polling. */
  snapshot(): BotSnapshot {
    const settings = this.core.settings();
    const texts = {} as Record<ViewKey, string>;
    for (const key of VIEW_KEYS) {
      texts[key] = key === 'active' ? this.activeText()
        : key === 'employees' ? this.employeesText()
        : key === 'recent' ? this.recentText()
        : key === 'device' ? this.deviceText()
        : this.reportFor(key);
    }
    const employees = this.core.listUsers().filter((u) => u.role === 'employee' && u.is_active);
    const active = this.core.activeShifts()[0];
    return {
      v: 1,
      at: nowIso(),
      admins: settings.telegram_admin_ids,
      header: this.header().trim(),
      timezone: settings.timezone,
      texts,
      employeeTexts: Object.fromEntries(employees.map((u) => [u.id, this.employeeText(u.id)])),
      employees: employees.map((u) => ({ id: u.id, name: u.full_name })),
      activeShift: active ? { id: active.id, name: active.employee_name, total: active.total_count } : null,
    };
  }

  remember(u: TgUser, at = nowIso()) {
    this.core.db.prepare(
      'INSERT INTO tg_users (id, first_name, username, last_seen) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET first_name = excluded.first_name, username = excluded.username, last_seen = MAX(tg_users.last_seen, excluded.last_seen)',
    ).run(u.id, u.first_name ?? null, u.username ?? null, at);
    this.core.emit('live', 'settings');
  }

  /** Closes a shift on request of a bot admin (polling here, or a command relayed by the cloud). */
  closeShiftFromBot(shiftId: string, by: number) {
    const s = this.core.shiftById(shiftId);
    if (!s || s.status !== 'active') return 'Bu smena allaqachon yopilgan';
    this.core.forceEndShift(shiftId, `telegram:${by}`);
    return 'Smena yopildi';
  }

  private async handleUpdate(u: TgUpdate) {
    const actions: BotAction[] = route(u, this.snapshot());
    for (const a of actions) {
      try {
        if (a.type === 'contact') this.remember(a.user);
        else if (a.type === 'send') await this.send(a.chatId, a.text, a.markup ? { reply_markup: a.markup } : {});
        // The button spinner is stopped in parallel with the reply instead of before it.
        else if (a.type === 'answer') void this.call('answerCallbackQuery', { callback_query_id: a.callbackId, text: a.text, show_alert: a.alert }).catch(() => {});
        else if (a.type === 'add_admin') this.core.addTelegramAdmin(a.userId, a.by);
        else if (a.type === 'close_shift') {
          let toast: string;
          try {
            toast = this.closeShiftFromBot(a.shiftId, a.by);
          } catch (e) {
            toast = (e as Error).message.slice(0, 180);
          }
          await this.call('answerCallbackQuery', { callback_query_id: a.callbackId, text: toast });
        }
      } catch (e) {
        console.error('[telegram] action failed', a.type, e);
      }
    }
  }
}
