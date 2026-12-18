/**
 * Bot report texts (📊 Bugun, 📅 Hisobot, 👥 Xodimlar, 🗂 Smenalar …) rendered from plain data.
 * Shared by the desktop app (its own SQLite) and the Vercel webhook, which merges the
 * cash-desk PC's data with the shifts opened on the website (Supabase).
 * Pure TypeScript, no Node/Electron APIs.
 */
import { addDays, dayOf, dayTime, hhmm, monthStart, uzDay, uzDuration, weekStart } from '../electron/time.js';
import { esc, num, type ViewKey } from './bot.js';

export interface ReportShift {
  id: string;
  employee_id: string;
  employee_name: string;
  start_time: string;
  end_time: string | null;
  status: string;
  male: number;
  female: number;
}

/** Visitors per business day (from turnstile events, so it includes passes outside any shift). */
export interface ReportDay { day: string; male: number; female: number; unassigned: number }

export interface ReportEmployee { id: string; name: string; is_active: boolean }

/** Visitors let through with one card on one day (each shift employee has a card). */
export interface ReportCardDay { day: string; card_no: string; name: string; male: number; female: number }

export interface ReportData {
  timezone: string;
  business: string;
  /** Every shift that started from the first day of last month on, plus at least the last 10. */
  shifts: ReportShift[];
  days: ReportDay[];
  employees: ReportEmployee[];
  /** cash-desk PC only (LAN card readers) */
  cards?: ReportCardDay[];
}

export type ReportViews = Record<Exclude<ViewKey, 'device'>, string>;

/** First day the reports look at: the 1st of last month. */
export const reportFrom = (today: string) => monthStart(addDays(monthStart(today), -1));

/**
 * Combines two sources (cash-desk PC + website). Employees with the same name are one person;
 * day totals are added up.
 */
export function mergeReportData(a: ReportData, b: ReportData): ReportData {
  const byName = new Map(a.employees.map((e) => [e.name.trim().toLowerCase(), e]));
  const alias = new Map<string, string>();
  const employees = [...a.employees];
  for (const e of b.employees) {
    const same = byName.get(e.name.trim().toLowerCase());
    if (same) alias.set(e.id, same.id);
    else employees.push(e);
  }
  const days = new Map(a.days.map((d) => [d.day, { ...d }]));
  for (const d of b.days) {
    const x = days.get(d.day) ?? { day: d.day, male: 0, female: 0, unassigned: 0 };
    days.set(d.day, { day: d.day, male: x.male + d.male, female: x.female + d.female, unassigned: x.unassigned + d.unassigned });
  }
  return {
    timezone: a.timezone,
    business: a.business || b.business,
    shifts: [...a.shifts, ...b.shifts.map((s) => ({ ...s, employee_id: alias.get(s.employee_id) ?? s.employee_id }))],
    days: [...days.values()],
    employees,
    cards: a.cards ?? b.cards,
  };
}

/** Day totals of a source without turnstile events (the website): counted from its shifts. */
export function daysFromShifts(shifts: ReportShift[], timezone: string): ReportDay[] {
  const days = new Map<string, ReportDay>();
  for (const s of shifts) {
    const day = dayOf(new Date(s.start_time), timezone);
    const d = days.get(day) ?? { day, male: 0, female: 0, unassigned: 0 };
    d.male += s.male;
    d.female += s.female;
    days.set(day, d);
  }
  return [...days.values()];
}

