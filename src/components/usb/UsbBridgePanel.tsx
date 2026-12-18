import { AlertTriangle, ArrowLeftRight, Cable, KeyRound, Power, Usb } from '@/components/ui/icons';
import { useState } from 'react';
import { backend, errorMessage } from '@/services';
import { usbBridge, useUsbBridge, type BridgeError, type ChannelConfig } from '@/lib/usbBridge';
import { relativeTime } from '@/lib/format';
import { useT } from '@/i18n/I18nProvider';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Badge, LiveDot } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { useToast } from '@/components/ui/Toast';

export const BRIDGE_ERRORS: Record<BridgeError, string> = {
  unsupported: 'This browser cannot use USB. Open the site on the Windows computer in Chrome or Edge.',
  no_tokens: 'Turnstile tokens are not set on this computer.',
  port_busy: 'The adapter is busy — the site is probably open in another tab or the desktop app is running. Close it.',
  open_failed: 'Could not open the USB port. Unplug the adapter, plug it back in and press “Connect”.',
  not_adapter: 'The chosen device did not answer like the turnstile adapter. Check the Arduino program.',
  disconnected: 'The adapter is not connected. Check the USB cable and press “Connect”.',
  unauthorized: 'The server rejected the turnstile token. Press “Set up this computer” again.',
  network: 'No internet — passages are kept on this computer and will be sent automatically.',
};

