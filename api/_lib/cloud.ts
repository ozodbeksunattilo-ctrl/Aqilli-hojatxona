// Shared helpers for the 24/7 desktop bot: api/sync.ts (PC uploads) and api/telegram-bot.ts (webhook).
import type { SupabaseClient } from '@supabase/supabase-js';
import type { BotSnapshot } from '../../shared/bot.js';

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
