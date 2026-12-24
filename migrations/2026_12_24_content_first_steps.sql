-- What each person did first (Dec 24 2026, owner: "we should see their answer for onboarding, what they clicked when they
-- first joined before signing up, and also what feature they used"), for crediting sign-ups and sales to videos.
--
-- Every page a person opens is already a row in studio_events. The page they pressed on the home before they had an account
-- is the first one after the account exists, sent about 4 seconds in, before the sign-up questions are answered. This reads
-- those rows once for everyone, as one jsonb value, so the server does not page through every event to find them.
--   [user_id, pressed, [first tools opened after the questions, within 2 days, up to 3], first tool they made something with]
-- Read only. New function; nothing existing is changed.
CREATE OR REPLACE FUNCTION public.content_first_steps(p_since timestamptz)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT coalesce(jsonb_agg(jsonb_build_array(c.user_id, p.pressed, coalesce(to_jsonb(p.opened), '[]'::jsonb), j.tool)), '[]'::jsonb)
  FROM public.studio_customers c
  CROSS JOIN LATERAL (SELECT coalesce((c.onboarding->>'completed_at')::timestamptz, c.created_at + interval '1 minute') AS done) d
  LEFT JOIN LATERAL (
    SELECT (array_agg(e.name ORDER BY e.created_at, e.id) FILTER (WHERE e.created_at < d.done AND e.created_at < c.created_at + interval '10 minutes'))[1] AS pressed,
           (array_agg(e.name ORDER BY e.created_at, e.id) FILTER (WHERE e.created_at >= d.done AND e.name NOT IN ('chat', 'library', 'earn')))[1:3] AS opened
    FROM public.studio_events e
    WHERE e.user_id = c.user_id AND e.kind = 'page' AND e.name NOT IN ('onboarding', 'home', 'pricing', 'account', 'admin')
      AND e.created_at < c.created_at + interval '2 days') p ON true
  LEFT JOIN LATERAL (
    SELECT CASE WHEN x.options ? 'anime_episode' THEN 'sekai' ELSE x.tool END AS tool
    FROM public.studio_jobs x WHERE x.user_id = c.user_id ORDER BY x.created_at LIMIT 1) j ON true
  WHERE c.created_at >= p_since AND (p.pressed IS NOT NULL OR p.opened IS NOT NULL OR j.tool IS NOT NULL)
$function$;
REVOKE ALL ON FUNCTION public.content_first_steps(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.content_first_steps(timestamptz) TO service_role;
