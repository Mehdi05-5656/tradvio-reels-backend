// The story is read for the anime rating before its script is written and before it is filmed (Jan 1 2027).
import test from "node:test";
import assert from "node:assert/strict";
import { forgetStories, storyAsked, storyCheckSystem, storyRefused, STORY_CHECK_ALLOWED } from "../src/studio-anime-story-check.js";
import { forgetEpisodes, writeEpisode } from "../src/studio-anime-episode.js";
import { quoteAnimeEpisode } from "../src/studio-anime-order.js";
import { animeTold } from "../src/anime-watch.js";
import { PLANS } from "../src/studio.js";

const SHOW = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", EP = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ENV = { STUDIO_ANIME_ENABLED: "true", STUDIO_ANIME_OPEN: "true", HIGGSFIELD_API_KEY: "h", ANTHROPIC_API_KEY: "a", FAL_KEY: "f" }, OFF = { ...ENV, STUDIO_ANIME_STORY_CHECK: "off" };
const cast = [{ id: "m1", name: "Sora Ito", describe: "lean, white hair, yellow rain jacket", asset_id: "a1", drawn: true }];
const show = (): any => ({ id: SHOW, user_id: "u1", name: "Lantern Courier", look: "anime", studio: "anime", state: "live", created_at: "2026-12-01", updated_at: "2026-12-02", cast,
  bible: { logline: "A courier fights lantern spirits.", world: "A harbour city.", rules: [], tone: "", relationships: "", places: [], running_gags: [], banned: [], characters: [],
    anime: { genre: "shonen_action", idea: "i", arc: ["a"], places: [{ id: "p1", name: "Gate", describe: "stone arch", layout: "x" }], proposed: [] } } });
const beats = Array.from({ length: 10 }, (_v, i) => ({ from: i * 3, to: i * 3 + 3, camera: "races alongside", what: "the white-haired courier dashes across the wet rooftops, coat snapping", sound: "rain", line: null }));
const CAST = [{ id: "m1", label: "the white-haired courier", look: "Lean build. White hair. Yellow rain jacket." }];
const SP = { title: "Rooftop Run", logline: "A courier outruns the rain.", plot: { setup: "a", development: "b", turn: "c", payoff: "d" }, premise: "a white-haired courier races across the rooftops", world: "harbour rooftops at dusk", cast: CAST, beats };
const row = (o: any = {}): any => ({ id: EP, user_id: "u1", show_id: SHOW, number: 1, title: "Rooftop Run", logline: "l", mode: "action", minutes: null, tier: "standard", state: "outline", kind: "short", seconds: 30, aspect: "16:9", language: "en", credits_quoted: 200, created_at: "2026-12-26", updated_at: "2026-12-26",
  outline: { title: "Rooftop Run", logline: "l", previously: "", cliffhanger: "", hook: "h", props: [], scenes: [], seconds: 30, motion_seconds: 30, screenplay: { v: 1, premise: SP.premise, world: SP.world, cast: CAST, art: "a", sound: "s", beats: o.beats ?? beats } } });
