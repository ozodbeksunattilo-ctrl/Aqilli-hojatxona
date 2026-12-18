/**
 * POST /api/kassa   (Vercel function)   (called by the admin web UI with the user's JWT)
 *
 * What the cash-desk PC counted, from the snapshot it uploads every 10 s (api/sync.ts):
 *   → { at, timezone, activeShift, days, cards, device }
 * The PC's own SQLite is the source; this is a read-only mirror for viewing from elsewhere.
 */
import { loadCloud } from './_lib/cloud.js';
import { corsHeaders, json } from './_lib/http.js';
import { serviceClient, userClient } from './_lib/supabase.js';

async function handle(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const { data: who, error: whoErr } = await userClient(req).auth.getUser();
  if (whoErr || !who.user) return json({ error: 'Not authenticated' }, 401);
  const db = serviceClient();
  const { data: caller } = await db.from('profiles').select('role, is_active').eq('id', who.user.id).single();
  if (!caller || caller.role !== 'admin' || !caller.is_active) return json({ error: 'Administrator access required' }, 403);

  const snap = (await loadCloud(db))?.snapshot;
  if (!snap) return json({ at: null });
  return json({
    at: snap.at,
    timezone: snap.timezone,
    activeShift: snap.activeShift,
    days: snap.data?.days ?? [],
    cards: snap.data?.cards ?? [],
    recent: snap.recent ?? [],
    device: snap.texts.device,
  });
}

export { handle as OPTIONS, handle as POST };
