-- Advanced mode, one project at a time (owner, Dec 30 2026: "it should be isolated ... specifically selecting by episode ...
-- those can have their rules along with each show having its own rules"; "when starting a NEW show and having the option to
-- drag and drop a folder ... it should understand to make models / references of everything they gave").
-- docs/anime/ADVANCED_MODE/PROJECTS.md. Six empty columns, nothing existing is changed: what is there stays the whole
-- project's (scope empty), and the code before this one never reads them.
--   scope     only for one film or one episode; empty = the whole show, or every one-off
--   make      what was prepared for a person or a place: the look to draw, their part, which of the maker's pictures it is
--   pictures  the pictures taken out of a document: where they are kept, their page, what and whom they show
--   stage     'kept' once a file's facts are in the rulebook and only the preparing is left (a restart goes on from there)
-- Undo: drop the six columns.
alter table public.studio_show_notes add column if not exists scope uuid;
alter table public.studio_show_notes add column if not exists make jsonb;
alter table public.studio_show_files add column if not exists scope uuid;
alter table public.studio_show_files add column if not exists pictures jsonb not null default '[]'::jsonb;
alter table public.studio_show_files add column if not exists stage text;
alter table public.studio_show_talk add column if not exists scope uuid;
