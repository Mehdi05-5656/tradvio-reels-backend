-- SEKAI and UTSUSHI films told "Action only" (mode 'action', added in code Dec 19 2026, backend 85c07e8) could never be
-- saved: the table only allowed 'narrated' and 'acted', so writing such a film failed with
-- "violates check constraint studio_episodes_mode_check" (the owner's UTSUSHI tests, Dec 21 2026 02:50 and 10:44 PT).
alter table public.studio_episodes drop constraint if exists studio_episodes_mode_check;
alter table public.studio_episodes add constraint studio_episodes_mode_check check (mode in ('narrated', 'acted', 'action'));
