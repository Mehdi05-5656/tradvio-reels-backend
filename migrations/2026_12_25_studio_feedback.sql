-- Thumbs up or down on a finished generation, and what was wrong (Dec 25 2026; owner: "a thumbs up thumbs down ... if they
-- click the dislike a dropdown appears with a text box ... record if they just do the thumbs down and don't make a reason
-- ... log what happened, their generation"). One row per generation, written the moment a thumb is pressed; the reason is
-- added to the same row when they send one. `made` is what they asked for and got, copied from the job by the server
-- (src/studio-feedback.ts), so a vote without a reason still says what it was about.
create table if not exists public.studio_feedback (
  job_id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  vote text not null check (vote in ('up', 'down')),
  reason text check (char_length(reason) <= 2000),
  reason_at timestamptz,
  feature text not null,
  made jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists studio_feedback_newest on public.studio_feedback (updated_at desc);
create index if not exists studio_feedback_user on public.studio_feedback (user_id);
alter table public.studio_feedback enable row level security; -- service role only: no policies
revoke all on public.studio_feedback from anon, authenticated;
grant all on public.studio_feedback to service_role;