export function createReports(data: ReportData, now = Date.now()) {
  const tz = data.timezone;
  const today = dayOf(new Date(now), tz);
  const header = data.business ? `🏢 ${esc(data.business)}\n` : '';
  const newestFirst = [...data.shifts].sort((x, y) => Date.parse(y.start_time) - Date.parse(x.start_time));
  const startDay = (s: ReportShift) => dayOf(new Date(s.start_time), tz);
  const seconds = (s: ReportShift) => ((s.end_time ? Date.parse(s.end_time) : now) - Date.parse(s.start_time)) / 1000;
  const counts = (male: number, female: number) => `👥 Jami: <b>${num(male + female)}</b>   🚹 ${num(male)}   🚺 ${num(female)}`;
  const dayRow = (day: string) => data.days.filter((d) => d.day === day).reduce(
    (t, d) => ({ male: t.male + d.male, female: t.female + d.female, unassigned: t.unassigned + d.unassigned }),
    { male: 0, female: 0, unassigned: 0 },
  );

  /** «Kartalar bo‘yicha» lines for a day range; empty when the PC has no card readers. */
  function cardLines(from: string, to: string) {
    const by = new Map<string, { name: string; male: number; female: number }>();
    for (const c of data.cards ?? []) {
      if (c.day < from || c.day > to) continue;
      const x = by.get(c.card_no) ?? { name: c.name, male: 0, female: 0 };
      x.male += c.male;
      x.female += c.female;
      by.set(c.card_no, x);
    }
    if (by.size === 0) return [];
    const rows = [...by.values()].sort((x, y) => y.male + y.female - (x.male + x.female));
    return ['', '<b>Kartalar bo‘yicha</b>', ...rows.map((r) => `💳 <b>${esc(r.name)}</b> — ${num(r.male + r.female)} kishi (🚹 ${num(r.male)} · 🚺 ${num(r.female)})`)];
  }

  function shiftBlock(s: ReportShift, i?: number) {
    const live = s.status === 'active';
    const when = live ? `${hhmm(s.start_time, tz)} dan · hozir ishlayapti` : `${hhmm(s.start_time, tz)} → ${hhmm(s.end_time!, tz)}`;
    return [
      `${live ? '🟢' : '✅'} ${i != null ? `${i}) ` : ''}<b>${esc(s.employee_name)}</b>`,
      `     🕒 ${when} · ⏱ ${uzDuration(seconds(s))}`,
      `     👥 <b>${num(s.male + s.female)}</b>  (🚹 ${num(s.male)} · 🚺 ${num(s.female)})`,
    ].join('\n');
  }

  function performance(from: string, to: string) {
    return data.employees
      .map((e) => {
        const list = data.shifts.filter((s) => s.employee_id === e.id && startDay(s) >= from && startDay(s) <= to);
        const male = list.reduce((n, s) => n + s.male, 0);
        const female = list.reduce((n, s) => n + s.female, 0);
        return { ...e, shifts: list.length, male, female, total: male + female, seconds: list.reduce((n, s) => n + seconds(s), 0) };
      })
      .sort((x, y) => y.total - x.total);
  }

  /** One day: totals plus every shift of that day (e.g. all 3 shifts). */
  function dayText(day: string, title?: string) {
    const r = dayRow(day);
    const shifts = newestFirst.filter((s) => startDay(s) === day).reverse();
    const lines = [title ?? `📊 <b>${day === today ? 'Bugun' : 'Kun'} · ${uzDay(day)}</b>`, header, counts(r.male, r.female)];
    if (r.unassigned) lines.push(`⚠️ Smenasiz o‘tganlar: <b>${num(r.unassigned)}</b>`);
    lines.push(...cardLines(day, day));
    lines.push('', `<b>Smenalar (${shifts.length} ta)</b>`);
    if (shifts.length === 0) lines.push('Bu kunda smena bo‘lmagan.');
    shifts.forEach((s, i) => lines.push(shiftBlock(s, i + 1)));
    return lines.join('\n');
  }

  function periodText(from: string, to: string, title: string) {
    const days: { day: string; male: number; female: number; total: number }[] = [];
    for (let d = from; d <= to && days.length < 1000; d = addDays(d, 1)) {
      const r = dayRow(d);
      days.push({ day: d, male: r.male, female: r.female, total: r.male + r.female });
    }
    const male = days.reduce((n, d) => n + d.male, 0);
    const female = days.reduce((n, d) => n + d.female, 0);
    const perf = performance(from, to).filter((p) => p.shifts > 0);
    const lines = [`📅 <b>${title}</b>`, `${uzDay(from, false)} — ${uzDay(to, false)}`, header, counts(male, female)];
    const active = days.filter((d) => d.total > 0);
    if (active.length) lines.push(`📈 Kunlik o‘rtacha: ${num((male + female) / Math.max(1, active.length))}`);
    lines.push(...cardLines(from, to));
    lines.push('', '<b>Xodimlar</b>');
    if (perf.length === 0) lines.push('Smenalar bo‘lmagan.');
    for (const p of perf) {
      lines.push(`👤 <b>${esc(p.name)}</b> — ${num(p.total)} kishi\n     ${p.shifts} smena · ${uzDuration(p.seconds)} · 🚹 ${num(p.male)} · 🚺 ${num(p.female)}`);
    }
    if (days.length > 1) {
      lines.push('', '<b>Kunlar bo‘yicha</b>');
      for (const d of days) if (d.day <= today) lines.push(`${uzDay(d.day, false)}: <b>${num(d.total)}</b> (🚹 ${num(d.male)} · 🚺 ${num(d.female)})`);
    }
    return lines.join('\n');
  }

  function activeText() {
    const list = newestFirst.filter((s) => s.status === 'active').slice(0, 5);
    if (list.length === 0) {
      const last = newestFirst.find((s) => s.end_time);
      return `⚪️ <b>Hozir hech kim smenada emas</b>${last?.end_time ? `\n\nOxirgi smena: ${esc(last.employee_name)}, ${dayTime(last.end_time, tz)} da yopilgan.` : ''}`;
    }
    return ['🟢 <b>Hozirgi smena</b>', '', ...list.map((s) => shiftBlock(s))].join('\n');
  }

  function employeesText() {
    const perf = new Map(performance(today, today).map((p) => [p.id, p]));
    const onShift = new Set(data.shifts.filter((s) => s.status === 'active').map((s) => s.employee_id));
    if (data.employees.length === 0) return 'Hali xodim qo‘shilmagan. Dasturda Xodimlar bo‘limidan qo‘shing.';
    const lines = ['👥 <b>Xodimlar</b>', 'Batafsil ko‘rish uchun ismni bosing.', ''];
    for (const e of data.employees) {
      const p = perf.get(e.id);
      const icon = onShift.has(e.id) ? '🟢' : e.is_active ? '⚪️' : '⛔️';
      lines.push(`${icon} <b>${esc(e.name)}</b>${onShift.has(e.id) ? ' — smenada' : e.is_active ? '' : ' — o‘chirilgan'}${p?.shifts ? `\n     bugun: ${num(p.total)} kishi` : ''}`);
    }
    return lines.join('\n');
  }

  function employeeText(id: string) {
    const e = data.employees.find((x) => x.id === id);
    if (!e) return 'Xodim topilmadi.';
    const row = (from: string, label: string) => {
      const p = performance(from, today).find((x) => x.id === id);
      return `${label}: <b>${num(p?.total ?? 0)}</b> kishi · ${p?.shifts ?? 0} smena · ${uzDuration(p?.seconds ?? 0)}`;
    };
    const shifts = newestFirst.filter((s) => s.employee_id === id).slice(0, 7);
    const lines = [`👤 <b>${esc(e.name)}</b>`, '', row(today, '📊 Bugun'), row(weekStart(today), '📅 Shu hafta'), row(monthStart(today), '🗓 Shu oy'), '', '<b>Oxirgi smenalari</b>'];
    if (shifts.length === 0) lines.push('Hali smena yo‘q.');
    for (const s of shifts) lines.push(`${uzDay(startDay(s), false)}\n${shiftBlock(s)}`);
    return lines.join('\n');
  }

  function recentText() {
    const list = newestFirst.slice(0, 10);
    if (list.length === 0) return 'Hali smenalar yo‘q.';
    const lines = ['🗂 <b>Oxirgi 10 ta smena</b>', ''];
    for (const s of list) lines.push(`${uzDay(startDay(s), false)}\n${shiftBlock(s)}`);
    return lines.join('\n');
  }

  function views(): ReportViews {
    const lastMonthEnd = addDays(monthStart(today), -1);
    return {
      today: dayText(today),
      yesterday: dayText(addDays(today, -1)),
      week: periodText(weekStart(today), today, 'Shu hafta'),
      month: periodText(monthStart(today), today, 'Shu oy'),
      lastmonth: periodText(monthStart(lastMonthEnd), lastMonthEnd, 'O‘tgan oy'),
      active: activeText(),
      employees: employeesText(),
      recent: recentText(),
    };
  }

  return {
    dayText,
    views,
    employeeTexts: () => Object.fromEntries(data.employees.filter((e) => e.is_active).map((e) => [e.id, employeeText(e.id)])),
  };
}
