-- A famous character the film engine keeps refusing is the person's decision (Dec 24 2026, owner: "Never swap a character
-- without asking. If Kling still refuses, the customer chooses ..."). A subscriber's film had come back with other
-- characters than the two they ordered, at full price.
--
-- The worker hands the job back WAITING: a parked job (queued with progress.parked = true: claimed by no worker, not
-- counted against runs at once, src/run-health.ts leaves it alone) that also carries progress.hold, the question for the
-- page. The answer goes through studio_hold_answer, which is the only way it moves its credits:
--   own      our own version: the seconds already filmed are filmed again, so their credits are reserved on top
--   another  another design of ours is drawn; nothing is charged
--   stop     what was filmed is finished and delivered, and only its seconds are charged (the worker settles it through
--            studio_complete); with nothing filmed the job is canceled and every credit goes back
-- New functions only; nothing existing is changed.

CREATE OR REPLACE FUNCTION public.studio_hold(p_job uuid, p_token uuid, p_hold jsonb, p_note text DEFAULT NULL)
 RETURNS studio_jobs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE j public.studio_jobs;
BEGIN
  IF p_hold IS NULL OR jsonb_typeof(p_hold) <> 'object' OR jsonb_typeof(p_hold->'n') IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'hold_unreadable'; END IF;
  SELECT * INTO j FROM public.studio_jobs WHERE id = p_job FOR UPDATE;
  IF j.id IS NULL OR j.lease_token IS DISTINCT FROM p_token OR j.status <> 'running' THEN RAISE EXCEPTION 'lease_lost'; END IF;
  UPDATE public.studio_jobs SET status = 'queued', lease_token = NULL, lease_until = NULL, worker = NULL,
    attempts = GREATEST(attempts - 1, 0), error_code = NULL,
    progress = (COALESCE(progress, '{}'::jsonb) - 'eta_at' - 'hold_answer') || jsonb_build_object('parked', true, 'parked_at', now(), 'note', COALESCE(p_note, 'Waiting for your choice'), 'label', COALESCE(p_note, 'Waiting for your choice'),
      'hold', p_hold || jsonb_build_object('asked_at', now())),
    updated_at = now()
   WHERE id = j.id RETURNING * INTO j;
  RETURN j;
END $function$;
REVOKE ALL ON FUNCTION public.studio_hold(uuid, uuid, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.studio_hold(uuid, uuid, jsonb, text) TO service_role;

CREATE OR REPLACE FUNCTION public.studio_hold_answer(p_job uuid, p_user uuid, p_n integer, p_choice text)
 RETURNS studio_jobs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE j public.studio_jobs; h jsonb; w uuid; extra integer := 0; cap integer;
BEGIN
  IF p_choice IS NULL OR p_choice NOT IN ('own', 'another', 'stop') THEN RAISE EXCEPTION 'hold_choice_unknown'; END IF;
  SELECT * INTO j FROM public.studio_jobs WHERE id = p_job AND user_id = p_user FOR UPDATE;
  IF j.id IS NULL THEN RAISE EXCEPTION 'job_not_found'; END IF;
  h := j.progress->'hold';
  -- (answered already, or another question since: two taps, two tabs, or the 24 h limit first)
  IF j.status <> 'queued' OR COALESCE(j.progress->>'parked', 'false') <> 'true' OR h IS NULL OR (h->>'n')::integer IS DISTINCT FROM p_n THEN RAISE EXCEPTION 'hold_answered'; END IF;
  IF p_choice = 'another' AND COALESCE((h->>'more')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'hold_no_more'; END IF;
  IF p_choice = 'own' THEN
    IF COALESCE((h->>'offer')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'hold_no_offer'; END IF;
    extra := GREATEST(COALESCE((h->>'own_credits')::integer, 0), 0);
    IF extra > 0 THEN
      w := COALESCE(j.payer_id, j.user_id);
      PERFORM public.studio_lock_customer(w);
      IF w <> j.user_id THEN
        SELECT m.monthly_cap INTO cap FROM public.studio_team_members m WHERE m.owner_id = w AND m.user_id = j.user_id AND m.status = 'active';
        IF cap IS NOT NULL AND public.studio_team_spent(w, j.user_id, date_trunc('month', now())) + extra > cap THEN RAISE EXCEPTION 'member_limit_reached'; END IF;
      END IF;
      IF public.studio_balance(w) < extra THEN RAISE EXCEPTION 'insufficient_credits'; END IF;
      INSERT INTO public.studio_credit_ledger(user_id, delta, reason, job_id, note) VALUES (w, -extra, 'reserve', j.id, 'filmed again with other characters');
    END IF;
  END IF;
  IF p_choice = 'stop' AND COALESCE((h->>'made_s')::numeric, 0) <= 0 THEN
    IF j.credits_reserved > 0 THEN
      INSERT INTO public.studio_credit_ledger(user_id, delta, reason, job_id, note) VALUES (j.user_id, j.credits_reserved, 'refund', j.id, 'stopped before anything was filmed');
    END IF;
    UPDATE public.studio_jobs SET status = 'canceled', credits_charged = 0, finished_at = now(), updated_at = now(),
      progress = (progress - 'parked' - 'hold') || jsonb_build_object('hold_answer', jsonb_build_object('n', p_n, 'choice', p_choice, 'at', now()), 'note', 'Stopped')
     WHERE id = j.id RETURNING * INTO j;
    RETURN j;
  END IF;
  UPDATE public.studio_jobs SET credits_reserved = credits_reserved + extra, updated_at = now(),
    progress = (progress - 'parked' - 'hold') || jsonb_build_object('hold_answer', jsonb_build_object('n', p_n, 'choice', p_choice, 'at', now()),
      'hold_extra', COALESCE((progress->>'hold_extra')::integer, 0) + extra,
      'note', CASE p_choice WHEN 'own' THEN 'Carrying on with the new characters' WHEN 'another' THEN 'Drawing another design' ELSE 'Finishing the part that is filmed' END,
      'label', CASE p_choice WHEN 'own' THEN 'Carrying on with the new characters' WHEN 'another' THEN 'Drawing another design' ELSE 'Finishing the part that is filmed' END)
   WHERE id = j.id RETURNING * INTO j;
  RETURN j;
END $function$;
REVOKE ALL ON FUNCTION public.studio_hold_answer(uuid, uuid, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.studio_hold_answer(uuid, uuid, integer, text) TO service_role;
