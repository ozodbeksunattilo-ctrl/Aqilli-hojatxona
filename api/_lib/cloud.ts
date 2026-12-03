// Shared helpers for the 24/7 desktop bot: api/sync.ts (PC uploads) and api/telegram-bot.ts (webhook).
import type { SupabaseClient } from '@supabase/supabase-js';
import { addDays, dayOf } from '../../electron/time.js';
import type { BotSnapshot } from '../../shared/bot.js';
import { createReports, daysFromShifts, mergeReportData, reportFrom, type ReportData, type ReportShift } from '../../shared/reports.js';

export interface CloudRow {
  sync_key_hash: string;
  snapshot: BotSnapshot | null;
  bot_token: string | null;
  webhook: string | null;
}

export async function loadCloud(db: SupabaseClient): Promise<CloudRow | null> {
  const { data, error } = await db.from('bot_cloud').select('sync_key_hash, snapshot, bot_token, webhook').eq('id', 1).maybeSingle();
  if (error) throw new Error(error.message);
  return data as CloudRow | null;
}

export async function sha256hex(text: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Telegram's webhook secret header value, derived from the stored sync key hash. */
export const webhookSecret = async (syncKeyHash: string) => (await sha256hex(`telegram:${syncKeyHash}`)).slice(0, 48);

/** Default x-dispatch-secret for /api/telegram-dispatch (stored in app_private.config on the database side). */
export const dispatchSecret = async (syncKeyHash: string) => (await sha256hex(`dispatch:${syncKeyHash}`)).slice(0, 48);

export async function tg<T = unknown>(token: string, method: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string };
  if (!data.ok) throw new Error(data.description ?? `Telegram HTTP ${res.status}`);
  return data.result as T;
}

/**
 * The bot snapshot with the website's shifts (Supabase) added to the cash-desk PC's own,
 * so 📊 Bugun, 📅 Hisobot, 👥 Xodimlar … count shifts from both places.
 */
export async function withWebsiteShifts(db: SupabaseClient, snap: BotSnapshot, now = Date.now()): Promise<BotSnapshot> {
  // A day early so the UTC cut-off never drops a shift of the first business day.
  const from = addDays(reportFrom(dayOf(new Date(now), snap.timezone)), -1);
  const settings = await db.from('app_settings').select('business_name, system_mode').eq('id', 1).maybeSingle();
  // Like the website's dashboard: demo mode shows demo shifts, production mode the real ones.
  const demo = settings.data?.system_mode === 'demo';
  const [shifts, profiles] = await Promise.all([
    db.from('shifts').select('id, employee_id, start_time, end_time, status, male_count, female_count')
      .eq('is_demo', demo).gte('start_time', `${from}T00:00:00Z`).order('start_time', { ascending: false }).limit(2000),
    db.from('profiles').select('id, full_name, is_active').eq('role', 'employee'),
  ]);
  if (shifts.error || profiles.error) {
    console.error('[cloud] website shifts unavailable', shifts.error ?? profiles.error);
    return snap;
  }
  const names = new Map((profiles.data ?? []).map((p) => [p.id as string, p.full_name as string]));
  const webShifts: ReportShift[] = (shifts.data ?? []).map((s) => ({
    id: s.id, employee_id: s.employee_id, employee_name: names.get(s.employee_id) ?? '—', start_time: s.start_time,
    end_time: s.end_time, status: s.status, male: s.male_count, female: s.female_count,
  }));
  const pc: ReportData = snap.data ?? { timezone: snap.timezone, business: '', shifts: [], days: [], employees: [] };
  const merged = mergeReportData(pc, {
    timezone: snap.timezone,
    business: (settings.data?.business_name as string | undefined) ?? '',
    shifts: webShifts,
    days: daysFromShifts(webShifts, snap.timezone),
    employees: (profiles.data ?? []).map((p) => ({ id: p.id, name: p.full_name, is_active: p.is_active })),
  });
  const reports = createReports(merged, now);
  return {
    ...snap,
    texts: { ...reports.views(), device: snap.texts.device },
    employeeTexts: reports.employeeTexts(),
    employees: merged.employees.filter((e) => e.is_active).map((e) => ({ id: e.id, name: e.name })),
  };
}
