-- What the anime film engine made and what it refused (Dec 23 2026; owner: "we have to understand its limits ... it should
-- be able to train itself"). One row a try, written by kage-motion-worker (worker/anime-job.ts learn): fixed tags for what
-- the take draws (blood, bare_skin, famous_design, ...), never anyone's words. Read by the film writer and by the writer
-- that steps a refused take back. Nothing depends on it: without the table both go on their rules alone.
create table if not exists public.anime_engine_tries (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  job_id uuid,
  engine text not null default 'kling-4.5',
  made boolean not null,
  tags text[] not null default '{}',
  seconds numeric(6,2),
  attempt integer,
  own_design boolean not null default false,
  level integer not null default 0
);
create index if not exists anime_engine_tries_newest on public.anime_engine_tries (created_at desc);
alter table public.anime_engine_tries enable row level security;
revoke all on public.anime_engine_tries from anon, authenticated;
create policy anime_engine_tries_service_only on public.anime_engine_tries for all to service_role using (true) with check (true);
