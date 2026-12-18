/**
 * Telegram admin bot — message routing shared by both places the bot can run:
 *   • electron/telegram.ts  — inside the desktop app (long polling, when the cloud is unreachable)
 *   • api/telegram-bot.ts   — Vercel webhook (24/7), answering from the snapshot the
 *                             cash-desk PC uploads every 10 s (electron/cloud.ts → api/sync.ts)
 * Pure TypeScript, no Node/Electron APIs.
 */
import type { ReportData } from './reports.js';

export interface TgUser { id: number; first_name?: string; username?: string }
export interface TgMessage { message_id: number; chat: { id: number }; from?: TgUser; text?: string }
export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  callback_query?: { id: string; from: TgUser; message?: TgMessage; data?: string };
}

export const VIEW_KEYS = ['today', 'yesterday', 'week', 'month', 'lastmonth', 'active', 'employees', 'recent', 'device'] as const;
export type ViewKey = (typeof VIEW_KEYS)[number];

/** Everything the bot can show, already rendered by the desktop app. */
export interface BotSnapshot {
  v: 1;
  /** ISO time the snapshot was made on the cash-desk PC */
  at: string;
  admins: number[];
  header: string;
  timezone: string;
  texts: Record<ViewKey, string>;
  employeeTexts: Record<string, string>;
  employees: { id: string; name: string }[];
  activeShift: { id: string; name: string; total: number } | null;
  /** Raw data behind the texts, so the cloud bot can add the website's shifts (shared/reports.ts). */
  data?: ReportData;
  /** Last passages with the card owner's name, newest first (website mirror) */
  recent?: { at: string; gender: 'male' | 'female'; card_no: string | null; name: string | null }[];
}

export type BotAction =
  | { type: 'send'; chatId: number; text: string; markup?: unknown }
  | { type: 'answer'; callbackId: string; text?: string; alert?: boolean }
  | { type: 'close_shift'; shiftId: string; by: number; callbackId: string }
  | { type: 'add_admin'; userId: number; by: number }
  | { type: 'contact'; user: TgUser };

export const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
export const num = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

export const BTN = {
  today: '📊 Bugun',
  active: '🟢 Smena',
  report: '📅 Hisobot',
  employees: '👥 Xodimlar',
  shifts: '🗂 Smenalar',
  device: '⚙️ Turniket',
} as const;

/** Labels of the first bot version — still understood if an old keyboard is on screen. */
const OLD_BTN = { active: '🟢 Hozirgi smena', shifts: '🗂 Oxirgi smenalar' } as const;

/**
 * The button bar under the input field: 2 compact rows, nothing to scroll.
 * Not persistent: the ⌨️ icon next to the input field opens and closes it.
 */
export const BAR = {
  keyboard: [
    // No shifts any more: daily totals and visitors per card only (the old buttons are still understood).
    [{ text: BTN.today }, { text: BTN.report }, { text: BTN.device }],
  ],
  resize_keyboard: true,
  is_persistent: false,
  input_field_placeholder: 'Bo‘limni tanlang 👇',
};

const REPORT_BUTTONS = {
  inline_keyboard: [
    [{ text: 'Bugun', callback_data: 'rep:today' }, { text: 'Kecha', callback_data: 'rep:yesterday' }],
    [{ text: 'Shu hafta', callback_data: 'rep:week' }, { text: 'Shu oy', callback_data: 'rep:month' }],
    [{ text: 'O‘tgan oy', callback_data: 'rep:lastmonth' }],
  ],
};

const REPORT_KEYS: Record<string, ViewKey> = { today: 'today', yesterday: 'yesterday', week: 'week', month: 'month', lastmonth: 'lastmonth' };

/** Snapshots older than this are shown with an "offline" warning. */
export const STALE_MS = 3 * 60_000;

export function hhmmIn(iso: string, timeZone: string) {
  return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
}

/** Footer added to every answer when the cash-desk PC has not reported recently. */
export function staleNote(snap: BotSnapshot, now = Date.now()) {
  if (now - Date.parse(snap.at) < STALE_MS) return '';
  return `\n\n⚠️ <i>Kassa kompyuteri oflayn — ma’lumot ${hhmmIn(snap.at, snap.timezone)} holatida.</i>`;
}

export function noAccessText(id: number) {
  return [
    '⛔️ <b>Sizda ruxsat yo‘q</b>',
    '',
    `Sizning Telegram ID: <code>${id}</code>`,
    'Shu ID ni adminga yuboring — u botga <code>/admin ID</code> yozib sizni qo‘shadi',
    '(yoki dasturda <b>Sozlamalar → Telegram</b> → “Admin qilish”).',
  ].join('\n');
}

const clip = (s: string) => (s.length > 4000 ? `${s.slice(0, 3990)}\n…` : s);

