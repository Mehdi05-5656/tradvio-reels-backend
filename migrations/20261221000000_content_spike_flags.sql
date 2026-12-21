-- Content page, suspicious view spikes (owner, Dec 20 2026): a tracked video whose views jump far above its own pace
-- while its likes and comments keep their old pace (src/studio-content-spikes.ts). One row per event. level: medium or
-- high. status: open (not reviewed), suspicious (the owner says the views are not real), real (the owner says they are).
-- excess_views: the views beyond what the event's likes and the video's own pace explain; left out of the page's view
-- totals (and revenue per 1,000 views) for high flags still open and for any flag marked suspicious.
-- seen_at null = new to the owner (the bell's red dot). series keeps the readings around the event, since readings older
-- than a week are thinned to one a day. Service role only, like the other content_* tables.
create table if not exists public.content_spike_flags (
  id uuid primary key default gen_random_uuid(),
  video_id uuid not null references public.content_videos(id) on delete cascade,
  account_id uuid not null references public.content_accounts(id) on delete cascade,
  level text not null check (level in ('medium', 'high')),
  status text not null default 'open' check (status in ('open', 'suspicious', 'real')),
  start_at timestamptz not null,
  end_at timestamptz not null,
  hours numeric not null,
  views bigint not null,
  likes bigint not null,
  comments bigint not null,
  baseline_per_hour numeric,
  speed_x numeric,
  like_rate numeric not null,
  expected_likes numeric not null,
  like_ratio numeric not null,
  z numeric not null,
  comment_rate numeric,
  expected_comments numeric,
  comment_ratio numeric,
  excess_views bigint not null default 0,
  age_hours numeric,
  stopped boolean,
  reasons text[] not null default '{}',
  series jsonb not null default '[]',
  seen_at timestamptz,
  reviewed_at timestamptz,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists content_spike_flags_video_idx on public.content_spike_flags (video_id, start_at);
create index if not exists content_spike_flags_open_idx on public.content_spike_flags (status, seen_at);
ALTER TABLE public.content_spike_flags ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.content_spike_flags FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.content_spike_flags TO service_role;
