-- The contract creators as of Dec 16 2026 (owner's answers in the Content thread): who they are, which accounts are theirs,
-- and their official start date (their first Clone8 video, in Pacific time; read from their posts on Dec 16):
--   Ali (@alic1ips), Raycrado and bty.clips posted before December: start Dec 1 (owner: "put their start point at the 1st").
--   Kayy  @berghustles + @kaydendeals: first "CLIP" video Dec 5 18:36 PT (before it, #launchpoint videos for someone else)
--   Seb   @seb_hustle + @sebs_hustle: Dec 5 11:34 PT (before it, "Day 62-67" trading videos)
--   JClips @jclipsai (IG + TikTok): the accounts' first posts, Dec 6 07:24 PT
--   Mitchell @mitclips_ + @mitsclips5: Dec 7 13:50 PT (before it, trading videos)
--   Mikey @trades.mikey: Dec 7 15:20 PT ("Check link in bio #ai #sidehustle"; the first #clipping video is Dec 10)
--   Micuh @micuh.money: Dec 7 17:23 PT; clxpperbty: Dec 2 19:13 PT; Nano @nanoc1ips + @nanoclips06: Dec 16
--   Jack @fenderfinance: no posts yet, so no start date (the page asks for one)
-- Left out on purpose (owner): hassan.createss, the.untold.daily, bt.y232, and our own accounts.
-- Runs once: a creator whose name is already there is skipped.
do $$
declare
  seeds jsonb := '[
    {"name":"Ali","start":"2026-12-01","accounts":[["instagram","alic1ips"]]},
    {"name":"Raycrado","start":"2026-12-01","accounts":[["instagram","raycrado"],["tiktok","raycrado"]]},
    {"name":"bty.clips","start":"2026-12-01","accounts":[["instagram","bty.clips"],["tiktok","bty.clips"]]},
    {"name":"Kayy","start":"2026-12-05","accounts":[["instagram","berghustles"],["tiktok","kaydendeals"]]},
    {"name":"Seb","start":"2026-12-05","accounts":[["instagram","seb_hustle"],["tiktok","sebs_hustle"]]},
    {"name":"JClips","start":"2026-12-06","accounts":[["instagram","jclipsai"],["tiktok","jclipsai"]]},
    {"name":"Mitchell","start":"2026-12-07","accounts":[["instagram","mitclips_"],["tiktok","mitsclips5"]]},
    {"name":"Mikey","start":"2026-12-07","accounts":[["instagram","trades.mikey"]]},
    {"name":"Micuh","start":"2026-12-07","accounts":[["tiktok","micuh.money"]]},
    {"name":"clxpperbty","start":"2026-12-02","accounts":[["instagram","clxpperbty"]]},
    {"name":"Nano","start":"2026-12-16","accounts":[["instagram","nanoc1ips"],["tiktok","nanoclips06"]]},
    {"name":"Jack","start":null,"accounts":[["tiktok","fenderfinance"]]}
  ]';
  s jsonb; a jsonb; cid uuid;
begin
  for s in select * from jsonb_array_elements(seeds) loop
    if exists (select 1 from public.content_creators where name = s->>'name') then continue; end if;
    insert into public.content_creators (name, start_date) values (s->>'name', (s->>'start')::date) returning id into cid;
    for a in select * from jsonb_array_elements(s->'accounts') loop
      update public.content_accounts set creator_id = cid where platform = a->>0 and handle = a->>1 and creator_id is null;
    end loop;
  end loop;
end $$;
