/**
 * POST /api/telegram-bot   (Vercel function)   (Telegram webhook)
 *
 * Answers bot admins 24/7 from the latest snapshot uploaded by the cash-desk PC
 * (api/sync.ts registers this webhook automatically). "Close shift" is queued
 * for the PC; it is refused while the PC is offline.
 */
import { route, staleNote, STALE_MS, type TgUpdate } from '../shared/bot.js';
import { loadCloud, tg, webhookSecret } from './_lib/cloud.js';
import { json, safeEqual } from './_lib/http.js';
import { serviceClient } from './_lib/supabase.js';

const ok = () => json({ ok: true });

async function handle(req: Request): Promise<Response> {
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const db = serviceClient();
  const cloud = await loadCloud(db);
  if (!cloud?.bot_token) return json({ error: 'Bot not configured' }, 503);
  if (!safeEqual(req.headers.get('x-telegram-bot-api-secret-token') ?? '', await webhookSecret(cloud.sync_key_hash))) {
    return json({ error: 'Forbidden' }, 403);
  }

  const update = (await req.json().catch(() => null)) as TgUpdate | null;
  const token = cloud.bot_token;
  // The PC's own reports: there are no shifts any more, so the website's old shifts are not mixed in.
  const snap = cloud.snapshot;
  if (!update) return ok();
  if (!snap) {
    const chat = update.message?.chat.id ?? update.callback_query?.message?.chat.id;
    if (chat) await tg(token, 'sendMessage', { chat_id: chat, text: '⏳ Kassa kompyuteri hali bulutga ulanmagan.' }).catch(() => {});
    return ok();
  }
  const stale = Date.now() - Date.parse(snap.at) >= STALE_MS;

  // Remembering who wrote is not needed for the reply, so it runs alongside it.
  const background: PromiseLike<unknown>[] = [];
  for (const a of route(update, snap)) {
    try {
      if (a.type === 'contact') {
        background.push(db.from('bot_cloud_inbox').insert({ kind: 'contact', payload: { ...a.user, last_seen: new Date().toISOString() } }));
      } else if (a.type === 'send') {
        await tg(token, 'sendMessage', {
          chat_id: a.chatId, text: a.text, parse_mode: 'HTML', disable_web_page_preview: true,
          ...(a.markup ? { reply_markup: a.markup } : {}),
        });
      } else if (a.type === 'answer') {
        await tg(token, 'answerCallbackQuery', { callback_query_id: a.callbackId, text: a.text, show_alert: a.alert });
      } else if (a.type === 'add_admin') {
        // Effective at once here; the PC stores it on its next upload, the website gets it for its own notifications.
        await db.from('bot_cloud_inbox').insert({ kind: 'command', payload: { type: 'add_admin', userId: a.userId, by: a.by, at: new Date().toISOString() } });
        await db.from('bot_cloud').update({ snapshot: { ...snap, admins: [...new Set([...snap.admins, a.userId])] } }).eq('id', 1);
        const { data: web } = await db.from('app_settings').select('telegram_admin_ids').eq('id', 1).maybeSingle();
        const ids = ((web?.telegram_admin_ids as number[] | null) ?? []).map(Number);
        if (web && !ids.includes(a.userId)) await db.from('app_settings').update({ telegram_admin_ids: [...ids, a.userId] }).eq('id', 1);
      } else if (a.type === 'close_shift') {
        if (stale) {
          await tg(token, 'answerCallbackQuery', {
            callback_query_id: a.callbackId, show_alert: true,
            text: `Kassa kompyuteri oflayn — smena yopilmadi.${staleNote(snap).replace(/<[^>]+>/g, '')}`.slice(0, 190),
          });
        } else {
          await db.from('bot_cloud_inbox').insert({ kind: 'command', payload: { type: 'close_shift', shiftId: a.shiftId, by: a.by, at: new Date().toISOString() } });
          await tg(token, 'answerCallbackQuery', { callback_query_id: a.callbackId, text: 'Buyruq yuborildi — smena bir necha soniyada yopiladi' });
        }
      }
    } catch (e) {
      console.error('[telegram-bot]', a.type, e);
    }
  }
  await Promise.allSettled(background);
  return ok();
}

export { handle as POST };
