/**
 * Desktop app entry point (Electron main process).
 *
 *   renderer (React UI) ──IPC "rpc"──► Core (SQLite)  ◄── TurnstileLink (USB adapter)
 *                                         │
 *                                         └──► TelegramBot (outbox; long polling or the Vercel webhook via CloudSync)
 */
import { app, BrowserWindow, ipcMain, Menu, nativeImage, powerSaveBlocker, shell, Tray } from 'electron';
import dns from 'node:dns';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import { CloudSync } from './cloud';
import { AppError, Core, type HardwareConfig } from './core';
import { openDatabase } from './db';
import { TelegramBot } from './telegram';
import { TurnstileLink } from './turnstile';
import type { Profile, Settings, ShiftFilter } from '../src/types/domain';

const isDev = !app.isPackaged;
// eslint-disable-next-line @typescript-eslint/no-require-imports
if (isDev) require('dotenv').config();
const devUrl = process.env.VITE_DEV_SERVER_URL;

// Many local networks resolve api.telegram.org to an unreachable IPv6 address, and Node's
// 250 ms happy-eyeballs window is too short to fall back to IPv4 → half the requests time out.
dns.setDefaultResultOrder('ipv4first');
net.setDefaultAutoSelectFamilyAttemptTimeout(2000);

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;

const dataDir = join(app.getPath('userData'), 'data');
const backupDir = join(app.getPath('userData'), 'backups');
mkdirSync(dataDir, { recursive: true });
mkdirSync(backupDir, { recursive: true });

const core = new Core(openDatabase(join(dataDir, 'smart-restroom.db')));
const link = new TurnstileLink(core);
const bot = new TelegramBot(core, link);
const cloud = new CloudSync(core, bot);

// Development convenience: reuse the token from .env until one is saved in Sozlamalar → Telegram.
if (isDev && process.env.TELEGRAM_BOT_TOKEN && !core.getKv('telegram_token', '')) {
  core.setKv('telegram_token', process.env.TELEGRAM_BOT_TOKEN.trim());
}

// ------------------------------------------------------------------ backups
/** One consistent copy per day, the last 30 are kept. */
function backup(force = false) {
  const day = core.today();
  const file = join(backupDir, `smart-restroom-${day}.db`);
  if (existsSync(file)) {
    if (!force) return file;
    rmSync(file);
  }
  core.db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  const old = readdirSync(backupDir).filter((f) => f.endsWith('.db')).sort().slice(0, -30);
  for (const f of old) rmSync(join(backupDir, f), { force: true });
  return file;
}

// ------------------------------------------------------------------ RPC
type Access = 'public' | 'user' | 'admin';
type Handler = (me: Profile | null, args: unknown[], token: string | null) => unknown;

const H: Record<string, [Access, Handler]> = {
  signIn: ['public', (_me, [u, p]) => core.signIn(String(u), String(p))],
  signOut: ['public', (_me, _a, token) => core.signOut(token)],
  openSession: ['public', () => core.openSession()],
  currentProfile: ['public', (me) => me],
  defaultAdminPassword: ['public', () => core.defaultAdminPassword()],

  getActiveShifts: ['user', () => core.activeShifts()],
  startShift: ['user', (me, [employeeId]) => core.startShift(me!, employeeId ? String(employeeId) : undefined)],
  endShift: ['user', (me, [id]) => core.endShift(me!, String(id))],
  listShifts: ['user', (me, [f]) => core.listShifts(me!, (f ?? {}) as ShiftFilter)],
  listEvents: ['user', (me, [o]) => core.listEvents(me!, (o ?? {}) as { shiftId?: string; limit?: number })],
  getTodaySummary: ['user', () => core.todaySummary()],
  getCardStats: ['user', (_me, [from, to]) => core.cardStats(String(from), String(to))],
  getRecentPassages: ['user', (_me, [n]) => core.recentPassages(Number(n) || 30)],
  getReportData: ['user', (_me, [from, to]) => ({ days: core.dayTotals(String(from), String(to)), cards: core.cardDays(String(from), String(to)) })],
  listDevices: ['user', () => core.listDevices()],
  getSettings: ['user', () => core.settings()],

  getDailyStats: ['admin', (_me, [from, to]) => core.dailyStats(String(from), String(to))],
  getHourlyDistribution: ['admin', (_me, [from, to]) => core.hourlyDistribution(String(from), String(to))],
  getEmployeePerformance: ['admin', (_me, [from, to]) => core.employeePerformance(String(from), String(to))],
  getDailyReport: ['admin', (_me, [day]) => core.dailyReport(String(day))],
  setCardName: ['admin', (me, [card, name]) => core.setCardName(me!, String(card ?? ''), String(name ?? ''))],
  listEmployees: ['admin', () => core.listUsers()],
  createEmployee: ['admin', (me, [input]) => core.createEmployee(me!, input as never)],
  updateEmployee: ['admin', (me, [id, input]) => core.updateEmployee(me!, String(id), input as never)],
  setEmployeeActive: ['admin', (me, [id, active]) => core.setEmployeeActive(me!, String(id), Boolean(active))],
  resetPassword: ['admin', (me, [id, pw]) => core.resetPassword(me!, String(id), String(pw))],
  listDeviceLogs: ['admin', (_me, [o]) => core.listDeviceLogs((o ?? {}) as never)],
  updateDevice: ['admin', (me, [id, input]) => core.updateDevice(me!, String(id), input as never)],
  updateSettings: ['admin', (me, [patch]) => core.updateSettings(me!, (patch ?? {}) as Partial<Settings>)],
  listActivity: ['admin', (_me, [n]) => core.listActivity(Number(n) || 50)],
  simulatePassage: ['admin', (_me, [deviceId]) => {
    const d = core.listDevices().find((x) => x.id === deviceId) as { channel?: number } | undefined;
    if (!d?.channel) throw new AppError('Qurilma topilmadi');
    return link.simulate(d.channel);
  }],

  telegramStatus: ['admin', () => {
    const s = bot.status();
    return { bot_configured: s.configured, chats: s.chats };
  }],
  telegramTest: ['admin', () => bot.test()],
  telegramContacts: ['admin', () => bot.contacts()],
  setTelegramToken: ['admin', async (me, [token]) => {
    await bot.setToken(String(token ?? ''));
    core.log(me!.id, 'telegram.token_updated');
    return bot.status();
  }],

  desktopStatus: ['admin', () => ({
    version: app.getVersion(),
    dataDir: app.getPath('userData'),
    hardware: core.hardware(),
    link: link.status,
    bot: bot.status(),
    openAtLogin: app.getLoginItemSettings().openAtLogin,
  })],
  listSerialPorts: ['admin', () => TurnstileLink.listPorts()],
  setHardware: ['admin', async (me, [patch]) => {
    const next = core.setHardware(me!, (patch ?? {}) as Partial<HardwareConfig>);
    await link.restart();
    return next;
  }],
  swapChannels: ['admin', (me) => core.swapChannels(me!)],
  setOpenAtLogin: ['admin', (_me, [on]) => app.setLoginItemSettings({ openAtLogin: Boolean(on) })],
  backupNow: ['admin', () => backup(true)],
  openDataFolder: ['admin', () => shell.openPath(app.getPath('userData'))],
  resetData: ['admin', (me) => {
    core.resetData(me!);
    for (const f of readdirSync(backupDir).filter((f) => f.endsWith('.db'))) rmSync(join(backupDir, f), { force: true });
    cloud.push();
  }],
  resetDayData: ['admin', (me, [day]) => {
    core.resetDayData(me!, String(day ?? ''));
    cloud.push();
  }],
};

