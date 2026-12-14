-- Clone8 Academy: saved progress (docs/clipping-academy/START_HERE.md §A1, phase D; owner, Dec 14 2026: "Clone8 steps
-- only"). One row per step a person ticked by hand in an academy. Steps that tick themselves (a finished run, a post
-- sent from Clone8, joining the Creator Program) are worked out from studio_jobs, studio_social_posts and
-- studio_creator_members when progress is read, so they are not stored here.
-- Additive only: one new table. Nothing that exists is changed or read differently; no function is touched.
-- The backend reads progress without this table (hand ticks then answer "not saved yet"), so this may run before or
-- after the deploy.
-- Undo: DROP TABLE public.studio_academy_progress;

CREATE TABLE IF NOT EXISTS public.studio_academy_progress (
  user_id uuid NOT NULL,
  academy text NOT NULL CHECK (academy ~ '^[a-z0-9-]{1,40}$'),
  step text NOT NULL CHECK (step ~ '^[a-z0-9-]{1,40}$'),
  done_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, academy, step)
);

ALTER TABLE public.studio_academy_progress ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS studio_academy_progress_service_only ON public.studio_academy_progress;
CREATE POLICY studio_academy_progress_service_only ON public.studio_academy_progress FOR ALL TO service_role USING (true) WITH CHECK (true);
