-- Clone8 API (dev.clone8.io), core tables. docs/api/PLAN.md section 8.2.
--
-- Additive only: new tables and new functions with the api_ prefix. No Studio table or function is altered, and the
-- Studio's credit ledger is never read or written. One function (api_hand_off) INSERTS a row into studio_jobs with
-- zero credits, which is how an API job reaches the Studio's own workers. The API has its own wallet in US dollars,
-- kept as whole micro-dollars (1 USD = 1,000,000), because a Studio credit has no fixed dollar value.
--
-- Money rules, the same shape as the credit ledger:
--   * the balance is the sum of api_ledger.delta_micros for a workspace;
--   * creating a job writes a negative "hold" for its quoted price;
--   * finishing a job writes a positive "release" for whatever was not charged (all of it when the job failed,
--     was refused or was canceled), so a job can never cost more than its quote;
--   * money in ("topup", "grant") is unique per reference, so a replayed Stripe event adds nothing;
--   * money in lasts 12 months (the API Terms, 3.6; the owner, Dec 27 2026) and the money that ends soonest is spent
--     first. Nothing is tracked per payment: what is left of each one follows from the ledger (api_funds), and what is
--     left past its date is written off as "expire" (api_expire_funds);
--   * money that left by card (a refund, a disputed payment) leaves the balance as "adjust", never below zero
--     (api_take_back).
--
-- Safe to run twice. Service role only: no table or function is reachable by anon or authenticated.
BEGIN;

-- Who owns keys, the wallet, usage and webhooks. One per person for now.
CREATE TABLE IF NOT EXISTS public.api_workspaces(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL DEFAULT 'My workspace' CHECK(length(name) BETWEEN 1 AND 80),
  status text NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'suspended')),
  suspended_at timestamptz,                   -- when we paused it (the API Terms, 13)
  suspended_note text CHECK(suspended_note IS NULL OR length(suspended_note) <= 300),  -- the reason, shown to its owner
  max_running integer CHECK(max_running IS NULL OR max_running BETWEEN 0 AND 200),  -- set by us; NULL = from recent top-ups
  spend_cap_micros bigint CHECK(spend_cap_micros IS NULL OR spend_cap_micros >= 0), -- per calendar month; NULL = none
  rights_confirmed_at timestamptz,            -- "I hold the rights to what I send"
  terms_accepted_at timestamptz,
  terms_version text CHECK(terms_version IS NULL OR length(terms_version) <= 40),      -- the version of the API Terms they agreed to
  terms_accepted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  webhook_secret text,                        -- whsec_...; kept readable because every delivery is signed with it
  webhook_secret_prev text,                   -- the secret before a rotation, still signed with until the time below
  webhook_secret_prev_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS api_workspaces_owner ON public.api_workspaces(owner_user_id);

