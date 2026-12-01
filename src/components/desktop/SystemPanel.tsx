import { DatabaseBackup, FolderOpen, MonitorCog } from '@/components/ui/icons';
import { desktop, errorMessage } from '@/services';
import { useAsync } from '@/hooks/useAsync';
import { useT } from '@/i18n/I18nProvider';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Toggle } from '@/components/ui/Field';
import { useToast } from '@/components/ui/Toast';

/** Desktop app: start with Windows, backups, data folder. */
export function SystemPanel() {
  const t = useT();
  const toast = useToast();
  const status = useAsync(() => desktop!.desktopStatus(), []);
  if (!desktop || !status.data) return null;

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast.success(ok);
      await status.reload();
    } catch (e) {
      toast.error(t('Error'), errorMessage(e));
    }
  };

  return (
    <Card>
      <CardHeader icon={<MonitorCog className="h-4 w-4" />} title={t('This computer')} subtitle={`${t('Version')} ${status.data.version}`} />
      <CardBody className="space-y-3">
        <Toggle checked={status.data.openAtLogin} label={t('Start with Windows')}
          description={t('The program opens by itself when the computer is switched on, so counting never stops.')}
          onChange={(v) => void act(() => desktop!.setOpenAtLogin(v), t('Saved'))} />
        <p className="text-[13px] text-subtle">
          {t('Closing the window does not stop counting — the program keeps running next to the clock (tray). A backup copy of the data is made every day.')}
        </p>
        <div className="flex flex-wrap gap-2 pt-1">
          <Button variant="secondary" icon={<DatabaseBackup className="h-4 w-4" />} onClick={() => void act(() => desktop!.backupNow(), t('Backup created'))}>{t('Back up now')}</Button>
          <Button variant="ghost" icon={<FolderOpen className="h-4 w-4" />} onClick={() => void desktop!.openDataFolder()}>{t('Open data folder')}</Button>
        </div>
      </CardBody>
    </Card>
  );
}
