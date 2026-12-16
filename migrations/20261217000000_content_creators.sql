-- Content page, contract creators (owner, Dec 16 2026): each creator is paid a retainer for 45 videos a monthly cycle.
-- One row per creator; their Instagram and TikTok accounts point at it (content_accounts.creator_id), so a video posted
-- on both counts once. start_date is the official start (their first Clone8 video): the first cycle runs from it to the
-- end of that month with a prorated target; after that every calendar month (Pacific) is a cycle of posts_per_cycle.
-- Service role only, like the other content_* tables.
create table if not exists public.content_creators (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 80),
  start_date date,
  posts_per_cycle integer not null default 45 check (posts_per_cycle between 1 and 1000),
  on_retainer boolean not null default true,
  contact text,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.content_accounts add column if not exists creator_id uuid references public.content_creators(id) on delete set null;
create index if not exists content_accounts_creator_idx on public.content_accounts (creator_id);
ALTER TABLE public.content_creators ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.content_creators FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.content_creators TO service_role;
