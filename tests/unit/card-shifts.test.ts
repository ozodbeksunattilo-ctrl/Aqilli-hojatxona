import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { Core } from '../../electron/core';
import { openDatabase } from '../../electron/db';
import { TelegramBot } from '../../electron/telegram';
import type { TurnstileLink } from '../../electron/turnstile';
import { segmentCardShifts, type RawShiftEvent } from '../../shared/cardShifts';

const NAMES: Record<string, string> = {
  '04F01A52': 'Baxrom Turayev',
  '0EA33F09': 'Javoxir Normatov',
  '0EA44302': 'Javoxir Normatov',
  '01020304': 'Telefon',
  ADC3EDAF: 'Test',
};

function ev(id: number, day: string, card_no: string | null, gender: 'male' | 'female' = 'male', hour = 10): RawShiftEvent {
  return { id, day, hour, gender, card_no, attribution: 'unassigned', source: 'hardware' };
}

function makeBatch(startId: number, day: string, card: string, male: number, female: number, hour = 10): RawShiftEvent[] {
  const out: RawShiftEvent[] = [];
  let id = startId;
  for (let i = 0; i < male; i++) out.push(ev(id++, day, card, 'male', hour));
  for (let i = 0; i < female; i++) out.push(ev(id++, day, card, 'female', hour));
  return out;
}

describe('card-based shift segmentation', () => {
  it('separates two employees mixed on the same day into yesterday and today', () => {
    const events = [
      ...makeBatch(1, '2026-12-26', '04F01A52', 319, 83, 2),
      ...makeBatch(500, '2026-12-26', '0EA33F09', 200, 30, 10),
      ...makeBatch(800, '2026-12-26', '0EA44302', 35, 6, 11),
    ];
    const res = segmentCardShifts(events, NAMES);

    const d25 = res.dayTotals.find((d) => d.day === '2026-12-25');
    const d26 = res.dayTotals.find((d) => d.day === '2026-12-26');
    expect([d25?.male, d25?.female, d25?.owner]).toEqual([319, 83, 'Baxrom Turayev']);
    expect([d26?.male, d26?.female, d26?.owner]).toEqual([235, 36, 'Javoxir Normatov']);

    const c25 = res.cardDays.filter((c) => c.day === '2026-12-25');
    const c26 = res.cardDays.filter((c) => c.day === '2026-12-26');
    expect(c25.map((c) => [c.name, c.total])).toEqual([['Baxrom Turayev', 402]]);
    expect(c26.map((c) => [c.card_no, c.name, c.total])).toEqual([
      ['0EA33F09', 'Javoxir Normatov', 230],
      ['0EA44302', 'Javoxir Normatov', 41],
    ]);
  });

  it('switches after 5 total swipes even when not consecutive', () => {
    const events: RawShiftEvent[] = [
      ev(1, '2026-12-25', '04F01A52', 'male', 9),
      ev(2, '2026-12-26', '0EA33F09', 'male', 8), // Javoxir 1
      ev(3, '2026-12-26', '04F01A52', 'female', 8), // Baxrom stays in Dec 25
      ev(4, '2026-12-26', '0EA44302', 'male', 8), // Javoxir 2 (second card, same owner)
      ev(5, '2026-12-26', '04F01A52', 'male', 8), // Baxrom stays in Dec 25
      ev(6, '2026-12-26', '0EA33F09', 'female', 9), // Javoxir 3
      ev(7, '2026-12-26', '0EA33F09', 'male', 9), // Javoxir 4
      ev(8, '2026-12-26', '04F01A52', 'male', 9), // Baxrom stays in Dec 25
      ev(9, '2026-12-26', '0EA44302', 'female', 9), // Javoxir 5 -> SWITCH!
      ev(10, '2026-12-26', '0EA33F09', 'male', 10), // Javoxir 6
    ];
    const res = segmentCardShifts(events, NAMES);

    const d25 = res.dayTotals.find((d) => d.day === '2026-12-25');
    const d26 = res.dayTotals.find((d) => d.day === '2026-12-26');
    expect([d25?.male, d25?.female, d25?.owner]).toEqual([3, 1, 'Baxrom Turayev']);
    expect([d26?.male, d26?.female, d26?.owner]).toEqual([4, 2, 'Javoxir Normatov']);
  });

  it('does not switch when the other card has fewer than 5 swipes', () => {
    const events: RawShiftEvent[] = [
      ev(1, '2026-12-26', '04F01A52', 'male', 9),
      ev(2, '2026-12-26', '04F01A52', 'female', 9),
      ev(3, '2026-12-26', '0EA33F09', 'male', 10),
      ev(4, '2026-12-26', '0EA33F09', 'male', 10),
      ev(5, '2026-12-26', '0EA33F09', 'male', 10),
      ev(6, '2026-12-26', '0EA33F09', 'male', 10), // only 4
    ];
    const res = segmentCardShifts(events, NAMES);

    expect(res.currentShift).toEqual({ owner: 'Baxrom Turayev', shiftDay: '2026-12-26' });
    const d26 = res.dayTotals.find((d) => d.day === '2026-12-26');
    expect([d26?.male, d26?.female, d26?.owner]).toEqual([1, 1, 'Baxrom Turayev']);
    expect(res.dayTotals.find((d) => d.day === '2026-12-25')).toBeUndefined();
  });

  it('ignores stray cards on a day owned by a confirmed shift', () => {
    const events: RawShiftEvent[] = [
      ...makeBatch(1, '2026-12-25', '04F01A52', 10, 2, 12),
      ev(20, '2026-12-26', '01020304', 'male', 7), // stray Telefon swipe
      ev(21, '2026-12-26', 'ADC3EDAF', 'female', 7), // stray Test swipe
      ...makeBatch(30, '2026-12-26', '0EA33F09', 5, 1, 9),
    ];
    const res = segmentCardShifts(events, NAMES);

    const d26 = res.dayTotals.find((d) => d.day === '2026-12-26');
    expect([d26?.male, d26?.female, d26?.owner]).toEqual([5, 1, 'Javoxir Normatov']);
    expect(res.cardDays.filter((c) => c.day === '2026-12-26').map((c) => c.name)).toEqual(['Javoxir Normatov']);
  });

  it('keeps overnight shifts intact without mixing across 3 days', () => {
    const events: RawShiftEvent[] = [
      ...makeBatch(1, '2026-12-24', '04F01A52', 100, 0, 14),
      ...makeBatch(200, '2026-12-25', '04F01A52', 30, 0, 3),
      ...makeBatch(300, '2026-12-25', '0EA33F09', 200, 0, 14),
      ...makeBatch(600, '2026-12-26', '0EA33F09', 40, 0, 3),
      ...makeBatch(700, '2026-12-26', '04F01A52', 5, 0, 9),
    ];
    const res = segmentCardShifts(events, NAMES);

    expect(res.dayTotals.map((d) => [d.day, d.owner, d.male])).toEqual([
      ['2026-12-24', 'Baxrom Turayev', 130],
      ['2026-12-25', 'Javoxir Normatov', 240],
      ['2026-12-26', 'Baxrom Turayev', 5],
    ]);
  });

  it('does not corrupt yesterday when two switches happen on the same day', () => {
    const events: RawShiftEvent[] = [
      ...makeBatch(1, '2026-12-25', '0EA33F09', 10, 0, 10),
      ...makeBatch(20, '2026-12-26', '04F01A52', 8, 0, 9),
      ...makeBatch(40, '2026-12-26', '0EA33F09', 5, 0, 18),
    ];
    const res = segmentCardShifts(events, NAMES);

    const d25 = res.dayTotals.find((d) => d.day === '2026-12-25');
    const d26 = res.dayTotals.find((d) => d.day === '2026-12-26');
    expect([d25?.owner, d25?.male]).toEqual(['Javoxir Normatov', 10]);
    expect([d26?.owner, d26?.male]).toEqual(['Javoxir Normatov', 5]);
  });
});

