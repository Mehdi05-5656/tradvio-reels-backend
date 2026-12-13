// Connector v2, groups "shorts" and "edit" (src/mcp-v2/shorts.ts, src/mcp-v2/edit.ts): every spend tool prices first and
// starts only with confirm: true, sending the Studio exactly the body its page sends (the page lines are cited beside
// each expected body; pages are tradvio-reels-v2 origin/feat/studio src/pages/studio/*); the free steps call their own
// routes; bad input is refused before anything is called.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Ctx } from "../src/mcp-v2/common.ts";
import { SHORTS_TOOLS, shortsCharacters } from "../src/mcp-v2/shorts.ts";
import { EDIT_TOOLS, fitShots } from "../src/mcp-v2/edit.ts";

type Call = { method: string; path: string; body?: any; headers?: Record<string, string> };
const ctx: Ctx = { client: "claude" };
const QUOTE = { status: 200, json: { credits: 120, summary: "The thing · 30 s" } };
const ME = { status: 200, json: { balance: 900, active: true } };
const JOB = { status: 201, json: { job: { id: "99999999-9999-4999-8999-999999999999" } } };
const fake = (answers: Record<string, { status: number; json: any }> = {}) => {
  const calls: Call[] = [];
  const all: Record<string, { status: number; json: any }> = { "POST /api/studio/quote": QUOTE, "GET /api/studio/me": ME, "POST /api/studio/jobs": JOB, ...answers };
  const call = async (method: "GET" | "POST", path: string, body?: unknown, o?: { headers?: Record<string, string> }) => { calls.push({ method, path, body, headers: o?.headers }); return all[`${method} ${path}`] ?? { status: 404, json: { error: "nope" } }; };
  return { call, calls };
};
const TOOLS = [...SHORTS_TOOLS, ...EDIT_TOOLS];
const tool = (name: string) => { const t = TOOLS.find((x) => x.def.name === name); assert.ok(t, name); return t!; };
const run = (name: string, a: any, s: ReturnType<typeof fake>) => tool(name).run(a, s.call as any, ctx);
const text = (r: any) => r.content[0].text as string;
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc", D = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

/** The two halves every spend tool keeps: a price with nothing started, then the same body to /jobs. */
async function pricesThenStarts(name: string, a: any, body: any) {
  const q = fake();
  const priced = await run(name, a, q);
  assert.equal(priced.isError, undefined, text(priced));
  assert.deepEqual(q.calls.map((c) => `${c.method} ${c.path}`).sort(), ["GET /api/studio/me", "POST /api/studio/quote"], `${name}: no confirm, only a price`);
  assert.deepEqual(q.calls.find((c) => c.path === "/api/studio/quote")!.body, body, `${name}: the quote gets the page's body`);
  assert.match(text(priced), /120 credits/); assert.match(text(priced), /Nothing has been spent/);
  assert.equal(priced.structuredContent?.started, false);
  const s = fake();
  const started = await run(name, { ...a, confirm: true }, s);
  const job = s.calls.find((c) => c.path === "/api/studio/jobs");
  assert.ok(job, `${name}: confirm starts it`);
  assert.deepEqual(job!.body, body, `${name}: /jobs gets the page's body`);
  assert.equal(job!.headers?.["x-clone8-feature"], name);
  assert.equal(started.structuredContent?.started, true);
  assert.equal(started.structuredContent?.job_id, JOB.json.job.id);
}

