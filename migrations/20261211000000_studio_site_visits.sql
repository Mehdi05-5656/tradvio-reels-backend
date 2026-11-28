-- The daily tracker, step 3a (Nov 28 2026): pages opened on clone8.io and presses on a link into the app, sent by the
-- site's beacon (src/blind-spots.ts, POST /api/public/site-visit). Counts only: no visitor id, no IP address, no cookie.
-- Additive; service-role only. Undo: drop table public.studio_site_visits;
create table if not exists public.studio_site_visits (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  event text not null check (event in ('view', 'to_app')),
  entry boolean not null default false,
  path text not null,
  country text,
  device text,
  browser text,
  ref text,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  utm_content text,
  aff text
);
create index if not exists studio_site_visits_at on public.studio_site_visits (created_at);
alter table public.studio_site_visits enable row level security;
create policy studio_site_visits_service_only on public.studio_site_visits for all to service_role using (true) with check (true);
