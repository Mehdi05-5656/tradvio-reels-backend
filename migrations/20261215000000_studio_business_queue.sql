-- Clone8 Business (src/studio-business.ts): a Business plan waits in the same place as Studio, first in the queue.
-- Without this a Business account falls to the last rank (the function knew three plan names only).
-- Function replacement: run by the owner in the Supabase SQL editor (see docs/business/GO_LIVE.md).
CREATE OR REPLACE FUNCTION public.studio_queue_rank(p_user uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT COALESCE((SELECT CASE WHEN c.owner_pass OR c.plan_id IN ('studio', 'business') THEN 0 WHEN c.plan_id = 'creator' THEN 1 ELSE 2 END
                     FROM public.studio_customers c WHERE c.user_id = p_user), 2)
$$;
REVOKE ALL ON FUNCTION public.studio_queue_rank(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.studio_queue_rank(uuid) TO service_role;
