import { ArrowLeftRight, Cable, FlaskConical, RefreshCw, Usb } from '@/components/ui/icons';
import { useEffect, useState } from 'react';
import { desktop, errorMessage } from '@/services';
import type { HardwareConfig, SerialPortInfo } from '@/services/desktopBackend';
import { useAsync } from '@/hooks/useAsync';
import { relativeTime } from '@/lib/format';
import { useT } from '@/i18n/I18nProvider';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Badge, LiveDot } from '@/components/ui/Badge';
import { Field, Input, Select, Segmented } from '@/components/ui/Field';
import { useToast } from '@/components/ui/Toast';
import type { Device } from '@/types/domain';

/** Desktop app: how the cash-desk PC talks to the turnstiles (USB adapter or simulator). */
export function TurnstilePanel({ devices }: { devices: Device[] }) {
  const t = useT();
  const toast = useToast();
  const status = useAsync(() => desktop!.desktopStatus(), [], { live: ['devices'], pollMs: 5000 });
  const [ports, setPorts] = useState<SerialPortInfo[]>([]);
  const [draft, setDraft] = useState<HardwareConfig | null>(null);
  const [busy, setBusy] = useState(false);

  const loadPorts = () => desktop!.listSerialPorts().then(setPorts).catch(() => setPorts([]));
  useEffect(() => {
    void loadPorts();
  }, []);
  useEffect(() => {
    if (status.data && !draft) setDraft(status.data.hardware);
  }, [status.data, draft]);

  if (!desktop || !draft) return null;
  const link = status.data?.link;

  const save = async (patch: Partial<HardwareConfig>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    setBusy(true);
    try {
      await desktop!.setHardware(next);
      toast.success(t('Turnstile connection saved'));
      await status.reload();
    } catch (e) {
      toast.error(t('Could not save settings'), errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const simulate = async (d: Device) => {
    try {
      await desktop!.simulatePassage(d.id);
    } catch (e) {
      toast.error(t('Test passage failed'), errorMessage(e));
    }
  };

  const swap = async () => {
    try {
      await desktop!.swapChannels();
      toast.success(t('Inputs swapped'), t('Input 1 and input 2 changed places.'));
    } catch (e) {
      toast.error(t('Update failed'), errorMessage(e));
    }
  };

  const channelOf = (d: Device) => (d as Device & { channel?: number }).channel;
  const hostOf = (channel: number) => draft.lan.find((c) => c.channel === channel)?.host ?? '';
  const setHost = (channel: number, host: string) =>
    setDraft({ ...draft, lan: [...draft.lan.filter((c) => c.channel !== channel), { host, channel }].sort((a, b) => a.channel - b.channel) });

  return (
    <Card>
      <CardHeader icon={<Usb className="h-4 w-4" />} title={t('Turnstile connection')} subtitle={t('How this computer receives passages')}
        action={link && (
          link.connected
            ? <Badge tone="ok"><LiveDot /> {link.mode === 'simulator' ? t('Simulator') : t('Connected')}</Badge>
            : <Badge tone={link.mode === 'off' ? 'neutral' : 'danger'} dot>{link.mode === 'off' ? t('Off') : t('Not connected')}</Badge>
        )} />
      <CardBody className="space-y-5 text-sm">
        <Segmented<HardwareConfig['mode']>
          value={draft.mode}
          onChange={(mode) => (mode === 'lan' && !draft.lan.some((c) => c.host) ? setDraft({ ...draft, mode }) : void save({ mode }))}
          options={[
            { value: 'lan', label: t('LAN (Dahua)') },
            { value: 'serial', label: t('USB adapter') },
            { value: 'simulator', label: t('Simulator (test)') },
            { value: 'off', label: t('Off') },
          ]}
        />

        {draft.mode === 'serial' && (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
              <Field label={t('COM port')} hint={t('“Automatic” finds the adapter by itself. Choose a port only if there are several devices.')}>
                <Select value={draft.port} disabled={busy} onChange={(e) => void save({ port: e.target.value })}>
                  <option value="auto">{t('Automatic')}</option>
                  {[...new Set([...(draft.port !== 'auto' ? [draft.port] : []), ...ports.map((p) => p.path)])].map((path) => {
                    const p = ports.find((x) => x.path === path);
                    return <option key={path} value={path}>{path}{p?.manufacturer ? ` — ${p.manufacturer}` : ''}</option>;
                  })}
                </Select>
              </Field>
              <Button variant="secondary" icon={<RefreshCw className="h-4 w-4" />} onClick={() => void loadPorts()}>{t('Refresh')}</Button>
            </div>
            <dl className="grid grid-cols-[140px_minmax(0,1fr)] gap-x-4 gap-y-2 text-[13px]">
              <dt className="text-subtle">{t('Port')}</dt>
              <dd className="font-mono notranslate">{link?.port ?? '—'}</dd>
              <dt className="text-subtle">{t('Adapter firmware')}</dt>
              <dd className="font-mono notranslate">{link?.firmware ?? '—'}</dd>
              <dt className="text-subtle">{t('Last signal')}</dt>
              <dd>{relativeTime(link?.lastMessageAt ?? null)}</dd>
              {link?.error && !link.connected && (<><dt className="text-subtle">{t('Problem')}</dt><dd className="text-danger">{link.error}</dd></>)}
            </dl>
          </div>
        )}

        {draft.mode === 'lan' && (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save({ lan: draft.lan.filter((c) => c.host.trim()) }); }}>
            <div className="grid gap-3 sm:grid-cols-2">
              {[...devices].sort((a, b) => (channelOf(a) ?? 0) - (channelOf(b) ?? 0)).map((d) => (
                <Field key={d.id} label={`${d.restroom_type === 'male' ? '🚹' : '🚺'} ${d.device_name}: ${t('IP address')}`}>
                  <Input className="font-mono notranslate" inputMode="decimal" placeholder="192.168.1.210" value={hostOf(channelOf(d) ?? 0)}
                    onChange={(e) => setHost(channelOf(d) ?? 0, e.target.value)} />
                </Field>
              ))}
              <Field label={t('Turnstile login')}>
                <Input className="notranslate" autoComplete="off" value={draft.lanUser} onChange={(e) => setDraft({ ...draft, lanUser: e.target.value })} />
              </Field>
              <Field label={t('Turnstile password')}>
                <Input type="password" autoComplete="new-password" value={draft.lanPassword} onChange={(e) => setDraft({ ...draft, lanPassword: e.target.value })} />
              </Field>
            </div>
            <p className="text-xs text-subtle">{t('Leave the IP empty for a turnstile that has no controller. Every accepted card swipe counts as one visitor.')}</p>
            <Button type="submit" disabled={busy}>{t('Save and connect')}</Button>
            <dl className="grid grid-cols-[140px_minmax(0,1fr)] gap-x-4 gap-y-2 text-[13px]">
              <dt className="text-subtle">{t('Controller')}</dt>
              <dd className="font-mono notranslate">{link?.firmware ?? '—'}</dd>
              <dt className="text-subtle">{t('Last signal')}</dt>
              <dd>{relativeTime(link?.lastMessageAt ?? null)}</dd>
              {link?.error && !link.connected && (<><dt className="text-subtle">{t('Problem')}</dt><dd className="text-danger">{link.error}</dd></>)}
            </dl>
          </form>
        )}

        {draft.mode === 'simulator' && (
          <div className="rounded-2xl border border-dashed p-4">
            <div className="mb-3 flex items-center gap-2 text-[13px] text-muted">
              <FlaskConical className="h-4 w-4" />
              {t('Test without a turnstile: each click counts as one visitor (marked “simulated”).')}
            </div>
            <div className="flex flex-wrap gap-2">
              {devices.map((d) => (
                <Button key={d.id} variant="secondary" onClick={() => void simulate(d)}>
                  {d.restroom_type === 'male' ? '🚹' : '🚺'} {t('Passage')}: {d.device_name}
                </Button>
              ))}
            </div>
          </div>
        )}

        <div className="rounded-2xl border bg-elevated/30 p-4">
          <div className="mb-3 flex items-center gap-2 font-medium"><Cable className="h-4 w-4 text-subtle" /> {t('Adapter inputs')}</div>
          <div className="grid gap-2 sm:grid-cols-2">
            {[...devices].sort((a, b) => (channelOf(a) ?? 0) - (channelOf(b) ?? 0)).map((d) => (
              <div key={d.id} className="flex items-center justify-between rounded-xl border bg-surface px-3 py-2 text-[13px]">
                <span>{t('Input')} <b className="notranslate">{channelOf(d)}</b></span>
                <span className="truncate">{d.restroom_type === 'male' ? '🚹' : '🚺'} {d.device_name}</span>
              </div>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-subtle">{t('If men are counted as women, swap the inputs.')}</p>
            <Button variant="ghost" size="sm" icon={<ArrowLeftRight className="h-3.5 w-3.5" />} onClick={() => void swap()}>{t('Swap inputs')}</Button>
          </div>
        </div>

        <p className="text-xs text-subtle">
          {t('Only a completed rotation of the turnstile arm is counted. The release button on the operator panel is never counted. Wiring guide: {doc}.', { doc: 'docs/DESKTOP.md' })}
        </p>
      </CardBody>
    </Card>
  );
}
