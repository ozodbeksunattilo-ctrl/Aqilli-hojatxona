/**
 * DESKTOP BACKEND — used when the UI runs inside the Electron app.
 * Every call goes over IPC to the main process (electron/core.ts), which owns
 * the SQLite database, the turnstile USB link and the Telegram bot.
 */
import { BackendError, type Backend, type LiveTopic } from './backend';
import type { CardRow } from '@/components/dashboard/CardsTable';
import type { RecentPassage } from '@/components/dashboard/RecentPassages';
import type { KassaSnapshot } from './supabaseBackend';
import type {
  ActiveShift, ActivityLog, DailyReport, DailyStat, Device, DeviceLog, EmployeePerformance, EntryEvent,
  HourStat, Profile, Settings, Shift, ShiftFilter, TodaySummary,
} from '@/types/domain';

interface DesktopBridge {
  rpc(method: string, args: unknown[], token: string | null): Promise<{ ok: true; data: unknown } | { ok: false; error: string }>;
  onLive(cb: (topic: string) => void): () => void;
}

declare global {
  interface Window {
    desktop?: DesktopBridge;
  }
}

export const isDesktop = () => typeof window !== 'undefined' && Boolean(window.desktop);

export interface HardwareConfig {
  mode: 'serial' | 'lan' | 'simulator' | 'off';
  port: string;
  baud: number;
  /** LAN (Dahua controller): one IP per turnstile, channel 1 = men, 2 = women */
  lan: { host: string; channel: number }[];
  lanUser: string;
  lanPassword: string;
}

export interface DesktopStatus {
  version: string;
  dataDir: string;
  hardware: HardwareConfig;
  link: { mode: HardwareConfig['mode']; connected: boolean; port: string | null; firmware: string | null; lastMessageAt: string | null; error: string | null };
  bot: { configured: boolean; running: boolean; username: string | null; error: string | null; chats: number };
  openAtLogin: boolean;
}

export interface SerialPortInfo { path: string; manufacturer?: string; vendorId?: string; friendlyName?: string }
export interface TelegramContact { id: number; first_name: string | null; username: string | null; last_seen: string; is_admin: boolean }

const TOKEN_KEY = 'sr-desktop-session';

function readToken() {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function writeToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage unavailable: session lasts until the window reloads */
  }
}

export class DesktopBackend implements Backend {
  readonly kind = 'desktop' as const;
  private token = readToken();
  private signedOut = false;
  private authListeners = new Set<() => void>();

  private get bridge() {
    return window.desktop!;
  }

  private async call<T>(method: string, ...args: unknown[]): Promise<T> {
    const res = await this.bridge.rpc(method, args, this.token);
    if (!res.ok) {
      if (res.error === 'Tizimga qayta kiring' && this.token) {
        this.token = null;
        writeToken(null);
        this.authListeners.forEach((l) => l());
      }
      throw new BackendError(res.error);
    }
    return res.data as T;
  }

  // auth
  async signIn(username: string, password: string) {
    const { token, profile } = await this.call<{ token: string; profile: Profile }>('signIn', username, password);
    this.token = token;
    writeToken(token);
    this.authListeners.forEach((l) => l());
    return profile;
  }

  async signOut() {
    this.signedOut = true;
    await this.call('signOut').catch(() => {});
    this.token = null;
    writeToken(null);
    this.authListeners.forEach((l) => l());
  }

  /**
   * No sign-in on the PC: it opens straight on the dashboard (smena1). After "Chiqish" the login
   * page stays, so the administrator can sign in for Sozlamalar.
   */
  async currentProfile() {
    if (this.token) {
      const profile = await this.call<Profile | null>('currentProfile').catch(() => null);
      if (profile) return profile;
    }
    if (this.signedOut) return null;
    const { token, profile } = await this.call<{ token: string; profile: Profile }>('openSession');
    this.token = token;
    writeToken(token);
    return profile;
  }

  onAuthChange(cb: () => void) {
    this.authListeners.add(cb);
    return () => this.authListeners.delete(cb);
  }

