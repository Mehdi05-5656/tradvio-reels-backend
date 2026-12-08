-- UGC Skills, plan 2 (docs/ugc-skills/PLAN2_SKILL_TEMPLATES.md): a skill its owner gives templates; the creators the
-- owner invites pick one, follow the owner's directions (if any), drop their takes and get the video.
-- Additive only: two columns on studio_skills (with defaults that change nothing for existing rows), three new tables,
-- one new function. Nothing that exists is changed or read differently; studio_create_job is not touched.
-- Undo: DROP FUNCTION public.studio_create_skill_job(uuid, uuid, uuid, jsonb, integer); DROP TABLE studio_skill_invites;
--       DROP TABLE studio_skill_members; DROP TABLE studio_skill_templates;
--       ALTER TABLE studio_skills DROP COLUMN ugc_cap, DROP COLUMN ugc_payer;

-- Who pays when an invited creator makes a video: the skill's owner (from their credits, within a monthly limit per
-- creator) or the creator. The owner by default (owner, Dec 7 2026: the preview's "Paid by Mehdi", approved).
ALTER TABLE public.studio_skills ADD COLUMN IF NOT EXISTS ugc_payer text NOT NULL DEFAULT 'owner' CHECK (ugc_payer IN ('owner', 'creator'));
ALTER TABLE public.studio_skills ADD COLUMN IF NOT EXISTS ugc_cap integer CHECK (ugc_cap IS NULL OR ugc_cap >= 0);

-- One row per template. Its files are in the private bucket studio-outputs under ugc/skills/<id>/ (the example, its
-- poster, the screen recording cut to the layout, the guide video, the directions' pictures).
CREATE TABLE IF NOT EXISTS public.studio_skill_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  skill_id uuid NOT NULL REFERENCES public.studio_skills(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  line text NOT NULL DEFAULT '' CHECK (char_length(line) <= 90),
  layout text NOT NULL DEFAULT 'stopwatch' CHECK (layout IN ('stopwatch', 'selfie', 'over_screen')),
  state text NOT NULL DEFAULT 'draft' CHECK (state IN ('live', 'draft', 'removed')),
  position integer NOT NULL DEFAULT 0,
  example_key text,                 -- the finished video creators copy
  example_poster_key text,
  example_seconds numeric,
  hook_seconds numeric,             -- where the example's hook ends (the guide's cues are counted from there)
  screen_key text,                  -- the screen recording, cut to the layout's screen box, at 30 fps, no sound
  guide_key text,                   -- the video creators may film along with (built from the screen and the cues)
  body_frames integer CHECK (body_frames IS NULL OR body_frames BETWEEN 240 AND 2700),
  steps jsonb NOT NULL DEFAULT '[]'::jsonb,            -- [{ name, at }]: the labels over the screen, at seconds into it
  directions jsonb NOT NULL DEFAULT '[]'::jsonb,       -- [{ id, line, more, at, pic_key, must }]
  reference_hooks jsonb NOT NULL DEFAULT '[]'::jsonb,  -- the example's own hook line (heard): creators must say theirs
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS studio_skill_templates_skill ON public.studio_skill_templates (skill_id, position);

-- The creators a skill's owner invited.
CREATE TABLE IF NOT EXISTS public.studio_skill_members (
  skill_id uuid NOT NULL REFERENCES public.studio_skills(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  role text NOT NULL DEFAULT 'creator' CHECK (role IN ('creator', 'editor')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (skill_id, user_id)
);
CREATE INDEX IF NOT EXISTS studio_skill_members_user ON public.studio_skill_members (user_id) WHERE status = 'active';

-- Invite links: the owner passes the link on (Clone8 sends no email). Only the hash of its secret is kept.
CREATE TABLE IF NOT EXISTS public.studio_skill_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  skill_id uuid NOT NULL REFERENCES public.studio_skills(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  created_by uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  uses_left integer NOT NULL DEFAULT 100 CHECK (uses_left >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.studio_skill_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.studio_skill_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.studio_skill_invites ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS studio_skill_templates_service_only ON public.studio_skill_templates;
CREATE POLICY studio_skill_templates_service_only ON public.studio_skill_templates FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS studio_skill_members_service_only ON public.studio_skill_members;
CREATE POLICY studio_skill_members_service_only ON public.studio_skill_members FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS studio_skill_invites_service_only ON public.studio_skill_invites;
CREATE POLICY studio_skill_invites_service_only ON public.studio_skill_invites FOR ALL TO service_role USING (true) WITH CHECK (true);
REVOKE ALL ON public.studio_skill_templates, public.studio_skill_members, public.studio_skill_invites FROM PUBLIC, anon, authenticated;

-- A video made with a skill's template. When the creator pays (or is the owner) it is studio_create_job as for any
-- run. When the owner pays: the creator needs no plan of their own; the owner's wallet (their team's, if seated) is
-- locked, the creator's monthly limit on this skill is checked, and the job carries payer_id, so the ledger trigger
-- (migration 20261215010000) sends the settle and any refund to the same wallet.
CREATE OR REPLACE FUNCTION public.studio_create_skill_job(p_user uuid, p_skill uuid, p_asset uuid, p_options jsonb, p_credits integer)
RETURNS public.studio_jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE s public.studio_skills; c public.studio_customers; o public.studio_customers; j public.studio_jobs; active integer; bal integer; w uuid; spent integer;
BEGIN
  IF p_credits IS NULL OR p_credits < 0 THEN RAISE EXCEPTION 'invalid_credits'; END IF;
  SELECT * INTO s FROM public.studio_skills WHERE id = p_skill AND state <> 'removed';
  IF NOT FOUND THEN RAISE EXCEPTION 'skill_not_found'; END IF;
  IF s.user_id <> p_user AND NOT EXISTS (SELECT 1 FROM public.studio_skill_members m WHERE m.skill_id = p_skill AND m.user_id = p_user AND m.status = 'active') THEN
    RAISE EXCEPTION 'not_a_member';
  END IF;
  IF s.ugc_payer = 'creator' OR s.user_id = p_user THEN
    RETURN public.studio_create_job(p_user, 'ugc_video', p_asset, p_options, p_credits);
  END IF;
  c := public.studio_lock_customer(p_user);
  IF p_asset IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.studio_assets WHERE id = p_asset AND user_id = p_user AND status = 'ready') THEN
    RAISE EXCEPTION 'asset_not_ready';
  END IF;
  SELECT count(*) INTO active FROM public.studio_jobs WHERE user_id = p_user AND status IN ('queued', 'running') AND tool NOT IN ('clips', 'import', 'captions', 'post_captions')
    AND COALESCE(progress->>'parked', 'false') <> 'true';
  IF active >= GREATEST(c.parallel_jobs, 1) THEN RAISE EXCEPTION 'too_many_jobs'; END IF;
  w := public.studio_wallet(s.user_id);
  o := public.studio_lock_customer(w);  -- one spender at a time on the owner's credits
  IF o.status NOT IN ('active', 'trialing') AND NOT o.owner_pass THEN RAISE EXCEPTION 'owner_plan_required'; END IF;
  IF s.ugc_cap IS NOT NULL THEN
    SELECT COALESCE(-SUM(l.delta), 0)::integer INTO spent FROM public.studio_credit_ledger l JOIN public.studio_jobs jj ON jj.id = l.job_id
     WHERE l.user_id = w AND jj.user_id = p_user AND jj.options->>'skill_id' = p_skill::text AND l.created_at >= date_trunc('month', now());
    IF spent + p_credits > s.ugc_cap THEN RAISE EXCEPTION 'skill_limit_reached'; END IF;
  END IF;
  bal := public.studio_balance(w);
  IF bal < p_credits THEN RAISE EXCEPTION 'owner_out_of_credits'; END IF;
  INSERT INTO public.studio_jobs(user_id, tool, asset_id, options, credits_reserved, payer_id)
    VALUES (p_user, 'ugc_video', p_asset, COALESCE(p_options, '{}'::jsonb), p_credits, w) RETURNING * INTO j;
  IF p_credits > 0 THEN
    INSERT INTO public.studio_credit_ledger(user_id, delta, reason, job_id) VALUES (w, -p_credits, 'reserve', j.id);
  END IF;
  RETURN j;
END $$;
REVOKE ALL ON FUNCTION public.studio_create_skill_job(uuid, uuid, uuid, jsonb, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.studio_create_skill_job(uuid, uuid, uuid, jsonb, integer) TO service_role;
