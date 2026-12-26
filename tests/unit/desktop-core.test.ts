/**
 * Desktop app core: shifts, passage counting and Telegram texts on a real
 * (in-memory) SQLite database via node:sqlite.
 */
import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { Core } from '../../electron/core';
import { openDatabase } from '../../electron/db';
import { TelegramBot } from '../../electron/telegram';
import type { TurnstileLink } from '../../electron/turnstile';

function setup() {
  const core = new Core(openDatabase(':memory:'));
  const admin = core.signIn('admin', 'admin123').profile;
  core.createEmployee(admin, { username: 'asqar', full_name: 'Asqar Karimov', password: 'asqar12345' });
  core.createEmployee(admin, { username: 'bekzod', full_name: 'Bekzod Aliyev', password: 'bekzod12345' });
  const asqar = core.signIn('asqar', 'asqar12345').profile;
  const bekzod = core.signIn('bekzod', 'bekzod12345').profile;
  const link = Object.assign(new EventEmitter(), { status: { mode: 'serial', connected: true, port: 'COM3', firmware: '1.0', lastMessageAt: null, error: null } });
  const bot = new TelegramBot(core, link as unknown as TurnstileLink);
  return { core, admin, asqar, bekzod, bot };
}

describe('desktop core', () => {
  it('seeds an admin with the default password and two turnstiles', () => {
    const { core } = setup();
    expect(core.defaultAdminPassword()).toBe(true);
    expect(core.listDevices().map((d) => [d.id, d.restroom_type])).toEqual([['MEN-001', 'male'], ['WOMEN-001', 'female']]);
  });

  it('rejects a wrong password and checks sessions', () => {
    const { core } = setup();
    expect(() => core.signIn('admin', 'nope')).toThrow();
    const { token } = core.signIn('admin', 'admin123');
    expect(core.session(token)?.username).toBe('admin');
    core.signOut(token);
    expect(core.session(token)).toBeNull();
  });

  it('counts passages into the active shift exactly once', () => {
    const { core, asqar } = setup();
    expect(core.ingestPassage({ channel: 1, eventId: 'a-1', source: 'hardware' })).toBe('counted');
    const shift = core.startShift(asqar);
    core.ingestPassage({ channel: 1, eventId: 'a-2', source: 'hardware' });
    core.ingestPassage({ channel: 2, eventId: 'a-3', source: 'hardware' });
    expect(core.ingestPassage({ channel: 2, eventId: 'a-3', source: 'hardware' })).toBe('duplicate');
    const done = core.endShift(asqar, shift.id);
    expect([done.male_count, done.female_count, done.total_count]).toEqual([1, 1, 2]);
    const today = core.todaySummary();
    expect([today.male, today.female, today.total, today.unassigned]).toEqual([2, 1, 3, 1]);
  });

  it('allows only one shared shift and lets an admin close it', () => {
    const { core, admin, asqar, bekzod } = setup();
    const s = core.startShift(asqar);
    expect(() => core.startShift(bekzod)).toThrow(/Asqar Karimov/);
    expect(core.endShift(admin, s.id).end_reason).toBe('admin_forced');
    expect(() => core.endShift(asqar, s.id)).toThrow();
    expect(core.startShift(bekzod).employee_name).toBe('Bekzod Aliyev');
  });

  it('deletes only the selected day data', () => {
    const { core, admin, asqar } = setup();
    const shift = core.startShift(asqar);
    core.ingestPassage({ channel: 1, eventId: 'day-25', source: 'hardware' });
    core.db.prepare('UPDATE shifts SET start_day = ? WHERE id = ?').run('2026-12-25', shift.id);
    core.db.prepare("UPDATE events SET day = '2026-12-25' WHERE event_id = 'day-25'").run();
    core.endShift(asqar, shift.id);

    core.resetDayData(admin, '2026-12-25');
    expect(core.todaySummary().total).toBe(0);
    expect(core.listShifts(admin, { from: '2026-12-25', to: '2026-12-25' })).toEqual([]);
    expect(core.db.prepare("SELECT COUNT(*) AS n FROM events WHERE day = '2026-12-25'").get()).toEqual({ n: 0 });
  });

  it('does not count a disabled turnstile', () => {
    const { core, admin } = setup();
    core.updateDevice(admin, 'WOMEN-001', { status: 'disabled' });
    expect(core.ingestPassage({ channel: 2, eventId: 'x', source: 'hardware' })).toBe('rejected');
    expect(core.todaySummary().total).toBe(0);
  });

  it('swaps adapter inputs', () => {
    const { core, admin } = setup();
    core.swapChannels(admin);
    core.ingestPassage({ channel: 1, eventId: 'x', source: 'hardware' });
    expect(core.todaySummary().female).toBe(1);
  });

  it('builds Uzbek Telegram texts with every shift of the day', () => {
    const { core, asqar, bekzod, bot } = setup();
    const s1 = core.startShift(asqar);
    core.ingestPassage({ channel: 1, eventId: 'p1', source: 'hardware' });
    const ended = core.endShift(asqar, s1.id);
    core.startShift(bekzod);
    core.ingestPassage({ channel: 2, eventId: 'p2', source: 'hardware' });

    expect(bot.shiftStartedText(s1)).toContain('Asqar Karimov');
    const endText = bot.shiftEndedText(ended);
    expect(endText).toContain('Smena yopildi');
    expect(endText).toContain('Ishladi');
    const day = bot.dayText(core.today());
    expect(day).toContain('Smenalar (2 ta)');
    expect(day).toContain('Asqar Karimov');
    expect(day).toContain('Bekzod Aliyev');
    expect(day).toContain('hozir ishlayapti');
  });
});

describe('first start', () => {
  it('creates one admin and three shift accounts, with no built-in Telegram admins', () => {
    const core = new Core(openDatabase(':memory:'));
    const users = core.db.prepare('SELECT username, role FROM users ORDER BY username').all();
    expect(users).toEqual([
      { username: 'admin', role: 'admin' },
      { username: 'smena1', role: 'employee' },
      { username: 'smena2', role: 'employee' },
      { username: 'smena3', role: 'employee' },
    ]);
    expect(core.settings().telegram_admin_ids).toEqual([]);
  });
});
