-- The production room of an anime show (owner, Dec 29 2026: "an advanced mode ... a chat box where they can set rules ...
-- input their own files ... read / go through it in detail, not leaving out any of their up to years of work ... it
-- retains it"). docs/anime/ADVANCED_MODE/PLAN.md. Nothing here is read or written for a show whose room was never opened.
--   notes    one readable entry each: a rule, a person, a place, a thing, an event, a look; where it came from; on or off
--   files    the person's own documents and pictures, with an honest count of what was read
--   passages the whole text of those documents, kept piece by piece with its page
--   talk     the chat with the show's director, and what each answer changed (so it can be undone)
-- Undo: drop the four tables; delete the bucket's files, then the bucket.
create table if not exists public.studio_show_files (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  show_id uuid not null references public.studio_shows(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 200),
  kind text not null check (kind in ('pdf', 'docx', 'text', 'image')),
  bytes bigint not null default 0 check (bytes >= 0 and bytes <= 52428800),
  object_key text,
  asset_id uuid,
  state text not null default 'uploading' check (state in ('uploading', 'waiting', 'reading', 'read', 'failed', 'removed')),
  pages integer not null default 0,
  pages_read integer not null default 0,
  missed jsonb not null default '[]'::jsonb,
  scenes jsonb not null default '[]'::jsonb,
  found integer not null default 0,
  looks_like text check (looks_like in ('place', 'person', 'look')),
  tries integer not null default 0,
  error text check (char_length(error) <= 400),
  beat_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists studio_show_files_show on public.studio_show_files (show_id, created_at);
create index if not exists studio_show_files_user on public.studio_show_files (user_id);
create index if not exists studio_show_files_open on public.studio_show_files (state, beat_at) where state in ('waiting', 'reading');

create table if not exists public.studio_show_passages (
  file_id uuid not null references public.studio_show_files(id) on delete cascade,
  n integer not null check (n >= 0),
  user_id uuid not null references auth.users(id) on delete cascade,
  show_id uuid not null references public.studio_shows(id) on delete cascade,
  page integer,
  heading text not null default '' check (char_length(heading) <= 200),
  body text not null check (char_length(body) <= 6000),
  read boolean not null default false,
  got jsonb, -- what the reader found in the stretch that starts here: a restart goes on from it, never reads twice
  primary key (file_id, n)
);
create index if not exists studio_show_passages_show on public.studio_show_passages (show_id);

create table if not exists public.studio_show_notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  show_id uuid not null references public.studio_shows(id) on delete cascade,
  kind text not null check (kind in ('rule', 'person', 'place', 'thing', 'event', 'look')),
  name text not null default '' check (char_length(name) <= 80),
  aka jsonb not null default '[]'::jsonb,
  body text not null check (char_length(body) <= 24000),
  always boolean not null default false,
  live boolean not null default true,
  by_whom text not null default 'you' check (by_whom in ('you', 'chat', 'file', 'fix')),
  source jsonb not null default '[]'::jsonb,
  pictures jsonb not null default '[]'::jsonb,
  chosen text,
  clash jsonb,
  used integer not null default 0,
  state text not null default 'live' check (state in ('live', 'removed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- a place can start from its name: its photo or sketch says the rest
  check (kind = 'place' or char_length(body) > 0)
);
create index if not exists studio_show_notes_show on public.studio_show_notes (show_id, state);
create index if not exists studio_show_notes_user on public.studio_show_notes (user_id);

create table if not exists public.studio_show_talk (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  show_id uuid not null references public.studio_shows(id) on delete cascade,
  role text not null check (role in ('you', 'director')),
  body text not null check (char_length(body) between 1 and 6000),
  did jsonb not null default '[]'::jsonb,
  from_files jsonb not null default '[]'::jsonb,
  undone boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists studio_show_talk_show on public.studio_show_talk (show_id, created_at desc);

-- service role only: no policies
alter table public.studio_show_files enable row level security;
alter table public.studio_show_passages enable row level security;
alter table public.studio_show_notes enable row level security;
alter table public.studio_show_talk enable row level security;
revoke all on public.studio_show_files, public.studio_show_passages, public.studio_show_notes, public.studio_show_talk from anon, authenticated;
grant all on public.studio_show_files, public.studio_show_passages, public.studio_show_notes, public.studio_show_talk to service_role;

-- the documents themselves: private, 50 MB a file; the browser puts them there with a link signed by the server
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('studio-show-files', 'studio-show-files', false, 52428800, null)
on conflict (id) do nothing;
