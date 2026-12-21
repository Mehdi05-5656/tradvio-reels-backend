-- Content page, where every reading came from (owner, Dec 21 2026: "make sure we are keeping everything connected and
-- chained together without breaking our data"). One row per account read: which reader answered (scrapecreators or
-- monid, and Monid's route), whether Monid failed or came back short and ScrapeCreators was used instead (and why), how
-- many videos came back, how long it took. kind 'compare' rows are the side by side reads (CONTENT_IG_SOURCE=compare):
-- Monid's read of the same account, field by field against ScrapeCreators' (stats), never stored as readings.
-- Service role only, like the other content_* tables.
create table if not exists public.content_reads (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  account_id uuid references public.content_accounts(id) on delete cascade,
  platform text not null,
  handle text not null,
  kind text not null default 'read' check (kind in ('read', 'compare')),
  deep boolean not null default false,
  source text not null,
  route text,
  ok boolean not null default true,
  fallback text,
  error text,
  detail text,
  videos integer,
  ms integer,
  stats jsonb
);
create index if not exists content_reads_at_idx on public.content_reads (at desc);
create index if not exists content_reads_account_idx on public.content_reads (account_id, at desc);
ALTER TABLE public.content_reads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.content_reads FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.content_reads TO service_role;