test("every tool: unique clone8_ name, its group, its open switch, a short plain description, the right annotations, no supplier named", () => {
  const names = TOOLS.map((t) => t.def.name);
  assert.equal(new Set(names).size, names.length);
  assert.deepEqual(SHORTS_TOOLS.map((t) => [t.def.name, t.open]), [["clone8_shorts_formats", "shorts"], ["clone8_make_short", "shorts"], ["clone8_cartoon_shows", "cartoon"], ["clone8_make_cartoon_episode", "cartoon"], ["clone8_make_cliffhanger", "drama"]]);
  assert.deepEqual(EDIT_TOOLS.map((t) => [t.def.name, t.open]), [["clone8_reshoot_plan", "reshoot"], ["clone8_make_reshoot", "reshoot"], ["clone8_stunt_ideas", "stunts"], ["clone8_make_stunt", "stunts"], ["clone8_edit_open", "editing_studios"], ["clone8_edit_read", "editing_studios"], ["clone8_edit_export", "editing_studios"]]);
  for (const t of SHORTS_TOOLS) assert.equal(t.group, "shorts");
  for (const t of EDIT_TOOLS) assert.equal(t.group, "edit");
  for (const t of TOOLS) {
    const d = t.def, spend = d.name.startsWith("clone8_make_");
    assert.ok(d.title && d.description.length > 40 && d.description.length < 420, d.name);
    assert.equal(d.annotations.openWorldHint, false, d.name);
    if (spend) { assert.equal(d.annotations.readOnlyHint, false); assert.match(d.description, /only with confirm: true/); assert.ok((d.inputSchema as any).properties.confirm, d.name); }
    else assert.match(d.description, /Free/, d.name);
    assert.doesNotMatch(JSON.stringify(d), /seedance|wan[ -]?\d|kling|higgsfield|fal\.ai|elevenlabs|gemini|anthropic|haiku|sonnet|openai/i, d.name);
  }
  assert.ok(!TOOLS.some((t) => /generate/.test(t.def.name)), "the paid scene edits (/studios/:id/generate) are not exposed");
});

// ---------------------------------------------------------------------------------------------------
// AI Shorts
// ---------------------------------------------------------------------------------------------------
test("make_short: a format and a line, priced then started with Shorts.tsx's body", async () => {
  // Shorts.tsx line 159: { tool: 'instrument', asset_id: null, options: { shorts: { format, idea, seconds, speed, references?, previous_job | character } } }
  await pricesThenStarts("clone8_make_short", { format: "security_camera", idea: "  A raccoon finds the trampoline  ", seconds: 10, speed: "fast" },
    { tool: "instrument", asset_id: null, options: { shorts: { format: "security_camera", idea: "A raccoon finds the trampoline", seconds: 10, speed: "fast" } } });
  // a new character (the page's kept character with no job yet)
  await pricesThenStarts("clone8_make_short", { format: "animated_story", idea: "A fox builds a snowman", seconds: 15, character: "A small orange fox in a green scarf" },
    { tool: "instrument", asset_id: null, options: { shorts: { format: "animated_story", idea: "A fox builds a snowman", seconds: 15, speed: "standard", character: { describe: "A small orange fox in a green scarf" } } } });
  // the next episode: previous_job wins over a description, as on the page (kept.job ? previous_job : character)
  await pricesThenStarts("clone8_make_short", { format: "animated_story", idea: "The fox goes sledding", seconds: 15, next_episode_of: A, character: "ignored", pictures: [B] },
    { tool: "instrument", asset_id: null, options: { shorts: { format: "animated_story", idea: "The fox goes sledding", seconds: 15, speed: "standard", references: [B], previous_job: A } } });
});

test("make_short: bad input is refused before anything is called; the Studio's refusal comes back in its words", async () => {
  for (const a of [{ idea: "x", seconds: 10 }, { format: "anime", seconds: 10 }, { format: "anime", idea: "a line" }, { format: "anime", idea: "a line", seconds: 10, pictures: ["nope"] }, { format: "anime", idea: "a line", seconds: 10, next_episode_of: "nope" }]) {
    const s = fake(); const r = await run("clone8_make_short", a, s);
    assert.equal(r.isError, true, JSON.stringify(a)); assert.equal(s.calls.length, 0);
  }
  const s = fake({ "POST /api/studio/quote": { status: 422, json: { error: "shorts_idea_refused", detail: "That idea cannot be filmed" } } });
  const r = await run("clone8_make_short", { format: "anime", idea: "a line here", seconds: 10, confirm: true }, s);
  assert.equal(r.isError, true); assert.match(text(r), /cannot be filmed/);
  assert.ok(!s.calls.some((c) => c.path === "/api/studio/jobs"), "a refused quote starts nothing");
});

