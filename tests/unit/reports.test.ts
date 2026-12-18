import { describe, expect, it } from 'vitest';
import { createReports, daysFromShifts, mergeReportData, type ReportData } from '../../shared/reports';

const tz = 'Asia/Tashkent';
const now = Date.parse('2026-12-03T18:30:00Z'); // 23:30 in Tashkent

const pc: ReportData = {
  timezone: tz, business: 'Smart Restroom',
  shifts: [{ id: 'p1', employee_id: 'pc-1', employee_name: '1-smena', start_time: '2026-12-03T03:00:00Z', end_time: '2026-12-03T11:00:00Z', status: 'completed', male: 30, female: 20 }],
  days: [{ day: '2026-12-03', male: 32, female: 20, unassigned: 2 }],
  employees: [{ id: 'pc-1', name: '1-smena', is_active: true }, { id: 'pc-2', name: '2-smena', is_active: true }],
};

const webShifts = [{ id: 'w1', employee_id: 'web-2', employee_name: '2-smena', start_time: '2026-12-03T12:00:00Z', end_time: null, status: 'active', male: 4, female: 1 }];
const web: ReportData = {
  timezone: tz, business: '', shifts: webShifts, days: daysFromShifts(webShifts, tz),
  employees: [{ id: 'web-2', name: '2-smena', is_active: true }],
};

describe('bot reports from the cash-desk PC and the website', () => {
  const merged = mergeReportData(pc, web);
  const views = createReports(merged, now).views();

  it('counts shifts and visitors from both places for today', () => {
    expect(views.today).toContain('Smenalar (2 ta)');
    expect(views.today).toContain('Jami: <b>57</b>');
    // No shifts any more: passes outside a shift are normal and not flagged.
    expect(views.today).not.toContain('Smenasiz');
  });

  it('lists visitors per card for the day and the month', () => {
    const cards: ReportData = {
      ...pc, shifts: [],
      cards: [
        { day: '2026-12-03', card_no: '0EA43B02', name: 'Baxrom Torayev', male: 3, female: 1 },
        { day: '2026-12-02', card_no: '0EA43B02', name: 'Baxrom Torayev', male: 2, female: 0 },
        // a second card of the same person is added to the same line
        { day: '2026-12-03', card_no: '0EA44002', name: 'Baxrom Torayev', male: 1, female: 0 },
      ],
    };
    const v = createReports(cards, now).views();
    expect(v.today).toContain('💳 <b>Baxrom Torayev</b> — 5 kishi (🚹 4 · 🚺 1)');
    expect(v.today).not.toContain('Smenalar');
    expect(v.month).toContain('💳 <b>Baxrom Torayev</b> — 7 kishi');
  });

  it('treats employees with the same name as one person', () => {
    expect(merged.employees.map((e) => e.id)).toEqual(['pc-1', 'pc-2']);
    expect(views.employees).toContain('🟢 <b>2-smena</b> — smenada');
    expect(createReports(merged, now).employeeTexts()['pc-2']).toContain('1 smena');
  });

  it('shows the website shift as the active one', () => {
    expect(views.active).toContain('Hozirgi smena');
    expect(views.active).toContain('2-smena');
    expect(views.recent).toContain('1-smena');
  });
});
