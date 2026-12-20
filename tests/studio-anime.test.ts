import test from "node:test";
import assert from "node:assert/strict";
import { ANIME_GENRES, ANIME_RATING, animeEnabled, animeEpisodeAllowed, animeEpisodeCredits, animeGenre, animeMinuteUsd, animeOnerUsd, animeOpen, screenAnimeText, animeShortCredits } from "../src/studio-anime.js";
import { forgetBibleColumn, readShow, studioOf } from "../src/studio-cartoon.js";

const KEYS = { HIGGSFIELD_API_KEY: "h", ANTHROPIC_API_KEY: "a" };
const FLOOR = 0.01609; // Studio annual: the floor the bake-off priced at

test("anime: off until enabled, admins only until open", () => {
  assert.equal(animeEnabled({ ...KEYS }), false);
  assert.equal(animeEnabled({ ...KEYS, STUDIO_ANIME_ENABLED: "true" }), true);
  assert.equal(animeEnabled({ STUDIO_ANIME_ENABLED: "true" }), false);
  assert.equal(animeOpen({ ...KEYS, STUDIO_ANIME_ENABLED: "true" }), false);
  assert.equal(animeOpen({ ...KEYS, STUDIO_ANIME_ENABLED: "true", STUDIO_ANIME_OPEN: "true" }), true);
  assert.equal(animeOpen({ ...KEYS, STUDIO_ANIME_OPEN: "true" }), false);
});

test("anime: the four launch genres; romance-comedy takes the comedy rules", () => {
  assert.deepEqual(ANIME_GENRES.map((g) => g.id), ["shonen_action", "isekai", "slice_of_life", "romance_comedy"]);
  assert.equal(animeGenre("ISEKAI")?.name, "Isekai");
  assert.equal(animeGenre("mecha"), null);
  assert.deepEqual(ANIME_GENRES.filter((g) => g.comedy).map((g) => g.id), ["romance_comedy"]);
  for (const g of ANIME_GENRES) assert.doesNotMatch(`${g.recipe} ${g.voice}`, /\b(boys?|girls?|men|women|guys|ladies)\b/i, `${g.id} aims at one gender`);
});

test("anime rating: fights and drawn blood pass; gore, sexual content and other people's characters are refused", () => {
  for (const ok of ["Sora's chain becomes a blade and he clashes with the Lantern Wraith", "a sword duel on a rooftop, blood on her cheek", "a monster bursts out of the river and the hero is wounded",
    "a quiet ramen shop in the rain", "two rivals train until they collapse", "Akira and Hinata open a cafe"])
    assert.equal(screenAnimeText(ok), null, ok);
  assert.match(screenAnimeText("Naruto fights Sasuke")!, /belongs to someone else/);
  assert.match(screenAnimeText("make it look like Demon Slayer")!, /Demon Slayer.*belongs/i);
  assert.match(screenAnimeText("in the style of Makoto Shinkai")!, /belongs to someone else/);
  assert.match(screenAnimeText("Gojo vs Sukuna")!, /belongs/);
  assert.match(screenAnimeText("Pikachu cameo")!, /belongs/);
  assert.match(screenAnimeText("a close-up of the dismembered arm")!, /no gore close-ups/);
  assert.match(screenAnimeText("ecchi beach episode")!, /nothing sexual/);
  assert.match(screenAnimeText("a nude scene")!, /cannot be made/);
  assert.equal(screenAnimeText("loli romance"), "That cannot be made here.");
  assert.match(ANIME_RATING, /drawn blood are allowed/);
  assert.match(ANIME_RATING, /Never a real person/);
});

test("anime plan rule: Starter makes shorts only; every episode needs Creator or Studio (owner, Dec 15)", () => {
  assert.deepEqual(animeEpisodeAllowed("starter", "narrated", 3), { ok: false, needs: "creator", why: "Episodes come with Creator or Studio. Starter makes shorts." });
  assert.equal((animeEpisodeAllowed("starter", "acted", 10) as any).needs, "creator");
  for (const p of ["creator", "studio", "business"] as const) assert.deepEqual(animeEpisodeAllowed(p, "acted", 10), { ok: true });
  assert.equal(animeEpisodeAllowed(null, "narrated", 3).ok, false);
});