describe('core integration with card shifts', () => {
  it('shows only the current shift owner in todaySummary, cardStats, and Telegram report', () => {
    const core = new Core(openDatabase(':memory:'));
    core.setControllerCardNames('CTRL-1', NAMES);
    const link = Object.assign(new EventEmitter(), {
      status: { mode: 'lan', connected: true, port: '192.168.1.10', firmware: 'Dahua', lastMessageAt: null, error: null },
    });
    const bot = new TelegramBot(core, link as unknown as TurnstileLink);
    const today = core.today();

    // Baxrom works first (4 male, 2 female)
    for (let i = 0; i < 4; i++) core.ingestPassage({ channel: 1, eventId: `b-m-${i}`, source: 'hardware', cardNo: '04F01A52' });
    for (let i = 0; i < 2; i++) core.ingestPassage({ channel: 2, eventId: `b-f-${i}`, source: 'hardware', cardNo: '04F01A52' });

    // Javoxir takes over with 5 swipes (3 male, 2 female across two cards)
    for (let i = 0; i < 3; i++) core.ingestPassage({ channel: 1, eventId: `j-m-${i}`, source: 'hardware', cardNo: '0EA33F09' });
    for (let i = 0; i < 2; i++) core.ingestPassage({ channel: 2, eventId: `j-f-${i}`, source: 'hardware', cardNo: '0EA44302' });

    const summary = core.todaySummary();
    expect([summary.male, summary.female, summary.total]).toEqual([3, 2, 5]);

    const todayCards = core.cardStats(today, today);
    expect(todayCards).toEqual([
      { card_no: '0EA33F09, 0EA44302', name: 'Javoxir Normatov', male: 3, female: 2, total: 5 },
    ]);

    const tg = bot.dayText(today);
    expect(tg).toContain('Jami: <b>5</b>');
    expect(tg).toContain('Javoxir Normatov');
    expect(tg).not.toContain('Baxrom Turayev');
  });

  it('resetDayData deletes only the selected effective shift day without losing the current day', () => {
    const core = new Core(openDatabase(':memory:'));
    const admin = core.signIn('admin', 'admin123').profile;
    core.setControllerCardNames('CTRL-1', NAMES);

    const ins = core.db.prepare(
      'INSERT INTO events (event_id, shift_id, device_id, gender, occurred_at, day, hour, source, attribution, card_no) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    // Both inserted on 2026-12-26; segmentation puts Baxrom on 2026-12-25 and Javoxir on 2026-12-26
    for (let i = 0; i < 6; i++) ins.run(`b-${i}`, 'MEN-001', 'male', `2026-12-26T0${i}:00:00+05:00`, '2026-12-26', i, 'hardware', 'unassigned', '04F01A52');
    for (let i = 0; i < 5; i++) ins.run(`j-${i}`, 'WOMEN-001', 'female', `2026-12-26T1${i}:00:00+05:00`, '2026-12-26', 10 + i, 'hardware', 'unassigned', '0EA33F09');

    core.resetDayData(admin, '2026-12-25');

    expect(core.dayTotals('2026-12-24', '2026-12-26')).toEqual([
      { day: '2026-12-26', male: 0, female: 5, unassigned: 5 },
    ]);
    expect(core.cardStats('2026-12-26', '2026-12-26')).toEqual([
      { card_no: '0EA33F09', name: 'Javoxir Normatov', male: 0, female: 5, total: 5 },
    ]);
  });
});
