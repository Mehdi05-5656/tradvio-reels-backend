import test from "node:test";
import assert from "node:assert/strict";
import { addMonths, captionKey, creatorStat, cycleFor, localDate, localMidnight, pairPosts, sanitizeCreator, sortCreators, zoneOffsetMin, type CreatorAccountRow, type CreatorRow, type CreatorVideoRow } from "../src/studio-content-creators.js";

const H = 3600_000, D = 24 * H;
const DEC1 = Date.UTC(2026, 11, 1, 8); // Dec 1 2026 00:00 PT
const iso = (t: number) => new Date(t).toISOString();
let n = 0;
const vid = (account_id: string, platform: string, t: number, duration_s: number | null, caption: string | null = null, views = 100): CreatorVideoRow =>
  ({ id: `v${++n}`, account_id, platform, url: `https://x/${n}`, caption, posted_at: iso(t), duration_s, views, thumb_key: null });
const acct = (id: string, platform: string, creator_id: string | null, latest: string | null = null): CreatorAccountRow =>
  ({ id, platform, handle: id, display_name: null, avatar_key: null, owner_kind: "creator", enabled: true, url: null, latest_posted_at: latest, creator_id });
const creator = (over: Partial<CreatorRow> = {}): CreatorRow => ({ id: "c1", name: "Kay", start_date: "2026-12-05", posts_per_cycle: 45, on_retainer: true, contact: null, note: null, ...over });

test("local days are Pacific, through the daylight-saving change", () => {
  assert.equal(localMidnight(2026, 12, 1), DEC1);
  assert.equal(zoneOffsetMin(DEC1), -480);
  assert.equal(localMidnight(2027, 3, 15), Date.UTC(2027, 2, 15, 7)); // PDT from Mar 14 2027
  assert.equal(localMidnight(2027, 3, 13), Date.UTC(2027, 2, 13, 8));
  assert.equal(localDate(Date.UTC(2026, 11, 6, 2, 36)), "2026-12-05"); // 02:36 UTC on the 6th is the evening of the 5th in LA
  assert.equal(addMonths("2026-12", 1), "2027-01");
  assert.equal(addMonths("2027-01", -1), "2026-12");
});

test("the first cycle runs from the start date and is prorated; later months are the full 45", () => {
  const dec = cycleFor(creator(), "2026-12")!;
  assert.equal(dec.start, localMidnight(2026, 12, 5));
  assert.equal(dec.days, 27);
  assert.equal(dec.target, 39); // 45 × 27 / 31 = 39.2
  assert.equal(dec.prorated, true);
  const jan = cycleFor(creator(), "2027-01")!;
  assert.deepEqual([jan.target, jan.prorated, jan.days], [45, false, 31]);
  assert.equal(cycleFor(creator({ start_date: "2026-11-03" }), "2026-12")!.target, 45); // started before December: full month
  assert.equal(cycleFor(creator({ start_date: "2026-12-01" }), "2026-12")!.target, 45);
  assert.equal(cycleFor(creator({ start_date: "2026-12-31" }), "2026-12")!.target, 1);
  assert.equal(cycleFor(creator({ start_date: "2027-01-10" }), "2026-12"), null);
  assert.equal(cycleFor(creator({ start_date: null }), "2026-12"), null);
  assert.equal(cycleFor(creator({ posts_per_cycle: 30 }), "2027-02")!.target, 30);
});

test("the same video on Instagram and TikTok is one post; a re-cut with the same caption is not", () => {
  const t = DEC1 + 10 * D;
  const posts = pairPosts([
    vid("ig", "instagram", t + 35 * 60_000, 56.306, "Nah that's insane #clipping #clone8"),
    vid("tt", "tiktok", t, 56.3, "Nah that's insane #clipping #clone8"),
    vid("tt", "tiktok", t + 5 * H, 42.3, "Full-time clipper leaks a cheat code"),
    vid("ig", "instagram", t + 5 * H - 2 * 60_000, 41.213, "you have to watch this"),
    vid("tt", "tiktok", t + 9 * H, 31.8, "Is she gonna love this"),
    vid("ig", "instagram", t + 10 * H, 30.1, "Is she gonna love this"), // same words, different length: a new video
  ]);
  assert.equal(posts.length, 5);
  assert.deepEqual(posts[0].platforms.sort(), ["instagram", "tiktok"]);
  assert.equal(posts[0].at, t);
  assert.ok(posts.slice(1).every((p) => p.platforms.length === 1));
});

