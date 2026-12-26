/**
 * The local "server": every rule the dashboard and the Telegram bot rely on.
 * The renderer reaches it only through IPC (see main.ts), never directly.
 */
import { EventEmitter } from 'node:events';
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import type {
  ActiveShift, ActivityLog, DailyReport, DailyStat, Device, DeviceLog, EmployeePerformance,
  EntryEvent, Gender, HourStat, Profile, Settings, Shift, ShiftFilter, TodaySummary,
} from '../src/types/domain';
import { tx, type DB } from './db';
import { addDays, dayOf, localParts } from './time';
import { segmentCardShifts, type RawShiftEvent } from '../shared/cardShifts';

export type LiveTopic = 'events' | 'shifts' | 'devices' | 'settings';

export interface HardwareConfig {
  /** serial: USB adapter on a COM port · lan: Dahua controller over Ethernet · simulator: test buttons, no hardware · off */
  mode: 'serial' | 'lan' | 'simulator' | 'off';
  /** 'auto' finds the adapter by its HELLO reply */
  port: string;
  baud: number;
  /** lan: one Dahua controller per turnstile, `channel` = the device it counts for (1 men, 2 women) */
  lan: { host: string; channel: number }[];
  lanUser: string;
  lanPassword: string;
}

export interface CoreEvents {
  live: [LiveTopic];
  shift_started: [Shift];
  shift_ended: [Shift];
  unassigned_passage: [EntryEvent];
}

export class AppError extends Error {}

const nowIso = () => new Date().toISOString();
const json = (v: unknown) => JSON.stringify(v ?? {});
const parse = <T>(s: string | null | undefined, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};

export const DEFAULT_SETTINGS: Settings = {
  business_name: 'Smart Restroom',
  business_location: '',
  timezone: 'Asia/Tashkent',
  system_mode: 'production',
  single_shared_shift: true,
  device_offline_after_seconds: 30,
  telegram_enabled: true,
  telegram_admin_ids: [],
  notify_shift_start: true,
  notify_shift_end: true,
  notify_daily_report: true,
  daily_report_hour: 23,
};

/** Shift accounts created on the first start (one per daily shift). Passwords are changed in Xodimlar. */
export const DEFAULT_SHIFT_ACCOUNTS = [1, 2, 3].map((n) => ({ username: `smena${n}`, full_name: `${n}-smena`, password: 'smena123' }));

export interface CardStat { card_no: string; name: string; male: number; female: number; total: number }

export interface RecentPassage { at: string; gender: Gender; card_no: string | null; name: string | null }

export const DEFAULT_HARDWARE: HardwareConfig = { mode: 'serial', port: 'auto', baud: 115200, lan: [], lanUser: 'admin', lanPassword: '' };