/** Decides what to answer. Executing the actions is up to the caller. */
export function route(u: TgUpdate, snap: BotSnapshot, now = Date.now()): BotAction[] {
  const note = staleNote(snap, now);
  const isAdmin = (id: number) => snap.admins.includes(id);
  const send = (chatId: number, text: string, markup?: unknown): BotAction => ({ type: 'send', chatId, text: clip(text + note), markup });

  const q = u.callback_query;
  if (q) {
    const out: BotAction[] = [{ type: 'contact', user: q.from }];
    const chatId = q.message?.chat.id;
    if (!isAdmin(q.from.id) || !chatId) return [...out, { type: 'answer', callbackId: q.id, text: 'Ruxsat yo‘q', alert: true }];
    const [kind, arg = ''] = (q.data ?? '').split(':');
    if (kind === 'rep' && REPORT_KEYS[arg]) return [...out, send(chatId, snap.texts[REPORT_KEYS[arg]]), { type: 'answer', callbackId: q.id }];
    if (kind === 'emp') {
      const text = snap.employeeTexts[arg];
      return [...out, text ? send(chatId, text) : send(chatId, 'Xodim topilmadi.'), { type: 'answer', callbackId: q.id }];
    }
    if (kind === 'active') return [...out, send(chatId, snap.texts.active, activeButtons(snap)), { type: 'answer', callbackId: q.id }];
    if (kind === 'close') {
      const s = snap.activeShift;
      if (!s || s.id !== arg) return [...out, { type: 'answer', callbackId: q.id, text: 'Bu smena allaqachon yopilgan' }];
      return [...out, send(chatId, `❓ <b>${esc(s.name)}</b> smenasini yopaymi?\nHozircha ${num(s.total)} kishi kirgan.`, {
        inline_keyboard: [[{ text: '✅ Ha, yopish', callback_data: `closeyes:${s.id}` }, { text: 'Bekor qilish', callback_data: 'cancel' }]],
      }), { type: 'answer', callbackId: q.id }];
    }
    if (kind === 'closeyes') {
      if (snap.activeShift?.id !== arg) return [...out, { type: 'answer', callbackId: q.id, text: 'Bu smena allaqachon yopilgan' }];
      return [...out, { type: 'close_shift', shiftId: arg, by: q.from.id, callbackId: q.id }];
    }
    return [...out, { type: 'answer', callbackId: q.id, text: kind === 'cancel' ? 'Bekor qilindi' : undefined }];
  }

  const m = u.message;
  if (!m?.from || !m.text) return [];
  const out: BotAction[] = [{ type: 'contact', user: m.from }];
  if (!isAdmin(m.from.id)) return [...out, { type: 'send', chatId: m.chat.id, text: noAccessText(m.from.id) }];

  const text = m.text.trim();
  const cmd = text.startsWith('/') ? text.split(/\s+/)[0].split('@')[0].toLowerCase() : text;
  const chat = m.chat.id;
  switch (cmd) {
    case '/start':
    case '/help':
      return [...out, send(chat, [
        `👋 Salom, ${esc(m.from.first_name ?? 'admin')}!`,
        snap.header,
        'Pastdagi tugmalar orqali istalgan payt ko‘rasiz:',
        '• kim smenada va nechta odam kirdi',
        '• bugungi hamma smenalar',
        '• kun / hafta / oy hisoboti',
        '• har bir xodimning natijasi',
        '',
        'Smena ochilganda va yopilganda xabar o‘zi keladi.',
        '⌨️ belgisi bilan tugmalarni ochib-yopasiz.',
        '👤 Yangi admin qo‘shish: <code>/admin ID</code>',
      ].join('\n'), BAR)];
    case '/admin':
    case '/admins': {
      const arg = text.split(/\s+/)[1] ?? '';
      if (!arg) {
        return [...out, send(chat, [
          '👤 <b>Bot adminlari</b>',
          ...snap.admins.map((id) => `• <code>${id}</code>${id === m.from!.id ? ' (siz)' : ''}`),
          '',
          'Yangi admin qo‘shish:',
          '1. U odam botga /start yozsin — bot unga Telegram ID sini ko‘rsatadi.',
          '2. Shu ID ni bu yerga yozing: <code>/admin 123456789</code>',
        ].join('\n'), BAR)];
      }
      const id = Number(arg);
      if (!/^\d{5,15}$/.test(arg) || !Number.isSafeInteger(id)) {
        return [...out, send(chat, 'ID faqat raqamlardan iborat bo‘ladi. Masalan: <code>/admin 123456789</code>', BAR)];
      }
      if (snap.admins.includes(id)) return [...out, send(chat, `<code>${id}</code> allaqachon admin.`, BAR)];
      return [...out, { type: 'add_admin', userId: id, by: m.from.id }, send(chat, [
        `✅ <code>${id}</code> admin qilindi.`,
        'Endi u botga /start yozsin — hisobotlar va smena xabarlari unga ham keladi.',
      ].join('\n'), BAR)];
    }
    case BTN.today:
    case '/bugun':
    case '/today':
      return [...out, send(chat, snap.texts.today, BAR)];
    case BTN.active:
    case OLD_BTN.active:
    case '/smena':
    case '/active':
      return [...out, send(chat, snap.texts.active, activeButtons(snap) ?? BAR)];
    case BTN.report:
    case '/hisobot':
    case '/report':
      return [...out, send(chat, '📅 Qaysi davr uchun hisobot kerak?', REPORT_BUTTONS)];
    case BTN.employees:
    case '/xodimlar':
    case '/employees':
      return [...out, send(chat, snap.texts.employees, snap.employees.length
        ? { inline_keyboard: snap.employees.map((e) => [{ text: `👤 ${e.name}`, callback_data: `emp:${e.id}` }]) }
        : BAR)];
    case BTN.shifts:
    case OLD_BTN.shifts:
    case '/smenalar':
    case '/shifts':
      return [...out, send(chat, snap.texts.recent, BAR)];
    case BTN.device:
    case '/turniket':
      return [...out, send(chat, snap.texts.device, BAR)];
    default:
      return [...out, send(chat, 'Pastdagi tugmalardan birini tanlang 👇', BAR)];
  }
}

function activeButtons(snap: BotSnapshot) {
  const s = snap.activeShift;
  if (!s) return undefined;
  return { inline_keyboard: [[{ text: '🔄 Yangilash', callback_data: 'active' }, { text: '🔴 Smenani yopish', callback_data: `close:${s.id}` }]] };
}
