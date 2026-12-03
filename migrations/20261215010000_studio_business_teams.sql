-- Clone8 Business, team seats (src/studio-team.ts; owner, Dec 3 2026). A Business account seats people: each has their
-- own login, library and runs, and every run is paid from the one pool of credits the Business account holds.
--
-- How the pool works, in three small pieces (nothing else in the credit path changes):
--   1. studio_customers.team_owner: set on a member's row while they are on a team. studio_wallet(user) is that
--      account, or the person themself when they are on no team.
--   2. studio_create_job reserves from the wallet: it locks the wallet's row (two members can never spend the same
--      credits), checks the member's monthly limit when one is set, and writes the wallet on the job (payer_id).
--   3. A trigger on the credit ledger sends every later row of that job (its settle, its refund) to the same wallet,
--      so the functions that finish, fail, cancel or park a job stay exactly as they are.
-- A member's own credits from before they joined stay theirs, untouched, and are theirs again when they leave.
--
-- This file replaces studio_create_job: run it in the Supabase SQL editor (docs/business/GO_LIVE.md), after the
-- SQL test (tests/sql/business-team.mjs) has passed against the functions as they are live.

ALTER TABLE public.studio_customers ADD COLUMN IF NOT EXISTS team_owner uuid REFERENCES auth.users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS studio_customers_team_owner ON public.studio_customers (team_owner) WHERE team_owner IS NOT NULL;
ALTER TABLE public.studio_jobs ADD COLUMN IF NOT EXISTS payer_id uuid;

CREATE TABLE IF NOT EXISTS public.studio_team_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL CHECK (length(email) BETWEEN 3 AND 254),
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  -- credits this person may spend from the pool in a calendar month (UTC); NULL = no limit of their own
  monthly_cap integer CHECK (monthly_cap IS NULL OR monthly_cap >= 0),
  status text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'removed')),
  -- sha-256 of the invitation's secret; cleared when it is used or the seat is removed
  token_hash text,
  invited_by uuid,
  invited_at timestamptz NOT NULL DEFAULT now(),
  joined_at timestamptz,
  removed_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS studio_team_members_seat ON public.studio_team_members (owner_id, lower(email)) WHERE status <> 'removed';
CREATE UNIQUE INDEX IF NOT EXISTS studio_team_members_one_team ON public.studio_team_members (user_id) WHERE status = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS studio_team_members_token ON public.studio_team_members (token_hash) WHERE token_hash IS NOT NULL;
ALTER TABLE public.studio_team_members ENABLE ROW LEVEL SECURITY; -- no policies: the backend's service role only
REVOKE ALL ON public.studio_team_members FROM PUBLIC, anon, authenticated;

