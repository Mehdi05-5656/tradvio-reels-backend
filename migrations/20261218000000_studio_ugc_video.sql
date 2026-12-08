-- Clone8 Studio UGC Skills: the "ugc_video" job type (a creator's own takes over a template's screen recording).
-- The allowed-tool list is restated in full, as read from the live database on Dec 7 2026, with 'ugc_video' added.
-- One statement, so the rule is never absent: the old rule goes and the wider one arrives together. No rows change;
-- every existing job's tool is in the new list, so the check passes on the table as it stands.
-- BEFORE APPLYING: read the live rule again (another thread may have added a tool since):
--   select pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.studio_jobs'::regclass and conname = 'studio_jobs_tool_check';
-- and add any tool it lists that is missing here.
-- To undo (only while no ugc_video job exists): the same statement without 'ugc_video'.
ALTER TABLE public.studio_jobs
  DROP CONSTRAINT studio_jobs_tool_check,
  ADD CONSTRAINT studio_jobs_tool_check
    CHECK (tool = ANY (ARRAY['blueprint','blueprint_plus','recast','swap','restyle','trend','character','instrument','clips','import','captions','kage','kage_motion','longform','stunts','splitscreen','reshoot','blueprint_versions','post_captions','ugc_video']));