test("anime price: the measured method (takes of 4-8 s, checks, voices per language) at the Studio-annual floor", () => {
  // Dec 16 2026 (docs/anime/RND_REFILM2.md): about $17 a finished minute at 1080p best, about $6 standard; Dec 19 2026:
  // every picture on Nano Banana Pro ($0.15, the look's own frames) adds about $1.56 a minute
  assert.equal(Number(animeMinuteUsd("narrated", "standard").toFixed(2)), 7.43);
  assert.equal(Number(animeMinuteUsd("acted", "best").toFixed(2)), 19.17);
  assert.equal(animeEpisodeCredits("narrated", "standard", 3, FLOOR), 2770);
  assert.equal(animeEpisodeCredits("narrated", "standard", 5, FLOOR), 4617);
  assert.equal(animeEpisodeCredits("narrated", "standard", 10, FLOOR), 9234);
  assert.equal(animeEpisodeCredits("acted", "standard", 3, FLOOR), 2901);
  assert.equal(animeEpisodeCredits("narrated", "best", 3, FLOOR), 7017);
  // shorts are priced on the dearer of the two methods: SEKAI's continuous runs (two takes a run) are dearer (owner, Dec
  // 17 2026: "Yes, 580 credits" for 30 s standard); a 26 s storyboard is priced at Paper Dragon's measured $3.94
  assert.deepEqual([15, 30, 60].map((x) => animeShortCredits("acted", "standard", x, FLOOR)), [326, 640, 1237]);
  // (Paper Dragon's measured $3.94, plus its 3 openings on Nano Banana Pro at $0.15 instead of $0.03, Dec 19 2026)
  assert.ok(Math.abs(animeOnerUsd("standard", 26) - 4.36) < 0.1, `${animeOnerUsd("standard", 26)}`);
  assert.ok(animeOnerUsd("standard", 30) > animeMinuteUsd("acted", "standard") / 2, "the continuous runs are the dearer method");
  assert.ok(animeEpisodeCredits("narrated", "standard", 3, FLOOR) > 1000, "no episode fits Starter's 1,000 credits: Starter makes shorts");
  assert.ok(animeShortCredits("acted", "standard", 30, FLOOR) < 1000, "a 30 s short fits Starter");
  // at the 50 % floor: the price covers twice our cost
  assert.ok(animeEpisodeCredits("acted", "best", 10, FLOOR) * FLOOR >= animeMinuteUsd("acted", "best") * 10 * 2 - 0.05);
});

// Cartoon keeps out Anime shows, and still works on a database without the studio column.
const SHOW = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
function oneRow(row: any, missing: string[] = []) {
  const calls: string[] = [];
  const sb: any = { from: () => { const q: any = { _cols: "", select(c: string) { q._cols = c; calls.push(c); return q; }, eq() { return q; },
    maybeSingle: async () => { const bad = missing.find((m) => q._cols.split(",").includes(m)); return bad ? { data: null, error: { code: "42703", message: `column studio_shows.${bad} does not exist` } } : { data: row, error: null }; } }; return q; } };
  return { sb, calls };
}
test("cartoon: an Anime show is not a Cartoon show, and the other way round", async () => {
  forgetBibleColumn();
  const base = { id: SHOW, user_id: "u1", name: "Lantern Street", look: "anime", cast: [] };
  assert.equal(studioOf({}), "cartoon");
  assert.equal(studioOf({ studio: "anime" }), "anime");
  await assert.rejects(readShow(oneRow({ ...base, studio: "anime" }).sb, "u1", SHOW), /could not be found/);
  assert.equal((await readShow(oneRow({ ...base, studio: "anime" }).sb, "u1", SHOW, "anime")).name, "Lantern Street");
  await assert.rejects(readShow(oneRow({ ...base, studio: "cartoon" }).sb, "u1", SHOW, "anime"), /could not be found/);
  assert.equal((await readShow(oneRow({ ...base, studio: "cartoon" }).sb, "u1", SHOW)).name, "Lantern Street");
});
test("cartoon: before the migration (no studio column) every show is still read, as a Cartoon show", async () => {
  forgetBibleColumn();
  const { sb, calls } = oneRow({ id: SHOW, user_id: "u1", name: "Snow Pals", look: "animated_story", cast: [] }, ["studio"]);
  assert.equal((await readShow(sb, "u1", SHOW)).name, "Snow Pals");
  assert.match(calls[0], /,studio$/);
  assert.doesNotMatch(calls.at(-1)!, /studio$/);
  assert.match(calls.at(-1)!, /bible/, "the bible column is still read");
  forgetBibleColumn();
});
