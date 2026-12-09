-- UGC Skills, the talking layout ("Clipping style 2", owner, Dec 8 2026): one take of a creator talking; the screen
-- clips come in where they mention each step. A template of that layout keeps its moments in `steps` and its lines and
-- spellings in the new `config`.
-- Undo: ALTER TABLE public.studio_skill_templates DROP COLUMN config; and put the layout check back without 'talk'
--       (after removing any row with layout 'talk').
ALTER TABLE public.studio_skill_templates ADD COLUMN IF NOT EXISTS config jsonb;
ALTER TABLE public.studio_skill_templates DROP CONSTRAINT IF EXISTS studio_skill_templates_layout_check;
ALTER TABLE public.studio_skill_templates ADD CONSTRAINT studio_skill_templates_layout_check CHECK (layout IN ('stopwatch', 'selfie', 'over_screen', 'talk'));

-- Hook examples (owner, Dec 8 2026): a skill's own short videos that show ways to open, shown by every hook section
-- of its templates. A list of {id, title, line, why, key, poster_key, seconds}; the files are in studio-outputs.
-- Undo: ALTER TABLE public.studio_skills DROP COLUMN ugc_hook_examples;
ALTER TABLE public.studio_skills ADD COLUMN IF NOT EXISTS ugc_hook_examples jsonb;