-- API keys. Only a SHA-256 of the key is stored; the key itself is shown once, when it is made.
CREATE TABLE IF NOT EXISTS public.api_keys(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.api_workspaces(id) ON DELETE CASCADE,
  name text NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
  mode text NOT NULL CHECK(mode IN ('live', 'test')),
  prefix text NOT NULL CHECK(prefix ~ '^c8_(live|test)_[A-Za-z0-9]{6}$'),     -- shown in lists so a key can be told apart
  secret_hash text NOT NULL UNIQUE CHECK(secret_hash ~ '^[a-f0-9]{64}$'),
  scopes text[] NOT NULL DEFAULT ARRAY['create', 'generate', 'files', 'usage:read']::text[],
  spend_cap_micros bigint CHECK(spend_cap_micros IS NULL OR spend_cap_micros >= 0),  -- per calendar month
  expires_at timestamptz,
  last_used_at timestamptz,
  disabled_at timestamptz,
  revoked_at timestamptz,                     -- deleted by its owner; kept so old jobs still name their key
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS api_keys_workspace ON public.api_keys(workspace_id, created_at DESC);

-- A unit of API work, in the public shape. A live job is handed to the Studio's own job queue once the workspace is
-- under its "jobs at once" limit (studio_job_id is set then); a test job gets a fixed sample result and never bills.
CREATE TABLE IF NOT EXISTS public.api_jobs(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.api_workspaces(id) ON DELETE CASCADE,
  key_id uuid REFERENCES public.api_keys(id) ON DELETE SET NULL,
  mode text NOT NULL CHECK(mode IN ('live', 'test')),
  endpoint text NOT NULL CHECK(endpoint ~ '^[a-z][a-z0-9_.]{1,60}$'),
  request jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued', 'running', 'done', 'failed', 'refused', 'canceled')),
  quoted_micros bigint NOT NULL DEFAULT 0 CHECK(quoted_micros >= 0),
  reserved_micros bigint NOT NULL DEFAULT 0 CHECK(reserved_micros >= 0),
  charged_micros bigint CHECK(charged_micros IS NULL OR charged_micros >= 0),
  units jsonb,                                -- what was made: clips, seconds, minutes
  studio_job_id uuid,                         -- the internal job, once started (no foreign key: the Studio owns that table)
  worker text,                                -- the server preparing it (fetching its file, handing it over)
  lease_until timestamptz,                    -- that server's hold; past it, another server may take the job over
  attempts integer NOT NULL DEFAULT 0,
  idempotency_key text CHECK(idempotency_key IS NULL OR idempotency_key ~ '^[\x21-\x7E]{1,255}$'),
  request_hash text CHECK(request_hash IS NULL OR request_hash ~ '^[a-f0-9]{64}$'),
  webhook_url text CHECK(webhook_url IS NULL OR (webhook_url ~ '^https://' AND length(webhook_url) <= 2000)),
  result jsonb,
  error_code text,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.api_jobs ADD COLUMN IF NOT EXISTS worker text, ADD COLUMN IF NOT EXISTS lease_until timestamptz, ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS api_jobs_workspace ON public.api_jobs(workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS api_jobs_open ON public.api_jobs(status, created_at) WHERE status IN ('queued', 'running');
CREATE UNIQUE INDEX IF NOT EXISTS api_jobs_idempotency ON public.api_jobs(workspace_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS api_jobs_studio ON public.api_jobs(studio_job_id) WHERE studio_job_id IS NOT NULL;

-- The dollar wallet. Append-only.
CREATE TABLE IF NOT EXISTS public.api_ledger(
  id bigserial PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES public.api_workspaces(id) ON DELETE CASCADE,
  delta_micros bigint NOT NULL CHECK(delta_micros <> 0),
  reason text NOT NULL CHECK(reason IN ('topup', 'grant', 'hold', 'release', 'expire', 'adjust')),
  job_id uuid REFERENCES public.api_jobs(id) ON DELETE SET NULL,
  key_id uuid REFERENCES public.api_keys(id) ON DELETE SET NULL,
  ref text,                                   -- Stripe payment id or an operator note; money in is unique per ref
  note text,
  payment_ref text,                           -- a card top-up's Stripe payment (pi_...), so a refund or dispute finds its workspace
  expires_at timestamptz,                     -- money in only: the day it ends if unused; NULL = never
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS api_ledger_workspace ON public.api_ledger(workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS api_ledger_key_month ON public.api_ledger(key_id, created_at) WHERE key_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS api_ledger_money_in_ref ON public.api_ledger(workspace_id, reason, ref) WHERE reason IN ('topup', 'grant') AND ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS api_ledger_expires ON public.api_ledger(expires_at) WHERE expires_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS api_ledger_payment ON public.api_ledger(payment_ref) WHERE payment_ref IS NOT NULL;

-- Money that went back to a card. One row per refund or dispute: how much left the card in all (wanted) and how much
-- of that could be taken from the balance (removed). A replayed Stripe event, or a second part of a refund, takes
-- only the difference.
CREATE TABLE IF NOT EXISTS public.api_takebacks(
  ref text PRIMARY KEY,                       -- 'refund:<payment>', 'dispute:<dispute id>', 'manual:<uuid>'
  workspace_id uuid NOT NULL REFERENCES public.api_workspaces(id) ON DELETE CASCADE,
  wanted_micros bigint NOT NULL CHECK(wanted_micros > 0),
  removed_micros bigint NOT NULL DEFAULT 0 CHECK(removed_micros >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Every API call, for the Logs page and the usage numbers. No request bodies and no addresses are kept here.
CREATE TABLE IF NOT EXISTS public.api_requests(
  id bigserial PRIMARY KEY,
  workspace_id uuid REFERENCES public.api_workspaces(id) ON DELETE CASCADE,
  key_id uuid REFERENCES public.api_keys(id) ON DELETE SET NULL,
  request_id text NOT NULL,
  method text NOT NULL,
  route text NOT NULL,
  status integer NOT NULL,
  latency_ms integer NOT NULL DEFAULT 0,
  job_id uuid,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS api_requests_workspace ON public.api_requests(workspace_id, created_at DESC);

-- Where finished jobs are announced, beside any address given on the job itself.
CREATE TABLE IF NOT EXISTS public.api_webhook_endpoints(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.api_workspaces(id) ON DELETE CASCADE,
  url text NOT NULL CHECK(url ~ '^https://' AND length(url) <= 2000),
  events text[] NOT NULL DEFAULT ARRAY['job.done', 'job.failed', 'job.refused', 'job.canceled']::text[],
  disabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS api_webhook_endpoints_workspace ON public.api_webhook_endpoints(workspace_id) WHERE disabled_at IS NULL;

CREATE TABLE IF NOT EXISTS public.api_webhook_deliveries(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),   -- sent as the webhook-id header, so a receiver can drop repeats
  workspace_id uuid NOT NULL REFERENCES public.api_workspaces(id) ON DELETE CASCADE,
  job_id uuid REFERENCES public.api_jobs(id) ON DELETE CASCADE,
  endpoint_id uuid REFERENCES public.api_webhook_endpoints(id) ON DELETE SET NULL,
  url text NOT NULL,
  event text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'delivered', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  last_status integer,
  last_error text,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS api_webhook_deliveries_due ON public.api_webhook_deliveries(next_attempt_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS api_webhook_deliveries_job ON public.api_webhook_deliveries(job_id);

-- Requests per minute, counted in the database so the limit holds across server processes.
CREATE TABLE IF NOT EXISTS public.api_rate_windows(
  key_id uuid NOT NULL REFERENCES public.api_keys(id) ON DELETE CASCADE,
  window_start timestamptz NOT NULL,
  hits integer NOT NULL DEFAULT 0,
  PRIMARY KEY(key_id, window_start)
);

ALTER TABLE public.api_workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_webhook_endpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_webhook_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_rate_windows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_takebacks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.api_workspaces, public.api_keys, public.api_jobs, public.api_ledger, public.api_requests,
  public.api_webhook_endpoints, public.api_webhook_deliveries, public.api_rate_windows, public.api_takebacks FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.api_workspaces, public.api_keys, public.api_jobs, public.api_ledger, public.api_requests,
  public.api_webhook_endpoints, public.api_webhook_deliveries, public.api_rate_windows, public.api_takebacks TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.api_ledger_id_seq, public.api_requests_id_seq TO service_role;

-- ---------------------------------------------------------------------------------------------------
-- The wallet
-- ---------------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.api_balance(p_workspace uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT COALESCE(SUM(delta_micros), 0)::bigint FROM public.api_ledger WHERE workspace_id = p_workspace
$$;

-- Lock a workspace for the rest of the transaction, so two requests cannot spend the same dollars.
CREATE OR REPLACE FUNCTION public.api_lock_workspace(p_workspace uuid) RETURNS public.api_workspaces
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE w public.api_workspaces;
BEGIN
  SELECT * INTO w FROM public.api_workspaces WHERE id = p_workspace FOR UPDATE;
  IF w.id IS NULL THEN RAISE EXCEPTION 'workspace_not_found'; END IF;
  RETURN w;
END $$;

-- Money in. Unique per (reason, ref): a replayed payment event adds nothing. It lasts 12 months unless given its own
-- end date (a gift may carry one). p_payment is a card top-up's Stripe payment, kept so a refund finds its way back.
CREATE OR REPLACE FUNCTION public.api_grant(p_workspace uuid, p_micros bigint, p_reason text, p_ref text, p_note text DEFAULT NULL,
  p_payment text DEFAULT NULL, p_expires timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF p_micros IS NULL OR p_micros <= 0 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  IF p_reason NOT IN ('topup', 'grant') THEN RAISE EXCEPTION 'invalid_reason'; END IF;
  IF p_ref IS NULL OR length(p_ref) = 0 THEN RAISE EXCEPTION 'ref_required'; END IF;
  IF p_expires IS NOT NULL AND p_expires <= now() THEN RAISE EXCEPTION 'invalid_expiry'; END IF;
  PERFORM public.api_lock_workspace(p_workspace);
  IF EXISTS (SELECT 1 FROM public.api_ledger WHERE workspace_id = p_workspace AND reason = p_reason AND ref = p_ref) THEN
    RETURN jsonb_build_object('granted', false, 'balance_micros', public.api_balance(p_workspace));
  END IF;
  INSERT INTO public.api_ledger(workspace_id, delta_micros, reason, ref, note, payment_ref, expires_at)
    VALUES (p_workspace, p_micros, p_reason, p_ref, left(p_note, 200), left(p_payment, 120), COALESCE(p_expires, now() + interval '12 months'));
  RETURN jsonb_build_object('granted', true, 'balance_micros', public.api_balance(p_workspace));
END $$;

-- What is left of the money, payment by payment, worked out from the ledger. Everything that is not money in (holds
-- less what came back, write-offs, corrections) counts as spent, and is taken from the money that ends soonest first.
--   due_micros          left in payments whose date has passed: what api_expire_funds writes off
--   next_expiry_micros  left in the next payment to end, and next_expiry_at its date (NULL when nothing is left)
-- Money held for a running job is spent as far as this goes, so it is never written off; if the job fails it comes
-- back with the date it had.
CREATE OR REPLACE FUNCTION public.api_funds(p_workspace uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE used bigint; lot record; run bigint := 0; left_in bigint; due bigint := 0; next_amt bigint; next_at timestamptz;
BEGIN
  SELECT COALESCE(-SUM(delta_micros), 0) INTO used FROM public.api_ledger
   WHERE workspace_id = p_workspace AND NOT (reason IN ('topup', 'grant') AND delta_micros > 0);
  FOR lot IN SELECT delta_micros, expires_at FROM public.api_ledger
              WHERE workspace_id = p_workspace AND reason IN ('topup', 'grant') AND delta_micros > 0
              ORDER BY expires_at NULLS LAST, id LOOP
    run := run + lot.delta_micros;
    left_in := LEAST(lot.delta_micros, GREATEST(0, run - used));
    IF left_in > 0 AND lot.expires_at IS NOT NULL THEN
      IF lot.expires_at <= now() THEN due := due + left_in;
      ELSIF next_at IS NULL THEN next_amt := left_in; next_at := lot.expires_at;
      ELSIF lot.expires_at = next_at THEN next_amt := next_amt + left_in;
      END IF;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('balance_micros', run - used, 'due_micros', due, 'next_expiry_micros', next_amt, 'next_expiry_at', next_at);
END $$;

-- Write off money left past its date, for every workspace that has any. Run by the server once an hour; running it
-- again changes nothing.
CREATE OR REPLACE FUNCTION public.api_expire_funds() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE w uuid; amt bigint; n integer := 0; total bigint := 0;
BEGIN
  FOR w IN SELECT DISTINCT workspace_id FROM public.api_ledger
            WHERE expires_at IS NOT NULL AND expires_at <= now() AND reason IN ('topup', 'grant') LOOP
    PERFORM public.api_lock_workspace(w);
    amt := (public.api_funds(w)->>'due_micros')::bigint;
    IF amt > 0 THEN
      INSERT INTO public.api_ledger(workspace_id, delta_micros, reason, note) VALUES (w, -amt, 'expire', 'Unused by its end date');
      n := n + 1; total := total + amt;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('workspaces', n, 'micros', total);
END $$;

-- Take money out of a balance because it went back to a card (a refund, a disputed payment) or because we correct a
-- mistake. p_total_micros is everything that has left under this reference so far, so a repeat takes nothing and a
-- second part of a refund takes only the new part. The balance never goes below zero: what could not be taken is
-- reported as "short". With p_strict the call is refused instead when the balance does not hold the amount.
CREATE OR REPLACE FUNCTION public.api_take_back(p_workspace uuid, p_ref text, p_total_micros bigint, p_note text DEFAULT NULL, p_strict boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE t public.api_takebacks; more bigint; bal bigint; take bigint;
BEGIN
  IF p_total_micros IS NULL OR p_total_micros <= 0 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  IF p_ref IS NULL OR length(p_ref) = 0 THEN RAISE EXCEPTION 'ref_required'; END IF;
  PERFORM public.api_lock_workspace(p_workspace);
  SELECT * INTO t FROM public.api_takebacks WHERE ref = p_ref;
  IF t.ref IS NOT NULL AND t.workspace_id <> p_workspace THEN RAISE EXCEPTION 'ref_of_another_workspace'; END IF;
  bal := public.api_balance(p_workspace);
  more := p_total_micros - COALESCE(t.wanted_micros, 0);
  IF more <= 0 THEN RETURN jsonb_build_object('removed_micros', 0, 'short_micros', 0, 'balance_micros', bal); END IF;
  IF p_strict AND more > bal THEN RAISE EXCEPTION 'takeback_too_much'; END IF;
  take := LEAST(more, GREATEST(bal, 0));
  IF take > 0 THEN
    INSERT INTO public.api_ledger(workspace_id, delta_micros, reason, ref, note) VALUES (p_workspace, -take, 'adjust', p_ref, left(p_note, 200));
  END IF;
  INSERT INTO public.api_takebacks(ref, workspace_id, wanted_micros, removed_micros) VALUES (p_ref, p_workspace, p_total_micros, take)
    ON CONFLICT (ref) DO UPDATE SET wanted_micros = EXCLUDED.wanted_micros, removed_micros = public.api_takebacks.removed_micros + EXCLUDED.removed_micros, updated_at = now();
  RETURN jsonb_build_object('removed_micros', take, 'short_micros', more - take, 'balance_micros', bal - take);
END $$;

-- What a key (or the whole workspace) has spent this calendar month: holds minus what was released.
CREATE OR REPLACE FUNCTION public.api_spent_this_month(p_workspace uuid, p_key uuid DEFAULT NULL) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT COALESCE(-SUM(delta_micros), 0)::bigint FROM public.api_ledger
   WHERE workspace_id = p_workspace AND reason IN ('hold', 'release')
     AND created_at >= date_trunc('month', now())
     AND (p_key IS NULL OR key_id = p_key)
$$;

-- How many jobs a workspace may run at once, and how many it has. The limit follows the money added in the last
-- 28 days (docs/api/PLAN.md 6.5) unless we set one by hand.
CREATE OR REPLACE FUNCTION public.api_capacity(p_workspace uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE w public.api_workspaces; added bigint; lim integer; running integer; queued integer;
BEGIN
  SELECT * INTO w FROM public.api_workspaces WHERE id = p_workspace;
  IF w.id IS NULL THEN RAISE EXCEPTION 'workspace_not_found'; END IF;
  SELECT COALESCE(SUM(delta_micros), 0) INTO added FROM public.api_ledger
   WHERE workspace_id = p_workspace AND reason = 'topup' AND created_at > now() - interval '28 days';
  lim := COALESCE(w.max_running, CASE WHEN added >= 1000000000 THEN 20 WHEN added >= 250000000 THEN 10 WHEN added >= 25000000 THEN 5 ELSE 2 END);
  SELECT count(*) FILTER (WHERE status = 'running'), count(*) FILTER (WHERE status = 'queued') INTO running, queued
    FROM public.api_jobs WHERE workspace_id = p_workspace AND mode = 'live' AND status IN ('queued', 'running');
  RETURN jsonb_build_object('limit', lim, 'running', running, 'queued', queued, 'added_28d_micros', added);
END $$;

-- ---------------------------------------------------------------------------------------------------
-- Jobs
-- ---------------------------------------------------------------------------------------------------

-- Create a job and hold its quoted price. With an idempotency key: the same key and the same request returns the
-- first job and holds nothing more; the same key with a different request is refused.
CREATE OR REPLACE FUNCTION public.api_create_job(p_workspace uuid, p_key uuid, p_mode text, p_endpoint text, p_request jsonb,
  p_quote_micros bigint, p_idempotency_key text DEFAULT NULL, p_request_hash text DEFAULT NULL, p_webhook_url text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE w public.api_workspaces; k public.api_keys; j public.api_jobs; old public.api_jobs; q bigint; waiting integer;
BEGIN
  IF p_mode NOT IN ('live', 'test') THEN RAISE EXCEPTION 'invalid_mode'; END IF;
  IF p_quote_micros IS NULL OR p_quote_micros < 0 THEN RAISE EXCEPTION 'invalid_quote'; END IF;
  w := public.api_lock_workspace(p_workspace);
  IF w.status <> 'active' THEN RAISE EXCEPTION 'workspace_suspended'; END IF;
  SELECT * INTO k FROM public.api_keys WHERE id = p_key AND workspace_id = p_workspace;
  IF k.id IS NULL THEN RAISE EXCEPTION 'key_not_found'; END IF;
  IF k.mode <> p_mode THEN RAISE EXCEPTION 'key_mode_mismatch'; END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO old FROM public.api_jobs WHERE workspace_id = p_workspace AND idempotency_key = p_idempotency_key;
    IF old.id IS NOT NULL THEN
      IF old.request_hash IS NOT DISTINCT FROM p_request_hash THEN RETURN jsonb_build_object('job', to_jsonb(old), 'replayed', true); END IF;
      RAISE EXCEPTION 'idempotency_mismatch';
    END IF;
  END IF;

  q := CASE WHEN p_mode = 'test' THEN 0 ELSE p_quote_micros END;   -- a test job never bills
  IF q > 0 THEN
    IF k.spend_cap_micros IS NOT NULL AND public.api_spent_this_month(p_workspace, k.id) + q > k.spend_cap_micros THEN RAISE EXCEPTION 'key_spend_cap'; END IF;
    IF w.spend_cap_micros IS NOT NULL AND public.api_spent_this_month(p_workspace, NULL) + q > w.spend_cap_micros THEN RAISE EXCEPTION 'workspace_spend_cap'; END IF;
    IF public.api_balance(p_workspace) < q THEN RAISE EXCEPTION 'insufficient_funds'; END IF;
  END IF;
  IF p_mode = 'live' THEN
    -- the line is bounded: twenty waiting jobs for each job the workspace may run at once
    SELECT count(*) INTO waiting FROM public.api_jobs WHERE workspace_id = p_workspace AND mode = 'live' AND status = 'queued';
    IF waiting >= 20 * GREATEST(1, (public.api_capacity(p_workspace)->>'limit')::integer) THEN RAISE EXCEPTION 'queue_full'; END IF;
  END IF;

  INSERT INTO public.api_jobs(workspace_id, key_id, mode, endpoint, request, quoted_micros, reserved_micros, idempotency_key, request_hash, webhook_url)
    VALUES (p_workspace, k.id, p_mode, p_endpoint, COALESCE(p_request, '{}'::jsonb), p_quote_micros, q, p_idempotency_key, p_request_hash, p_webhook_url)
    RETURNING * INTO j;
  IF q > 0 THEN
    INSERT INTO public.api_ledger(workspace_id, delta_micros, reason, job_id, key_id) VALUES (p_workspace, -q, 'hold', j.id, k.id);
  END IF;
  RETURN jsonb_build_object('job', to_jsonb(j), 'replayed', false);
END $$;

-- The job has been handed to the Studio's queue.
CREATE OR REPLACE FUNCTION public.api_start_job(p_job uuid, p_studio_job uuid DEFAULT NULL) RETURNS public.api_jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE j public.api_jobs;
BEGIN
  UPDATE public.api_jobs SET status = 'running', studio_job_id = COALESCE(p_studio_job, studio_job_id), started_at = COALESCE(started_at, now()), updated_at = now()
   WHERE id = p_job AND status = 'queued' RETURNING * INTO j;
  IF j.id IS NULL THEN RAISE EXCEPTION 'job_not_queued'; END IF;
  RETURN j;
END $$;

-- Finish a job: charge what was made (never more than was held), give the rest back, and line up the webhooks.
-- Calling it again on a finished job changes nothing and returns the job as it stands.
CREATE OR REPLACE FUNCTION public.api_settle_job(p_job uuid, p_status text, p_charged_micros bigint DEFAULT 0, p_result jsonb DEFAULT NULL,
  p_units jsonb DEFAULT NULL, p_error_code text DEFAULT NULL, p_error_message text DEFAULT NULL)
RETURNS public.api_jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE j public.api_jobs; charge bigint; ev text;
BEGIN
  IF p_status NOT IN ('done', 'failed', 'refused', 'canceled') THEN RAISE EXCEPTION 'invalid_status'; END IF;
  SELECT * INTO j FROM public.api_jobs WHERE id = p_job FOR UPDATE;
  IF j.id IS NULL THEN RAISE EXCEPTION 'job_not_found'; END IF;
  IF j.status IN ('done', 'failed', 'refused', 'canceled') THEN RETURN j; END IF;
  PERFORM public.api_lock_workspace(j.workspace_id);
  charge := CASE WHEN p_status = 'done' THEN LEAST(GREATEST(COALESCE(p_charged_micros, 0), 0), j.reserved_micros) ELSE 0 END;
  IF j.reserved_micros - charge > 0 THEN
    INSERT INTO public.api_ledger(workspace_id, delta_micros, reason, job_id, key_id, note)
      VALUES (j.workspace_id, j.reserved_micros - charge, 'release', j.id, j.key_id, p_status);
  END IF;
  UPDATE public.api_jobs SET status = p_status, charged_micros = charge, result = p_result, units = p_units,
    error_code = left(p_error_code, 80), error_message = left(p_error_message, 500), finished_at = now(), updated_at = now()
   WHERE id = j.id RETURNING * INTO j;
  ev := 'job.' || p_status;
  IF j.webhook_url IS NOT NULL THEN
    INSERT INTO public.api_webhook_deliveries(workspace_id, job_id, url, event) VALUES (j.workspace_id, j.id, j.webhook_url, ev);
  END IF;
  INSERT INTO public.api_webhook_deliveries(workspace_id, job_id, endpoint_id, url, event)
    SELECT j.workspace_id, j.id, e.id, e.url, ev FROM public.api_webhook_endpoints e
     WHERE e.workspace_id = j.workspace_id AND e.disabled_at IS NULL AND ev = ANY(e.events)
       AND e.url IS DISTINCT FROM j.webhook_url;
  RETURN j;
END $$;

-- The caller cancels a job that has not started.
CREATE OR REPLACE FUNCTION public.api_cancel_job(p_workspace uuid, p_job uuid) RETURNS public.api_jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE j public.api_jobs;
BEGIN
  SELECT * INTO j FROM public.api_jobs WHERE id = p_job AND workspace_id = p_workspace FOR UPDATE;
  IF j.id IS NULL THEN RAISE EXCEPTION 'job_not_found'; END IF;
  IF j.status <> 'queued' THEN RAISE EXCEPTION 'job_not_cancelable'; END IF;
  RETURN public.api_settle_job(j.id, 'canceled');
END $$;

-- Pause or resume a workspace (the API Terms, 13). Pausing stops every job that has not started and gives its hold
-- back; jobs already being made finish and are charged as usual. While paused every API call is refused.
CREATE OR REPLACE FUNCTION public.api_set_status(p_workspace uuid, p_status text, p_note text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE w public.api_workspaces; j public.api_jobs; stopped integer := 0;
BEGIN
  IF p_status NOT IN ('active', 'suspended') THEN RAISE EXCEPTION 'invalid_status'; END IF;
  w := public.api_lock_workspace(p_workspace);
  IF p_status = 'suspended' THEN
    UPDATE public.api_workspaces SET status = 'suspended', suspended_at = COALESCE(suspended_at, now()), suspended_note = left(p_note, 300), updated_at = now() WHERE id = p_workspace;
    FOR j IN SELECT * FROM public.api_jobs WHERE workspace_id = p_workspace AND status = 'queued' ORDER BY created_at FOR UPDATE LOOP
      PERFORM public.api_settle_job(j.id, 'canceled', 0, NULL, NULL, 'workspace_suspended', 'This account is paused. The job was not started and nothing was charged.');
      stopped := stopped + 1;
    END LOOP;
  ELSE
    UPDATE public.api_workspaces SET status = 'active', suspended_at = NULL, suspended_note = NULL, updated_at = now() WHERE id = p_workspace;
  END IF;
  RETURN jsonb_build_object('status', p_status, 'stopped', stopped, 'was', w.status);
END $$;

-- ---------------------------------------------------------------------------------------------------
-- Handing live jobs to the Studio's workers
-- ---------------------------------------------------------------------------------------------------

-- Take the next live job to prepare: the oldest waiting job of a workspace that is under its "jobs at once" limit, or
-- a job whose preparation died (its hold ran out). A job whose preparation died three times is failed here and its
-- money given back. Safe with several servers: rows are skipped while another server holds them, and the limit is
-- re-checked under the workspace's lock.
CREATE OR REPLACE FUNCTION public.api_release_next(p_worker text) RETURNS public.api_jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE j public.api_jobs; d public.api_jobs; running integer;
BEGIN
  FOR d IN SELECT * FROM public.api_jobs
            WHERE mode = 'live' AND status = 'running' AND studio_job_id IS NULL AND lease_until < now() AND attempts >= 3
            ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 20 LOOP
    PERFORM public.api_settle_job(d.id, 'failed', 0, NULL, NULL, 'could_not_start', 'The job could not be started. Nothing was charged.');
  END LOOP;
  SELECT q.* INTO j FROM public.api_jobs q
   WHERE q.mode = 'live' AND (
           (q.status = 'queued' AND (SELECT count(*) FROM public.api_jobs r WHERE r.workspace_id = q.workspace_id AND r.mode = 'live' AND r.status = 'running')
                                    < (public.api_capacity(q.workspace_id)->>'limit')::integer)
        OR (q.status = 'running' AND q.studio_job_id IS NULL AND q.lease_until < now() AND q.attempts < 3))
   ORDER BY q.created_at FOR UPDATE SKIP LOCKED LIMIT 1;
  IF j.id IS NULL THEN RETURN NULL; END IF;
  IF j.status = 'queued' THEN
    PERFORM public.api_lock_workspace(j.workspace_id);
    SELECT count(*) INTO running FROM public.api_jobs WHERE workspace_id = j.workspace_id AND mode = 'live' AND status = 'running';
    IF running >= (public.api_capacity(j.workspace_id)->>'limit')::integer THEN RETURN NULL; END IF;
  END IF;
  UPDATE public.api_jobs SET status = 'running', worker = left(p_worker, 80), lease_until = now() + interval '15 minutes', attempts = attempts + 1,
    started_at = COALESCE(started_at, now()), updated_at = now() WHERE id = j.id RETURNING * INTO j;
  RETURN j;
END $$;

-- Put a prepared API job into the Studio's queue, as its workspace owner's job with zero credits (the API charges in
-- dollars, when the job ends). It carries the marks that keep it out of the app's job list and its finished-job
-- notices. Calling it again for the same API job returns the Studio job it already has.
CREATE OR REPLACE FUNCTION public.api_hand_off(p_job uuid, p_tool text, p_asset uuid, p_options jsonb) RETURNS public.api_jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE j public.api_jobs; w public.api_workspaces; sid uuid;
BEGIN
  SELECT * INTO j FROM public.api_jobs WHERE id = p_job FOR UPDATE;
  IF j.id IS NULL THEN RAISE EXCEPTION 'job_not_found'; END IF;
  IF j.studio_job_id IS NOT NULL THEN RETURN j; END IF;
  IF j.status <> 'running' OR j.mode <> 'live' THEN RAISE EXCEPTION 'job_not_running'; END IF;
  SELECT * INTO w FROM public.api_workspaces WHERE id = j.workspace_id;
  IF p_asset IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.studio_assets WHERE id = p_asset AND user_id = w.owner_user_id AND status = 'ready') THEN
    RAISE EXCEPTION 'asset_not_ready';
  END IF;
  INSERT INTO public.studio_jobs(user_id, tool, asset_id, options, credits_reserved, notified_at, push_notified_at, hidden_at)
    VALUES (w.owner_user_id, p_tool, p_asset, COALESCE(p_options, '{}'::jsonb) || jsonb_build_object('via', 'api', 'api_job_id', j.id), 0, now(), now(), now())
    RETURNING id INTO sid;
  UPDATE public.api_jobs SET studio_job_id = sid, lease_until = NULL, updated_at = now() WHERE id = j.id RETURNING * INTO j;
  RETURN j;
END $$;

-- ---------------------------------------------------------------------------------------------------
-- Requests per minute
-- ---------------------------------------------------------------------------------------------------

-- Count one request for a key in the current window. Old windows of that key are cleared as it goes.
CREATE OR REPLACE FUNCTION public.api_rate_hit(p_key uuid, p_limit integer, p_window_seconds integer DEFAULT 60) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE win timestamptz; n integer; reset_in integer;
BEGIN
  IF p_limit IS NULL OR p_limit <= 0 OR p_window_seconds IS NULL OR p_window_seconds <= 0 THEN RAISE EXCEPTION 'invalid_limit'; END IF;
  win := to_timestamp(floor(extract(epoch FROM now()) / p_window_seconds) * p_window_seconds);
  INSERT INTO public.api_rate_windows(key_id, window_start, hits) VALUES (p_key, win, 1)
    ON CONFLICT (key_id, window_start) DO UPDATE SET hits = public.api_rate_windows.hits + 1 RETURNING hits INTO n;
  DELETE FROM public.api_rate_windows WHERE key_id = p_key AND window_start < win;
  reset_in := GREATEST(1, ceil(extract(epoch FROM (win + make_interval(secs => p_window_seconds) - now())))::integer);
  RETURN jsonb_build_object('allowed', n <= p_limit, 'limit', p_limit, 'remaining', GREATEST(0, p_limit - n), 'reset_seconds', reset_in);
END $$;

REVOKE ALL ON FUNCTION public.api_balance(uuid), public.api_lock_workspace(uuid), public.api_grant(uuid, bigint, text, text, text, text, timestamptz),
  public.api_funds(uuid), public.api_expire_funds(), public.api_take_back(uuid, text, bigint, text, boolean), public.api_set_status(uuid, text, text),
  public.api_spent_this_month(uuid, uuid), public.api_capacity(uuid),
  public.api_create_job(uuid, uuid, text, text, jsonb, bigint, text, text, text), public.api_start_job(uuid, uuid),
  public.api_settle_job(uuid, text, bigint, jsonb, jsonb, text, text), public.api_cancel_job(uuid, uuid),
  public.api_release_next(text), public.api_hand_off(uuid, text, uuid, jsonb),
  public.api_rate_hit(uuid, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_balance(uuid), public.api_lock_workspace(uuid), public.api_grant(uuid, bigint, text, text, text, text, timestamptz),
  public.api_funds(uuid), public.api_expire_funds(), public.api_take_back(uuid, text, bigint, text, boolean), public.api_set_status(uuid, text, text),
  public.api_spent_this_month(uuid, uuid), public.api_capacity(uuid),
  public.api_create_job(uuid, uuid, text, text, jsonb, bigint, text, text, text), public.api_start_job(uuid, uuid),
  public.api_settle_job(uuid, text, bigint, jsonb, jsonb, text, text), public.api_cancel_job(uuid, uuid),
  public.api_release_next(text), public.api_hand_off(uuid, text, uuid, jsonb),
  public.api_rate_hit(uuid, integer, integer) TO service_role;

COMMIT;