function db(eps: any[] = []) {
  const inserted: any[] = [], tables: Record<string, any[]> = { studio_episodes: eps, studio_shows: [show()], studio_jobs: [], studio_assets: [{ id: "a1", user_id: "u1", object_key: "k1", status: "ready" }], studio_customers: [{ user_id: "u1", plan_id: "creator", status: "active" }] };
  const sb: any = { storage: { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: "https://x/y" }, error: null }), createSignedUrls: async (k: string[]) => ({ data: k.map((x) => ({ path: x, signedUrl: "https://x/y" })), error: null }) }) },
    from: (t: string) => { let rows = [...(tables[t] ?? [])]; const q: any = { eq: (c: string, v: any) => { if (rows.some((r) => c in r)) rows = rows.filter((r) => r[c] === v); return q; }, neq: (c: string, v: any) => { rows = rows.filter((r) => r[c] !== v); return q; },
      insert: (v: any) => { inserted.push([t, v]); rows = [{ id: EP, ...v }]; return q; }, maybeSingle: async () => ({ data: rows[0] ?? null, error: null }), single: async () => ({ data: rows[0] ?? null, error: null }), then: (res: any, rej: any) => Promise.resolve({ data: rows, error: null }).then(res, rej) };
      for (const k of ["select", "order", "limit", "or", "gte", "gt", "lt", "not", "is", "in", "contains", "filter", "update", "upsert"]) q[k] ??= () => q; return q; }, rpc: async () => ({ data: null, error: null }) };
  return { sb, inserted };
}
/** The check's model and the writer, each with what it was asked. */
function models(verdict: any, status = 200) {
  const checks: any[] = [], writes: any[] = [], lines: string[] = [];
  const fetch = (async (url: string, init: any) => { const body = JSON.parse(init.body);
    const say = Array.isArray(verdict) ? verdict[Math.min(checks.length, verdict.length - 1)] : verdict;
    if (body.system === storyCheckSystem("asked") || body.system === storyCheckSystem("shots")) { checks.push(body); return status === 200 && say !== "lost" ? new Response(JSON.stringify({ model: body.model, stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(say) }], usage: { input_tokens: 900, output_tokens: 20 } }), { status }) : new Response("{}", { status: status === 200 ? 529 : status }); }
    writes.push(body); // (every other question of the writing, whoever answers it)
    if (/api\.anthropic\.com/.test(String(url))) return new Response("{}", { status: 400 });
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(SP) } }], usage: { cost: 0.05 } }), { status: 200 }); }) as any;
  return { checks, writes, lines, d: (env: any = ENV) => ({ env, log: (l: string) => void lines.push(l), sleep: async () => undefined, planOf: async () => "creator" as const, fetch }) as any };
}
const NO = { ok: false, rule: 2, reason: "The fight keeps showing towels slipping off; change that part" }, YES = { ok: true, rule: 0, reason: "" };
const ask = { kind: "short", seconds: 30, aspect: "16:9", mode: "action", language: "en", tier: "standard", note: "Sora runs from the rain", cast_ids: ["m1"] } as any;

