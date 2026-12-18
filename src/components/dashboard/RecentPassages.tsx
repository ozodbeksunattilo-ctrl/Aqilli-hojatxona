import { CreditCard } from '@/components/ui/icons';
import { formatTime, relativeTime } from '@/lib/format';
import { useT } from '@/i18n/I18nProvider';
import { Skeleton } from '@/components/ui/Spinner';

export interface RecentPassage { at: string; gender: 'male' | 'female'; card_no: string | null; name: string | null }

/** Newest passages first: when, which turnstile, whose card. */
export function RecentPassages({ rows, loading }: { rows?: RecentPassage[]; loading?: boolean }) {
  const t = useT();
  if (loading && !rows) return <Skeleton className="h-24 w-full" />;
  if (!rows?.length) return <p className="py-8 text-center text-sm text-muted">{t('No passages yet')}</p>;
  return (
    <ul className="divide-y">
      {rows.map((r, i) => (
        <li key={`${r.at}-${i}`} className="flex items-center gap-3 py-2.5 text-[13px]">
          <span className="w-14 shrink-0 font-mono tabular text-muted notranslate">{formatTime(r.at)}</span>
          <span className={r.gender === 'male' ? 'text-male' : 'text-female'}>{r.gender === 'male' ? '🚹' : '🚺'} {t(r.gender === 'male' ? 'Men' : 'Women')}</span>
          <span className="ml-auto flex min-w-0 items-center gap-1.5 font-medium">
            <CreditCard className="h-4 w-4 shrink-0 text-subtle" />
            <span className="truncate">{r.name ?? t('No card')}</span>
          </span>
          <span className="hidden w-20 shrink-0 text-right text-xs text-subtle sm:block">{relativeTime(r.at)}</span>
        </li>
      ))}
    </ul>
  );
}