/** Web version: the cash-desk PC reads the Arduino USB adapter through Chrome (Web Serial). */
export function UsbBridgePanel() {
  const t = useT();
  const toast = useToast();
  const s = useUsbBridge();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);

  const setup = async () => {
    setBusy(true);
    try {
      const devices = (await backend.listDevices()).filter((d) => d.status !== 'disabled');
      const male = devices.find((d) => d.restroom_type === 'male');
      const female = devices.find((d) => d.restroom_type === 'female');
      if (!male && !female) throw new Error(t('No active turnstiles found.'));
      const make = async (d: typeof male): Promise<ChannelConfig | undefined> =>
        d ? { deviceId: d.id, name: d.device_name, gender: d.restroom_type === 'male' ? 'male' : 'female', token: await backend.rotateDeviceToken(d.id) } : undefined;
      const one = await make(male);
      const two = await make(female);
      usbBridge.configure({ ...(one ? { '1': one } : {}), ...(two ? { '2': two } : {}) });
      setConfirm(false);
      toast.success(t('This computer is set up'), t('Now plug in the adapter and press “Connect”.'));
    } catch (e) {
      toast.error(t('Setup failed'), errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const connect = async () => {
    const ok = await usbBridge.connectWithPicker();
    if (ok) toast.success(t('Adapter connected'), t('Every passage is now counted.'));
  };

  const connected = s.phase === 'connected';
  const channels = (['1', '2'] as const).map((c) => [c, s.channels[c]] as const);

  return (
    <Card>
      <CardHeader icon={<Usb className="h-4 w-4" />} title={t('USB turnstile (this computer)')}
        subtitle={t('The Arduino adapter is plugged into this computer; the site in Chrome counts the passages')}
        action={!s.enabled ? <Badge tone="neutral">{t('Off')}</Badge> : connected
          ? <Badge tone="ok"><LiveDot /> {t('Connected')}</Badge>
          : <Badge tone="danger" dot>{t('Not connected')}</Badge>} />
      <CardBody className="space-y-5 text-sm">
        {!s.supported && (
          <div className="flex gap-2 rounded-xl border border-warn/40 bg-warn/10 p-3 text-[13px]">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warn" /> {t(BRIDGE_ERRORS.unsupported)}
          </div>
        )}

        {s.supported && !s.enabled && (
          <div className="space-y-3">
            <p className="text-muted">{t('Do this once, on the cash-desk computer that stays on. Tokens for both turnstiles are created and saved only in this browser.')}</p>
            <Button icon={<KeyRound className="h-4 w-4" />} onClick={() => setConfirm(true)}>{t('Set up this computer')}</Button>
          </div>
        )}

        {s.enabled && (
          <>
            <div className="flex flex-wrap items-center gap-2">
              {!connected && <Button icon={<Usb className="h-4 w-4" />} onClick={() => void connect()} loading={s.phase === 'connecting'}>{t('Connect')}</Button>}
              <Button variant="secondary" icon={<KeyRound className="h-4 w-4" />} onClick={() => setConfirm(true)}>{t('Set up this computer')}</Button>
            </div>

            {s.error && !(connected && (s.error === 'disconnected' || s.error === 'not_adapter')) && (
              <div className={`flex gap-2 rounded-xl border p-3 text-[13px] ${s.error === 'network' ? 'border-warn/40 bg-warn/10' : 'border-danger/40 bg-danger/10'}`}>
                <AlertTriangle className={`mt-0.5 h-4 w-4 shrink-0 ${s.error === 'network' ? 'text-warn' : 'text-danger'}`} /> {t(BRIDGE_ERRORS[s.error])}
              </div>
            )}

            <dl className="grid grid-cols-[150px_minmax(0,1fr)] gap-x-4 gap-y-2 text-[13px]">
              <dt className="text-subtle">{t('Adapter firmware')}</dt>
              <dd className="font-mono notranslate">{s.firmware ?? '—'}</dd>
              <dt className="text-subtle">{t('Last signal')}</dt>
              <dd>{s.lastSignalAt ? relativeTime(s.lastSignalAt) : '—'}</dd>
              <dt className="text-subtle">{t('Last passage')}</dt>
              <dd>{s.lastPassage ? `${s.lastPassage.gender === 'male' ? '🚹' : '🚺'} ${relativeTime(s.lastPassage.at)}` : '—'}</dd>
              <dt className="text-subtle">{t('Sent today')}</dt>
              <dd className="tabular">{s.sentToday}</dd>
              <dt className="text-subtle">{t('Waiting to send')}</dt>
              <dd className="tabular">{s.pending}</dd>
            </dl>

            <div className="rounded-2xl border bg-elevated/30 p-4">
              <div className="mb-3 flex items-center gap-2 font-medium"><Cable className="h-4 w-4 text-subtle" /> {t('Adapter inputs')}</div>
              <div className="grid gap-2 sm:grid-cols-2">
                {channels.map(([c, cfg]) => (
                  <div key={c} className="flex items-center justify-between rounded-xl border bg-surface px-3 py-2 text-[13px]">
                    <span>{t('Input')} <b className="notranslate">{c}</b> <span className="text-subtle">(D{Number(c) + 1})</span></span>
                    <span className="truncate">{cfg ? `${cfg.gender === 'male' ? '🚹' : '🚺'} ${cfg.name}` : '—'}</span>
                  </div>
                ))}
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-subtle">{t('If men are counted as women, swap the inputs.')}</p>
                <Button variant="ghost" size="sm" icon={<ArrowLeftRight className="h-3.5 w-3.5" />}
                  onClick={() => { usbBridge.swapChannels(); toast.success(t('Inputs swapped'), t('Input 1 and input 2 changed places.')); }}>
                  {t('Swap inputs')}
                </Button>
              </div>
            </div>

            <div className="space-y-1 text-xs text-subtle">
              <p>{t('Keep this site open in Chrome on this computer — counting works on any page, even after logging out. If the tab is closed, nothing is counted.')}</p>
              <p>{t('Only a completed rotation of the turnstile arm is counted. The release button on the operator panel is never counted. Wiring guide: {doc}.', { doc: 'docs/DESKTOP.md' })}</p>
            </div>

            <div className="flex justify-end">
              <Button variant="ghost" size="sm" icon={<Power className="h-3.5 w-3.5" />}
                onClick={() => { if (window.confirm(t('Stop counting on this computer?'))) void usbBridge.disable(); }}>
                {t('Turn off on this computer')}
              </Button>
            </div>
          </>
        )}
      </CardBody>

      <Modal open={confirm} onClose={() => setConfirm(false)} title={t('Set up this computer for the turnstiles?')}
        description={t('New tokens are created for both turnstiles and saved in this browser. Old tokens (for example in an ESP32 controller) stop working.')}
        footer={<><Button variant="ghost" onClick={() => setConfirm(false)}>{t('Cancel')}</Button><Button loading={busy} onClick={() => void setup()}>{t('Set up')}</Button></>} />
    </Card>
  );
}
