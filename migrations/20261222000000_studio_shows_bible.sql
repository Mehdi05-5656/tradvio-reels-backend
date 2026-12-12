-- Cartoon Channel Studio: the show bible (docs/shorts-studio/STORY_PIPELINE_PLAN.md, step 0; Dec 11 2026).
-- What a writers' room writes once and every episode keeps to: the world, its rules, the tone, and per character a
-- want, a flaw, a fear, how it sees the world, how it talks and what it never does. Written for the person by the
-- backend (studio-cartoon.ts writeBible), changed by them under "About this show". Null until written.
-- The backend reads shows without this column until it exists, so this may run before or after the deploy.
alter table public.studio_shows add column if not exists bible jsonb;
