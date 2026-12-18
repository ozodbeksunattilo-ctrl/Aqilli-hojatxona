import { CreditCard, Mars, Pencil, User, Users, Venus } from '@/components/ui/icons';
import { useState } from 'react';
import { formatNumber } from '@/lib/format';
import { useT } from '@/i18n/I18nProvider';
import { Input } from '@/components/ui/Field';
import { Skeleton } from '@/components/ui/Spinner';
import { ThLabel } from '@/components/ui/misc';

export interface CardRow { card_no: string; name: string; male: number; female: number; total: number }

/** Visitors per card (one card per shift employee). `onRename` makes the names editable. */
export function CardsTable({ rows, loading, onRename }: { rows?: CardRow[]; loading?: boolean; onRename?: (card: string, name: string) => Promise<void> }) {
  const t = useT();
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');

  const commit = async (card: string) => {
    const name = draft.trim();
    setEditing(null);
    if (name && onRename) await onRename(card, name);
  };

  return (
    <div className="overflow-x-auto scrollbar-thin">
      <table className="table-base">
        <thead>
          <tr>
            <th><ThLabel icon={<User />}>{t('Card')}</ThLabel></th>
            <th className="!text-right !text-male"><ThLabel icon={<Mars />}>{t('Men')}</ThLabel></th>
            <th className="!text-right !text-female"><ThLabel icon={<Venus />}>{t('Women')}</ThLabel></th>
            <th className="!text-right"><ThLabel icon={<Users />}>{t('Total')}</ThLabel></th>
          </tr>
        </thead>
        <tbody>
          {loading && !rows ? (
            <tr><td colSpan={4}><Skeleton className="h-6 w-full" /></td></tr>
          ) : !rows?.length ? (
            <tr><td colSpan={4} className="!py-8 text-center text-muted">{t('No card swipes in this period')}</td></tr>
          ) : rows.map((r) => (
            <tr key={r.card_no}>
              <td>
                <div className="flex items-center gap-3">
                  <div className="icon-tile tone-amber h-9 w-9 shrink-0 rounded-full [&_svg]:h-4 [&_svg]:w-4"><CreditCard /></div>
                  <div className="min-w-0">
                    {editing === r.card_no ? (
                      <Input autoFocus value={draft} className="h-8 w-40" onChange={(e) => setDraft(e.target.value)}
                        onBlur={() => void commit(r.card_no)}
                        onKeyDown={(e) => { if (e.key === 'Enter') void commit(r.card_no); if (e.key === 'Escape') setEditing(null); }} />
                    ) : (
                      <div className="flex items-center gap-1.5 font-medium">
                        {r.name}
                        {onRename && (
                          <button type="button" className="text-subtle hover:text-fg" title={t('Rename')} onClick={() => { setDraft(r.name); setEditing(r.card_no); }}>
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                    <div className="font-mono text-xs text-subtle notranslate">{r.card_no}</div>
                  </div>
                </div>
              </td>
              <td className="!text-right tabular notranslate !text-male">{formatNumber(r.male)}</td>
              <td className="!text-right tabular notranslate !text-female">{formatNumber(r.female)}</td>
              <td className="!text-right text-base font-semibold tabular notranslate">{formatNumber(r.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
