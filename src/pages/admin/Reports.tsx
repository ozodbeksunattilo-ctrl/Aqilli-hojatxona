import { CalendarDays, CreditCard, FileText, Mars, Users, Venus } from '@/components/ui/icons';
import { useState } from 'react';
import { desktop, web } from '@/services';
import { useAsync } from '@/hooks/useAsync';
import { addDays, formatDateParts, formatNumber, todayStr } from '@/lib/format';
import { cn } from '@/lib/cn';
import { useT } from '@/i18n/I18nProvider';
import { Card, CardHeader } from '@/components/ui/Card';
import { Skeleton } from '@/components/ui/Spinner';
import { ErrorNote, PageHeader, StatCard } from '@/components/ui/misc';
import { CardsTable, type CardRow } from '@/components/dashboard/CardsTable';

type DayRow = { day: string; male: number; female: number };
type CardDay = { day: string; card_no: string; name: string; male: number; female: number };

/** today | yesterday | week | month | lastmonth | d:yyyy-mm-dd (one day) | m:yyyy-mm (one month) */
type Period = string;

const monthStart = (day: string) => `${day.slice(0, 8)}01`;
const monthEnd = (month: string) => addDays(monthStart(addDays(`${month}-01`, 32)), -1);
const weekStart = (day: string) => addDays(day, -((new Date(`${day}T00:00:00`).getDay() + 6) % 7));
const asDate = (day: string) => new Date(`${day}T00:00:00`);

function range(p: Period, today: string): [string, string] {
  if (p === 'today') return [today, today];
  if (p === 'yesterday') return [addDays(today, -1), addDays(today, -1)];
  if (p === 'week') return [weekStart(today), today];
  if (p === 'month') return [monthStart(today), today];
  if (p === 'lastmonth') { const end = addDays(monthStart(today), -1); return [monthStart(end), end]; }
  if (p.startsWith('d:')) return [p.slice(2), p.slice(2)];
  const m = p.slice(2);
  return [`${m}-01`, monthEnd(m) > today ? today : monthEnd(m)];
}

/** Several cards of one person are added up, like on the dashboard. */
function byPerson(cards: CardDay[], from: string, to: string): CardRow[] {
  const by = new Map<string, CardRow>();
  for (const c of cards) {
    if (c.day < from || c.day > to) continue;
    const r = by.get(c.name) ?? { card_no: '', name: c.name, male: 0, female: 0, total: 0 };
    if (!r.card_no.split(', ').includes(c.card_no)) r.card_no = r.card_no ? `${r.card_no}, ${c.card_no}` : c.card_no;
    r.male += c.male;
    r.female += c.female;
    r.total += c.male + c.female;
    by.set(c.name, r);
  }
  return [...by.values()].sort((a, b) => b.total - a.total);
}

/**
 * Hisobotlar: visitors per person (card owner) for today, yesterday, this week, this month, last month,
 * any day or any month. Kept apart from the live dashboard. Desktop reads its own database,
 * the website the cash-desk PC's upload (a year of day and card totals).
 */
