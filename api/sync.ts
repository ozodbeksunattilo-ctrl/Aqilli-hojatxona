/**
 * /api/sync — the cash-desk PC uploads its bot snapshot every few seconds.
 *
 *   POST  Authorization: Bearer <SYNC_KEY>   { snapshot, token, ensure_webhook? }
 *         → { ok, commands: [...], contacts: [...] }   (queued by the webhook, handed over once)
 *   GET   → { ok }   health check
 *
 * Registers the Telegram webhook (/api/telegram-bot) when the URL or bot token changes,
 * or when the PC asks for it after it has been polling itself.
 */
import type { BotSnapshot } from '../shared/bot.js';
import { loadCloud, sha256hex, tg, webhookSecret } from './_lib/cloud.js';
import { json, safeEqual } from './_lib/http.js';
import { serviceClient } from './_lib/supabase.js';

async function handle(req: Request): Promise<Response> {
  if (req.method === 'GET') return json({ ok: true, service: 'smart-restroom-cloud' });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const db = serviceClient();
  const cloud = await loadCloud(db);
  if (!cloud) return json({ error: 'Bulut sozlanmagan (bot_cloud jadvali bo‘sh)' }, 503);

  const auth = req.headers.get('authorization') ?? '';
  const key = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  if (!key || !safeEqual(await sha256hex(key), cloud.sync_key_hash)) return json({ error: 'Sinxron kalit noto‘g‘ri' }, 401);

  const body = (await req.json().catch(() => null)) as { snapshot?: BotSnapshot; token?: string; ensure_webhook?: boolean } | null;
  const snap = body?.snapshot;
  const token = String(body?.token ?? '').trim();
  if (!snap || snap.v !== 1 || !token) return json({ error: 'snapshot va token kerak' }, 400);

  const host = req.headers.get('x-forwarded-host') ?? new URL(req.url).host;
  const url = `https://${host}/api/telegram-bot`;
  const fingerprint = `${url}|${await sha256hex(token)}`;
  if (cloud.webhook !== fingerprint || body?.ensure_webhook) {
    try {
      await tg(token, 'setWebhook', {
        url, secret_token: await webhookSecret(cloud.sync_key_hash),
        allowed_updates: ['message', 'callback_query'], max_connections: 10,
      });
    } catch (e) {
      return json({ error: `Telegram webhookni qabul qilmadi: ${(e as Error).message}` }, 502);
    }
  }

  // Hand over (and remove) what the webhook queued since the last upload.
  const { data: inbox } = await db.from('bot_cloud_inbox').delete().gte('id', 0).select('kind, payload').order('id');
  const rows = (inbox ?? []) as { kind: string; payload: unknown }[];

  // Admins added in the bot are in the PC's list only after it has run the command: keep them
  // (and the ones already in the cloud copy) so they are not locked out for an upload or two.
  const added = rows.flatMap((r) => {
    const p = r.payload as { type?: string; userId?: number };
    return r.kind === 'command' && p.type === 'add_admin' && p.userId ? [p.userId] : [];
  });
  const admins = [...new Set([...snap.admins, ...(cloud.snapshot?.admins ?? []), ...added])];

  const { error } = await db.from('bot_cloud')
    .update({ snapshot: { ...snap, admins }, bot_token: token, webhook: fingerprint, updated_at: new Date().toISOString() })
    .eq('id', 1);
  if (error) return json({ error: error.message }, 500);
  return json({
    ok: true,
    commands: rows.filter((r) => r.kind === 'command').map((r) => r.payload),
    contacts: rows.filter((r) => r.kind === 'contact').map((r) => r.payload),
  });
}

export { handle as GET, handle as POST };
