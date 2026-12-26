import { CreditCard, History, LayoutDashboard, Mars, Users, Venus } from '@/components/ui/icons';
import { useState } from 'react';
import { backend, desktop, web } from '@/services';
import { useAsync } from '@/hooks/useAsync';
import { useSettings } from '@/hooks/useSettings';
import { formatDateParts, formatTime, todayStr } from '@/lib/format';
import { cn } from '@/lib/cn';
import { useT } from '@/i18n/I18nProvider';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Badge, LiveDot } from '@/components/ui/Badge';
import { ErrorNote, PageHeader, StatCard } from '@/components/ui/misc';
import { CardsTable, type CardRow } from '@/components/dashboard/CardsTable';
import { RecentPassages } from '@/components/dashboard/RecentPassages';

type Period = 'today' | 'month' | 'all';
const ALL_FROM = '2000-01-01';

/**
 * No shifts: visitors are told apart by the card that let them through (one card per employee).
 * The desktop app counts them itself; the website shows the cash-desk PC's last upload (api/kassa.ts).
 */
export default function Overview() {
  const t = useT();
  const { data: settings } = useSettings();
  const today = todayStr();
  const monthFrom = `${today.slice(0, 8)}01`;

  const [period, setPeriod] = useState<Period>('today');
  const from = period === 'today' ? today : period === 'month' ? monthFrom : ALL_FROM;

  // Desktop: its own database.
  const todaySummary = useAsync(() => (desktop ? backend.getTodaySummary() : Promise.resolve(null)), [], { live: ['events'], pollMs: 20_000 });
  const pcCards = useAsync(() => (desktop ? desktop.getCardStats(from, today) : Promise.resolve(null)), [from, today], { live: ['events'], pollMs: 30_000 });
  const pcRecent = useAsync(() => (desktop ? desktop.getRecentPassages(30) : Promise.resolve(null)), [], { live: ['events'], pollMs: 30_000 });

  // Website: mirror of the cash-desk PC.
  const kassa = useAsync(() => (web ? web.getKassa() : Promise.resolve(null)), [], { pollMs: 10_000 });
  const kassaCards: CardRow[] | undefined = kassa.data ? (() => {
    const by = new Map<string, CardRow>();
    for (const c of kassa.data.cards ?? []) {
      if (c.day < from || c.day > today) continue;
      const r = by.get(c.name) ?? { card_no: '', name: c.name, male: 0, female: 0, total: 0 };
      if (!r.card_no.split(', ').includes(c.card_no)) r.card_no = r.card_no ? `${r.card_no}, ${c.card_no}` : c.card_no;
      r.male += c.male;
      r.female += c.female;
      r.total += c.male + c.female;
      by.set(c.name, r);
    }
    return [...by.values()].sort((a, b) => b.total - a.total);
  })() : undefined;
  const kassaToday = kassa.data?.days?.find((d) => d.day === today);
  const kassaFresh = kassa.data?.at ? Date.now() - Date.parse(kassa.data.at) < 60_000 : false;

  const male = desktop ? todaySummary.data?.male : kassa.data ? kassaToday?.male ?? 0 : undefined;
  const female = desktop ? todaySummary.data?.female : kassa.data ? kassaToday?.female ?? 0 : undefined;
  const error = desktop ? todaySummary.error : kassa.error;
  const activeCardRows = (desktop ? pcCards.data ?? undefined : kassaCards)?.filter((r) => period !== 'today' || r.total > 0);
  const currentOwner = period === 'today' && activeCardRows && activeCardRows.length === 1 ? activeCardRows[0].name : null;

  return (
    <div className="space-y-6">
      <PageHeader icon={<LayoutDashboard />} accent="violet" title={t('Overview')} description={t('Live operations for {business} — today, {date}.', {
        business: settings?.business_name ?? t('Workspace'),
        date: formatDateParts(new Date(), { day: 'numeric', month: 'long' }),
      })} />
      {error && <ErrorNote message={error} />}

      {web && (
        <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
          <span className="font-medium text-fg">{t('Cash-desk computer')}</span>
          {kassa.data?.at ? (
            <>
              {kassaFresh ? <Badge tone="ok"><LiveDot /> {t('Online')}</Badge> : <Badge tone="danger" dot>{t('Offline')}</Badge>}
              <span>{t('Updated {time}', { time: formatTime(kassa.data.at) })}</span>
            </>
          ) : <Badge tone="neutral">{t('Offline')}</Badge>}
        </div>
      )}

      <div className="grid grid-cols-3 gap-4">
        <StatCard label={t('Visitors today')} value={male != null && female != null ? male + female : undefined} icon={<Users />} accent="violet" index={0} />
        <StatCard label={t('Men')} value={male} icon={<Mars />} accent="male" index={1} />
        <StatCard label={t('Women')} value={female} icon={<Venus />} accent="female" index={2} />
      </div>

      <Card className="overflow-hidden">
        <CardHeader title={t('Visitors by card')} subtitle={currentOwner ? `Smena: ${currentOwner}` : t('Each accepted card swipe at the turnstile is one visitor')} icon={<CreditCard />} tone="tone-amber"
          action={
            <div className="flex items-center gap-2">
              {currentOwner && <Badge tone="ok"><LiveDot /> {currentOwner}</Badge>}
              <div className="flex rounded-xl border bg-elevated/50 p-1">
                {(['today', 'month', 'all'] as const).map((p) => (
                  <button key={p} type="button" onClick={() => setPeriod(p)}
                    className={cn('rounded-lg px-3 py-1.5 text-[13px] font-medium transition-colors',
                      period === p ? 'bg-surface text-fg shadow-sm ring-1 ring-line' : 'text-muted hover:text-fg')}>
                    {t(p === 'today' ? 'Today' : p === 'month' ? 'This month' : 'All time')}
                  </button>
                ))}
              </div>
            </div>
          } />
        <div className="mt-4">
          <CardsTable rows={activeCardRows} loading={desktop ? pcCards.loading : kassa.loading} />
        </div>
      </Card>

      <Card>
        <CardHeader title={t('Recent passages')} subtitle={t('Whose card let each visitor through')} icon={<History />} tone="tone-sky" />
        <CardBody>
          <RecentPassages rows={desktop ? pcRecent.data ?? undefined : kassa.data?.recent} loading={desktop ? pcRecent.loading : kassa.loading} />
        </CardBody>
      </Card>
    </div>
  );
}