-- The account that pays for a person's runs: their team's, or their own.
CREATE OR REPLACE FUNCTION public.studio_wallet(p_user uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT COALESCE((SELECT c.team_owner FROM public.studio_customers c WHERE c.user_id = p_user), p_user)
$$;
REVOKE ALL ON FUNCTION public.studio_wallet(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.studio_wallet(uuid) TO service_role;

-- Credits a person has spent from a wallet since a moment (net of refunds), counted on the runs they started.
CREATE OR REPLACE FUNCTION public.studio_team_spent(p_wallet uuid, p_user uuid, p_since timestamptz) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT COALESCE(-SUM(l.delta), 0)::integer FROM public.studio_credit_ledger l JOIN public.studio_jobs j ON j.id = l.job_id
   WHERE l.user_id = p_wallet AND l.created_at >= p_since AND j.user_id = p_user
$$;
REVOKE ALL ON FUNCTION public.studio_team_spent(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.studio_team_spent(uuid, uuid, timestamptz) TO service_role;

-- Who spent what from a wallet since a moment: one row per person who started a run (the owner included).
CREATE OR REPLACE FUNCTION public.studio_team_usage(p_wallet uuid, p_since timestamptz) RETURNS TABLE(user_id uuid, credits integer, runs integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT j.user_id, COALESCE(-SUM(l.delta), 0)::integer, COUNT(DISTINCT j.id)::integer
    FROM public.studio_credit_ledger l JOIN public.studio_jobs j ON j.id = l.job_id
   WHERE l.user_id = p_wallet AND l.created_at >= p_since GROUP BY j.user_id
$$;
REVOKE ALL ON FUNCTION public.studio_team_usage(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.studio_team_usage(uuid, timestamptz) TO service_role;

-- Every later ledger row of a run paid by a team goes to the wallet that paid for it.
CREATE OR REPLACE FUNCTION public.studio_ledger_to_wallet() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE p uuid;
BEGIN
  IF NEW.job_id IS NULL THEN RETURN NEW; END IF;
  SELECT j.payer_id INTO p FROM public.studio_jobs j WHERE j.id = NEW.job_id;
  IF p IS NOT NULL THEN NEW.user_id := p; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS studio_ledger_to_wallet ON public.studio_credit_ledger;
CREATE TRIGGER studio_ledger_to_wallet BEFORE INSERT ON public.studio_credit_ledger FOR EACH ROW EXECUTE FUNCTION public.studio_ledger_to_wallet();

-- studio_create_job, as it is live (migration 20261121000000) with the wallet: the lines marked "team" are new; for a
-- person on no team every line behaves as before (w = p_user, payer_id stays NULL).
CREATE OR REPLACE FUNCTION public.studio_create_job(p_user uuid, p_tool text, p_asset uuid, p_options jsonb, p_credits integer)
RETURNS public.studio_jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE c public.studio_customers; j public.studio_jobs; active integer; bal integer; w uuid; cap integer;
BEGIN
  IF p_credits IS NULL OR p_credits < 0 THEN RAISE EXCEPTION 'invalid_credits'; END IF;
  c := public.studio_lock_customer(p_user);
  IF c.status NOT IN ('active', 'trialing') AND NOT c.owner_pass THEN RAISE EXCEPTION 'subscription_required'; END IF;
  IF p_asset IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.studio_assets WHERE id = p_asset AND user_id = p_user AND status = 'ready') THEN
    RAISE EXCEPTION 'asset_not_ready';
  END IF;
  IF p_tool IN ('clips', 'import', 'captions', 'post_captions') THEN
    SELECT count(*) INTO active FROM public.studio_jobs WHERE user_id = p_user AND tool = p_tool AND status IN ('queued', 'running');
  ELSE
    SELECT count(*) INTO active FROM public.studio_jobs WHERE user_id = p_user AND status IN ('queued', 'running') AND tool NOT IN ('clips', 'import', 'captions', 'post_captions')
      AND COALESCE(progress->>'parked', 'false') <> 'true';
  END IF;
  IF active >= GREATEST(c.parallel_jobs, 1) THEN RAISE EXCEPTION 'too_many_jobs'; END IF;
  w := COALESCE(c.team_owner, p_user);                                                               -- team
  IF w <> p_user THEN                                                                                -- team
    PERFORM public.studio_lock_customer(w);  -- one spender at a time on the pool                    -- team
    SELECT m.monthly_cap INTO cap FROM public.studio_team_members m WHERE m.owner_id = w AND m.user_id = p_user AND m.status = 'active';  -- team
    IF NOT FOUND THEN RAISE EXCEPTION 'subscription_required'; END IF;                               -- team
    IF cap IS NOT NULL AND public.studio_team_spent(w, p_user, date_trunc('month', now())) + p_credits > cap THEN RAISE EXCEPTION 'member_limit_reached'; END IF;  -- team
  END IF;                                                                                            -- team
  bal := public.studio_balance(w);
  IF bal < p_credits THEN RAISE EXCEPTION 'insufficient_credits'; END IF;
  INSERT INTO public.studio_jobs(user_id, tool, asset_id, options, credits_reserved, payer_id)
    VALUES (p_user, p_tool, p_asset, COALESCE(p_options, '{}'::jsonb), p_credits, CASE WHEN w <> p_user THEN w END) RETURNING * INTO j;
  IF p_credits > 0 THEN
    INSERT INTO public.studio_credit_ledger(user_id, delta, reason, job_id) VALUES (w, -p_credits, 'reserve', j.id);
  END IF;
  RETURN j;
END $$;
REVOKE ALL ON FUNCTION public.studio_create_job(uuid, text, uuid, jsonb, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.studio_create_job(uuid, text, uuid, jsonb, integer) TO service_role;
