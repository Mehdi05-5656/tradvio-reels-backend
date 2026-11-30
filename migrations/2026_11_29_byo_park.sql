-- Signature films written in the person's own chat (the Clone8 connector, "bring your own AI"): a film whose chat
-- stops before writing its scene is PARKED, not failed (Nov 29 2026, owner: "if they use Claude it should work
-- entirely through Claude ... at least 99 % of the time"). Of 39 such films, 5 failed with hand_no_scene because the
-- chat took no turn within the hour; the film itself (script, narrator, folder) was ready.
--
-- A parked film is a queued job with progress.parked = true: no worker claims it, it does not count against the
-- person's runs at once, and the backend clears the flag the moment their chat calls any scene tool again (the worker
-- then picks it up where it stopped: the script and the take are kept). After 7 days unparked it is failed and refunded
-- (studio_expire_parked, run by the backend's watcher).

-- 1. park: a worker holding the job hands it back as parked (its lease, attempt not counted)
CREATE OR REPLACE FUNCTION public.studio_park(p_job uuid, p_token uuid, p_note text DEFAULT NULL)
 RETURNS studio_jobs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE j public.studio_jobs;
BEGIN
  SELECT * INTO j FROM public.studio_jobs WHERE id = p_job FOR UPDATE;
  IF j.id IS NULL OR j.lease_token IS DISTINCT FROM p_token OR j.status <> 'running' THEN RAISE EXCEPTION 'lease_lost'; END IF;
  UPDATE public.studio_jobs SET status = 'queued', lease_token = NULL, lease_until = NULL, worker = NULL,
    attempts = GREATEST(attempts - 1, 0), error_code = NULL,
    progress = COALESCE(progress, '{}'::jsonb) || jsonb_build_object('parked', true, 'parked_at', now(), 'note', COALESCE(p_note, 'Waiting for your Claude')),
    updated_at = now()
   WHERE id = j.id RETURNING * INTO j;
  RETURN j;
END $function$;
REVOKE ALL ON FUNCTION public.studio_park(uuid, uuid, text) FROM PUBLIC, anon, authenticated;

-- 2. unpark: the person's chat is back (called by the backend on any scene tool call for the job)
CREATE OR REPLACE FUNCTION public.studio_unpark(p_job uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE n integer;
BEGIN
  UPDATE public.studio_jobs SET progress = (progress - 'parked') || jsonb_build_object('note', 'Your Claude is back: picking the film up', 'unparked_at', now()), updated_at = now()
   WHERE id = p_job AND status = 'queued' AND progress->>'parked' = 'true';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END $function$;
REVOKE ALL ON FUNCTION public.studio_unpark(uuid) FROM PUBLIC, anon, authenticated;

-- 3. expire: parked longer than p_days: failed, credits back
CREATE OR REPLACE FUNCTION public.studio_expire_parked(p_days integer DEFAULT 7)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE d public.studio_jobs; n integer := 0;
BEGIN
  FOR d IN SELECT * FROM public.studio_jobs
            WHERE status = 'queued' AND progress->>'parked' = 'true'
              AND COALESCE((progress->>'parked_at')::timestamptz, updated_at) < now() - make_interval(days => GREATEST(p_days, 1))
            FOR UPDATE SKIP LOCKED LIMIT 50 LOOP
    INSERT INTO public.studio_failures(job_id, user_id, tool, kind, code, detail, stage, attempt)
      VALUES (d.id, d.user_id, d.tool, 'failed', 'byo_not_continued', 'parked for ' || GREATEST(p_days, 1) || ' days: the chat never came back to write the scene', 'author', d.attempts);
    IF d.credits_reserved > 0 THEN
      INSERT INTO public.studio_credit_ledger(user_id, delta, reason, job_id, note) VALUES (d.user_id, d.credits_reserved, 'refund', d.id, 'byo_not_continued');
    END IF;
    UPDATE public.studio_jobs SET status = 'failed', error_code = 'byo_not_continued', credits_charged = 0, finished_at = now(), updated_at = now(),
      progress = (progress - 'parked') WHERE id = d.id;
    n := n + 1;
  END LOOP;
  RETURN n;
END $function$;
REVOKE ALL ON FUNCTION public.studio_expire_parked(integer) FROM PUBLIC, anon, authenticated;

-- 4. claim: a parked job is never claimed (unchanged otherwise)
CREATE OR REPLACE FUNCTION public.studio_claim(p_tool text, p_worker text)
 RETURNS studio_jobs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE j public.studio_jobs; d public.studio_jobs;
BEGIN
  FOR d IN SELECT * FROM public.studio_jobs
            WHERE tool = p_tool AND status = 'running' AND lease_until < now() AND attempts >= 3
            ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 20 LOOP
    INSERT INTO public.studio_failures(job_id, user_id, tool, kind, code, detail, stage, attempt)
      VALUES (d.id, d.user_id, d.tool, 'lost', 'worker_lost', 'the worker holding it stopped answering on every attempt (its lease ran out ' || d.attempts || ' times)', left(d.progress->>'stage', 120), d.attempts);
    IF d.credits_reserved > 0 THEN
      INSERT INTO public.studio_credit_ledger(user_id, delta, reason, job_id, note) VALUES (d.user_id, d.credits_reserved, 'refund', d.id, 'worker_lost');
    END IF;
    UPDATE public.studio_jobs SET status = 'failed', error_code = 'worker_lost', credits_charged = 0, lease_token = NULL, lease_until = NULL,
      finished_at = now(), updated_at = now() WHERE id = d.id;
  END LOOP;
  SELECT * INTO j FROM public.studio_jobs
   WHERE tool = p_tool AND ((status = 'queued' AND COALESCE(progress->>'parked', 'false') <> 'true') OR (status = 'running' AND lease_until < now() AND attempts < 3))
   ORDER BY public.studio_queue_rank(user_id), created_at FOR UPDATE SKIP LOCKED LIMIT 1;
  IF j.id IS NULL THEN RETURN NULL; END IF;
  UPDATE public.studio_jobs SET status = 'running', worker = p_worker, lease_token = gen_random_uuid(), lease_until = now() + interval '10 minutes',
    attempts = attempts + 1, started_at = COALESCE(started_at, now()), updated_at = now()
   WHERE id = j.id RETURNING * INTO j;
  RETURN j;
END $function$;

-- 5. a new run: a parked film does not count against the person's runs at once (unchanged otherwise)
CREATE OR REPLACE FUNCTION public.studio_create_job(p_user uuid, p_tool text, p_asset uuid, p_options jsonb, p_credits integer)
 RETURNS studio_jobs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE c public.studio_customers; j public.studio_jobs; active integer; bal integer;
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
  bal := public.studio_balance(p_user);
  IF bal < p_credits THEN RAISE EXCEPTION 'insufficient_credits'; END IF;
  INSERT INTO public.studio_jobs(user_id, tool, asset_id, options, credits_reserved)
    VALUES (p_user, p_tool, p_asset, COALESCE(p_options, '{}'::jsonb), p_credits) RETURNING * INTO j;
  IF p_credits > 0 THEN
    INSERT INTO public.studio_credit_ledger(user_id, delta, reason, job_id) VALUES (p_user, -p_credits, 'reserve', j.id);
  END IF;
  RETURN j;
END $function$;
