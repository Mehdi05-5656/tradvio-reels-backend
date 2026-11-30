-- Clone8 Studio: Editing Studios (docs/editing-studios/PLAN.md, Nov 29 2026). A project can carry a composition (the
-- multi-track doc, v2) beside its single-clip edit file, so the live editor keeps reading and writing `doc` unchanged
-- while Editing Studios reads and writes `composition`. A project with no composition opens in Editing Studios as its
-- clip (composition.ts fromClipDoc), and gets one on its first Editing Studios save.
-- Additive: new columns and one partial index on the editor's own table. Not applied until the owner says yes.
-- Undo: DROP INDEX public.studio_projects_export_queue; ALTER TABLE public.studio_projects DROP COLUMN composition, DROP COLUMN
-- composition_rev, DROP COLUMN export_state, DROP COLUMN export_error, DROP COLUMN export_requested_at, DROP COLUMN exported_at,
-- DROP COLUMN exported_rev, DROP COLUMN export_asset_id, DROP COLUMN export_day, DROP COLUMN export_count;
BEGIN;
ALTER TABLE public.studio_projects
  ADD COLUMN IF NOT EXISTS composition jsonb,
  -- its own revision counter: a save against an older one is refused, as for `doc`
  ADD COLUMN IF NOT EXISTS composition_rev integer NOT NULL DEFAULT 0,
  -- Export: a new library video made from the composition (studios-export.ts); free, capped per project per UTC day
  ADD COLUMN IF NOT EXISTS export_state text NOT NULL DEFAULT 'idle' CHECK (export_state IN ('idle', 'queued', 'rendering', 'done', 'failed')),
  ADD COLUMN IF NOT EXISTS export_error text,
  ADD COLUMN IF NOT EXISTS export_requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS exported_at timestamptz,
  ADD COLUMN IF NOT EXISTS exported_rev integer,
  ADD COLUMN IF NOT EXISTS export_asset_id uuid,
  ADD COLUMN IF NOT EXISTS export_day date,
  ADD COLUMN IF NOT EXISTS export_count integer NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS studio_projects_export_queue ON public.studio_projects (export_requested_at) WHERE export_state IN ('queued', 'rendering');
COMMIT;
