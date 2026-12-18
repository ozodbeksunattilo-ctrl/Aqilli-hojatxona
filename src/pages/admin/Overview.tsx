import { CalendarCheck, Clock, CreditCard, LayoutDashboard, Mars, Monitor, Radio, Square, Timer, User, Users, Venus } from '@/components/ui/icons';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { backend, desktop, errorMessage, web } from '@/services';
import { useAsync } from '@/hooks/useAsync';
import { useNow } from '@/hooks/useNow';
import { useSettings } from '@/hooks/useSettings';
import { addDays, formatDuration, formatNumber, formatDateParts, formatTime, secondsBetween, todayStr } from '@/lib/format';
import { cn } from '@/lib/cn';
import { useT } from '@/i18n/I18nProvider';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Badge, LiveDot } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { Skeleton } from '@/components/ui/Spinner';
import { useToast } from '@/components/ui/Toast';
import { AnimatedNumber, EmptyState, ErrorNote, PageHeader, StatCard, ThLabel } from '@/components/ui/misc';
import { ShiftsTable } from '@/components/dashboard/ShiftsTable';
import { CardsTable, type CardRow } from '@/components/dashboard/CardsTable';
import type { ActiveShift } from '@/types/domain';

type Period = 'today' | 'month' | 'all';
const ALL_FROM = '2000-01-01';


