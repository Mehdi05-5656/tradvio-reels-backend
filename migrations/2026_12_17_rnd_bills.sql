-- R&D bills (Dec 17 2026; owner: "all cost that goes to testing ... absolutely everything ... properly tracking my spend").
-- What the admin panel's R&D cost page cannot read from the cost ledger: subscriptions and top-ups bought for testing
-- (the Higgsfield web plan, Claude, a fal top-up for lab runs ...). A monthly bill counts its price in every calendar
-- month from starts_on to ends_on (open while ends_on is null); a one-off counts on starts_on. Removing a bill sets
-- deleted_at (kept for the record). Service role only; the backend's admin routes (src/studio-rnd.ts) are the only writer.
create table if not exists public.studio_rnd_bills (
  id uuid primary key default gen_random_uuid(),
  vendor text not null,                                   -- anthropic, higgsfield, fal, elevenlabs, ... (the chart's colour)
  label text not null,                                    -- what it is, in plain words ("Higgsfield Ultra plan")
  usd numeric(12,2) not null check (usd > 0),
  cadence text not null check (cadence in ('monthly','once')),
  starts_on date not null,
  ends_on date,                                           -- monthly only; null while it still runs
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz,
  deleted_at timestamptz
);
alter table public.studio_rnd_bills enable row level security;
revoke all on public.studio_rnd_bills from anon, authenticated;
create policy studio_rnd_bills_service_only on public.studio_rnd_bills for all to service_role using (true) with check (true);