export default function Reports() {
  const t = useT();
  const today = todayStr();
  const historyFrom = monthStart(addDays(today, -365));
  const [period, setPeriod] = useState<Period>('today');

  const pc = useAsync(() => (desktop ? desktop.getReportData(historyFrom, today) : Promise.resolve(null)), [historyFrom, today], { live: ['events'], pollMs: 30_000 });
  const kassa = useAsync(() => (web ? web.getKassa() : Promise.resolve(null)), [], { pollMs: 15_000 });
  const src = desktop ? pc : kassa;
  const days: DayRow[] | undefined = src.data ? src.data.days ?? [] : undefined;
  const cards: CardDay[] = src.data?.cards ?? [];

  const [from, to] = range(period, today);
  const sum = (a: string, b: string) => (days ?? []).filter((d) => d.day >= a && d.day <= b)
    .reduce((s, d) => ({ male: s.male + d.male, female: s.female + d.female }), { male: 0, female: 0 });
  const total = sum(from, to);
  const people = byPerson(cards, from, to);
  // Columns of the day and month tables: everyone who swiped a card in the last year.
  const names = byPerson(cards, historyFrom, today).map((r) => r.name);

  const dayLabel = (day: string) => {
    const date = formatDateParts(asDate(day), { weekday: true, day: 'numeric', month: 'long' });
    return day === today ? `${t('Today')} · ${date}` : day === addDays(today, -1) ? `${t('Yesterday')} · ${date}` : date;
  };
  const periodLabel = from === to
    ? dayLabel(from)
    : `${formatDateParts(asDate(from), { day: 'numeric', month: 'long' })} — ${formatDateParts(asDate(to), { day: 'numeric', month: 'long', year: 'numeric' })}`;

  // Days of the chosen period, newest first (only days with visitors; selected/today always shown).
  const listTo = to;
  const listFrom = from === to ? addDays(to, -6) : from;
  const dayList: string[] = [];
  for (let d = listTo; d >= listFrom && dayList.length < 62; d = addDays(d, -1)) {
    const s = sum(d, d);
    if (s.male + s.female > 0 || d === today || (from === to && d === from)) dayList.push(d);
  }

  const firstDay = [...(days ?? []).map((d) => d.day), ...cards.map((c) => c.day)].sort()[0] ?? today;
  const months: string[] = [];
  for (let m = today.slice(0, 7); m >= firstDay.slice(0, 7) && months.length < 13; m = addDays(`${m}-01`, -1).slice(0, 7)) months.push(m);

  const presets: [Period, string][] = [['today', 'Today'], ['yesterday', 'Yesterday'], ['week', 'This week'], ['month', 'This month'], ['lastmonth', 'Last month']];

  return (
    <div className="space-y-6">
      <PageHeader icon={<FileText />} accent="sky" title={t('Reports')} description={t('Visitors per person: today, yesterday, by week and by month.')} />
      {src.error && <ErrorNote message={src.error} />}

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap rounded-xl border bg-elevated/50 p-1">
          {presets.map(([p, label]) => (
            <button key={p} type="button" onClick={() => setPeriod(p)}
              className={cn('rounded-lg px-3 py-1.5 text-[13px] font-medium transition-colors',
                period === p ? 'bg-surface text-fg shadow-sm ring-1 ring-line' : 'text-muted hover:text-fg')}>
              {t(label)}
            </button>
          ))}
        </div>
        <input type="date" value={from === to ? from : ''} max={today} aria-label={t('Pick a day')}
          onChange={(e) => e.target.value && setPeriod(`d:${e.target.value}`)}
          className="h-10 rounded-xl border bg-surface px-3 text-[13px] text-fg notranslate" />
      </div>

      <div className="text-sm text-muted"><span className="font-medium text-fg">{periodLabel}</span></div>

      <div className="grid grid-cols-3 gap-4">
        <StatCard label={t('Total')} value={days ? total.male + total.female : undefined} icon={<Users />} accent="violet" index={0} />
        <StatCard label={t('Men')} value={days ? total.male : undefined} icon={<Mars />} accent="male" index={1} />
        <StatCard label={t('Women')} value={days ? total.female : undefined} icon={<Venus />} accent="female" index={2} />
      </div>

      <Card className="overflow-hidden">
        <CardHeader title={t('Visitors by card')} subtitle={t('Each accepted card swipe at the turnstile is one visitor')} icon={<CreditCard />} tone="tone-amber" />
        <div className="mt-4">
          <CardsTable rows={days ? people : undefined} loading={src.loading} />
        </div>
      </Card>

      <Card className="overflow-hidden">
        <CardHeader title={t('By day')} subtitle={t('Tap a day to see it above')} icon={<CalendarDays />} tone="tone-sky" />
        <div className="mt-4 overflow-x-auto scrollbar-thin">
          <SumTable loading={!days} names={names} t={t}
            rows={dayList.map((d) => ({ key: d, label: dayLabel(d), active: from === to && from === d, onClick: () => setPeriod(`d:${d}`), ...sum(d, d), people: byPerson(cards, d, d) }))} />
        </div>
      </Card>

      <Card className="overflow-hidden">
        <CardHeader title={t('By month')} subtitle={t('Tap a month to see it above')} icon={<CalendarDays />} tone="tone-violet" />
        <div className="mt-4 overflow-x-auto scrollbar-thin">
          <SumTable loading={!days} names={names} t={t}
            rows={months.map((m) => {
              const [a, b] = range(`m:${m}`, today);
              const label = formatDateParts(asDate(`${m}-01`), { month: 'long', year: 'numeric' });
              return { key: m, label: label.charAt(0).toUpperCase() + label.slice(1), active: from === a && to === b, onClick: () => setPeriod(`m:${m}`), ...sum(a, b), people: byPerson(cards, a, b) };
            })} />
        </div>
      </Card>
    </div>
  );
}