export default function Overview() {
  const toast = useToast();
  const t = useT();
  const now = useNow(1000);
  const { data: settings } = useSettings();
  const today = todayStr();
  const monthFrom = `${today.slice(0, 8)}01`;

  const todaySummary = useAsync(() => backend.getTodaySummary(), [], { live: ['events', 'shifts'], pollMs: 20_000 });
  const active = useAsync(() => backend.getActiveShifts(), [], { live: ['shifts', 'events'], pollMs: 15_000 });
  const recent = useAsync(() => backend.listShifts({ from: addDays(today, -60), to: today, limit: 10 }), [today], { live: ['shifts'] });

  const [period, setPeriod] = useState<Period>('today');
  const from = period === 'today' ? today : period === 'month' ? monthFrom : ALL_FROM;
  const perf = useAsync(() => backend.getEmployeePerformance(from, today), [from, today], { live: ['shifts', 'events'], pollMs: 30_000 });

  // Cards (one per shift employee): the PC counts them itself; the website mirrors the PC's last upload.
  const [cardPeriod, setCardPeriod] = useState<Period>('today');
  const cardFrom = cardPeriod === 'today' ? today : cardPeriod === 'month' ? monthFrom : ALL_FROM;
  const pcCards = useAsync(() => (desktop ? desktop.getCardStats(cardFrom, today) : Promise.resolve(null)), [cardFrom, today], { live: ['events'], pollMs: 30_000 });
  const kassa = useAsync(() => (web ? web.getKassa() : Promise.resolve(null)), [], { pollMs: 10_000 });
  const kassaCards: CardRow[] | undefined = kassa.data ? (() => {
    const by = new Map<string, CardRow>();
    for (const c of kassa.data.cards ?? []) {
      if (c.day < cardFrom || c.day > today) continue;
      const r = by.get(c.card_no) ?? { card_no: c.card_no, name: c.name, male: 0, female: 0, total: 0 };
      r.male += c.male;
      r.female += c.female;
      r.total += c.male + c.female;
      by.set(c.card_no, r);
    }
    return [...by.values()].sort((a, b) => b.total - a.total);
  })() : undefined;
  const kassaToday = kassa.data?.days?.find((d) => d.day === today);
  const kassaFresh = kassa.data?.at ? Date.now() - Date.parse(kassa.data.at) < 60_000 : false;
  const renameCard = async (card: string, name: string) => {
    try {
      await desktop!.setCardName(card, name);
      await pcCards.reload();
    } catch (e) {
      toast.error(t('Update failed'), errorMessage(e));
    }
  };
  const periodToggle = (value: Period, set: (p: Period) => void) => (
    <div className="flex rounded-xl border bg-elevated/50 p-1">
      {(['today', 'month', 'all'] as const).map((p) => (
        <button key={p} type="button" onClick={() => set(p)}
          className={cn('rounded-lg px-3 py-1.5 text-[13px] font-medium transition-colors',
            value === p ? 'bg-surface text-fg shadow-sm ring-1 ring-line' : 'text-muted hover:text-fg')}>
          {t(p === 'today' ? 'Today' : p === 'month' ? 'This month' : 'All time')}
        </button>
      ))}
    </div>
  );

  const [forceEnd, setForceEnd] = useState<ActiveShift | null>(null);
  const [ending, setEnding] = useState(false);

  const s = todaySummary.data;
  const perfRows = (perf.data ?? []).filter((p) => p.shifts > 0 || p.is_active).sort((a, b) => b.total - a.total);

  const doForceEnd = async () => {
    if (!forceEnd) return;
    setEnding(true);
    try {
      const done = await backend.endShift(forceEnd.id);
      toast.success(t('Shift closed'), `${forceEnd.employee_name}: ${formatNumber(done.total_count)}`);
      setForceEnd(null);
    } catch (e) {
      toast.error(t('Could not close shift'), errorMessage(e));
    } finally {
      setEnding(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader icon={<LayoutDashboard />} accent="violet" title={t('Overview')} description={t('Live operations for {business} — today, {date}.', {
        business: settings?.business_name ?? t('Workspace'),
        date: formatDateParts(new Date(), { day: 'numeric', month: 'long' }),
      })} />
      {todaySummary.error && <ErrorNote message={todaySummary.error} />}

      {/* Today only — monthly and all-time numbers are in "Visitors by employee" below. */}
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <StatCard label={t('Visitors today')} value={s?.total} icon={<Users />} accent="violet" index={0} />
        <StatCard label={t('Men')} value={s?.male} icon={<Mars />} accent="male" index={1} />
        <StatCard label={t('Women')} value={s?.female} icon={<Venus />} accent="female" index={2} />
        <StatCard label={t('Shifts')} value={s ? s.completed_shifts + s.active_shifts : undefined} icon={<CalendarCheck />} accent="emerald" index={3}
          hint={s ? `${s.active_shifts} ${t('on shift now')} · ${s.completed_shifts} ${t('Ended today').toLowerCase()}` : undefined} />
      </div>

      {/* Website: the cash-desk PC's counts (mirrored every 10 s) */}
      {web && kassa.data?.at && (
        <Card>
          <CardHeader title={t('Cash-desk computer')} icon={<Monitor />} tone="tone-sky"
            subtitle={t('Updated {time}', { time: formatTime(kassa.data.at) })}
            action={kassaFresh ? <Badge tone="ok"><LiveDot /> {t('Online')}</Badge> : <Badge tone="danger" dot>{t('Offline')}</Badge>} />
          <CardBody>
            <div className="grid grid-cols-3 gap-4">
              <StatCard label={t('Visitors today')} value={kassaToday ? kassaToday.male + kassaToday.female : 0} icon={<Users />} accent="violet" index={0} />
              <StatCard label={t('Men')} value={kassaToday?.male ?? 0} icon={<Mars />} accent="male" index={1} />
              <StatCard label={t('Women')} value={kassaToday?.female ?? 0} icon={<Venus />} accent="female" index={2} />
            </div>
          </CardBody>
        </Card>
      )}

      {/* Visitors per card */}
      {(desktop || (web && kassa.data?.at)) && (
        <Card className="overflow-hidden">
          <CardHeader title={t('Visitors by card')} subtitle={t('Each accepted card swipe at the turnstile is one visitor')} icon={<CreditCard />} tone="tone-amber"
            action={periodToggle(cardPeriod, setCardPeriod)} />
          <div className="mt-4">
            <CardsTable rows={desktop ? pcCards.data ?? undefined : kassaCards} loading={desktop ? pcCards.loading : kassa.loading}
              onRename={desktop ? renameCard : undefined} />
          </div>
        </Card>
      )}

      {/* Active shift */}
      <Card>
        <CardHeader title={t('Active shift')} subtitle={t('Counting in real time')} icon={<Radio />} tone="tone-rose"
          action={active.data?.length ? <Badge key="live" tone="ok"><LiveDot /> {t('Live')}</Badge> : <Badge key="idle">{t('Idle')}</Badge>} />
        <CardBody>
          {!active.data?.length ? (
            <EmptyState icon={<CalendarCheck />} title={t('No active shift')}
              description={s && s.unassigned > 0
                ? t('{count} passages today happened outside any shift — they are stored and visible in reports.', { count: s.unassigned })
                : t('Passages are attributed to a shift once an employee starts one.')} />
          ) : (
            <div className="space-y-3">
              {active.data.map((a) => (
                <div key={a.id} className="flex flex-col gap-5 rounded-2xl border bg-elevated/40 p-5 md:flex-row md:items-center">
                  <div className="flex min-w-0 flex-1 items-center gap-4">
                    <div className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-gradient-to-br from-brand to-female text-lg font-semibold text-white shadow-[0_6px_18px_-6px_rgb(var(--brand)/0.8)]">
                      {a.employee_name.slice(0, 1)}
                    </div>
                    <div className="min-w-0">
                      <div className="truncate text-base font-semibold">{a.employee_name}</div>
                      <div className="text-[13px] text-muted">
                        <Clock className="mr-1 inline h-3.5 w-3.5 -translate-y-px" />{t('Since')} {formatTime(a.start_time)} · <span className="font-mono notranslate">{formatDuration(secondsBetween(a.start_time, new Date(now).toISOString()), true)}</span>
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-6 text-center">
                    <div><div className="inline-flex items-center gap-1 text-[13px] font-medium text-male"><Mars className="h-4 w-4" />{t('Men')}</div><div className="text-[28px] font-semibold tabular notranslate"><AnimatedNumber value={a.male_count} /></div></div>
                    <div><div className="inline-flex items-center gap-1 text-[13px] font-medium text-female"><Venus className="h-4 w-4" />{t('Women')}</div><div className="text-[28px] font-semibold tabular notranslate"><AnimatedNumber value={a.female_count} /></div></div>
                    <div><div className="text-[13px] font-medium text-muted">{t('Total')}</div><div className="text-[28px] font-semibold tabular notranslate"><AnimatedNumber value={a.total_count} /></div></div>
                  </div>
                  <Button variant="danger" size="sm" icon={<Square className="h-3.5 w-3.5" />} onClick={() => setForceEnd(a)}>{t('Force end')}</Button>
                </div>
              ))}
            </div>
          )}
        </CardBody>
      </Card>

      {/* Visitors per employee */}
      <Card className="overflow-hidden">
        <CardHeader title={t('Visitors by employee')} subtitle={t('How many people entered during each employee’s shifts')} icon={<Users />} tone="tone-violet"
          action={periodToggle(period, setPeriod)} />
        <div className="mt-4 overflow-x-auto scrollbar-thin">
          <table className="table-base">
            <thead>
              <tr>
                <th><ThLabel icon={<User />}>{t('Employee')}</ThLabel></th>
                <th className="!text-right"><ThLabel icon={<CalendarCheck />}>{t('Shifts')}</ThLabel></th>
                <th className="!text-right"><ThLabel icon={<Timer />}>{t('Hours')}</ThLabel></th>
                <th className="!text-right !text-male"><ThLabel icon={<Mars />}>{t('Men')}</ThLabel></th>
                <th className="!text-right !text-female"><ThLabel icon={<Venus />}>{t('Women')}</ThLabel></th>
                <th className="!text-right"><ThLabel icon={<Users />}>{t('Total')}</ThLabel></th>
              </tr>
            </thead>
            <tbody>
              {perf.loading && !perf.data ? (
                <tr><td colSpan={6}><Skeleton className="h-6 w-full" /></td></tr>
              ) : !perfRows.length ? (
                <tr><td colSpan={6} className="!py-8 text-center text-muted">{t('No shifts in this period')}</td></tr>
              ) : perfRows.map((p) => (
                <tr key={p.employee_id}>
                  <td>
                    <div className="flex items-center gap-3">
                      <div className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-gradient-to-br from-brand to-female text-sm font-semibold text-white shadow-[0_4px_12px_-4px_rgb(var(--brand)/0.7)]">{p.full_name.slice(0, 1)}</div>
                      <div className="min-w-0">
                        <div className="font-medium">{p.full_name}</div>
                        <div className="text-xs text-subtle">@{p.username}</div>
                      </div>
                    </div>
                  </td>
                  <td className="!text-right tabular notranslate">{formatNumber(p.shifts)}</td>
                  <td className="!text-right tabular notranslate">{p.hours.toFixed(1)}</td>
                  <td className="!text-right tabular notranslate !text-male">{formatNumber(p.male)}</td>
                  <td className="!text-right tabular notranslate !text-female">{formatNumber(p.female)}</td>
                  <td className="!text-right text-base font-semibold tabular notranslate">{formatNumber(p.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Recent shifts */}
      <Card className="overflow-hidden">
        <CardHeader title={t('Recent shifts')} subtitle={t('Who worked, when, and how many people entered')} icon={<CalendarCheck />} tone="tone-sky"
          action={<Link to="/admin/shifts" className="text-[13px] font-medium text-brand hover:underline">{t('All shifts →')}</Link>} />
        <div className="mt-4">
          <ShiftsTable shifts={recent.data} loading={recent.loading} showEmployee pageSize={10} />
        </div>
      </Card>

      <Modal open={Boolean(forceEnd)} onClose={() => setForceEnd(null)} title={t('Force end this shift?')}
        description={forceEnd ? t('{name}’s shift will be closed with its current counts and marked “closed by admin”.', { name: forceEnd.employee_name }) : undefined}
        footer={<>
          <Button variant="ghost" onClick={() => setForceEnd(null)}>{t('Cancel')}</Button>
          <Button variant="danger" onClick={doForceEnd} loading={ending}>{t('Force end')}</Button>
        </>} />
    </div>
  );
}