test("pairs follow the caption when a length is missing, stay within 24 hours (3 for whole seconds), and keep one video per account", () => {
  const t = DEC1 + 3 * D;
  assert.equal(pairPosts([vid("ig", "instagram", t, null, "Lock in today #clone8"), vid("tt", "tiktok", t + 20 * H, 45.5, "Lock in today")]).length, 1);
  assert.equal(pairPosts([vid("ig", "instagram", t, 45.5), vid("tt", "tiktok", t + 25 * H, 45.5)]).length, 2);
  assert.equal(pairPosts([vid("ig", "instagram", t, 40.052), vid("tt", "tiktok", t + H, 40)]).length, 1); // TikTok in whole seconds
  assert.equal(pairPosts([vid("ig", "instagram", t, 40.052), vid("tt", "tiktok", t + 5 * H, 40)]).length, 2);
  assert.equal(pairPosts([vid("ig", "instagram", t, 57.119), vid("tt", "tiktok", t + 2 * H, 57.3)]).length, 2); // 0.18 s apart: another cut
  // two Instagram videos of the same length cannot both join one TikTok
  const three = pairPosts([vid("ig", "instagram", t, 36.2), vid("ig", "instagram", t + H, 36.2), vid("tt", "tiktok", t + 2 * H, 36.2)]);
  assert.equal(three.length, 2);
  assert.equal(three.find((p) => p.platforms.length === 2)!.videos.find((v) => v.platform === "instagram")!.posted_at, iso(t + H)); // the closer one
  assert.equal(captionKey("#fyp #viral"), "");
});

test("on pace is green, behind is orange, 3 quiet days is red", () => {
  const accounts = [acct("ig", "instagram", "c1"), acct("tt", "tiktok", "c1")];
  const c = creator({ start_date: "2026-12-01" });
  const now = DEC1 + 10 * D; // a third of December gone: 45 × 10/31 = 14.5, expected 14
  const daily = (k: number, last = 0) => Array.from({ length: k }, (_, i) => [vid("ig", "instagram", DEC1 + i * (10 * D - last) / k + H, 40 + i), vid("tt", "tiktok", DEC1 + i * (10 * D - last) / k + 2 * H, 40 + i + 0.05)]).flat();
  const onPace = creatorStat(c, accounts, daily(15), "2026-12", now);
  assert.equal(onPace.posts, 15); // 30 videos, 15 posts
  assert.equal(onPace.both, 15);
  assert.deepEqual([onPace.status, onPace.tone, onPace.expected_now, onPace.target], ["on_track", "green", 14, 45]);
  const behind = creatorStat(c, accounts, daily(8), "2026-12", now);
  assert.deepEqual([behind.status, behind.tone], ["behind", "orange"]);
  assert.ok(behind.needs_per_day! > 1.6);
  const quiet = creatorStat(c, accounts, daily(15, 4 * D), "2026-12", now);
  assert.deepEqual([quiet.status, quiet.tone], ["stopped", "red"]);
  assert.equal(quiet.days_since_post, 4);
});

