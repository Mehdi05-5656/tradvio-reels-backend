-- Clone8 Studio Hooks: the "visual_hook" job type (a moment of a person's own clip with an impossible effect).
-- NOT APPLIED. The allowed-tool list is restated in full from the newest file here that has it (20261218, 'ugc_video'),
-- with 'visual_hook' added. One statement, so the rule is never absent. No rows change.
-- BEFORE APPLYING: read the live rule (another thread may have added a tool since):
--   select pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.studio_jobs'::regclass and conname = 'studio_jobs_tool_check';
-- and add any tool it lists that is missing here.
-- To undo (only while no visual_hook job exists): the same statement without 'visual_hook'.
ALTER TABLE public.studio_jobs
  DROP CONSTRAINT studio_jobs_tool_check,
  ADD CONSTRAINT studio_jobs_tool_check
    CHECK (tool = ANY (ARRAY['blueprint','blueprint_plus','recast','swap','restyle','trend','character','instrument','clips','import','captions','kage','kage_motion','longform','stunts','splitscreen','reshoot','blueprint_versions','post_captions','ugc_video','visual_hook']));