test("shorts_formats: the config's formats and prices, and the person's characters with the job a next episode continues", async () => {
  const cfg = { name: "AI Shorts", limits: { idea_min: 8, idea_max: 400 }, engines: { standard: { minutes: [3, 6] }, fast: { max_seconds: 8 } },
    formats: [{ id: "animated_story", name: "Animated story", line: "A cartoon.", lengths: [15, 30], characters: true, pictures: true, fast: false, prices: [{ seconds: 15, credits: 200, with_new_character: 230 }, { seconds: 30, credits: 380, with_new_character: 410 }] },
      { id: "security_camera", name: "Security camera", line: "Caught on camera.", lengths: [8, 10], characters: false, pictures: false, fast: true, prices: [{ seconds: 8, credits: 90, with_new_character: null }] }] };
  const jobs = { jobs: [
    { id: C, tool: "instrument", status: "done", options: { endpoint: "clone8/shorts", shorts: { character: { describe: "An orange fox" } } } },
    { id: D, tool: "instrument", status: "done", options: { endpoint: "clone8/shorts", shorts: { character: { describe: "An orange fox" } } } },
    { id: A, tool: "instrument", status: "running", options: { endpoint: "clone8/shorts", shorts: { character: { describe: "A blue whale" } } } },
    { id: B, tool: "clips", status: "done", options: {} },
  ] };
  const s = fake({ "GET /api/studio/shorts/config": { status: 200, json: cfg }, "GET /api/studio/jobs": { status: 200, json: jobs } });
  const r = await run("clone8_shorts_formats", {}, s);
  const t = text(r);
  assert.deepEqual(s.calls.map((c) => `${c.method} ${c.path}`), ["GET /api/studio/shorts/config", "GET /api/studio/jobs"]);
  assert.match(t, /animated_story: Animated story\. A cartoon\. Lengths: 15 s: 200 credits, 30 s: 380 credits; keeps a character \(a new one: 15 s 230, 30 s 410 credits\)/);
  assert.match(t, /security_camera: .*no saved characters; does not take the person's own pictures; "fast" works up to 8 s/);
  assert.match(t, new RegExp(`"An orange fox" \\(2 episodes\\): next_episode_of ${C}`));
  assert.doesNotMatch(t, /blue whale/, "only finished Shorts keep a character");
  assert.deepEqual(shortsCharacters(jobs.jobs), [{ describe: "An orange fox", job: C, episodes: 2 }]);
  const closed = await run("clone8_shorts_formats", {}, fake({ "GET /api/studio/shorts/config": { status: 503, json: { error: "tool_not_open", detail: "AI Shorts opens soon" } } }));
  assert.equal(closed.isError, true); assert.match(text(closed), /opens soon/);
});

// ---------------------------------------------------------------------------------------------------
// Cartoon Channel
// ---------------------------------------------------------------------------------------------------
test("make_cartoon_episode: a new episode and a next scene, with Cartoon.tsx's body", async () => {
  // Cartoon.tsx line 183: { shorts: { show: { id, episode? }, cast, idea, seconds, aspect, talk?, lines? } }
  await pricesThenStarts("clone8_make_cartoon_episode", { show_id: A, cast: ["m1", "m2"], idea: "Finn wants the tallest tower", seconds: 15 },
    { tool: "instrument", asset_id: null, options: { shorts: { show: { id: A }, cast: ["m1", "m2"], idea: "Finn wants the tallest tower", seconds: 15, aspect: "9:16" } } });
  await pricesThenStarts("clone8_make_cartoon_episode", { show_id: A, episode_id: B, cast: ["m1", "m2"], idea: "The tower falls on Pip", seconds: 30, aspect: "16:9", talk: "own", lines: [{ who: "m1", text: "“Look out!”" }, { who: "m2", text: "Too late" }] },
    { tool: "instrument", asset_id: null, options: { shorts: { show: { id: A, episode: B }, cast: ["m1", "m2"], idea: "The tower falls on Pip", seconds: 30, aspect: "16:9", talk: "own", lines: [{ who: "m1", text: "Look out!" }, { who: "m2", text: "Too late" }] } } });
  await pricesThenStarts("clone8_make_cartoon_episode", { show_id: A, cast: ["m1"], idea: "Finn sings to the moon", seconds: 15, talk: "write", lines: [{ who: "m1", text: "dropped" }] },
    { tool: "instrument", asset_id: null, options: { shorts: { show: { id: A }, cast: ["m1"], idea: "Finn sings to the moon", seconds: 15, aspect: "9:16", talk: "write" } } });
  for (const a of [{ cast: ["m1"], idea: "long enough idea", seconds: 15 }, { show_id: A, cast: [], idea: "long enough idea", seconds: 15 }, { show_id: A, cast: ["m1"], idea: "short", seconds: 15 },
    { show_id: A, cast: ["m1"], idea: "long enough idea", seconds: 15, talk: "own" }, { show_id: A, cast: ["m1"], idea: "long enough idea", seconds: 15, talk: "own", lines: [{ who: "m9", text: "hi" }] }, { show_id: A, episode_id: "x", cast: ["m1"], idea: "long enough idea", seconds: 15 }]) {
    const s = fake(); assert.equal((await run("clone8_make_cartoon_episode", a, s)).isError, true, JSON.stringify(a)); assert.equal(s.calls.length, 0);
  }
});

test("cartoon_shows: the shows, cast ids, episodes and prices by look; none yet sends the person to the page", async () => {
  const j = { lengths: [15, 30], aspects: ["9:16", "16:9"], limits: { scene_cast_max: 3 }, looks: [{ id: "animated_story", name: "Animated story" }], prices: [{ seconds: 15, credits: 1 }],
    prices_by_look: { animated_story: [{ seconds: 15, credits: 260, talk_credits: 300 }, { seconds: 30, credits: 500 }] },
    shows: [{ id: A, name: "Finn and Pip", look: "animated_story", cast: [{ id: "m1", name: "Finn", voice: { url: null } }, { id: "m2", name: "Pip" }, { id: "m3", name: "Gone", gone: true }],
      episodes: [{ id: B, number: 1, title: "The tower", scenes: [{}, {}], aspect: "9:16", making: 1 }] }] };
  const s = fake({ "GET /api/studio/cartoon": { status: 200, json: j } });
  const t = text(await run("clone8_cartoon_shows", {}, s));
  assert.deepEqual(s.calls.map((c) => `${c.method} ${c.path}`), ["GET /api/studio/cartoon"]);
  assert.match(t, new RegExp(`Finn and Pip \\(${A}\\), look Animated story\\. Scenes: 15 s 260 credits \\(300 with talking\\), 30 s 500 credits`));
  assert.match(t, /cast: Finn \(m1, has a voice\), Pip \(m2\)$/m); assert.doesNotMatch(t, /Gone/);
  assert.match(t, new RegExp(`episode 1 "The tower" \\(${B}\\): 2 scenes, 9:16, 1 being made`));
  assert.match(text(await run("clone8_cartoon_shows", {}, fake({ "GET /api/studio/cartoon": { status: 200, json: { ...j, shows: [] } } }))), /#studio\/cartoon/);
});

// ---------------------------------------------------------------------------------------------------
// Cliffhanger
// ---------------------------------------------------------------------------------------------------
test("make_cliffhanger: a new episode and part 2, with Cliffhanger.tsx dramaRequest's body", async () => {
  // Cliffhanger.tsx lines 47-48: { drama: { cast: [{ name, describe, asset_id }], story, vibe, vibe_text, length } }
  await pricesThenStarts("clone8_make_cliffhanger", { story: "  She finds a letter from her dead sister  ", vibe: "thriller", length: 90, cast: [{ name: " Mia ", describe: "a woman in her 30s, red coat" }, { name: "Tom", asset_id: A }] },
    { tool: "instrument", asset_id: null, options: { drama: { cast: [{ name: "Mia", describe: "a woman in her 30s, red coat", asset_id: null }, { name: "Tom", describe: "", asset_id: A }], story: "She finds a letter from her dead sister", vibe: "thriller", vibe_text: null, length: 90 } } });
  // no vibe, no cast, the page's default length (60)
  await pricesThenStarts("clone8_make_cliffhanger", { story: "A stranger knocks at midnight", vibe: "custom", vibe_text: " slow burn " },
    { tool: "instrument", asset_id: null, options: { drama: { cast: [], story: "A stranger knocks at midnight", vibe: "custom", vibe_text: "slow burn", length: 60 } } });
  // Cliffhanger.tsx line 41: part 2 carries the cast and story over
  await pricesThenStarts("clone8_make_cliffhanger", { previous_job: B, length: 30 },
    { tool: "instrument", asset_id: null, options: { drama: { previous_job: B, story: "", length: 30 } } });
  for (const a of [{ story: "too short" }, { story: "A long enough story here", cast: [{ name: "Mia" }] }, { story: "A long enough story here", cast: [{ name: "Mia", describe: "a woman" }, { name: "mia", describe: "another" }] }, { previous_job: "nope" }]) {
    const s = fake(); assert.equal((await run("clone8_make_cliffhanger", a, s)).isError, true, JSON.stringify(a)); assert.equal(s.calls.length, 0);
  }
});

// ---------------------------------------------------------------------------------------------------
// Reshoot
// ---------------------------------------------------------------------------------------------------
const PLAN_SHOTS = [
  { start: 0, end: 5.2, keep: true, angle: "same", move: "none", light: "same", place: "", outfit: "", why: "The hook" },
  { start: 5.2, end: 11, keep: false, angle: "closeup", move: "none", light: "same", place: "", outfit: "", why: "The punchline" },
  { start: 11, end: 16.4, keep: false, angle: "wide", move: "none", light: "neon", place: " neon-lit street ", outfit: "" },
];
test("make_reshoot: multicam and one look, with Reshoot.tsx make()'s body after the page's fitting", async () => {
  // Reshoot.tsx line 576: { rights: true, mode: 'multicam', shots: [{ start, end, keep, angle, move, light, place, outfit, why? }] }
  await pricesThenStarts("clone8_make_reshoot", { asset_id: A, rights: true, shots: PLAN_SHOTS },
    { tool: "reshoot", asset_id: A, options: { rights: true, mode: "multicam", shots: [
      { start: 0, end: 5.2, keep: true, angle: "same", move: "none", light: "same", place: "", outfit: "", why: "The hook" },
      { start: 5.2, end: 11, keep: false, angle: "closeup", move: "none", light: "same", place: "", outfit: "", why: "The punchline" },
      { start: 11, end: 16.4, keep: false, angle: "wide", move: "none", light: "neon", place: "neon-lit street", outfit: "" }] } });
  // Reshoot.tsx line 575: { rights: true, mode: 'look', look: { light, place, outfit }, shots: [{ start, end }] }
  await pricesThenStarts("clone8_make_reshoot", { asset_id: A, rights: true, mode: "look", look: { light: "golden_hour", place: " beach " }, shots: PLAN_SHOTS },
    { tool: "reshoot", asset_id: A, options: { rights: true, mode: "look", look: { light: "golden_hour", place: "beach", outfit: "" }, shots: [{ start: 0, end: 5.2 }, { start: 5.2, end: 11 }, { start: 11, end: 16.4 }] } });
  // rights first, then the edit
  for (const a of [{ asset_id: A, shots: PLAN_SHOTS }, { asset_id: "x", rights: true, shots: PLAN_SHOTS }, { asset_id: A, rights: true }, { asset_id: A, rights: true, shots: [{ start: 0, end: 5 }] }, { asset_id: A, rights: true, mode: "look", look: {} }, { asset_id: A, rights: true, shots: [{ start: 3, end: 1, angle: "low" }] }]) {
    const s = fake(); assert.equal((await run("clone8_make_reshoot", a, s)).isError, true, JSON.stringify(a)); assert.equal(s.calls.length, 0);
  }
});

test("fitShots is the page's: a long changed shot is filmed in parts, a short one borrows time, a third move holds still", () => {
  const sh = (start: number, end: number, c: any = {}) => ({ id: `${start}`, start, end, keep: !Object.keys(c).length, angle: "same", move: "none", light: "same", place: "", outfit: "", ...c });
  assert.deepEqual(fitShots([sh(0, 4), sh(4, 14, { angle: "low" })]).map((s) => [s.start, s.end, s.angle]), [[0, 4, "same"], [4, 9, "low"], [9, 14, "low"]]);
  assert.deepEqual(fitShots([sh(0, 6), sh(6, 8, { angle: "high" })]).map((s) => [s.start, s.end]), [[0, 4], [4, 8]]);
  assert.deepEqual(fitShots([sh(0, 5, { move: "orbit" }), sh(5, 10, { move: "push_in" }), sh(10, 15, { move: "orbit" })]).map((s) => s.move), ["orbit", "push_in", "none"]);
});

test("reshoot_plan: POST /reshoot/plan with the asset (fresh only when asked), the shots and words said back", async () => {
  const s = fake({ "POST /api/studio/reshoot/plan": { status: 200, json: { seconds: 16.4, shots: PLAN_SHOTS.map((x, i) => ({ ...x, credits: i ? 60 : 0 })), words: [{ text: "Hello", start: 0.3, end: 0.6 }, { text: "there.", start: 6, end: 6.4 }] } } });
  const t = text(await run("clone8_reshoot_plan", { asset_id: A }, s));
  assert.deepEqual(s.calls[0], { method: "POST", path: "/api/studio/reshoot/plan", body: { asset_id: A }, headers: undefined });
  assert.match(t, /16\.4 s take in 3 shots/); assert.match(t, /1\. 0\.0 s-5\.2 s: kept as filmed \(The hook\)\. Says: "Hello"/); assert.match(t, /2\. 5\.2 s-11\.0 s: closeup \(The punchline\), 60 credits\. Says: "there\."/);
  await run("clone8_reshoot_plan", { asset_id: A, fresh: true }, s);
  assert.deepEqual(s.calls[1].body, { asset_id: A, fresh: true });
  const planless = await run("clone8_reshoot_plan", { asset_id: A }, fake({ "POST /api/studio/reshoot/plan": { status: 409, json: { error: "subscription_required", detail: "Reshoot comes with a plan" } } }));
  assert.equal(planless.isError, true); assert.match(text(planless), /needs a Clone8 plan/);
  const bad = fake(); assert.equal((await run("clone8_reshoot_plan", { asset_id: "x" }, bad)).isError, true); assert.equal(bad.calls.length, 0);
});

// ---------------------------------------------------------------------------------------------------
// Stunts
// ---------------------------------------------------------------------------------------------------
test("make_stunt: the gags as Stunts.tsx make() sends them", async () => {
  // Stunts.tsx line 326: { rights: true, speed, gags: [{ at, resume, title, prompt }] }; title from titleOfGag (line 65)
  await pricesThenStarts("clone8_make_stunt", { asset_id: A, rights: true, gags: [{ at: 3.2, resume: 4, title: "Chair launch", prompt: " The chair launches him through the roof " }, { at: 8, prompt: "A piano falls from the sky onto the desk beside him" }] },
    { tool: "stunts", asset_id: A, options: { rights: true, speed: 2, gags: [{ at: 3.2, resume: 4, title: "Chair launch", prompt: "The chair launches him through the roof" }, { at: 8, resume: 8, title: "A piano falls from the", prompt: "A piano falls from the sky onto the desk beside him" }] } });
  await pricesThenStarts("clone8_make_stunt", { asset_id: A, rights: true, speed: 1.5, gags: [{ at: 2, prompt: "The dog lifts off like a rocket" }] },
    { tool: "stunts", asset_id: A, options: { rights: true, speed: 1.5, gags: [{ at: 2, resume: 2, title: "The dog lifts off like", prompt: "The dog lifts off like a rocket" }] } });
  for (const a of [{ asset_id: A, gags: [{ at: 2, prompt: "x happens here" }] }, { asset_id: A, rights: true, gags: [] }, { asset_id: A, rights: true, gags: [{ prompt: "no time given" }] }, { asset_id: "x", rights: true, gags: [{ at: 2, prompt: "x happens" }] }]) {
    const s = fake(); assert.equal((await run("clone8_make_stunt", a, s)).isError, true, JSON.stringify(a)); assert.equal(s.calls.length, 0);
  }
});

test("stunt_ideas: POST /stunts/ideas, the moments and their ideas said back", async () => {
  const s = fake({ "POST /api/studio/stunts/ideas": { status: 200, json: { seconds: 12, moments: [{ at: 3.2, resume: 4, why: "End of the first sentence", ideas: [{ title: "Chair launch", prompt: "The chair launches him" }] }] } } });
  const t = text(await run("clone8_stunt_ideas", { asset_id: A, fresh: true }, s));
  assert.deepEqual(s.calls[0].body, { asset_id: A, fresh: true }); assert.equal(s.calls[0].path, "/api/studio/stunts/ideas");
  assert.match(t, /at 3\.2 s \(resume 4\.0 s\), End of the first sentence:\n   - Chair launch: The chair launches him/);
});

// ---------------------------------------------------------------------------------------------------
// Editing Studios
// ---------------------------------------------------------------------------------------------------
const PROJECT = { id: C, asset_id: A, title: "My take", rev: 3, composition: { v: 2, kind: "composition", engine: "x", canvas: { w: 1080, h: 1920, fps: 30, format: "9:16" }, media: {}, tracks: [{ id: "v", kind: "video", items: [{ id: "i1", type: "video", media: "m1", in: 0, out: 12.5, at: 0, speed: 1, volume: 1 }] }, { id: "t", kind: "text", items: [] }] }, export: { state: "idle", error: null, at: null, rev: null, asset_id: null } };
test("edit_open, edit_read, edit_export: the Studio's own routes; export is free and can be split", async () => {
  const s = fake({ "POST /api/studio/studios/open": { status: 200, json: PROJECT }, [`GET /api/studio/studios/${C}`]: { status: 200, json: { ...PROJECT, export: { state: "done", asset_id: D } } },
    [`GET /api/studio/studios/${C}/words`]: { status: 200, json: { media: { m1: [{ text: "Hi", start: 0.2, end: 0.4 }] }, language: "en", can_hear: null } },
    [`GET /api/studio/studios/${C}/shots`]: { status: 200, json: { media: { m1: [4.1, 8] } } },
    [`POST /api/studio/studios/${C}/export`]: { status: 202, json: { ...PROJECT, export: { state: "queued" } } } });
  const opened = await run("clone8_edit_open", { asset_id: A }, s);
  assert.deepEqual(s.calls[0], { method: "POST", path: "/api/studio/studios/open", body: { asset_id: A }, headers: undefined }); // EditingStudios.tsx line 75 (studiosOpen)
  assert.match(text(opened), new RegExp(`Project ${C} "My take", 12\\.5 s \\(1 video\\)\\. Not exported yet\\. .*#studio/editing\\?project=${C}`));
  assert.equal(opened.structuredContent?.id, C);
  const read = await run("clone8_edit_read", { project_id: C }, s);
  assert.deepEqual(s.calls.slice(1).map((c) => `${c.method} ${c.path}`), [`GET /api/studio/studios/${C}`, `GET /api/studio/studios/${C}/words`, `GET /api/studio/studios/${C}/shots`]);
  assert.match(text(read), new RegExp(`Last export: library video ${D}`)); assert.match(text(read), /Words \(en\): \[0\.2 s\] Hi/); assert.match(text(read), /Camera cuts at: 4\.1 s, 8\.0 s/);
  const ex = await run("clone8_edit_export", { project_id: C }, s);
  assert.deepEqual(s.calls.at(-1)!.body, {}); // EditingStudios.tsx line 499: studiosExport(id) posts {} for the final video
  assert.equal(ex.isError, undefined); assert.match(text(ex), /Exporting now/);
  await run("clone8_edit_export", { project_id: C, split: true }, s);
  assert.deepEqual(s.calls.at(-1)!.body, { mode: "split" });
  assert.ok(!s.calls.some((c) => /quote|jobs|generate/.test(c.path)), "nothing priced or spent");
  const capped = await run("clone8_edit_export", { project_id: C }, fake({ [`POST /api/studio/studios/${C}/export`]: { status: 429, json: { error: "export_cap", detail: "This video was exported 25 times today" } } }));
  assert.equal(capped.isError, true); assert.match(text(capped), /25 times today/);
  const planless = await run("clone8_edit_open", { asset_id: A }, fake({ "POST /api/studio/studios/open": { status: 402, json: { error: "subscription_required" } } }));
  assert.equal(planless.isError, true); assert.match(text(planless), /needs a Clone8 plan/);
  for (const [n, a] of [["clone8_edit_open", { asset_id: "x" }], ["clone8_edit_read", { project_id: "x" }], ["clone8_edit_export", {}]] as const) {
    const b = fake(); assert.equal((await run(n, a, b)).isError, true, n); assert.equal(b.calls.length, 0);
  }
});
