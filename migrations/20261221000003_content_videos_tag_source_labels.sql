-- The feature labels (studio-content-features.ts) set tag_source to caption, transcript or judge; the check from
-- 20261125000000 allowed only model, registry, owner and account, so on Dec 20 2026 23:24 PT the first pass saved 1 of 20
-- (19 refused: "violates check constraint content_videos_tag_source_check"). Applied 23:3x PT.
alter table public.content_videos drop constraint if exists content_videos_tag_source_check;
alter table public.content_videos add constraint content_videos_tag_source_check check (tag_source is null or tag_source in ('model', 'registry', 'owner', 'account', 'caption', 'transcript', 'judge'));