test("over the target: the extras are counted, split into both platforms and one platform", () => {
  const accounts = [acct("ig", "instagram", "c1"), acct("tt", "tiktok", "c1")];
  const c = creator({ start_date: "2026-12-01", posts_per_cycle: 3 });
  const t = DEC1 + D;
  const s = creatorStat(c, accounts, [
    vid("ig", "instagram", t, 30.0), vid("tt", "tiktok", t + H, 30.05),
    vid("ig", "instagram", t + 2 * H, 31), vid("ig", "instagram", t + 3 * H, 32), vid("tt", "tiktok", t + 4 * H, 33),
    vid("ig", "instagram", t + 5 * H, 34), vid("tt", "tiktok", t + 6 * H, 34.04),
  ], "2026-12", t + 7 * H);
  assert.deepEqual([s.posts, s.target, s.over, s.status, s.tone], [5, 3, 2, "met", "green"]);
  assert.deepEqual([s.both, s.only], [2, { instagram: 2, tiktok: 1 }]);
  assert.deepEqual([s.over_both, s.over_only], [1, { tiktok: 1 }]);
  assert.deepEqual(s.videos_by_platform, { instagram: 4, tiktok: 3 });
  assert.equal(s.items.length, 5);
});

test("a past cycle that missed is red; a creator who has not posted yet is grey for 3 days, then red", () => {
  const accounts = [acct("ig", "instagram", "c1")];
  const c = creator({ start_date: "2026-12-01", posts_per_cycle: 10 });
  const past = creatorStat(c, accounts, [vid("ig", "instagram", DEC1 + D, 20)], "2026-12", Date.UTC(2027, 0, 5));
  assert.deepEqual([past.status, past.tone, past.posts, past.projected], ["missed", "red", 1, 1]);
  const fresh = creator({ start_date: "2026-12-16" });
  assert.equal(creatorStat(fresh, accounts, [], "2026-12", localMidnight(2026, 12, 16) + 2 * D).status, "not_started");
  assert.equal(creatorStat(fresh, accounts, [], "2026-12", localMidnight(2026, 12, 16) + 4 * D).status, "stopped");
  assert.equal(creatorStat(creator({ start_date: null }), accounts, [], "2026-12", DEC1 + D).status, "no_start");
  assert.equal(creatorStat(creator({ on_retainer: false }), accounts, [], "2026-12", DEC1 + D).status, "off");
  // posts on accounts that are not theirs are not counted
  assert.equal(creatorStat(c, [acct("ig", "instagram", "c2")], [vid("ig", "instagram", DEC1 + D, 20)], "2026-12", DEC1 + 2 * D).posts, 0);
});

test("the list puts stopped and behind first", () => {
  const accounts = [acct("a", "instagram", "c1"), acct("b", "instagram", "c2"), acct("c", "instagram", "c3")];
  const now = DEC1 + 10 * D;
  const s = (id: string, vs: CreatorVideoRow[]) => creatorStat(creator({ id, name: id, start_date: "2026-12-01" }), accounts, vs, "2026-12", now);
  const many = (a: string, k: number) => Array.from({ length: k }, (_, i) => vid(a, "instagram", now - (k - i) * 12 * H, 40 + i));
  const order = sortCreators([s("c1", many("a", 20)), s("c2", many("b", 3)), s("c3", [vid("c", "instagram", now - 5 * D, 20)])]).map((x) => x.status);
  assert.deepEqual(order, ["stopped", "behind", "on_track"]);
});

test("what the owner saves for a creator is checked", () => {
  assert.deepEqual(sanitizeCreator({ name: " Kay ", start_date: "2026-12-05" }), { row: { name: "Kay", start_date: "2026-12-05", posts_per_cycle: 45, on_retainer: true, contact: null, note: null }, account_ids: null });
  assert.deepEqual(sanitizeCreator({ name: "" }), { error: "name_required" });
  assert.deepEqual(sanitizeCreator({ name: "x", start_date: "2026-02-30" }), { error: "invalid_start_date" });
  assert.deepEqual(sanitizeCreator({ name: "x", posts_per_cycle: 0 }), { error: "invalid_posts_per_cycle" });
  assert.deepEqual(sanitizeCreator({ name: "x", account_ids: ["nope"] }), { error: "invalid_accounts" });
  const ok = sanitizeCreator({ name: "x", account_ids: ["11111111-2222-3333-4444-555555555555", "11111111-2222-3333-4444-555555555555"], on_retainer: false, contact: " @kay on IG " });
  assert.ok(!("error" in ok) && ok.account_ids!.length === 1 && ok.row.on_retainer === false && ok.row.contact === "@kay on IG");
});