ipcMain.handle('rpc', async (_e, req: { method: string; args?: unknown[]; token?: string | null }) => {
  try {
    const entry = H[req?.method];
    if (!entry) throw new AppError(`Noma’lum amal: ${req?.method}`);
    const [access, fn] = entry;
    const token = req.token ?? null;
    const me = core.session(token);
    if (access !== 'public' && !me) throw new AppError('Tizimga qayta kiring');
    if (access === 'admin' && me!.role !== 'admin') throw new AppError('Bu amal faqat admin uchun');
    return { ok: true, data: await fn(me, req.args ?? [], token) };
  } catch (err) {
    if (!(err instanceof AppError)) console.error('[rpc]', req?.method, err);
    return { ok: false, error: (err as Error).message ?? 'Xatolik yuz berdi' };
  }
});

core.on('live', (topic) => win?.webContents.send('live', topic));
link.on('status', () => win?.webContents.send('live', 'devices'));

// ------------------------------------------------------------------ window & tray
function iconPath() {
  const p = isDev ? join(__dirname, '..', 'build', 'icon.png') : join(process.resourcesPath, 'icon.png');
  return existsSync(p) ? p : undefined;
}

function showWindow() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1366,
    height: 820,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    backgroundColor: '#09090b',
    title: 'Smart Restroom',
    icon: iconPath(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  win.removeMenu();
  win.once('ready-to-show', () => {
    win?.maximize();
    win?.show();
  });
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') {
      win?.setFullScreen(!win.isFullScreen());
      event.preventDefault();
    } else if (input.key === 'F5') {
      win?.webContents.reload();
      event.preventDefault();
    } else if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) {
      win?.webContents.toggleDevTools();
      event.preventDefault();
    }
  });
  // External links open in the normal browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file:') && !(devUrl && url.startsWith(devUrl))) e.preventDefault();
  });
  // Closing the window keeps counting and the bot running in the tray.
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win?.hide();
    }
  });
  win.on('closed', () => {
    win = null;
  });

  if (devUrl) void win.loadURL(devUrl);
  else void win.loadFile(join(__dirname, '..', 'dist', 'index.html'));
}

function createTray() {
  const icon = iconPath();
  tray = new Tray(icon ? nativeImage.createFromPath(icon).resize({ width: 16, height: 16 }) : nativeImage.createEmpty());
  tray.setToolTip('Smart Restroom — sanash ishlayapti');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Oynani ochish', click: showWindow },
    { type: 'separator' },
    { label: 'Dasturdan chiqish (sanash to‘xtaydi)', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('double-click', showWindow);
}

app.on('second-instance', showWindow);

app.whenReady().then(async () => {
  if (!isDev && core.getKv('autostart_initialised', false) === false) {
    // A cash-desk PC: start with Windows by default (can be turned off in Sozlamalar).
    app.setLoginItemSettings({ openAtLogin: true });
    core.setKv('autostart_initialised', true);
  }
  powerSaveBlocker.start('prevent-app-suspension');
  createTray();
  createWindow();
  await link.restart();
  await bot.restart();
  cloud.start();
  try {
    backup();
  } catch (e) {
    console.error('[backup]', e);
  }
  setInterval(() => {
    try {
      backup();
    } catch (e) {
      console.error('[backup]', e);
    }
  }, 60 * 60_000);
});

app.on('before-quit', () => {
  quitting = true;
  cloud.stop();
  bot.stop();
  void link.stop();
});

app.on('window-all-closed', () => {
  /* stay alive in the tray */
});
