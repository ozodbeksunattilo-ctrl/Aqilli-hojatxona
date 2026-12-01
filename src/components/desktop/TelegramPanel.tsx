import { Bot, Eye, EyeOff, Send, ShieldCheck, ShieldOff, UserPlus } from '@/components/ui/icons';
import { useState } from 'react';
import { desktop, errorMessage } from '@/services';
import { useAsync } from '@/hooks/useAsync';
import { relativeTime } from '@/lib/format';
import { useT } from '@/i18n/I18nProvider';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Badge, LiveDot } from '@/components/ui/Badge';
import { Field, Input, Toggle } from '@/components/ui/Field';
import { useToast } from '@/components/ui/Toast';
import type { Settings } from '@/types/domain';

/**
 * Desktop app: the Telegram bot runs on this computer. The admin enters the bot
 * token here and promotes people who wrote /start to the bot to bot-admins.
 */
export function TelegramPanel({ settings, onSaved }: { settings: Settings; onSaved: (s: Settings) => void }) {
  const t = useT();
  const toast = useToast();
  const status = useAsync(() => desktop!.desktopStatus(), [], { pollMs: 5000 });
  const contacts = useAsync(() => desktop!.telegramContacts(), [], { live: ['settings'], pollMs: 10_000 });
  const [token, setToken] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [manualId, setManualId] = useState('');

  if (!desktop) return null;
  const bot = status.data?.bot;
  const admins = settings.telegram_admin_ids;

  const run = async (key: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(key);
    try {
      await fn();
      if (ok) toast.success(ok);
      await Promise.all([status.reload(), contacts.reload()]);
    } catch (e) {
      toast.error(t('Telegram'), errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const setAdmins = (ids: number[], label: string) =>
    run('admins', async () => onSaved(await desktop!.updateSettings({ telegram_admin_ids: ids })), label);

  const addManual = () => {
    const id = Number(manualId.trim());
    if (!/^\d{4,15}$/.test(manualId.trim())) {
      toast.error(t('IDs must be numbers, separated by commas'));
      return;
    }
    void setAdmins([...new Set([...admins, id])], t('Admin added'));
    setManualId('');
  };

  const known = new Map((contacts.data ?? []).map((c) => [c.id, c]));
  const unknownAdmins = admins.filter((id) => !known.has(id));

  return (
    <Card className="xl:col-span-2">
      <CardHeader icon={<Send className="h-4 w-4" />} title={t('Telegram bot')} subtitle={t('Admins see everything in Telegram and get notified about every shift')}
        action={bot && (
          !bot.configured ? <Badge tone="warn" dot>{t('Not configured')}</Badge>
            : bot.running ? <Badge tone="ok"><LiveDot /> {t('Working')}</Badge>
            : <Badge tone="danger" dot>{t('Error')}</Badge>
        )} />
      <CardBody className="space-y-6">
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm font-medium"><Bot className="h-4 w-4 text-subtle" /> {t('Bot token')}</div>
            {bot?.configured && (
              <div className="rounded-xl border bg-elevated/40 px-3 py-2 text-[13px]">
                {t('Connected bot:')} <b className="notranslate">@{bot.username ?? '…'}</b>
                {bot.error && <div className="mt-1 text-danger">{bot.error}</div>}
              </div>
            )}
            <Field label={bot?.configured ? t('Replace token') : t('Token from @BotFather')} hint={t('Open @BotFather in Telegram → /newbot → copy the token here.')}>
              <div className="flex gap-2">
                <Input type={show ? 'text' : 'password'} value={token} onChange={(e) => setToken(e.target.value)}
                  placeholder="123456789:AAE…" className="font-mono notranslate" autoComplete="off" spellCheck={false} />
                <Button variant="secondary" size="icon" type="button" aria-label={t('Show')} onClick={() => setShow(!show)}>
                  {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </Button>
              </div>
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button loading={busy === 'token'} disabled={!token.trim()} onClick={() => run('token', async () => {
                await desktop!.setTelegramToken(token);
                setToken('');
              }, t('Bot connected'))}>{t('Save token')}</Button>
              {bot?.configured && (
                <Button variant="ghost" loading={busy === 'remove'} onClick={() => run('remove', () => desktop!.setTelegramToken(''), t('Bot disconnected'))}>
                  {t('Disconnect bot')}
                </Button>
              )}
              <Button variant="secondary" loading={busy === 'test'} disabled={!bot?.configured} onClick={() => run('test', () => desktop!.telegramTest(), t('Test message sent'))}>
                {t('Send test')}
              </Button>
            </div>
            <Toggle checked={settings.telegram_enabled} label={t('Enable Telegram notifications')}
              onChange={(v) => void run('enabled', async () => onSaved(await desktop!.updateSettings({ telegram_enabled: v })))} />
          </div>

          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm font-medium"><ShieldCheck className="h-4 w-4 text-subtle" /> {t('Bot admins')} <Badge>{admins.length}</Badge></div>
            <ol className="list-decimal space-y-1 pl-5 text-[13px] text-muted">
              <li>{t('The person opens the bot in Telegram and presses Start.')}{bot?.username && <> (<b className="notranslate">@{bot.username}</b>)</>}</li>
              <li>{t('They appear in the list below — press “Make admin”.')}</li>
            </ol>
            <div className="divide-y rounded-2xl border">
              {(contacts.data ?? []).length === 0 && unknownAdmins.length === 0 && (
                <div className="p-4 text-center text-[13px] text-subtle">{t('Nobody has written to the bot yet.')}</div>
              )}
              {(contacts.data ?? []).map((c) => (
                <div key={c.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium">{c.first_name ?? '—'} {c.username && <span className="notranslate text-subtle">@{c.username}</span>}</div>
                    <div className="text-[11px] text-subtle"><span className="notranslate font-mono">ID {c.id}</span> · {relativeTime(c.last_seen)}</div>
                  </div>
                  {c.is_admin ? (
                    <Button size="sm" variant="ghost" icon={<ShieldOff className="h-3.5 w-3.5" />} loading={busy === 'admins'}
                      onClick={() => void setAdmins(admins.filter((x) => x !== c.id), t('Admin removed'))}>{t('Remove')}</Button>
                  ) : (
                    <Button size="sm" icon={<UserPlus className="h-3.5 w-3.5" />} loading={busy === 'admins'}
                      onClick={() => void setAdmins([...admins, c.id], t('Admin added'))}>{t('Make admin')}</Button>
                  )}
                </div>
              ))}
              {unknownAdmins.map((id) => (
                <div key={id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                  <div className="text-[13px]"><span className="notranslate font-mono">ID {id}</span> <Badge tone="brand">{t('Administrator')}</Badge></div>
                  <Button size="sm" variant="ghost" icon={<ShieldOff className="h-3.5 w-3.5" />}
                    onClick={() => void setAdmins(admins.filter((x) => x !== id), t('Admin removed'))}>{t('Remove')}</Button>
                </div>
              ))}
            </div>
            <div className="flex gap-2">
              <Input value={manualId} onChange={(e) => setManualId(e.target.value)} placeholder={t('or enter Telegram ID')} className="notranslate" inputMode="numeric" />
              <Button variant="secondary" onClick={addManual} disabled={!manualId.trim()}>{t('Add')}</Button>
            </div>
          </div>
        </div>
      </CardBody>
    </Card>
  );
}
