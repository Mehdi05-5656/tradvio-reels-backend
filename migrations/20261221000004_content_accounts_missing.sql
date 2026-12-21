-- Content accounts the platform says do not exist (banned, under review or deleted; Dec 21 2026: ten TikTok accounts went in
-- one morning). After MISSING_AFTER not-found reads in a row an account is "banned or under review": read every 3 hours to
-- see whether it comes back, kept out of the page's read warning. back_at: when a missing account read fine again.
alter table content_accounts add column if not exists missing_since timestamptz;
alter table content_accounts add column if not exists missing_reads integer not null default 0;
alter table content_accounts add column if not exists back_at timestamptz;

-- Accounts already failing with not found: since their first not-found read after their last good read (content_reads,
-- kept since Dec 21); one with no good read logged at all since its newest reading (@kaydendeals Dec 12, @emilitryz Dec 17).
-- Marked at once so they are not announced again.
with gone as (
  select a.id,
    (select max(at) from content_reads g where g.account_id = a.id and g.ok and g.kind = 'read') as last_ok,
    (select max(s.captured_at) from content_snapshots s join content_videos v on v.id = s.video_id where v.account_id = a.id) as last_reading
  from content_accounts a
  where a.enabled and a.last_status = 'error' and a.last_error = 'account_not_found' and a.missing_since is null
)
update content_accounts a set
  missing_reads = greatest(3, (select count(*) from content_reads r where r.account_id = a.id and not r.ok and r.error = 'account_not_found' and r.at > coalesce(gone.last_ok, '-infinity'))),
  missing_since = case when gone.last_ok is null and gone.last_reading is not null then gone.last_reading
                       else coalesce((select min(at) from content_reads r where r.account_id = a.id and not r.ok and r.error = 'account_not_found' and r.at > coalesce(gone.last_ok, '-infinity')), now()) end
from gone where gone.id = a.id;
