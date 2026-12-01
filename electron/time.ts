/** Time-zone aware helpers. "Day" always means the business day in Settings → Time zone. */

const partsCache = new Map<string, Intl.DateTimeFormat>();

function fmt(tz: string) {
  let f = partsCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    partsCache.set(tz, f);
  }
  return f;
}

export function localParts(date: Date, tz: string) {
  const p = Object.fromEntries(fmt(tz).formatToParts(date).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute) };
}

export const dayOf = (date: Date, tz: string) => localParts(date, tz).day;

export function addDays(day: string, n: number) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Monday of the week containing `day`. */
export function weekStart(day: string) {
  const wd = new Date(`${day}T12:00:00Z`).getUTCDay();
  return addDays(day, -((wd + 6) % 7));
}

export const monthStart = (day: string) => `${day.slice(0, 8)}01`;

const MONTHS = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];
const WEEKDAYS = ['yakshanba', 'dushanba', 'seshanba', 'chorshanba', 'payshanba', 'juma', 'shanba'];

/** "29-noyabr, shanba" */
export function uzDay(day: string, withWeekday = true) {
  const d = new Date(`${day}T12:00:00Z`);
  const s = `${d.getUTCDate()}-${MONTHS[d.getUTCMonth()]}`;
  return withWeekday ? `${s}, ${WEEKDAYS[d.getUTCDay()]}` : s;
}

/** "07:05" in the business time zone. */
export function hhmm(iso: string, tz: string) {
  const p = localParts(new Date(iso), tz);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

/** "29-noyabr 07:05" */
export function dayTime(iso: string, tz: string) {
  return `${uzDay(dayOf(new Date(iso), tz), false)} ${hhmm(iso, tz)}`;
}

/** "7 soat 05 daqiqa" */
export function uzDuration(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h === 0) return `${m} daqiqa`;
  return `${h} soat ${String(m).padStart(2, '0')} daqiqa`;
}
