/**
 * /api/sync — the cash-desk PC uploads its bot snapshot every few seconds.
 *
 *   POST  Authorization: Bearer <SYNC_KEY>   { snapshot, token }
 *         → { ok, commands: [...], contacts: [...] }   (queued by the webhook, handed over once)
 *   GET   → { ok, configured }   health check for the desktop settings screen
 *
 * The first upload (and any token change) registers the Telegram webhook to /api/telegram.
 */
import type { BotSnapshot } from '../shared/bot';
import { configured, K, redis, redisTx, safeEqual, sha256hex, SYNC_KEY, tg, webhookSecret } from './_lib/cloud';

export function GET() {
  return Response.json({ ok: true, service: 'smart-restroom-cloud', configured: configured() });
}

export async function POST(request: Request) {
  if (!configured()) {
    return Response.json({ error: 'Bulut sozlanmagan: Vercelda SYNC_KEY va Upstash Redis ulanishi kerak' }, { status: 503 });
  }
  const auth = request.headers.get('authorization') ?? '';
  if (!safeEqual(auth, `Bearer ${SYNC_KEY}`)) return Response.json({ error: 'Sinxron kalit noto‘g‘ri' }, { status: 401 });

  const body = (await request.json().catch(() => null)) as { snapshot?: BotSnapshot; token?: string } | null;
  const snap = body?.snapshot;
  const token = String(body?.token ?? '').trim();
  if (!snap || snap.v !== 1 || !token) return Response.json({ error: 'snapshot va token kerak' }, { status: 400 });

  // Register the webhook when the deployment URL or the bot token changes.
  const host = request.headers.get('x-forwarded-host') ?? new URL(request.url).host;
  const url = `https://${host}/api/telegram`;
  const fingerprint = `${url}|${await sha256hex(token)}`;
  const current = await redis<string | null>(['GET', K.webhook]);
  if (current !== fingerprint) {
    try {
      await tg(token, 'setWebhook', { url, secret_token: await webhookSecret(), allowed_updates: ['message', 'callback_query'], max_connections: 10 });
      await tg(token, 'deleteMyCommands', {}).catch(() => {});
    } catch (e) {
      return Response.json({ error: `Telegram webhookni qabul qilmadi: ${(e as Error).message}` }, { status: 502 });
    }
  }

  const [, , , commands, , contacts] = await redisTx([
    ['SET', K.snapshot, JSON.stringify(snap)],
    ['SET', K.token, token],
    ['SET', K.webhook, fingerprint],
    ['LRANGE', K.commands, 0, -1],
    ['DEL', K.commands],
    ['HGETALL', K.contacts],
    ['DEL', K.contacts],
  ]);

  const pairs = (contacts as string[] | null) ?? [];
  const contactList = [];
  for (let i = 1; i < pairs.length; i += 2) contactList.push(JSON.parse(pairs[i]));
  return Response.json({
    ok: true,
    commands: ((commands as string[] | null) ?? []).map((c) => JSON.parse(c)),
    contacts: contactList,
  });
}
