-- Clone8 Studio: Editing Studios (docs/editing-studios/PLAN.md, Nov 29 2026). A project can carry a composition (the
-- multi-track doc, v2) beside its single-clip edit file, so the live editor keeps reading and writing `doc` unchanged
-- while Editing Studios reads and writes `composition`. A project with no composition opens in Editing Studios as its
-- clip (composition.ts fromClipDoc), and gets one on its first Editing Studios save.
-- Additive: two new columns on the editor's own table. Not applied until the owner says yes.
-- Undo: ALTER TABLE public.studio_projects DROP COLUMN composition, DROP COLUMN composition_rev;
BEGIN;
ALTER TABLE public.studio_projects
  ADD COLUMN IF NOT EXISTS composition jsonb,
  -- its own revision counter: a save against an older one is refused, as for `doc`
  ADD COLUMN IF NOT EXISTS composition_rev integer NOT NULL DEFAULT 0;
COMMIT;
