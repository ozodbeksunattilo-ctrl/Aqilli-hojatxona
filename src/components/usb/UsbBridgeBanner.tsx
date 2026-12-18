import { AlertTriangle, Usb, WifiOff } from '@/components/ui/icons';
import { usbBridge, useUsbBridge } from '@/lib/usbBridge';
import { useT } from '@/i18n/I18nProvider';
import { Button } from '@/components/ui/Button';
import { BRIDGE_ERRORS } from './UsbBridgePanel';

/**
 * Shown on every page of the cash-desk computer while it is set up as the
 * turnstile computer but the adapter is not connected (or the internet is down),
 * so the cashier notices that visitors are not being counted.
 */
export function UsbBridgeBanner() {
  const t = useT();
  const s = useUsbBridge();
  if (!s.enabled || !s.settled) return null;

  const linkDown = s.phase !== 'connected';
  const offline = !linkDown && s.pending > 0 && !s.online;
  const tokenProblem = !linkDown && (s.error === 'unauthorized' || s.error === 'no_tokens');
  if (!linkDown && !offline && !tokenProblem) return null;

  const danger = linkDown || tokenProblem;
  const text = linkDown
    ? t('Turnstile is not connected — visitors are NOT being counted.')
    : tokenProblem
      ? t(BRIDGE_ERRORS[s.error!])
      : t('No internet: {n} passages are waiting on this computer and will be sent automatically.', { n: s.pending });

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-[60] flex justify-center px-4">
      <div role="alert"
        className={`pointer-events-auto flex max-w-xl items-center gap-3 rounded-2xl border px-4 py-3 text-[13px] shadow-lg backdrop-blur ${danger ? 'border-danger/40 bg-surface/95' : 'border-warn/40 bg-surface/95'}`}>
        {offline ? <WifiOff className="h-5 w-5 shrink-0 text-warn" /> : <AlertTriangle className="h-5 w-5 shrink-0 text-danger" />}
        <span className="min-w-0 flex-1">
          {text}
          {linkDown && s.error && s.error !== 'disconnected' && <span className="mt-0.5 block text-xs text-subtle">{t(BRIDGE_ERRORS[s.error])}</span>}
        </span>
        {linkDown && s.supported && (
          <Button size="sm" icon={<Usb className="h-3.5 w-3.5" />} loading={s.phase === 'connecting'}
            onClick={() => void usbBridge.connectWithPicker()}>
            {t('Connect')}
          </Button>
        )}
      </div>
    </div>
  );
}
