-- Content accounts page (owner, Dec 11 2026): what the owner paid UGC creators each month, one figure a month, entered on
-- the page on the 1st. The page shares it over the days a range covers and sets it against the revenue in that range.
-- Service role only, like the other content_* tables.
create table if not exists public.content_creator_pay (
  month text primary key check (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  usd numeric(12,2) not null check (usd >= 0),
  note text,
  updated_at timestamptz not null default now()
);
ALTER TABLE public.content_creator_pay ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.content_creator_pay FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.content_creator_pay TO service_role;