export function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${scryptSync(password, salt, 64).toString('hex')}`;
}

function verifyPassword(password: string, stored: string) {
  const [, salt, hash] = stored.split('$');
  if (!salt || !hash) return false;
  const actual = scryptSync(password, Buffer.from(salt, 'hex'), 64);
  return timingSafeEqual(actual, Buffer.from(hash, 'hex'));
}

interface UserRow { id: string; username: string; full_name: string; role: 'admin' | 'employee'; is_active: number; password_hash: string; created_at: string }
interface ShiftRow { id: string; employee_id: string; start_time: string; start_day: string; end_time: string | null; male_count: number; female_count: number; status: 'active' | 'completed'; end_reason: Shift['end_reason']; employee_name?: string }

const toProfile = (u: UserRow): Profile => ({
  id: u.id, username: u.username, full_name: u.full_name, role: u.role, is_active: Boolean(u.is_active), created_at: u.created_at,
});

export class Core extends EventEmitter<CoreEvents> {
  constructor(readonly db: DB) {
    super();
    this.seed();
  }

  // ------------------------------------------------------------------ storage helpers
  getKv<T>(key: string, fallback: T): T {
    const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
    return parse(row?.value, fallback);
  }

  setKv(key: string, value: unknown) {
    this.db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
  }

  private seed() {
    const users = (this.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
    if (users === 0) {
      // First start: one administrator and the three shift accounts. Passwords are changed in Xodimlar → Parolni tiklash.
      // Telegram bot admins are added by the buyer (Sozlamalar → Telegram → «Admin qilish»), none are built in.
      const ins = this.db.prepare('INSERT INTO users (id, username, full_name, role, is_active, password_hash, created_at) VALUES (?, ?, ?, ?, 1, ?, ?)');
      ins.run(randomUUID(), 'admin', 'Administrator', 'admin', hashPassword('admin123'), nowIso());
      for (const a of DEFAULT_SHIFT_ACCOUNTS) ins.run(randomUUID(), a.username, a.full_name, 'employee', hashPassword(a.password), nowIso());
    }
    const devices = (this.db.prepare('SELECT COUNT(*) AS n FROM devices').get() as { n: number }).n;
    if (devices === 0) {
      const ins = this.db.prepare('INSERT INTO devices (id, device_name, device_type, restroom_type, channel, status) VALUES (?, ?, ?, ?, ?, ?)');
      ins.run('MEN-001', 'Erkaklar turniketi', 'tripod_turnstile', 'male', 1, 'active');
      ins.run('WOMEN-001', 'Ayollar turniketi', 'tripod_turnstile', 'female', 2, 'active');
    }
  }

  settings(): Settings {
    return { ...DEFAULT_SETTINGS, ...this.getKv<Partial<Settings>>('settings', {}) };
  }

  hardware(): HardwareConfig {
    return { ...DEFAULT_HARDWARE, ...this.getKv<Partial<HardwareConfig>>('hardware', {}) };
  }

  get tz() {
    return this.settings().timezone;
  }

  today() {
    return dayOf(new Date(), this.tz);
  }

  private live(topic: LiveTopic) {
    this.emit('live', topic);
  }

  log(userId: string | null, action: string, details: Record<string, unknown> = {}) {
    this.db.prepare('INSERT INTO activity (user_id, action, details, created_at) VALUES (?, ?, ?, ?)').run(userId, action, json(details), nowIso());
  }

  deviceLog(deviceId: string | null, eventId: string | null, eventType: string, result: string, source: string | null, detail: Record<string, unknown> = {}) {
    this.db.prepare('INSERT INTO device_logs (device_id, event_id, event_type, result, source, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(deviceId, eventId, eventType, result, source, json(detail), nowIso());
  }

  private toShift(r: ShiftRow): Shift {
    return {
      id: r.id,
      employee_id: r.employee_id,
      employee_name: r.employee_name ?? '—',
      start_time: r.start_time,
      end_time: r.end_time,
      male_count: r.male_count,
      female_count: r.female_count,
      total_count: r.male_count + r.female_count,
      late_male_count: 0,
      late_female_count: 0,
      status: r.status,
      duration_seconds: r.end_time ? Math.floor((Date.parse(r.end_time) - Date.parse(r.start_time)) / 1000) : null,
      end_reason: r.end_reason,
    };
  }

  private shiftQuery(where: string, ...params: (string | number)[]) {
    const rows = this.db.prepare(
      `SELECT s.*, u.full_name AS employee_name FROM shifts s JOIN users u ON u.id = s.employee_id ${where}`,
    ).all(...params) as unknown as ShiftRow[];
    return rows.map((r) => this.toShift(r));
  }

  shiftById(id: string) {
    return this.shiftQuery('WHERE s.id = ?', id)[0] ?? null;
  }

  // ------------------------------------------------------------------ auth
  userById(id: string) {
    return this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
  }

  signIn(username: string, password: string) {
    const u = this.db.prepare('SELECT * FROM users WHERE username = ?').get(String(username).trim().toLowerCase()) as UserRow | undefined;
    if (!u || !verifyPassword(String(password), u.password_hash)) throw new AppError('Login yoki parol noto‘g‘ri');
    if (!u.is_active) throw new AppError('Bu hisob o‘chirilgan');
    const token = randomBytes(32).toString('hex');
    this.db.prepare('INSERT INTO sessions (token, user_id, created_at, last_used) VALUES (?, ?, ?, ?)').run(token, u.id, nowIso(), nowIso());
    this.log(u.id, 'auth.login');
    return { token, profile: toProfile(u) };
  }

  /**
   * The PC opens straight on the dashboard (no shifts): a session for the shared `smena1`
   * account, or the first administrator when it is gone. Settings need the admin login.
   */
  openSession() {
    const u = (this.db.prepare("SELECT * FROM users WHERE username = 'smena1' AND is_active = 1").get()
      ?? this.db.prepare("SELECT * FROM users WHERE role = 'admin' AND is_active = 1 ORDER BY created_at LIMIT 1").get()) as UserRow | undefined;
    if (!u) throw new AppError('Hisob topilmadi');
    const token = randomBytes(32).toString('hex');
    this.db.prepare('INSERT INTO sessions (token, user_id, created_at, last_used) VALUES (?, ?, ?, ?)').run(token, u.id, nowIso(), nowIso());
    return { token, profile: toProfile(u) };
  }

  /** True while the first-start admin/admin123 account still has its default password. */
  defaultAdminPassword() {
    const u = this.db.prepare("SELECT * FROM users WHERE username = 'admin' AND role = 'admin'").get() as UserRow | undefined;
    return Boolean(u && verifyPassword('admin123', u.password_hash));
  }

  signOut(token: string | null) {
    if (token) this.db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  }

  /** Returns the active user behind a session token, or null. */
  session(token: string | null): Profile | null {
    if (!token) return null;
    const u = this.db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?').get(token) as UserRow | undefined;
    if (!u || !u.is_active) return null;
    this.db.prepare('UPDATE sessions SET last_used = ? WHERE token = ?').run(nowIso(), token);
    return toProfile(u);
  }

  // ------------------------------------------------------------------ shifts
  activeShifts(): ActiveShift[] {
    return this.shiftQuery("WHERE s.status = 'active' ORDER BY s.start_time DESC").map((s) => ({
      id: s.id, employee_id: s.employee_id, employee_name: s.employee_name, start_time: s.start_time,
      male_count: s.male_count, female_count: s.female_count, total_count: s.total_count,
    }));
  }

  startShift(me: Profile, employeeId?: string) {
    let ownerId = me.id;
    if (me.role === 'admin' && employeeId) {
      const u = this.userById(employeeId);
      if (!u || u.role !== 'employee' || !u.is_active) throw new AppError('Xodim topilmadi');
      ownerId = u.id;
    }
    const shift = tx(this.db, () => {
      const mine = this.db.prepare("SELECT 1 FROM shifts WHERE status = 'active' AND employee_id = ?").get(ownerId);
      if (mine) throw new AppError('Sizda ochiq smena bor');
      if (this.settings().single_shared_shift) {
        const other = this.shiftQuery("WHERE s.status = 'active' LIMIT 1")[0];
        if (other) throw new AppError(`Hozir ${other.employee_name} smenada. Avval u smenani yopishi kerak.`);
      }
      const id = randomUUID();
      const now = new Date();
      this.db.prepare("INSERT INTO shifts (id, employee_id, start_time, start_day, status) VALUES (?, ?, ?, ?, 'active')")
        .run(id, ownerId, now.toISOString(), dayOf(now, this.tz));
      this.log(me.id, 'shift.started', { shift_id: id });
      return this.shiftById(id)!;
    });
    this.live('shifts');
    this.emit('shift_started', shift);
    return shift;
  }

  endShift(me: Profile, shiftId: string) {
    const shift = tx(this.db, () => {
      const s = this.shiftById(shiftId);
      if (!s) throw new AppError('Smena topilmadi');
      if (s.employee_id !== me.id && me.role !== 'admin') throw new AppError('Faqat o‘z smenangizni yopa olasiz');
      if (s.status !== 'active') throw new AppError('Smena allaqachon yopilgan');
      const reason = s.employee_id === me.id ? 'employee' : 'admin_forced';
      this.db.prepare("UPDATE shifts SET status = 'completed', end_time = ?, end_reason = ? WHERE id = ?").run(nowIso(), reason, shiftId);
      this.log(me.id, 'shift.ended', { shift_id: shiftId, total: s.total_count, reason });
      return this.shiftById(shiftId)!;
    });
    this.live('shifts');
    this.emit('shift_ended', shift);
    return shift;
  }

  /** Admin closing a shift from the Telegram bot. */
  forceEndShift(shiftId: string, by: string) {
    const admin = this.db.prepare("SELECT * FROM users WHERE role = 'admin' AND is_active = 1 ORDER BY created_at LIMIT 1").get() as unknown as UserRow;
    const shift = this.endShift(toProfile(admin), shiftId);
    this.log(null, 'shift.ended_from_telegram', { shift_id: shiftId, by });
    return shift;
  }

  /** me = null: system access (Telegram bot) — sees every shift. */
  listShifts(me: Profile | null, f: ShiftFilter = {}) {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (me && me.role !== 'admin') {
      where.push('s.employee_id = ?');
      params.push(me.id);
    } else if (f.employeeId) {
      where.push('s.employee_id = ?');
      params.push(f.employeeId);
    }
    if (f.status) {
      where.push('s.status = ?');
      params.push(f.status);
    }
    if (f.from) {
      where.push('s.start_day >= ?');
      params.push(f.from);
    }
    if (f.to) {
      where.push('s.start_day <= ?');
      params.push(f.to);
    }
    params.push(Math.min(f.limit ?? 200, 2000));
    return this.shiftQuery(`${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY s.start_time DESC LIMIT ?`, ...params);
  }

  // ------------------------------------------------------------------ turnstile passages
  /**
   * The only way a visitor is counted: the turnstile reported a completed rotation.
   * Idempotent on eventId, so a re-sent message from the adapter is never counted twice.
   */
  ingestPassage(input: { channel: number; eventId: string; source: 'hardware' | 'simulated'; cardNo?: string; detail?: Record<string, unknown> }) {
    const device = this.db.prepare('SELECT * FROM devices WHERE channel = ?').get(input.channel) as Device | undefined;
    if (!device) {
      this.deviceLog(null, input.eventId, 'passage_confirmed', 'rejected_unknown_device', input.source, { channel: input.channel });
      return 'rejected' as const;
    }
    const holder: { event: EntryEvent | null } = { event: null };
    const result = tx(this.db, () => {
      if (this.db.prepare('SELECT 1 FROM events WHERE event_id = ?').get(input.eventId)) {
        this.deviceLog(device.id, input.eventId, 'passage_confirmed', 'duplicate', input.source);
        return 'duplicate' as const;
      }
      const now = new Date();
      this.db.prepare('UPDATE devices SET last_seen = ? WHERE id = ?').run(now.toISOString(), device.id);
      if (device.status !== 'active') {
        this.deviceLog(device.id, input.eventId, 'passage_confirmed', `rejected_${device.status}`, input.source);
        return 'rejected' as const;
      }
      const gender: Gender = device.restroom_type;
      const active = this.db.prepare("SELECT id FROM shifts WHERE status = 'active' ORDER BY start_time DESC LIMIT 1").get() as { id: string } | undefined;
      const { day, hour } = localParts(now, this.tz);
      const attribution = active ? 'live' : 'unassigned';
      const info = this.db.prepare(
        'INSERT INTO events (event_id, shift_id, device_id, gender, occurred_at, day, hour, source, attribution, card_no) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(input.eventId, active?.id ?? null, device.id, gender, now.toISOString(), day, hour, input.source, attribution, input.cardNo ?? null);
      if (active) {
        this.db.prepare(`UPDATE shifts SET ${gender === 'male' ? 'male_count = male_count + 1' : 'female_count = female_count + 1'} WHERE id = ?`).run(active.id);
      }
      this.db.prepare('UPDATE devices SET last_event_at = ? WHERE id = ?').run(now.toISOString(), device.id);
      this.deviceLog(device.id, input.eventId, 'passage_confirmed', active ? 'counted_live' : 'counted_unassigned', input.source, input.detail);
      holder.event = {
        id: Number(info.lastInsertRowid), event_id: input.eventId, shift_id: active?.id ?? null, device_id: device.id, gender,
        occurred_at: now.toISOString(), created_at: now.toISOString(), source: input.source, attribution,
      };
      return 'counted' as const;
    });
    this.live('events');
    if (holder.event?.attribution === 'unassigned') this.emit('unassigned_passage', holder.event);
    return result;
  }

  /** Release-button presses and other signals: logged for auditing, never counted. */
  logSignal(channel: number, eventType: string, detail: Record<string, unknown> = {}) {
    const device = this.db.prepare('SELECT id FROM devices WHERE channel = ?').get(channel) as { id: string } | undefined;
    this.deviceLog(device?.id ?? null, null, eventType, 'logged', 'hardware', detail);
    this.live('devices');
  }

  /** Adapter heartbeat: every device wired to it is reachable. */
  heartbeat(firmware: string | null) {
    this.db.prepare("UPDATE devices SET last_seen = ?, firmware_version = COALESCE(?, firmware_version) WHERE status != 'disabled'").run(nowIso(), firmware);
    this.live('devices');
  }

  // ------------------------------------------------------------------ cards
  /** Card owner names: entered on the turnstile controllers (their current lists), or edited in the app. */
  cardNames(): Record<string, string> {
    const lists = this.getKv<Record<string, Record<string, string>>>('card_names_by_controller', {});
    // card_names_device: names seen earlier, so past passages of a card taken off the controller keep a name
    return {
      ...this.getKv<Record<string, string>>('card_names_device', {}),
      ...Object.assign({}, ...Object.values(lists)),
      ...this.getKv<Record<string, string>>('card_names', {}),
    };
  }

  /** Replaces one controller's card list, so cards removed or renamed there change here too. */
  setControllerCardNames(serial: string, names: Record<string, string>) {
    const lists = this.getKv<Record<string, Record<string, string>>>('card_names_by_controller', {});
    if (JSON.stringify(lists[serial] ?? null) === JSON.stringify(names)) return;
    this.setKv('card_names_by_controller', { ...lists, [serial]: names });
    this.live('events');
  }

  setCardName(me: Profile, cardNo: string, name: string) {
    const card = cardNo.trim().toUpperCase();
    const clean = name.trim().slice(0, 60);
    if (!card) throw new AppError('Karta raqami yo‘q');
    if (!clean) throw new AppError('Ism kiriting');
    this.setKv('card_names', { ...this.getKv<Record<string, string>>('card_names', {}), [card]: clean });
    this.log(me.id, 'card.renamed', { card, name: clean });
    this.live('events');
  }

  /** Card-based alternating shift segmentation over all recorded events. */
  segmented() {
    const rows = this.db.prepare(
      'SELECT id, day, hour, gender, card_no, attribution, source FROM events ORDER BY occurred_at ASC, id ASC',
    ).all() as unknown as RawShiftEvent[];
    return segmentCardShifts(rows, this.cardNames());
  }

  /**
   * Visitors per person between two business days (inclusive): the cards with the same owner name
   * are added up (`card_no` lists them). On a single day, only that day's shift owner is listed
   * so two employees never mix on the same day.
   */
  cardStats(from: string, to: string): CardStat[] {
    const names = this.cardNames();
    const seg = this.segmented();
    const byName = new Map<string, CardStat & { cards: Set<string> }>();
    const addRow = (card: string, name: string, male: number, female: number) => {
      const x = byName.get(name) ?? { card_no: '', name, male: 0, female: 0, total: 0, cards: new Set<string>() };
      x.cards.add(card);
      x.male += male;
      x.female += female;
      x.total = x.male + x.female;
      byName.set(name, x);
    };
    const filtered = seg.cardDays.filter((r) => r.day >= from && r.day <= to);
    for (const r of filtered) addRow(r.card_no, r.name, r.male, r.female);

    const singleDayHasOwner = from === to && (seg.ownerByDay.has(from) || filtered.length > 0);
    if (!singleDayHasOwner) {
      for (const [card, name] of Object.entries(names)) addRow(card, name, 0, 0);
    }
    return [...byName.values()]
      .map(({ cards, ...r }) => ({ ...r, card_no: [...cards].sort().join(', ') }))
      .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  }

  /** Newest passages first, with the name of the card that let the visitor through. */
  recentPassages(limit = 30): RecentPassage[] {
    const names = this.cardNames();
    const rows = this.db.prepare('SELECT occurred_at, gender, card_no FROM events ORDER BY id DESC LIMIT ?').all(Math.min(limit, 200)) as unknown as { occurred_at: string; gender: Gender; card_no: string | null }[];
    return rows.map((r) => ({ at: r.occurred_at, gender: r.gender, card_no: r.card_no, name: r.card_no ? names[r.card_no] ?? r.card_no : null }));
  }

  /** Same as cardStats, one row per business day (only days with visitors) — for the bot and the website. */
  cardDays(from: string, to: string): (CardStat & { day: string })[] {
    return this.segmented().cardDays.filter((r) => r.day >= from && r.day <= to);
  }

  /** LAN controller answered: only the turnstile it counts for is reachable. */
  touchChannel(channel: number, firmware: string | null) {
    this.db.prepare("UPDATE devices SET last_seen = ?, firmware_version = COALESCE(?, firmware_version) WHERE channel = ? AND status != 'disabled'").run(nowIso(), firmware, channel);
    this.live('devices');
  }

  // ------------------------------------------------------------------ stats
  listEvents(me: Profile, { shiftId, limit = 30 }: { shiftId?: string; limit?: number } = {}): EntryEvent[] {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (me.role !== 'admin') {
      where.push('shift_id IN (SELECT id FROM shifts WHERE employee_id = ?)');
      params.push(me.id);
    }
    if (shiftId) {
      where.push('shift_id = ?');
      params.push(shiftId);
    }
    params.push(Math.min(limit, 500));
    const rows = this.db.prepare(
      `SELECT id, event_id, shift_id, device_id, gender, occurred_at, occurred_at AS created_at, source, attribution FROM events
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`,
    ).all(...params);
    return rows as unknown as EntryEvent[];
  }

  private counts(from: string, to: string) {
    return this.segmented().hourly.filter((h) => h.day >= from && h.day <= to);
  }

  todaySummary(): TodaySummary {
    const today = this.today();
    const rows = this.counts(today, today);
    const hourly: HourStat[] = Array.from({ length: 24 }, (_, hour) => ({ hour, male: 0, female: 0 }));
    let unassigned = 0;
    let simulated = 0;
    for (const r of rows) {
      hourly[r.hour].male += r.male;
      hourly[r.hour].female += r.female;
      unassigned += r.unassigned;
      simulated += r.simulated;
    }
    const male = hourly.reduce((n, h) => n + h.male, 0);
    const female = hourly.reduce((n, h) => n + h.female, 0);
    const completed = this.shiftQuery("WHERE s.status = 'completed' AND s.end_time >= ?", new Date(Date.now() - 86400_000 * 2).toISOString())
      .filter((s) => dayOf(new Date(s.end_time!), this.tz) === today).length;
    return {
      date: today, male, female, total: male + female, unassigned, simulated,
      completed_shifts: completed,
      active_shifts: this.activeShifts().length,
      hourly,
    };
  }

  dailyStats(from: string, to: string): DailyStat[] {
    const byDay = new Map<string, [number, number]>();
    for (const r of this.counts(from, to)) {
      const d = byDay.get(r.day) ?? [0, 0];
      byDay.set(r.day, [d[0] + r.male, d[1] + r.female]);
    }
    const out: DailyStat[] = [];
    for (let d = from; d <= to && out.length < 1000; d = addDays(d, 1)) {
      const [m, f] = byDay.get(d) ?? [0, 0];
      out.push({ day: d, male: m, female: f, total: m + f });
    }
    return out;
  }

  /** Visitors per day including passes outside any shift (bot reports). */
  dayTotals(from: string, to: string) {
    const byDay = new Map<string, { day: string; male: number; female: number; unassigned: number }>();
    for (const r of this.counts(from, to)) {
      const d = byDay.get(r.day) ?? { day: r.day, male: 0, female: 0, unassigned: 0 };
      d.male += r.male;
      d.female += r.female;
      d.unassigned += r.unassigned;
      byDay.set(r.day, d);
    }
    return [...byDay.values()];
  }

  hourlyDistribution(from: string, to: string): HourStat[] {
    const out: HourStat[] = Array.from({ length: 24 }, (_, hour) => ({ hour, male: 0, female: 0 }));
    for (const r of this.counts(from, to)) {
      out[r.hour].male += r.male;
      out[r.hour].female += r.female;
    }
    return out;
  }

  employeePerformance(from: string, to: string): EmployeePerformance[] {
    const users = this.db.prepare("SELECT * FROM users WHERE role = 'employee'").all() as unknown as UserRow[];
    const shifts = this.shiftQuery('WHERE s.start_day >= ? AND s.start_day <= ?', from, to);
    return users
      .map((u) => {
        const list = shifts.filter((s) => s.employee_id === u.id);
        const male = list.reduce((n, s) => n + s.male_count, 0);
        const female = list.reduce((n, s) => n + s.female_count, 0);
        const hours = list.reduce((n, s) => n + ((s.end_time ? Date.parse(s.end_time) : Date.now()) - Date.parse(s.start_time)) / 3600_000, 0);
        return {
          employee_id: u.id, full_name: u.full_name, username: u.username, is_active: Boolean(u.is_active),
          shifts: list.length, male, female, total: male + female,
          hours: Math.round(hours * 100) / 100,
          per_hour: hours > 0 ? Math.round(((male + female) / hours) * 10) / 10 : 0,
        };
      })
      .sort((a, b) => b.total - a.total);
  }

  dailyReport(day: string): DailyReport {
    const rows = this.counts(day, day);
    const male = rows.reduce((n, r) => n + r.male, 0);
    const female = rows.reduce((n, r) => n + r.female, 0);
    const unassigned = rows.reduce((n, r) => n + r.unassigned, 0);
    return {
      date: day, business: this.settings().business_name, male, female, total: male + female, unassigned,
      employees: this.employeePerformance(day, day).filter((p) => p.shifts > 0)
        .map((p) => ({ name: p.full_name, shifts: p.shifts, male: p.male, female: p.female, total: p.total })),
    };
  }

  // ------------------------------------------------------------------ employees
  listUsers(): Profile[] {
    return (this.db.prepare('SELECT * FROM users ORDER BY role, full_name').all() as unknown as UserRow[]).map(toProfile);
  }

  createEmployee(me: Profile, input: { username: string; full_name: string; password: string }) {
    const username = String(input.username ?? '').trim().toLowerCase();
    const fullName = String(input.full_name ?? '').trim();
    if (!/^[a-z0-9][a-z0-9_.]{2,31}$/.test(username)) throw new AppError('Login: 3–32 belgi, faqat a-z 0-9 _ .');
    if (fullName.length < 2 || fullName.length > 80) throw new AppError('Ism 2–80 belgi bo‘lishi kerak');
    if (String(input.password ?? '').length < 8) throw new AppError('Parol kamida 8 belgi bo‘lishi kerak');
    if (this.db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) throw new AppError('Bu login band');
    const id = randomUUID();
    this.db.prepare("INSERT INTO users (id, username, full_name, role, is_active, password_hash, created_at) VALUES (?, ?, ?, 'employee', 1, ?, ?)")
      .run(id, username, fullName, hashPassword(input.password), nowIso());
    this.log(me.id, 'employee.created', { user_id: id, username });
    this.live('settings');
  }

  updateEmployee(me: Profile, id: string, input: { full_name: string }) {
    const fullName = String(input.full_name ?? '').trim();
    if (fullName.length < 2 || fullName.length > 80) throw new AppError('Ism 2–80 belgi bo‘lishi kerak');
    if (!this.userById(id)) throw new AppError('Foydalanuvchi topilmadi');
    this.db.prepare('UPDATE users SET full_name = ? WHERE id = ?').run(fullName, id);
    this.log(me.id, 'employee.updated', { user_id: id });
    this.live('settings');
  }

  setEmployeeActive(me: Profile, id: string, active: boolean) {
    if (id === me.id) throw new AppError('O‘z hisobingizni o‘chira olmaysiz');
    if (!this.userById(id)) throw new AppError('Foydalanuvchi topilmadi');
    this.db.prepare('UPDATE users SET is_active = ? WHERE id = ?').run(active ? 1 : 0, id);
    if (!active) this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    this.log(me.id, active ? 'employee.activated' : 'employee.deactivated', { user_id: id });
    this.live('settings');
  }

  resetPassword(me: Profile, id: string, password: string) {
    if (String(password ?? '').length < 8) throw new AppError('Parol kamida 8 belgi bo‘lishi kerak');
    if (!this.userById(id)) throw new AppError('Foydalanuvchi topilmadi');
    this.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), id);
    this.log(me.id, 'employee.password_reset', { user_id: id });
  }

  // ------------------------------------------------------------------ devices
  listDevices(): Device[] {
    const rows = this.db.prepare('SELECT * FROM devices ORDER BY channel').all() as unknown as (Device & { channel: number })[];
    return rows.map((d) => ({ ...d, queue_depth: null, token_rotated_at: null }));
  }

  listDeviceLogs({ deviceId, limit = 50 }: { deviceId?: string; limit?: number } = {}): DeviceLog[] {
    const rows = this.db.prepare(
      `SELECT * FROM device_logs ${deviceId ? 'WHERE device_id = ?' : ''} ORDER BY id DESC LIMIT ?`,
    ).all(...(deviceId ? [deviceId, Math.min(limit, 500)] : [Math.min(limit, 500)])) as unknown as (Omit<DeviceLog, 'detail'> & { detail: string })[];
    return rows.map((r) => ({ ...r, detail: parse(r.detail, {}) }));
  }

  updateDevice(me: Profile, id: string, input: { device_name?: string; status?: Device['status']; restroom_type?: Gender }) {
    if (!this.db.prepare('SELECT 1 FROM devices WHERE id = ?').get(id)) throw new AppError(`Qurilma topilmadi: ${id}`);
    if (input.device_name?.trim()) this.db.prepare('UPDATE devices SET device_name = ? WHERE id = ?').run(input.device_name.trim(), id);
    if (input.status && ['active', 'maintenance', 'disabled'].includes(input.status)) {
      this.db.prepare('UPDATE devices SET status = ? WHERE id = ?').run(input.status, id);
    }
    this.log(me.id, 'device.updated', { device_id: id, ...input });
    this.live('devices');
  }

  /** Swap which adapter input (1/2) is the men's and which the women's turnstile. */
  swapChannels(me: Profile) {
    tx(this.db, () => {
      this.db.exec('UPDATE devices SET channel = -channel');
      this.db.exec('UPDATE devices SET channel = CASE WHEN channel = -1 THEN 2 WHEN channel = -2 THEN 1 ELSE -channel END');
    });
    this.log(me.id, 'device.channels_swapped');
    this.live('devices');
  }

  // ------------------------------------------------------------------ settings & audit
  updateSettings(me: Profile, patch: Partial<Settings>) {
    const next = { ...this.settings(), ...patch };
    next.telegram_admin_ids = [...new Set((next.telegram_admin_ids ?? []).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))];
    next.daily_report_hour = Math.min(23, Math.max(0, Math.floor(Number(next.daily_report_hour) || 0)));
    next.device_offline_after_seconds = Math.min(3600, Math.max(10, Math.floor(Number(next.device_offline_after_seconds) || 30)));
    try {
      new Intl.DateTimeFormat('en', { timeZone: next.timezone });
    } catch {
      throw new AppError('Vaqt mintaqasi noto‘g‘ri');
    }
    this.setKv('settings', next);
    this.log(me.id, 'settings.updated', { ...patch, telegram_admin_ids: undefined });
    this.live('settings');
    return next;
  }

  /** A bot admin added another admin with /admin <id> (polling here, or relayed by the cloud). */
  addTelegramAdmin(id: number, by: number) {
    const s = this.settings();
    if (!Number.isSafeInteger(id) || id <= 0 || s.telegram_admin_ids.includes(id)) return;
    this.setKv('settings', { ...s, telegram_admin_ids: [...s.telegram_admin_ids, id] });
    this.log(null, 'telegram.admin_added', { id, by: `telegram:${by}` });
    this.live('settings');
  }

  setHardware(me: Profile, patch: Partial<HardwareConfig>) {
    const next = { ...this.hardware(), ...patch };
    if (!['serial', 'lan', 'simulator', 'off'].includes(next.mode)) throw new AppError('Noto‘g‘ri rejim');
    next.baud = Number(next.baud) || 115200;
    next.port = String(next.port || 'auto');
    next.lan = (Array.isArray(next.lan) ? next.lan : [])
      .map((c) => ({ host: String(c?.host ?? '').trim(), channel: Number(c?.channel) }))
      .filter((c) => c.host && [1, 2].includes(c.channel));
    if (next.lan.some((c) => !/^[\w.-]+$/.test(c.host))) throw new AppError('IP manzil noto‘g‘ri');
    next.lanUser = String(next.lanUser ?? '').trim() || 'admin';
    next.lanPassword = String(next.lanPassword ?? '');
    if (next.mode === 'lan' && next.lan.length === 0) throw new AppError('Turniket IP manzilini kiriting');
    this.setKv('hardware', next);
    this.log(me.id, 'hardware.updated', { ...next, lanPassword: next.lanPassword ? '***' : '' });
    this.live('devices');
    return next;
  }

  listActivity(limit: number): ActivityLog[] {
    const rows = this.db.prepare(
      'SELECT a.*, u.full_name AS user_name FROM activity a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT ?',
    ).all(Math.min(limit, 500)) as unknown as (Omit<ActivityLog, 'details'> & { details: string })[];
    return rows.map((r) => ({ ...r, details: parse(r.details, {}) }));
  }

  resetData(me: Profile) {
    tx(this.db, () => {
      this.db.exec('DELETE FROM events; DELETE FROM shifts; DELETE FROM device_logs; DELETE FROM outbox; DELETE FROM activity;');
      this.db.exec('UPDATE devices SET last_seen = NULL, last_event_at = NULL');
      this.db.exec("DELETE FROM kv WHERE key LIKE 'dahua_cursor:%' OR key IN ('daily_report_sent_for', 'turnstile_offline_alerted')");
      this.log(me.id, 'data.reset');
    });
    this.live('events');
    this.live('shifts');
    this.live('devices');
    this.live('settings');
  }

  resetDayData(me: Profile, day: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new AppError('Noto‘g‘ri sana');
    tx(this.db, () => {
      const seg = this.segmented();
      const allRows = this.db.prepare('SELECT id, event_id, day FROM events').all() as { id: number; event_id: string; day: string }[];
      const toDelete = allRows.filter((row) => {
        const effDay = seg.eventDayById.get(row.id);
        return effDay ? effDay === day : row.day === day;
      });
      if (toDelete.length) {
        const delEvent = this.db.prepare('DELETE FROM events WHERE id = ?');
        const delLog = this.db.prepare('DELETE FROM device_logs WHERE event_id = ?');
        for (const row of toDelete) {
          delEvent.run(row.id);
          delLog.run(row.event_id);
        }
      }
      this.db.prepare('DELETE FROM shifts WHERE start_day = ?').run(day);
      this.db.prepare("DELETE FROM kv WHERE key = 'daily_report_sent_for'");
      this.db.prepare("INSERT INTO activity (user_id, action, details, created_at) VALUES (?, 'data.day_reset', ?, ?)")
        .run(me.id, json({ day, deleted_events: toDelete.length }), nowIso());
    });
    this.live('events');
    this.live('shifts');
    this.live('devices');
  }
}
