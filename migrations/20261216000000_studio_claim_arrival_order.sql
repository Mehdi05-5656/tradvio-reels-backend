-- Runs start in the order they were asked for (owner, Dec 3 2026: "puts people in line properly in the order their
-- request was received ... pure arrival order is fine"). Until now studio_claim ordered by studio_queue_rank(user_id)
-- (Studio/Business/owner first, then Creator, then everyone else; Nov 20 2026) and then created_at. Only the ORDER BY
-- changes; everything else is the live definition as of Dec 3 2026. studio_queue_rank is kept (unused) so the old
-- order can come back by putting it back in the ORDER BY.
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
   ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1;
  IF j.id IS NULL THEN RETURN NULL; END IF;
  UPDATE public.studio_jobs SET status = 'running', worker = p_worker, lease_token = gen_random_uuid(), lease_until = now() + interval '10 minutes',
    attempts = attempts + 1, started_at = COALESCE(started_at, now()), updated_at = now()
   WHERE id = j.id RETURNING * INTO j;
  RETURN j;
END $function$;