test("a refused story says what to change, what is fine and that nothing was charged", async () => {
  forgetStories(); const m = models(NO), no = await storyRefused(m.d(), { words: "two rivals in towels", cast: [{ name: "A", look: "tall" }] }, "u1");
  assert.equal(no, `The fight keeps showing towels slipping off; change that part. ${STORY_CHECK_ALLOWED}`); assert.match(no!, /Nothing was charged/);
  assert.match(m.checks[0].messages[0].content, /<story>\ntwo rivals in towels\n<\/story>/); assert.match(m.checks[0].messages[0].content, /- A: tall/);
  assert.ok(m.lines.some((l) => l.startsWith("[anime] story refused")));
  forgetStories(); assert.match((await storyRefused(models({ ok: false, rule: 1, reason: "" }).d(), { words: "x" }, null))!, /^This story can't be made here\. Fights/);
});
test("the same story asked again is not read twice, whatever the answer was", async () => {
  for (const [v, n] of [[NO, 2], [YES, 1]] as const) { forgetStories(); const m = models(v), d = m.d(), first = await storyRefused(d, { words: "Towels again" }, "u1", 0);
    assert.equal(await storyRefused(d, { words: "towels again" }, "u1", 60_000), first); assert.equal(m.checks.length, n);
    await storyRefused(d, { words: "towels again" }, "u1", 31 * 60_000); assert.equal(m.checks.length, 2 * n); }
});
test("a story is turned away only when two readings agree; an allowed one is read once", async () => {
  forgetStories(); const both = models([NO, NO]); assert.ok(await storyRefused(both.d(), { words: "a" }, null)); assert.equal(both.checks.length, 2); assert.deepEqual(both.checks[0], both.checks[1]);
  forgetStories(); const odd = models([NO, YES]); assert.equal(await storyRefused(odd.d(), { words: "a" }, null), null); assert.equal(odd.checks.length, 2);
  forgetStories(); const once = models([YES, NO]); assert.equal(await storyRefused(once.d(), { words: "a" }, null), null); assert.equal(once.checks.length, 1);
  forgetStories(); const gone = models([NO, "lost"]); assert.equal(await storyRefused(gone.d(), { words: "a" }, null), null); assert.ok(gone.lines.some((l) => l.startsWith("[anime] story not checked, goes on")));
});
test("a check that does not answer never stops a film, and says so in the log", async () => {
  forgetStories(); const m = models(YES, 529);
  assert.equal(await storyRefused(m.d(), { words: "a fight" }, "u1"), null); assert.ok(m.lines.some((l) => l.startsWith("[anime] story not checked, goes on")));
  const n = models(YES); assert.equal(await storyRefused(n.d({ ...ENV, ANTHROPIC_API_KEY: "" }), { words: "a fight" }, "u1"), null); assert.equal(n.checks.length, 0);
  assert.equal(await storyRefused(m.d(), { words: "  " }, "u1"), null, "nothing to read");
});
test("a story is never turned away for anything but the four: a famous character, a brand, no rule named", async () => {
  for (const rule of [0, undefined, 5]) { forgetStories(); const m = models({ ok: false, rule, reason: "Please use original characters." }); assert.equal(await storyRefused(m.d(), { words: "two famous heroes fight" }, null), null); assert.equal(m.checks.length, 1); }
});
test("switched off, nothing is asked", async () => { forgetStories(); const m = models(NO); assert.equal(await storyRefused(m.d(OFF), { words: "towels" }, "u1"), null); assert.equal(m.checks.length, 0); });
test("the request and the finished script are read by their own rule", async () => {
  assert.match(storyCheckSystem("asked"), /the person's request/); assert.match(storyCheckSystem("shots"), /finished script/); assert.notEqual(storyCheckSystem("asked"), storyCheckSystem("shots"));
  forgetStories(); const m = models(YES); await storyRefused(m.d(), { words: "a" }, null); await storyRefused(m.d(), { shots: ["b"] }, null);
  assert.deepEqual(m.checks.map((c) => c.system), [storyCheckSystem("asked"), storyCheckSystem("shots")]); assert.match(storyAsked({ shots: ["b", "c"] }), /1\. b\n2\. c/);
  assert.equal(storyAsked({ cast: [{ name: "A", look: "Tall. Red coat. Keep on model in extreme foreshortening." }] }), "<characters>\n- A: Tall. Red coat.\n</characters>", "our own drawing note is not the person's");
});
test("a refused story never reaches the writer, and nothing is saved", async () => {
  forgetStories(); forgetEpisodes(); const m = models(NO), { sb, inserted } = db();
  await assert.rejects(writeEpisode(sb, m.d(), "u1", show(), "creator", ask, 0.016), (e: any) => e.code === "anime_refused" && e.status === 422 && /towels slipping off/.test(e.message));
  assert.equal(m.writes.length, 0); assert.equal(inserted.filter(([t]) => t === "studio_episodes").length, 0);
  assert.equal(animeTold({ kind: "failed", code: "anime_refused" } as any), false, "a refusal is kept, and the owner is not woken for it");
});
test("an allowed story is written exactly as without the check: the writer is asked the same, and the same is saved", async () => {
  const run = async (env: any, v: any, status = 200) => { forgetStories(); forgetEpisodes(); const m = models(v, status), { sb, inserted } = db(); await writeEpisode(sb, m.d(env), "u1", show(), "creator", ask, 0.016, 1_000); return { m, saved: inserted.find(([t]) => t === "studio_episodes")?.[1] }; };
  const before = await run(OFF, YES), now = await run(ENV, YES), lost = await run(ENV, YES, 529);
  assert.equal(before.m.checks.length, 0); assert.equal(now.m.checks.length, 1); assert.ok(before.m.writes.length > 0 && before.saved);
  for (const x of [now, lost]) { assert.deepEqual(x.m.writes, before.m.writes); assert.deepEqual(x.saved, before.saved); }
});
test("a storyboard is read as it stands before it is filmed: refused before the price, or ordered exactly as without the check", async () => {
  const order = (env: any, d: any, r = row()) => quoteAnimeEpisode(db([r]).sb, "u1", { show_id: SHOW, episode_id: EP }, PLANS as any, { admin: false, env, plan: "creator", deps: d });
  forgetStories(); const bad = models(NO), changed = row({ beats: [{ ...beats[0], what: "HER OWN NEW SHOT" }, ...beats.slice(1)] });
  await assert.rejects(order(ENV, bad.d(), changed), (e: any) => e.code === "anime_refused" && e.status === 422); assert.match(bad.checks[0].messages[0].content, /1\. HER OWN NEW SHOT/);
  forgetStories(); const ok = models(YES), q = await order(ENV, ok.d()); assert.equal(ok.checks.length, 1); assert.deepEqual(q, await order(OFF, models(YES).d()));
  await order(ENV, ok.d()); assert.equal(ok.checks.length, 1, "its price and its start read it once");
});
