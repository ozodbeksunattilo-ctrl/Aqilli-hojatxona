/**
 * POST /api/telegram — Telegram webhook. Answers bot admins 24/7 from the latest
 * snapshot uploaded by the cash-desk PC. "Close shift" is queued for the PC.
 * Registered automatically by /api/sync.
 */
import { route, staleNote, STALE_MS, type BotSnapshot, type TgUpdate } from '../shared/bot';
import { configured, K, redis, safeEqual, tg, webhookSecret } from './_lib/cloud';

const ok = () => Response.json({ ok: true });

export async function POST(request: Request) {
  if (!configured()) return Response.json({ error: 'not configured' }, { status: 503 });
  const header = request.headers.get('x-telegram-bot-api-secret-token') ?? '';
  if (!safeEqual(header, await webhookSecret())) return Response.json({ error: 'forbidden' }, { status: 403 });

  const update = (await request.json().catch(() => null)) as TgUpdate | null;
  const [rawSnap, token] = await Promise.all([redis<string | null>(['GET', K.snapshot]), redis<string | null>(['GET', K.token])]);
  if (!update || !token) return ok();

  if (!rawSnap) {
    const chat = update.message?.chat.id ?? update.callback_query?.message?.chat.id;
    if (chat) await tg(token, 'sendMessage', { chat_id: chat, text: '⏳ Kassa kompyuteri hali bulutga ulanmagan.' }).catch(() => {});
    return ok();
  }
  const snap = JSON.parse(rawSnap) as BotSnapshot;
  const stale = Date.now() - Date.parse(snap.at) >= STALE_MS;

  for (const a of route(update, snap)) {
    try {
      if (a.type === 'contact') {
        await redis(['HSET', K.contacts, String(a.user.id), JSON.stringify({ ...a.user, last_seen: new Date().toISOString() })]);
      } else if (a.type === 'send') {
        await tg(token, 'sendMessage', { chat_id: a.chatId, text: a.text, parse_mode: 'HTML', disable_web_page_preview: true, ...(a.markup ? { reply_markup: a.markup } : {}) });
      } else if (a.type === 'answer') {
        await tg(token, 'answerCallbackQuery', { callback_query_id: a.callbackId, text: a.text, show_alert: a.alert });
      } else if (a.type === 'close_shift') {
        if (stale) {
          await tg(token, 'answerCallbackQuery', {
            callback_query_id: a.callbackId, show_alert: true,
            text: `Kassa kompyuteri oflayn — smena yopilmadi.${staleNote(snap).replace(/<[^>]+>/g, '')}`.slice(0, 190),
          });
        } else {
          await redis(['RPUSH', K.commands, JSON.stringify({ type: 'close_shift', shiftId: a.shiftId, by: a.by, at: new Date().toISOString() })]);
          await tg(token, 'answerCallbackQuery', { callback_query_id: a.callbackId, text: 'Buyruq yuborildi — smena bir necha soniyada yopiladi' });
        }
      }
    } catch (e) {
      console.error('[telegram]', a.type, e);
    }
  }
  return ok();
}
