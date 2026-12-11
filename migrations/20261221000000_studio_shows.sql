-- Cartoon Channel Studio (docs/shorts-studio/CARTOON_CHANNEL_PLAN.md; owner, Dec 10 2026): a person's shows. A show
-- keeps its name, its look and its cast (characters drawn once, or the person's own pictures), so every episode is
-- filmed with the same characters. Episodes are not stored: an episode is the show's AI Shorts jobs that carry its id
-- (studio_jobs.options -> shorts -> show), read in the order they were made.
-- Additive only: one new table. Nothing that exists is changed or read differently; no function is touched.
-- Undo: DROP TABLE public.studio_shows;

CREATE TABLE IF NOT EXISTS public.studio_shows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 40),
  -- the animated AI Shorts format every scene of the show is made in
  look text NOT NULL CHECK (look IN ('animated_story', 'sing_along', 'anime')),
  -- [{ id, name, describe, asset_id, drawn, job_id, added_at }]: asset_id is a picture in the person's library
  -- (studio_assets), which is what the engine is given as the character's reference in every scene
  "cast" jsonb NOT NULL DEFAULT '[]'::jsonb,
  state text NOT NULL DEFAULT 'live' CHECK (state IN ('live', 'removed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS studio_shows_user ON public.studio_shows (user_id, created_at DESC) WHERE state = 'live';
-- a show's scenes are found by the show id their job carries
CREATE INDEX IF NOT EXISTS studio_jobs_show ON public.studio_jobs ((options -> 'shorts' -> 'show' ->> 'id')) WHERE options -> 'shorts' -> 'show' IS NOT NULL;

ALTER TABLE public.studio_shows ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS studio_shows_service_only ON public.studio_shows;
CREATE POLICY studio_shows_service_only ON public.studio_shows FOR ALL TO service_role USING (true) WITH CHECK (true);
