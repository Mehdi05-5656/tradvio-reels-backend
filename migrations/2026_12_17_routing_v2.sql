-- Routing V2 (Dec 17 2026; owner approved the design, "do not ... apply production database changes until I approve").
-- 1. studio_character_verdicts: what the server decided about a character picture, pinned to its file and to the version
--    of the check that decided it (src/studio-likeness.ts pictureEligibility). Written only by the server (service role):
--    - kind not_human / realistic_human: the picture check (E4), cached so the same file is not looked at twice;
--    - kind text_made_pass / text_made_fail: a character our server drew from words only, its prompt screened for a real,
--      identifiable person at creation (E3).
--    A different file (sig) or a newer check version means the row is ignored and the decision is made again.
-- 2. studio_likeness_approvals.expires_at: an optional end date for an authorization (a licence that runs out).
create table if not exists public.studio_character_verdicts (
  asset_id uuid primary key references public.studio_assets(id) on delete cascade,
  user_id uuid not null,
  sig text not null,
  check_version int not null,
  kind text not null check (kind in ('not_human', 'realistic_human', 'text_made_pass', 'text_made_fail')),
  reason text,
  updated_at timestamptz not null default now()
);
alter table public.studio_character_verdicts enable row level security;
revoke all on public.studio_character_verdicts from anon, authenticated;
create policy studio_character_verdicts_service_only on public.studio_character_verdicts for all to service_role using (true) with check (true);
alter table public.studio_likeness_approvals add column if not exists expires_at timestamptz;
