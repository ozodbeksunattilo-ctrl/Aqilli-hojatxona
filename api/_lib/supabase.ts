// Server-only helpers for the Vercel functions. The service role key never leaves the server.
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const env = (name: string) => process.env[name] ?? '';

// The Vercel ↔ Supabase integration provides SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY.
const url = () => env('SUPABASE_URL') || env('NEXT_PUBLIC_SUPABASE_URL');
const anonKey = () => env('SUPABASE_ANON_KEY') || env('NEXT_PUBLIC_SUPABASE_ANON_KEY');

export function serviceClient(): SupabaseClient {
  const key = env('SUPABASE_SERVICE_ROLE_KEY');
  if (!url() || !key) throw new Error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are not configured');
  return createClient(url(), key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** Caller-scoped client: queries run with the caller's JWT and RLS. */
export function userClient(req: Request): SupabaseClient {
  return createClient(url(), anonKey(), {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/** Authorised Telegram user IDs: Settings → Telegram plus the TELEGRAM_ADMIN_IDS variable. */
export async function telegramAdminIds(db: SupabaseClient): Promise<number[]> {
  const { data } = await db.from('app_settings').select('telegram_admin_ids').eq('id', 1).single();
  const fromEnv = env('TELEGRAM_ADMIN_IDS')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n > 0);
  return [...new Set([...((data?.telegram_admin_ids as number[] | null) ?? []).map(Number), ...fromEnv])];
}
