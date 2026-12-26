import { useState } from 'react';
import { AlertTriangle, DatabaseBackup, FolderOpen, MonitorCog, RefreshCw } from '@/components/ui/icons';
import { desktop, errorMessage } from '@/services';
import { useAsync } from '@/hooks/useAsync';
import { useT } from '@/i18n/I18nProvider';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Field, Input, Toggle } from '@/components/ui/Field';
import { Modal } from '@/components/ui/Modal';
import { useToast } from '@/components/ui/Toast';

/** Desktop app: start with Windows, backups, data folder. */
export function SystemPanel() {
  const t = useT();
  const toast = useToast();
  const status = useAsync(() => desktop!.desktopStatus(), []);
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmDayReset, setConfirmDayReset] = useState(false);
  const [resetDay, setResetDay] = useState('2026-12-25');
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

  const resetNow = async () => {
    await act(() => desktop!.resetData(), t('All data reset to zero'));
    setConfirmReset(false);
  };

  const resetDayNow = async () => {
    await act(() => desktop!.resetDayData(resetDay), t('Selected day data reset to zero'));
    setConfirmDayReset(false);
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
          <Button variant="danger" icon={<RefreshCw className="h-4 w-4" />} onClick={() => setConfirmReset(true)}>{t('Reset all data to zero')}</Button>
        </div>
        <div className="flex flex-col gap-3 border-t pt-4 sm:flex-row sm:items-end">
          <Field label={t('Delete data by date')} className="sm:w-48">
            <Input type="date" value={resetDay} onChange={(e) => setResetDay(e.target.value)} />
          </Field>
          <Button variant="danger" icon={<RefreshCw className="h-4 w-4" />} onClick={() => setConfirmDayReset(true)} disabled={!resetDay}>
            {t('Delete this day')}
          </Button>
        </div>
      </CardBody>
      <Modal open={confirmReset} onClose={() => setConfirmReset(false)}
        title={t('Reset all data to zero?')}
        description={t('All passages, shifts, reports and backups will be deleted. Accounts, employees, turnstiles and settings will stay.')}
        footer={<>
          <Button variant="ghost" onClick={() => setConfirmReset(false)}>{t('Cancel')}</Button>
          <Button variant="danger" icon={<AlertTriangle className="h-4 w-4" />} onClick={() => void resetNow()}>{t('Reset to zero')}</Button>
        </>} />
      <Modal open={confirmDayReset} onClose={() => setConfirmDayReset(false)}
        title={t('Delete this day’s data?')}
        description={t('Only passages, shifts and reports for {day} will be deleted. Other dates, accounts and settings will stay.', { day: resetDay })}
        footer={<>
          <Button variant="ghost" onClick={() => setConfirmDayReset(false)}>{t('Cancel')}</Button>
          <Button variant="danger" icon={<AlertTriangle className="h-4 w-4" />} onClick={() => void resetDayNow()}>{t('Delete this day')}</Button>
        </>} />
    </Card>
  );
}
