-- Content page, what each video markets (owner, Dec 20 2026: "we need to be quite certain on what video feature is being
-- posted"; studio-content-features.ts). The label stays in tags.feature (tag_source: caption, transcript, judge or owner);
-- feature_meta says how it was decided: {v, method, status sure|likely|unsure, confidence, group, evidence, at}.
-- transcript: the words said in the video (ScrapeCreators), read once; "" = no speech. transcript_at: when it was read.
alter table public.content_videos add column if not exists feature_meta jsonb;
alter table public.content_videos add column if not exists transcript text;
alter table public.content_videos add column if not exists transcript_at timestamptz;
create index if not exists content_videos_feature_idx on public.content_videos ((tags->>'feature'));
-- the one owner label made before this (Dec 2026) gets its meta, so it is never relabelled
update public.content_videos set feature_meta = jsonb_build_object('v', 1, 'method', 'owner', 'status', 'sure', 'confidence', 1, 'group', 'clips', 'evidence', 'set by the owner', 'at', now())
  where tag_source = 'owner' and feature_meta is null and tags->>'feature' in ('clips', 'captions', 'reshoot');
