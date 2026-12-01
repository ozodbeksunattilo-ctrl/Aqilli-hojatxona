-- =============================================================================
-- 24/7 Telegram bot for the desktop cash-desk app.
-- The PC uploads a rendered snapshot of every bot answer (api/sync.ts); the
-- Vercel webhook (api/telegram-bot.ts) answers from it even when the PC is off.
-- Only the service role (Vercel functions) touches these tables.
-- =============================================================================

create table public.bot_cloud (
  id smallint primary key default 1 check (id = 1),
  -- sha256 of the sync key the desktop app sends as "Authorization: Bearer <key>"
  sync_key_hash text not null,
  snapshot jsonb,
  bot_token text,
  -- "<webhook url>|<sha256 of the bot token>" the webhook was last registered with
  webhook text,
  updated_at timestamptz
);

-- Things the webhook hands back to the PC on its next upload.
create table public.bot_cloud_inbox (
  id bigserial primary key,
  kind text not null check (kind in ('command', 'contact')),
  payload jsonb not null,
  created_at timestamptz not null default now()
);

alter table public.bot_cloud enable row level security;
alter table public.bot_cloud_inbox enable row level security;
revoke all on public.bot_cloud, public.bot_cloud_inbox from anon, authenticated;
revoke all on sequence public.bot_cloud_inbox_id_seq from anon, authenticated;