interface SumRow { key: string; label: string; active: boolean; onClick: () => void; male: number; female: number; people: CardRow[] }

/** One row per day or month: each person's count, then men / women / total. */
function SumTable({ rows, names, loading, t }: { rows: SumRow[]; names: string[]; loading: boolean; t: ReturnType<typeof useT> }) {
  const totals = rows.reduce(
    (a, r) => {
      a.male += r.male;
      a.female += r.female;
      for (const n of names) a.people[n] = (a.people[n] ?? 0) + (r.people.find((p) => p.name === n)?.total ?? 0);
      return a;
    },
    { male: 0, female: 0, people: {} as Record<string, number> },
  );
  return (
    <table className="table-base">
      <thead>
        <tr>
          <th>{t('Date')}</th>
          {names.map((n) => <th key={n} className="!text-right notranslate">{n}</th>)}
          <th className="!text-right !text-male">{t('Men')}</th>
          <th className="!text-right !text-female">{t('Women')}</th>
          <th className="!text-right">{t('Total')}</th>
        </tr>
      </thead>
      <tbody>
        {loading ? (
          <tr><td colSpan={names.length + 4}><Skeleton className="h-6 w-full" /></td></tr>
        ) : rows.length === 0 ? (
          <tr><td colSpan={names.length + 4} className="text-center text-subtle">{t('No data for this period')}</td></tr>
        ) : rows.map((r) => (
          <tr key={r.key} onClick={r.onClick} className={cn('cursor-pointer hover:bg-elevated/60', r.active && 'bg-elevated')}>
            <td className="whitespace-nowrap font-medium">{r.label}</td>
            {names.map((n) => <td key={n} className="!text-right tabular notranslate">{formatNumber(r.people.find((p) => p.name === n)?.total ?? 0)}</td>)}
            <td className="!text-right tabular notranslate !text-male">{formatNumber(r.male)}</td>
            <td className="!text-right tabular notranslate !text-female">{formatNumber(r.female)}</td>
            <td className="!text-right text-base font-semibold tabular notranslate">{formatNumber(r.male + r.female)}</td>
          </tr>
        ))}
      </tbody>
      {!loading && rows.length > 1 && (
        <tfoot>
          <tr className="border-t bg-elevated/40 font-semibold">
            <td>{t('Total')}</td>
            {names.map((n) => <td key={n} className="!text-right tabular notranslate">{formatNumber(totals.people[n] ?? 0)}</td>)}
            <td className="!text-right tabular notranslate !text-male">{formatNumber(totals.male)}</td>
            <td className="!text-right tabular notranslate !text-female">{formatNumber(totals.female)}</td>
            <td className="!text-right tabular notranslate">{formatNumber(totals.male + totals.female)}</td>
          </tr>
        </tfoot>
      )}
    </table>
  );
}
