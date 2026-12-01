/**
 * Shared helpers for the 24/7 Telegram cloud (Vercel functions).
 * Storage: Upstash Redis over its REST API (Vercel → Storage → Upstash for Redis
 * sets KV_REST_API_URL / KV_REST_API_TOKEN automatically).
 */

const REDIS_URL = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL ?? '';
const REDIS_TOKEN = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN ?? '';
export const SYNC_KEY = process.env.SYNC_KEY ?? '';

export const K = {
  snapshot: 'sr:snapshot',
  token: 'sr:bot_token',
  commands: 'sr:commands',
  contacts: 'sr:contacts',
  webhook: 'sr:webhook',
} as const;

export const configured = () => Boolean(REDIS_URL && REDIS_TOKEN && SYNC_KEY);

type Cmd = (string | number)[];

export async function redis<T = unknown>(cmd: Cmd): Promise<T> {
  const res = await fetch(REDIS_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${REDIS_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
  });
  const data = (await res.json()) as { result?: T; error?: string };
  if (!res.ok || data.error) throw new Error(`redis: ${data.error ?? res.status}`);
  return data.result as T;
}

/** Runs the commands atomically (MULTI/EXEC). */
export async function redisTx(cmds: Cmd[]): Promise<unknown[]> {
  const res = await fetch(`${REDIS_URL}/multi-exec`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${REDIS_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmds),
  });
  const data = (await res.json()) as { result?: unknown; error?: string }[] | { error: string };
  if (!res.ok || !Array.isArray(data)) throw new Error(`redis tx: ${(data as { error?: string }).error ?? res.status}`);
  return data.map((r) => r.result);
}

export async function sha256hex(text: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Telegram's webhook secret header value, derived from SYNC_KEY. */
export const webhookSecret = async () => (await sha256hex(`telegram:${SYNC_KEY}`)).slice(0, 48);

export function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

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