  // shifts
  getActiveShifts = () => this.call<ActiveShift[]>('getActiveShifts');
  startShift = (employeeId?: string) => this.call<Shift>('startShift', employeeId);
  endShift = (id: string) => this.call<Shift>('endShift', id);
  listShifts = (f: ShiftFilter) => this.call<Shift[]>('listShifts', f);

  // events & stats
  listEvents = (o: { shiftId?: string; limit?: number }) => this.call<EntryEvent[]>('listEvents', o);
  getTodaySummary = () => this.call<TodaySummary>('getTodaySummary');
  getDailyStats = (from: string, to: string) => this.call<DailyStat[]>('getDailyStats', from, to);
  getHourlyDistribution = (from: string, to: string) => this.call<HourStat[]>('getHourlyDistribution', from, to);
  getEmployeePerformance = (from: string, to: string) => this.call<EmployeePerformance[]>('getEmployeePerformance', from, to);
  getDailyReport = (day: string) => this.call<DailyReport>('getDailyReport', day);

  // employees
  listEmployees = () => this.call<Profile[]>('listEmployees');
  createEmployee = (input: { username: string; full_name: string; password: string }) => this.call<void>('createEmployee', input);
  updateEmployee = (id: string, input: { full_name: string }) => this.call<void>('updateEmployee', id, input);
  setEmployeeActive = (id: string, active: boolean) => this.call<void>('setEmployeeActive', id, active);
  resetPassword = (id: string, password: string) => this.call<void>('resetPassword', id, password);

  // devices
  listDevices = () => this.call<Device[]>('listDevices');
  listDeviceLogs = (o: { deviceId?: string; limit?: number }) => this.call<DeviceLog[]>('listDeviceLogs', o);
  updateDevice = (id: string, input: { device_name?: string; status?: Device['status'] }) => this.call<void>('updateDevice', id, input);
  async rotateDeviceToken(): Promise<string> {
    throw new BackendError('Desktop rejimida turniket USB orqali ulanadi — token kerak emas');
  }
  simulatePassage = async (deviceId: string) => {
    await this.call('simulatePassage', deviceId);
  };

  // settings & audit
  getSettings = () => this.call<Settings>('getSettings');
  updateSettings = (patch: Partial<Settings>) => this.call<Settings>('updateSettings', patch);
  listActivity = (limit: number) => this.call<ActivityLog[]>('listActivity', limit);
  telegramStatus = () => this.call<{ bot_configured: boolean; chats: number }>('telegramStatus');
  telegramTest = () => this.call<void>('telegramTest');

  // desktop only
  defaultAdminPassword = () => this.call<boolean>('defaultAdminPassword');
  desktopStatus = () => this.call<DesktopStatus>('desktopStatus');
  listSerialPorts = () => this.call<SerialPortInfo[]>('listSerialPorts');
  setHardware = (patch: Partial<HardwareConfig>) => this.call<HardwareConfig>('setHardware', patch);
  swapChannels = () => this.call<void>('swapChannels');
  getCardStats = (from: string, to: string) => this.call<CardRow[]>('getCardStats', from, to);
  getRecentPassages = (limit: number) => this.call<RecentPassage[]>('getRecentPassages', limit);
  /** Day totals and visitors per card and day (Hisobotlar page). */
  getReportData = (from: string, to: string) => this.call<Required<Pick<KassaSnapshot, 'days' | 'cards'>>>('getReportData', from, to);
  setCardName = (card: string, name: string) => this.call<void>('setCardName', card, name);
  setTelegramToken = (token: string) => this.call<DesktopStatus['bot']>('setTelegramToken', token);
  telegramContacts = () => this.call<TelegramContact[]>('telegramContacts');
  setOpenAtLogin = (on: boolean) => this.call<void>('setOpenAtLogin', on);
  backupNow = () => this.call<string>('backupNow');
  openDataFolder = () => this.call<void>('openDataFolder');
  resetData = () => this.call<void>('resetData');
  resetDayData = (day: string) => this.call<void>('resetDayData', day);

  subscribe(cb: (topic: LiveTopic) => void) {
    return this.bridge.onLive((t) => cb(t as LiveTopic));
  }

  hardwareEndpoint() {
    return 'USB';
  }
}
