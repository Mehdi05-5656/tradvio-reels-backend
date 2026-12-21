-- Anime Studio (docs/anime/PLAN.md section 4, approved by the owner Dec 15 2026; shorts and language added Dec 16,
-- docs/anime/BUILD.md). APPLIED Dec 16 2026 on the owner's yes ("Yes, deploy and test"); before that it ran only after the
-- owner's yes on this exact SQL.
-- Additive only: one new column with a default (every existing show stays a Cartoon show) and one new table. Nothing
-- that exists is read differently by today's code; no function is touched. The backend reads shows without the
-- column until it exists (studio-cartoon.ts showsRead), so this may run before or after the deploy.
-- Undo: DROP TABLE public.studio_episodes; ALTER TABLE public.studio_shows DROP COLUMN studio;

-- Which studio a show belongs to, so Anime shows never appear in Cartoon Channel Studio.
ALTER TABLE public.studio_shows ADD COLUMN IF NOT EXISTS studio text NOT NULL DEFAULT 'cartoon';
DO $$ BEGIN
  ALTER TABLE public.studio_shows ADD CONSTRAINT studio_shows_studio_check CHECK (studio IN ('cartoon', 'anime'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- An Anime episode: what it is (title, mode, length, beats, cliffhanger), what was quoted and charged, and the editing
-- project it was joined into. Its scenes stay ordinary jobs that carry the episode id (as in Cartoon).
CREATE TABLE IF NOT EXISTS public.studio_episodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  show_id uuid NOT NULL REFERENCES public.studio_shows (id),
  number integer NOT NULL CHECK (number >= 1),
  title text NOT NULL DEFAULT '' CHECK (char_length(title) <= 120),
  logline text NOT NULL DEFAULT '' CHECK (char_length(logline) <= 600),
  mode text NOT NULL CHECK (mode IN ('narrated', 'acted', 'action')), -- 'action' added 2026_12_21_anime_action_mode.sql
  -- an episode (16:9, 3/5/10 minutes) or a short (9:16, 15/30/60 seconds), added Dec 16 2026 (docs/anime/BUILD.md)
  kind text NOT NULL DEFAULT 'episode' CHECK (kind IN ('episode', 'short')),
  minutes integer CHECK (minutes IN (3, 5, 10)),
  seconds integer CHECK (seconds > 0 AND seconds <= 900),
  aspect text NOT NULL DEFAULT '16:9' CHECK (aspect IN ('16:9', '9:16')),
  -- Japanese voices with English subtitles, or the English dub (owner, Dec 16 2026: both offered)
  language text NOT NULL DEFAULT 'ja' CHECK (language IN ('ja', 'en')),
  tier text NOT NULL DEFAULT 'standard' CHECK (tier IN ('standard', 'best')),
  -- the outline the writer made: beats, cliffhanger, "previously on", the scenes and their shots
  outline jsonb NOT NULL DEFAULT '{}'::jsonb,
  state text NOT NULL DEFAULT 'outline' CHECK (state IN ('outline', 'making', 'ready', 'failed', 'removed')),
  credits_quoted integer,
  credits_charged integer NOT NULL DEFAULT 0,
  -- the Editing Studios project the scenes were joined into
  project_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (show_id, number),
  CHECK ((kind = 'episode' AND minutes IS NOT NULL) OR (kind = 'short' AND seconds IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS studio_episodes_show ON public.studio_episodes (show_id, number) WHERE state <> 'removed';
CREATE INDEX IF NOT EXISTS studio_episodes_user ON public.studio_episodes (user_id, updated_at DESC);

ALTER TABLE public.studio_episodes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS studio_episodes_service_only ON public.studio_episodes;
CREATE POLICY studio_episodes_service_only ON public.studio_episodes FOR ALL TO service_role USING (true) WITH CHECK (true);
REVOKE ALL ON public.studio_episodes FROM anon, authenticated;
