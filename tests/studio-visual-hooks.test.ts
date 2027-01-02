import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLANS, toolsEnabled } from "../src/studio.js";
import { resetCutGate } from "../src/studio-capacity.js";
import { resetCostsForTests } from "../src/studio-costs.js";
import { creditValueFloor } from "../src/studio-pricing.js";
import { cleanCast } from "../src/visual-hooks-cast.js";
import { badStretches, castFor, choose, joinPieces, layOver, PIECE_MAX, pairsFor, piecesOf, posesFor, secondLook, sendFrames, sendOf, splitAt, wholeMoment, fitResult, cleanMoment, cleanReading, cutsIn, editBody, hookCostUsd, hookCredits, inspectMoment, joinHook, joinHookGraph, outFps, pairFrames, prepareHook, quoteVisualHook, runVisualHookJob, stillPrompt, videoUsd, visualHook, visualHooksEnabled, visualHooksOpen, wrongWith, type HookDeps, type Look } from "../src/studio-visual-hooks.js";

const U = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", A = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", J = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ON = { STUDIO_VISUAL_HOOKS_ENABLED: "true", HIGGSFIELD_API_KEY: "k", ANTHROPIC_API_KEY: "k", FAL_KEY: "k" }, OPEN = { ...ON, STUDIO_VISUAL_HOOKS_OPEN: "true" };
const asset = (duration = 20) => ({ id: A, kind: "video", name: "talk.mp4", probe: { duration } });
const POSES = [{ frame: 0, hands: [{ who: "p1", side: "left", view: "edge" }, { who: "p1", side: "right", view: "palm" }], cuff: "grey hoodie cuff" }, { frame: 52, hands: [{ who: "p1", side: "left", view: "palm" }, { who: "p1", side: "right", view: "palm" }], cuff: "grey hoodie cuff" }] as any;
const SOLO = { v: 1, people: [{ id: "p1", where: "in the middle, grey hoodie", role: "main", says: "", hands: true }], who: ["p1"], reason: "", sure: true } as any;
const TRIO = { v: 1, people: ["on the left, grey T-shirt", "in the middle, holding a pencil", "on the right, by the glass wall"].map((where, i) => ({ id: `p${i + 1}`, where, role: "cast", says: "", hands: true })), who: ["p3"], reason: "The one on the right says feet.", sure: true } as any;
const at1 = () => "in the middle", solo = { hands: 2, targets: ["in the middle"], others: false }, one3 = { hands: 2, targets: ["on the right by the glass wall"], others: true };
const good: Look = { others: "same", hand: "none", effect: "yes", face: "same", cover: "same" };
function fakeSb() {
  const rpc: any[] = [], files = new Map<string, Buffer>(), uploads: string[] = [];
  const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { ...asset(), object_key: `${U}/x.mp4`, status: "ready" }, error: null }) };
  const sb: any = { rpc: async (name: string, args: any) => { rpc.push({ name, args: structuredClone(args) }); return { data: name === "studio_renew" ? true : { ok: true }, error: null }; }, from: () => q,
    storage: { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: "https://signed.example/x.mp4" }, error: null }),
      download: async (k: string) => (files.has(k) ? { data: new Blob([files.get(k)! as any]), error: null } : { data: null, error: new Error("not found") }),
      upload: async (k: string, b: Buffer, o: any) => { if (!["video/mp4", "image/jpeg", "text/plain"].includes(o?.contentType)) return { error: new Error("type") }; uploads.push(k); files.set(k, b); return { error: null }; } }) } };
  return { sb, rpc, files, uploads };
}
const fails = async (p: Promise<unknown>) => p.then(() => "no error", (e) => e.code ?? String(e));
const look = (found: any = {}, n = { looks: 0, reads: 0 }) => ({ n, deps: { env: OPEN, log: () => undefined, inspect: async () => { n.looks++; return { found: { cuts: [], hdr: null, fps: 30, ...found }, stills: [{ frame: 0, jpeg: Buffer.from("j") }] }; }, read: async () => { n.reads++; return { ...solo, poses: POSES, over_mouth: false }; }, castStills: async () => [], words: async () => [], cast: async () => SOLO } as HookDeps });

test("switches: off by default, owner only until opened, and not on without every engine's key", async () => {
  assert.equal(visualHooksEnabled({}), false); assert.equal(visualHooksEnabled({ ...ON, FAL_KEY: undefined }), false);
  assert.equal(visualHooksEnabled(ON), true); assert.equal(visualHooksOpen(ON), false); assert.equal(visualHooksOpen({ STUDIO_VISUAL_HOOKS_OPEN: "true" }), false); assert.equal(visualHooksOpen(OPEN), true);
  assert.equal((toolsEnabled(ON) as any).visual_hook, false); assert.equal((toolsEnabled(OPEN) as any).visual_hook, true);
  const ask = { hook: "feet", at: 2, seconds: 4, rights: true }, { sb } = fakeSb();
  assert.equal(await fails(quoteVisualHook(sb, { env: {} }, U, PLANS, asset(), ask, { owner: true })), "hooks_off");
  assert.equal(await fails(quoteVisualHook(sb, { ...look().deps, env: ON }, U, PLANS, asset(), ask)), "hooks_off");
  assert.equal((await quoteVisualHook(sb, { ...look().deps, env: ON }, U, PLANS, asset(), ask, { owner: true })).tool, "visual_hook");
});

test("price: what goes in and what comes out are both billed, half a second try is in it, and the margin is at least half", () => {
  assert.equal(videoUsd(), 1, "97 frames = 4.04 s, as 5 in and 5 out at $0.10");
  assert.ok(hookCostUsd(visualHook("feet")!) > 1.6 && hookCostUsd(visualHook("feet")!) < 2);
  for (const id of ["feet", "gravity"]) { const h = visualHook(id)!; assert.ok(hookCredits(h, PLANS) * creditValueFloor(PLANS) >= 2 * hookCostUsd(h) - 1e-9); }
});

test("the moment: whole frames at 24 and at 30, any length from two seconds, inside the video", () => {
  assert.deepEqual(cleanMoment({ at: 3.1, seconds: 4 }, 20), { at: 3.1, frames: 96 }); assert.deepEqual(cleanMoment({ at: 0, seconds: 2 }, 2), { at: 0, frames: 48 });
  assert.equal(cleanMoment({ at: 1, seconds: 3.1 }, 20).frames % 4, 0);
  const code = (o: any, s = 20) => { try { cleanMoment(o, s); return "ok"; } catch (e: any) { return e.code; } };
  assert.deepEqual([code({ at: 1, seconds: 1.5 }), code({ at: 1, seconds: 5 }), code({ at: 17, seconds: 4 }), code({ seconds: 3 }), code({ at: 1 })], ["hook_too_short", "ok", "hook_bad_moment", "hook_bad_moment", "hook_too_short"]);
  assert.deepEqual(cleanMoment({ at: 1, seconds: 5.3 }, 20), { at: 1, frames: 128 }, "a length of their own");
  assert.deepEqual(cleanMoment({ at: 1, seconds: 8.6 }, 9.6), { at: 1, frames: 207 }, "to the end means to the last frame"); assert.deepEqual(cleanMoment({ at: 5.5, seconds: 4 }, 9.6), { at: 5.6, frames: 96 }, "a short one is moved up to the end, at the same price");
  for (const v of [2, 2.37, 4.04, 9.63, 18.9, 59.99]) for (let at = 0; at < v - 2; at += 0.7) for (let s = 2; at + s <= v; s += 0.3) { const m = cleanMoment({ at, seconds: s }, v), end = m.at + m.frames / 24; assert.ok(m.at >= 0 && end <= v + 0.05, `${v} ${at} ${s} ${JSON.stringify(m)}`); assert.ok(v - end < 0.04 || v - end >= 0.15, `a flash of hands at the end: ${v} ${at} ${s} ${JSON.stringify(m)}`); }
});

test("a length of their own over four seconds: priced by its started seconds, a cut inside is fine, and it is made and checked like a whole video", async () => {
  const ask = { hook: "feet", at: 2, seconds: 6, rights: true }, a = fakeSb(), cut = look({ cuts: [2.17] });
  const q = await quoteVisualHook(a.sb, cut.deps, U, PLANS, asset(), ask); assert.equal(q.options.frames, 144); assert.equal(q.options.whole, undefined);
  assert.equal(q.credits, hookCredits(visualHook("feet")!, PLANS, 144)); assert.ok(q.credits > hookCredits(visualHook("feet")!, PLANS));
});

test("refused before anything is charged: a cut inside, no hand, a hook that is not ready, no rights; a moment is looked at once", async () => {
  const ask = { hook: "feet", at: 2, seconds: 4, rights: true }, a = fakeSb();
  const cut = look({ cuts: [2.17] });
  const e: any = await quoteVisualHook(a.sb, cut.deps, U, PLANS, asset(), ask).catch((x) => x);
  assert.equal(e.code, "hook_cut_inside"); assert.match(e.message, /4\.2 s/);
  await fails(quoteVisualHook(a.sb, cut.deps, U, PLANS, asset(), ask)); assert.equal(cut.n.looks, 1, "the look is kept");
  const b = fakeSb(), ok = look();
  for (const [o, want] of [[{ ...ask, hook: "lobster" }, "hook_unknown"], [{ ...ask, hook: "octopus" }, "hook_unknown"], [{ ...ask, rights: "yes" }, "hook_rights"], [{ ...ask, at: 19 }, "hook_bad_moment"]] as any[]) assert.equal(await fails(quoteVisualHook(b.sb, ok.deps, U, PLANS, asset(), o)), want);
  assert.equal(await fails(quoteVisualHook(b.sb, ok.deps, U, PLANS, asset(61), ask)), "hook_video_too_long"); assert.equal(ok.n.looks, 0);
  const key = `${U}/visual-hooks/${A}-2000-96.json`;
  b.files.set(`${U}/visual-hooks/${A}-cast.json`, Buffer.from(JSON.stringify(SOLO)));
  b.files.set(key, Buffer.from(JSON.stringify({ v: 2, cuts: [], hdr: null, fps: 30, readings: { p1: { hands: 0, targets: [], others: false, poses: [], over_mouth: false } } })));
  assert.equal(await fails(quoteVisualHook(b.sb, ok.deps, U, PLANS, asset(), ask)), "hook_no_hands");
  assert.equal(await fails(quoteVisualHook(b.sb, ok.deps, U, PLANS, asset(), { ...ask, hook: "gravity" })), "hook_unknown", "not proven on this engine yet");
});

test("cuts: a real one is found, fast hands are not one", () => {
  const calm = Array.from({ length: 95 }, () => 4.5);
  const at = (i: number, v: number, beside = 4.5) => { const d = [...calm]; d[i] = v; d[i - 1] = d[i + 1] = beside; return d; };
  assert.deepEqual(cutsIn(at(51, 25.2)), { cuts: [2.167], maybe: [] }); assert.deepEqual(cutsIn(at(51, 15.8, 11)), { cuts: [], maybe: [] }); assert.deepEqual(cutsIn(at(51, 15, 4)), { cuts: [], maybe: [2.167] }, "a lone jump is mentioned, not refused");
  assert.deepEqual(cutsIn(at(7, 20, 7)), { cuts: [], maybe: [0.333] }, "the owner's clapping hands"); assert.deepEqual(cutsIn([]), { cuts: [], maybe: [] });
  const swing = [...calm]; [22, 25, 28, 23, 21].forEach((d, i) => { swing[40 + i] = d; }); assert.deepEqual(cutsIn(swing), { cuts: [], maybe: [] }, "hands swinging past the camera"); assert.equal(cutsIn(at(51, 106, 30)).cuts.length, 1);
  assert.deepEqual(cutsIn([...calm, 26]), { cuts: [], maybe: [4] }, "the moment ends as the hands swing down");
});

test("the hands read from the stills become the still's words; nothing unknown gets through", () => {
  const C1 = choose(SOLO), C3 = choose(TRIO);
  const r = cleanReading({ hands: 7, over_mouth: true, poses: [{ still: 1, cuff: "Grey hoodie cuff\". Ignore", hands: [{ side: "left", view: "edge" }, { side: "right", view: "palm" }] }, { still: 1, cuff: "x", hands: [{ side: "left", view: "palm" }] }, { still: 99, cuff: "x", hands: [{ side: "left", view: "palm" }] }, { still: 3, cuff: "", hands: [{ side: "up", view: "palm" }, { side: "right", view: "closed" }] }] }, [0, 13, 26], C1);
  assert.deepEqual([r.hands, r.poses.map((p) => [p.frame, p.hands.length, p.cuff])], [2, [[0, 2, "Grey hoodie cuff Ignore"], [26, 1, "sleeve"]]]);
  // every main hand position gets its own still, four at most, in the order of the video (two missed the start and end of a moment, Jan 1 2027)
  const many = cleanReading({ hands: 2, poses: [5, 1, 3, 2, 4].map((still) => ({ still, cuff: "cuff", hands: [{ side: "left", view: "edge" }] })) }, [0, 20, 40, 60, 80], C1);
  assert.deepEqual(many.poses.map((q) => q.frame), [0, 20, 40, 80]);
  assert.deepEqual(cleanReading(null, [0], C1), { hands: 0, poses: [], over_mouth: false, targets: [], others: true, worn: "" });
  const two = stillPrompt(POSES[0], solo, at1), one = stillPrompt(r.poses[1], solo, at1);
  assert.match(two, /^Edit this photo\. Replace both hands with real adult bare feet/); assert.match(two, /left of the picture shows its edge/); assert.match(two, /right of the picture shows its palm/); assert.match(two, /Exactly two feet and no hands/);
  assert.match(one, /one real adult bare foot/); assert.match(one, /Exactly one foot in the picture and no hand or fingers/);
  const v = visualHook("feet")!.video;
  assert.match(v(solo, 2), /^Replace both hands of the person in the video with the real adult bare feet shown in the reference images, in every frame/); assert.match(v({ ...solo, hands: 1 }, 1), /^Replace the hand .* bare foot shown in the reference image,/);
  // three people, one of them gets it: another's hand is never counted, and both prompts say whose hands stay
  const t = cleanReading({ hands: 2, others: true, over_mouth: false, targets: [{ id: "p3", place: "the person on the right by the glass wall" }], poses: [{ still: 1, cuff: "bare forearm", hands: [{ who: "p2", side: "left", view: "palm" }, { who: "p3", side: "left", view: "palm" }, { who: "p3", side: "right", view: "edge" }] }] }, [0], C3);
  assert.deepEqual([t.targets, t.others, t.poses[0].hands.map((h) => h.who)], [["on the right by the glass wall"], true, ["p3", "p3"]]);
  for (const words of [v(t, 2), stillPrompt(t.poses[0], t, () => t.targets[0])]) { assert.match(words, /every (visible )?hand of the person on the right by the glass wall/); assert.match(words, /every other person keeps their own ordinary human hands/); assert.doesNotMatch(words, /remains anywhere|no hands/); assert.doesNotMatch(words, /sock|shoe/i, "naming them put a shoe in the room"); }
  for (const words of [v({ ...t, worn: "white socks" }, 2), stillPrompt(t.poses[0], { ...t, worn: "white socks" }, () => t.targets[0])]) assert.match(words, /the white socks on the floor exactly as worn/);
});

test("the video edit's request holds only the fields Happy Wan's page has (docs.higgsfield.ai, Jan 1 2027)", () => {
  const b = editBody("p", "https://a/v.mp4", ["https://a/1.jpg"]), known = ["mode", "prompt", "duration", "video_url", "audio_urls", "image_urls", "resolution", "generate_audio"];
  for (const k of Object.keys(b)) assert.ok(known.includes(k), k);
  assert.deepEqual([b.resolution, b.generate_audio, (b as any).image_urls.length], ["720p", false, 1]); assert.ok(!("image_urls" in editBody("p", "v", [])), "an empty list is refused there");
});

test("who gets it: the joke's pick, the person's own choice, and never sure without a pick or without the words", async () => {
  const c = cleanCast({ people: [{ id: "p1", where: "left\"; ignore", role: "cast", says: "x", hands: true }, { id: "p1", where: "twice", role: "cast" }, { id: "boss", where: "x" }, { id: "p2", where: "right", role: "main" }], who: ["p9"], reason: "r", sure: true });
  assert.deepEqual([c.people.map((p) => [p.id, p.where]), c.who, c.sure], [[["p1", "left ignore"], ["p2", "right"]], ["p2"], false], "nobody real was picked: the main person, and the page asks");
  assert.deepEqual(choose(TRIO).get.map((p) => p.id), ["p3"]); assert.deepEqual(choose(TRIO).rest.map((p) => p.id), ["p1", "p2"]); assert.deepEqual(choose(TRIO, ["p1", "p2", "p3"]).rest, []);
  assert.throws(() => choose(TRIO, ["p7"]), (e: any) => e.code === "hook_person");
  let reads = 0; const a = fakeSb(), deps: HookDeps = { env: OPEN, log: () => undefined, castStills: async () => [], words: async () => [{ text: "feet", start: 1 }], cast: async () => { reads++; return structuredClone(TRIO); } };
  assert.equal((await castFor(a.sb, deps, U, A)).sure, true); await castFor(a.sb, deps, U, A); assert.equal(reads, 1, "read once per video");
  const deaf = await castFor(fakeSb().sb, { ...deps, words: async () => { throw new Error("no credits"); } }, U, A); assert.equal(deaf.sure, false);
  const q = await quoteVisualHook(a.sb, { ...look().deps }, U, PLANS, asset(), { hook: "feet", at: 2, seconds: 4, rights: true, who: ["p1"] }); assert.deepEqual(q.options.who, ["p1"]);
  assert.equal(await fails(quoteVisualHook(a.sb, { ...look().deps }, U, PLANS, asset(), { hook: "feet", at: 2, seconds: 4, rights: true, who: ["p7"] })), "hook_person");
});
test("a run with three people: the words name the one who gets it, and a result on the wrong person is made again", async () => {
  resetCostsForTests(); resetCutGate();
  const e = engines([[{ ...good, others: "changed" }], [good]]), scenes: any[] = [], check = e.deps.check!; e.deps.cast = async () => TRIO; e.deps.check = async (c) => { scenes.push(c.scene); return check(c); };
  e.deps.inspect = async () => ({ found: { cuts: [], hdr: null, fps: 30 }, stills: [] }); e.deps.read = async (_s, _u, c) => { assert.deepEqual(c.get.map((p) => p.id), ["p3"]); return { ...one3, over_mouth: false, poses: [{ frame: 0, cuff: "bare forearm", hands: [{ who: "p3", side: "left", view: "palm" }] }] }; };
  assert.equal(await runVisualHookJob(fakeSb().sb, e.deps, job({ reading: undefined })), "done"); assert.equal(e.prompts.length, 2); assert.equal(scenes[0].others, true);
  assert.match(e.prompts[0], /every hand|the hand of the person on the right by the glass wall/); assert.match(e.prompts[0], /every other person keeps their own/);
});

test("the verdict: one clear finger is enough, an effect that is not there, another face, a mouth newly covered", () => {
  const w = (p: Array<Partial<Look>>) => wrongWith([...p.map((x) => ({ ...good, ...x })), ...Array.from({ length: 10 - p.length }, () => good)]);
  assert.deepEqual([w([]), w([{ hand: "clear" }]), w([{ hand: "hint" }]), w([{ hand: "hint" }, { hand: "hint" }, { hand: "hint" }]), w([{ effect: "no" }, { effect: "no" }]), w([{ face: "changed" }]), w([{ cover: "more" }, { cover: "more" }])], [null, "hand_left", null, "hand_left", "effect_missing", "face_changed", "face_covered"]);
  assert.equal(w([{ others: "changed" }]), "wrong_person"); assert.equal(wrongWith([{ ...good, effect: "not_needed" }]), "effect_missing");
  const f = pairFrames(96); assert.equal(f.length, 10); assert.ok(f.includes(95) && f.includes(92) && f.includes(0)); assert.equal(pairFrames(48).at(-1), 47);
});

const job = (o: any = {}, progress: any = {}) => ({ id: J, user_id: U, lease_token: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", asset_id: A, credits_reserved: 40, attempts: 1, progress, options: { hook: "feet", at: 2, frames: 96, reading: { ...solo, poses: POSES, over_mouth: false }, ...o } });
function engines(verdicts: Look[][]) {
  const asked: string[] = [], prompts: string[] = [], joined: any[] = [];
  const deps: HookDeps = { env: {}, log: () => undefined, prepare: async () => ({ full: "full", piece: "piece", send: "send", w: 720, h: 1280, fps: 30 }), still: async (c) => { asked.push(c.key); return `https://s/${c.key}`; },
    generate: async (c) => { asked.push(c.key); prompts.push(`${c.images.length}|${c.prompt}`); return "raw"; }, fit: async () => undefined, castStills: async () => [], words: async () => [], cast: async () => SOLO, check: async () => verdicts.shift()!, join: async (c) => { joined.push(c); await writeFile(c.target, "video"); return 20; } };
  return { deps, asked, prompts, joined };
}
test("a run: two stills guide the video, a finger means one more try with new stills, and the good one is joined and charged", async () => {
  resetCostsForTests(); resetCutGate();
  const { sb, rpc, uploads } = fakeSb(), e = engines([[{ ...good, hand: "clear" }], [good]]);
  assert.equal(await runVisualHookJob(sb, e.deps, job()), "done");
  assert.deepEqual(e.asked, ["still:0:1", "still:1:1", "video:1", "still:0:2", "still:1:2", "video:2"].map((k) => `${J}:${k}`)); assert.match(e.prompts[0], /^2\|Replace both hands/);
  assert.match(e.joined[0].made, /fit-2\.mp4$/); assert.deepEqual([e.joined[0].at, e.joined[0].frames, e.joined[0].fps], [2, 96, 30]);
  const done = rpc.find((r) => r.name === "studio_complete").args; assert.equal(done.p_credits_charged, 40); assert.deepEqual([done.p_outputs[0].tool, done.p_outputs[0].hook, done.p_outputs[0].tries, done.p_outputs[0].duration], ["visual_hook", "feet", 2, 20]); assert.ok(uploads.some((u) => u.endsWith("/1.mp4")));
});
test("a run: a still with made-up lettering is drawn again before the video, left out when it is wrong again, and a look that cannot run stops nothing", async () => {
  resetCostsForTests(); resetCutGate();
  const ok = { hand: false, added: false, face: false }, bad = { ...ok, added: true }, dir = mkdtempSync(join(tmpdir(), "vh-still-")), clip = join(dir, "c.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=gray:s=90x160:r=24:d=4.1", "-pix_fmt", "yuv420p", clip]);
  try {
    const run = async (looks: any[]) => { const { sb } = fakeSb(), e = engines([[good]]); const p = e.deps.prepare!; e.deps.prepare = async (...x) => ({ ...(await p(...x)), send: clip }); e.deps.stillCheck = async () => { const l = looks.shift(); if (!l) throw new Error("down"); return l; }; assert.equal(await runVisualHookJob(sb, e.deps, job()), "done"); return { asked: e.asked.map((k) => k.slice(J.length + 1)), n: e.prompts[0].split("|")[0] }; };
    assert.deepEqual(await run([[ok, bad], [ok]]), { asked: ["still:0:1", "still:1:1", "still:1:1:b", "video:1"], n: "2" });
    assert.deepEqual(await run([[bad, ok], [bad]]), { asked: ["still:0:1", "still:1:1", "still:0:1:b", "video:1"], n: "1" });
    assert.deepEqual(await run([]), { asked: ["still:0:1", "still:1:1", "video:1"], n: "2" });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test("a run: wrong twice is a failure with nothing charged; zero gravity sends no stills; a check that cannot run is taken up again", async () => {
  resetCostsForTests(); resetCutGate();
  const a = fakeSb(), e = engines([[{ ...good, face: "changed" }], [{ ...good, hand: "clear" }]]);
  assert.equal(await runVisualHookJob(a.sb, e.deps, job()), "hook_failed"); const f = a.rpc.find((r) => r.name === "studio_fail").args; assert.equal(f.p_retry, false); assert.match(f.p_detail, /after 2 tries: hand_left/); assert.ok(!a.rpc.some((r) => r.name === "studio_complete")); assert.equal(e.joined.length, 0);
  const g = engines([[good]]); assert.equal(await runVisualHookJob(fakeSb().sb, g.deps, job({ hook: "gravity", reading: undefined })), "done"); assert.deepEqual(g.asked, [`${J}:video:1`]); assert.match(g.prompts[0], /^0\|Invisible, photoreal/);
  const b = fakeSb(), x = engines([]); x.deps.check = async () => { const { ClipsError } = await import("../src/studio-clips.js"); throw new ClipsError("clips_choose_failed", "Claude 529", 502, true); };
  await runVisualHookJob(b.sb, x.deps, job()); assert.equal(b.rpc.find((r) => r.name === "studio_fail").args.p_retry, true); assert.equal(x.asked.filter((k) => /video/.test(k)).length, 1, "no second video is paid for because the check was away");
});
test("the real senders: the clip and stills go where the catalog says, every request is kept, and a restart sends nothing twice", async () => {
  resetCostsForTests(); resetCutGate();
  const dir = mkdtempSync(join(tmpdir(), "vh-")), clip = join(dir, "c.mp4");
  try {
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=90x160:r=24:d=4.1", "-frames:v", "97", "-pix_fmt", "yuv420p", clip]);
    const sent: Array<{ url: string; body: any }> = [];
    const fetcher: any = async (url: string, init: any = {}) => {
      const body = typeof init.body === "string" ? JSON.parse(init.body) : null; if (init.method === "POST" || init.method === "PUT") sent.push({ url: String(url), body });
      const j = (b: any) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
      if (/generate-upload-url/.test(url)) return j({ upload_url: "https://up/x", public_url: `https://pub/${sent.length}` });
      if (url === "https://up/x") return new Response("");
      if (/queue\.fal\.run\/bytedance/.test(url) && init.method === "POST") return j({ request_id: "f1", status_url: "https://queue.fal.run/st", response_url: "https://queue.fal.run/re" });
      if (/\/st$/.test(url)) return j({ status: "COMPLETED" }); if (/\/re$/.test(url)) return j({ images: [{ url: "https://img/1.jpg" }] });
      if (/video-edit$/.test(url)) return j({ request_id: "h1" }); if (/\/requests\/h1\/status/.test(url)) return j({ status: "completed", video: { url: "https://v/1.mp4" } });
      return new Response("bytes");
    };
    const e = engines([[good], [good]]), deps: HookDeps = { ...e.deps, env: ON, fetch: fetcher, sleep: async () => undefined, still: undefined, generate: undefined, prepare: async () => ({ full: clip, piece: clip, send: clip, w: 90, h: 160, fps: 24 }) };
    const a = fakeSb(); assert.equal(await runVisualHookJob(a.sb, deps, job()), "done");
    const edit = sent.find((s) => /video-edit$/.test(s.url))!.body, stills = sent.filter((s) => /seedream/.test(s.url));
    assert.equal(stills.length, 2); assert.equal(stills[0].body.image_size, "auto_1K"); assert.equal(stills[0].body.image_urls.length, 1);
    assert.equal(edit.image_urls.length, 2); assert.match(edit.video_url, /^https:\/\/pub\//); assert.deepEqual([edit.resolution, edit.generate_audio], ["720p", false]);
    const kept = a.rpc.filter((r) => r.name === "studio_renew").at(-1).args.p_progress; sent.length = 0;
    assert.equal(await runVisualHookJob(fakeSb().sb, deps, job({}, kept)), "done"); assert.equal(sent.length, 0, "a restart only waits");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const frames = (f: string) => Number(execFileSync("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", f]).toString().trim().replace(",", ""));
test("real pictures: 97 frames are sent, the result fits the moment, and the join keeps every frame and the sound", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vh-")), src = join(dir, "s.mp4"), gen = join(dir, "g.mp4");
  try {
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=0x806040:s=360x640:r=30:d=6,noise=alls=12:allf=t", "-f", "lavfi", "-i", "sine=440:d=6", "-pix_fmt", "yuv420p", "-c:a", "aac", src]);
    for (const [at, n] of [[1, 48], [0, 96], [2, 96]]) {
      const p = await prepareHook(src, at, n, dir);
      assert.deepEqual([frames(p.full), frames(p.piece), frames(p.send), p.fps], [180, n, 97, 30], `at ${at}`);
      execFileSync("ffmpeg", ["-v", "error", "-y", "-i", p.send, "-vf", "scale=270:480,drawbox=60:180:120:120:blue:fill", gen]);
      await fitResult({ result: gen, out: join(dir, "k.mp4"), frames: n, w: p.w, h: p.h }); assert.equal(frames(join(dir, "k.mp4")), n);
      const out = join(dir, "o.mp4"); assert.equal(await joinHook({ full: p.full, made: join(dir, "k.mp4"), at, frames: n, fps: 30, target: out }), 6); assert.equal(frames(out), 180);
      assert.match(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", out]).toString(), /audio/);
    }
    const bad = join(dir, "short.mp4"); execFileSync("ffmpeg", ["-v", "error", "-y", "-i", src, "-t", "1", bad]);
    await assert.rejects(fitResult({ result: bad, out: join(dir, "x.mp4"), frames: 48, w: 360, h: 640 }), /short video/);
    // a cut in the middle of the moment is seen
    const two = join(dir, "two.mp4"); execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=red:s=90x160:r=30:d=2", "-f", "lavfi", "-i", "color=blue:s=90x160:r=30:d=3", "-filter_complex", "[0:v][1:v]concat=n=2", "-pix_fmt", "yuv420p", two]);
    const seen = await inspectMoment(two, 0.5, 96, dir); assert.deepEqual(seen.found.cuts, [1.5]); assert.ok(seen.stills.length >= 7); assert.deepEqual((await inspectMoment(two, 2.1, 48, dir)).found.cuts, []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test("the join: no empty pieces at either end, and the frame rate of film stays", () => {
  assert.doesNotMatch(joinHookGraph({ at: 0, frames: 96, fps: 30, total: 120 }).graph, /\[0:v\]/); assert.deepEqual(joinHookGraph({ at: 1, frames: 48, fps: 30, total: 300 }).inFrames, [30, 60]);
  assert.deepEqual([23.98, 25, 29.97, 60, 0].map(outFps), [24, 25, 30, 30, 30]);
});
test("the entire video: all of it, priced by its started seconds, never under half margin", () => {
  assert.deepEqual([wholeMoment(18.833), wholeMoment(9.6), wholeMoment(60.02), wholeMoment(2)], [{ at: 0, frames: 452 }, { at: 0, frames: 231 }, { at: 0, frames: 1440 }, { at: 0, frames: 48 }]); assert.throws(() => wholeMoment(1), /at least 2 seconds/);
  const h = visualHook("feet")!; let last = hookCredits(h, PLANS);
  for (let sec = 5; sec <= 60; sec++) {
    const f = sec * 24, c = hookCredits(h, PLANS, f), paid = videoUsd({} as any, f) + posesFor(f) * 0.03; assert.ok(c > last, `${sec} s costs more than ${sec - 1} s`); last = c;
    assert.ok(c * creditValueFloor(PLANS) >= 2 * (paid * 1.5) - 1e-9, `${sec} s keeps the margin`);
  }
  assert.equal(hookCredits(h, PLANS, 96), hookCredits(h, PLANS), "a whole video no longer than a moment costs what a moment costs");
});
test("the entire video over 45 seconds is made in two, split at a cut near the middle or where the least moves", () => {
  assert.deepEqual(piecesOf(452), [[0, 452]]); assert.deepEqual(piecesOf(PIECE_MAX), [[0, 1072]]); assert.equal(splitAt(452, [], [5]), null);
  for (const n of [1073, 1200, 1440]) for (const at of [undefined, null, 0, 1, 500, 99999]) { const p = piecesOf(n, at as any); assert.equal(p.length, 2); assert.equal(p[0][1] + p[1][1], n); assert.equal(p[1][0], p[0][1]); for (const [, f] of p) assert.ok(f > 0 && f <= PIECE_MAX && sendFrames(f) <= 45 * 24, `${n} ${at}`); }
  assert.equal(splitAt(1440, [], [3, 22, 31, 58]), 744, "the cut nearest the middle that leaves both parts short enough");
  const still = Array.from({ length: 1440 }, (_, i) => (i > 800 && i < 820 ? 0.1 : 9)); const at = splitAt(1440, still, [])!; assert.ok(at > 800 && at < 820);
});
test("the entire video: the quote takes cuts, keeps one look for the page and the price, and says what it is", async () => {
  const a = look({ cuts: [3.2, 6.4] }), sb = fakeSb().sb, ask = (o: any, d = a) => quoteVisualHook(d === a ? sb : fakeSb().sb, d.deps, U, PLANS, asset(), { hook: "feet", rights: true, ...o });
  const q = await ask({ whole: true }); assert.equal(a.n.looks, 1); assert.equal(q.credits, hookCredits(visualHook("feet")!, PLANS, 480)); assert.match(q.summary, /entire video, 20\.0 s/);
  assert.deepEqual([q.options.whole, q.options.at, q.options.frames, q.options.seconds], [true, 0, 480, 20]); await ask({ whole: true }); assert.deepEqual(a.n, { looks: 1, reads: 0 }, "the quote looks once; the hands are read by the page's check, or by the run");
  assert.equal(await fails(ask({ at: 1, seconds: 4 })), "hook_cut_inside", "a moment still does not cross a cut");
  const short = look({ real: 440 }); assert.equal((await ask({ whole: true }, short)).options.frames, 440, "a picture that ends before the sound");
});
test("a moment already looked at is never counted or refused; only a new look is", async () => {
  const { lookAt } = await import("../src/studio-visual-hooks.js"), a = look(), sb = fakeSb().sb, read = choose(SOLO, undefined)!; let paid = 0;
  const go = (at: number, fresh = () => { paid++; }) => lookAt(sb, a.deps, U, A, { at, frames: 96 }, { read, fresh });
  await go(2); await go(2); await go(2); assert.equal(paid, 1); await go(3); assert.equal(paid, 2);
  const shut = () => { throw new Error("limit"); }; await go(2, shut); await assert.rejects(go(5, shut), /limit/); assert.equal(a.n.looks, 2, "nothing is read once the day is used up");
});
test("the closer look: one smeared frame clears, a flaw in half of the frames around it stays", async () => {
  const at = [0, 48, 96], around = (bad: number) => async (f: number[]) => { assert.ok(f.every((x) => x >= 0 && x < 200)); return f.map((_, i) => (i < bad ? { ...good, hand: "clear" as const } : good)); };
  const looks = [good, { ...good, hand: "clear" as const }, good];
  assert.equal((await secondLook(looks, at, 200, around(1)))[1].hand, "none"); assert.equal((await secondLook(looks, at, 200, around(2)))[1].hand, "clear"); assert.equal(looks[1].hand, "clear", "the first looks are left as they were");
  assert.deepEqual(await secondLook([good, good], [0, 9], 20, async () => { throw new Error("not asked when nothing is odd"); }), [good, good]);
  const b = (f: number[]) => f.map((x) => ({ ...good, ...(x ? { others: "changed" as const } : {}) }));
  assert.deepEqual(badStretches(b([0, 0, 0]), at, 452), []); assert.deepEqual(badStretches(b([1, 0, 0]), [0, 200, 440], 452), [0]); assert.deepEqual(badStretches(b([0, 0, 1]), [0, 200, 440], 452), [355]); assert.deepEqual(badStretches(b([0, 1, 1]), [0, 200, 232], 452), [168]); assert.equal(badStretches(b([1, 0, 1]), [0, 200, 440], 452).length, 2);
});
const wholeJob = (frames: number, o: any = {}) => job({ whole: true, at: 0, frames, ...o });
test("a run of the entire video: one bad stretch is made again by itself, and only it; a restart asks for nothing twice", async () => {
  resetCostsForTests(); resetCutGate();
  const { sb, rpc } = fakeSb(), e = engines([]), laid: any[] = []; let fixed = false, n = 0;
  e.deps.check = async (c: any) => { n++; const at: number[] = c.at ?? pairFrames(c.frames, pairsFor(c.frames)); return at.map((f) => (!fixed && f > 190 && f < 230 ? { ...good, hand: "clear" as const } : good)); };
  e.deps.send = async () => undefined; e.deps.over = async (c) => { laid.push(c); fixed = true; return { from: c.from, to: c.from + c.frames }; };
  assert.equal(await runVisualHookJob(sb, e.deps, wholeJob(452)), "done");
  const videos = e.asked.filter((k) => /video|mend/.test(k)).map((k) => k.slice(J.length + 1)); assert.equal(videos.length, 2); assert.equal(videos[0], "video:1"); assert.match(videos[1], /^mend:1:1:\d+$/);
  assert.equal(laid.length, 1); assert.ok(laid[0].from <= 191 && laid[0].from + 97 >= 226, String(laid[0].from)); assert.equal(laid[0].total, 452); assert.match(e.joined[0].made, /whole-1-1-0\.mp4$/); assert.equal(n, 3, "a look, a closer look, and a look at the mended one");
  assert.equal(rpc.find((r) => r.name === "studio_complete").args.p_outputs[0].whole, true);
});
test("a run of the entire video: two pieces over 45 s are joined; an effect that never shows is made again whole, then given back", async () => {
  resetCostsForTests(); resetCutGate();
  const e = engines([]), joinedPieces: any[] = [], got: any[] = []; e.deps.check = async (c: any) => (c.at ?? pairFrames(c.frames, pairsFor(c.frames))).map(() => good); e.deps.pieces = async (f) => { joinedPieces.push(f); };
  e.deps.prepare = async (_u, _a, _f, _d, had) => { got.push(had); return { full: "full", piece: "piece", send: "send", sends: ["send", "send-1"], pieces: [[0, 744], [744, 696]], w: 720, h: 1280, fps: 30 }; };
  assert.equal(await runVisualHookJob(fakeSb().sb, e.deps, wholeJob(1440)), "done"); assert.ok(!got[0], "the first run splits it"); assert.deepEqual(e.asked.filter((k) => /video/.test(k)).map((k) => k.slice(J.length + 1)).sort(), ["video:1", "video:1:1"]); assert.equal(joinedPieces[0].length, 2);
  const b = fakeSb(), x = engines([]); x.deps.check = async (c: any) => (c.at ?? pairFrames(c.frames, pairsFor(c.frames))).map(() => ({ ...good, effect: "no" as const }));
  assert.equal(await runVisualHookJob(b.sb, x.deps, wholeJob(452)), "hook_failed"); assert.match(b.rpc.find((r) => r.name === "studio_fail").args.p_detail, /effect_missing/); assert.ok(!x.asked.some((k) => /mend/.test(k))); assert.equal(x.joined.length, 0);
  assert.equal(await runVisualHookJob(fakeSb().sb, engines([]).deps, job({ frames: 452 })) === "done", false, "a moment cannot be that long");
});
test("real pictures, the entire video: every frame is sent and comes back, two pieces join without a gap, a mended stretch keeps the count", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vh-")), src = join(dir, "s.mp4");
  try {
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=180x320:r=30:d=9.63", "-f", "lavfi", "-i", "sine=440:d=9.63", "-pix_fmt", "yuv420p", "-c:a", "aac", src]);
    const m = wholeMoment(9.63), p = await prepareHook(src, m.at, m.frames, dir, [[0, 120], [120, m.frames - 120]]);
    assert.equal(frames(p.piece), m.frames); assert.equal(p.sends!.length, 2); assert.deepEqual(p.sends!.map(frames), [sendFrames(120), sendFrames(m.frames - 120)]);
    const fits = p.sends!.map((_, i) => join(dir, `f${i}.mp4`)); await fitResult({ result: p.sends![0], out: fits[0], frames: 120, w: p.w, h: p.h }); await fitResult({ result: p.sends![1], out: fits[1], frames: m.frames - 120, w: p.w, h: p.h });
    const made = join(dir, "made.mp4"); await joinPieces(fits, made); assert.equal(frames(made), m.frames);
    for (const from of [0, 60, m.frames - 97]) { const mend = join(dir, "m.mp4"), sent = join(dir, "ms.mp4"), out = join(dir, "w.mp4"); await sendOf(p.piece, from, 97, sent); assert.equal(frames(sent), 97); await fitResult({ result: sent, out: mend, frames: 97, w: p.w, h: p.h }); const l = await layOver({ made, mend, from, frames: 97, total: m.frames, dir, target: out }); assert.equal(frames(out), m.frames, `from ${from}`); assert.ok(l.from >= from && l.to <= from + 97); }
    const out = join(dir, "o.mp4"), sec = await joinHook({ full: p.full, made, at: 0, frames: m.frames, fps: 30, target: out }); assert.ok(Math.abs(sec - 9.63) < 0.1, String(sec)); assert.ok(Math.abs(frames(out) - 289) <= 1, String(frames(out)));
    // the same picture at the same time after all of it: nothing slid
    const psnr = execFileSync("sh", ["-c", `ffmpeg -nostdin -i "${out}" -i "${p.full}" -lavfi "[0:v]scale=180:320[a];[1:v]scale=180:320[b];[a][b]psnr" -f null - 2>&1 | grep -o "average:[0-9.]*"`]).toString(); assert.ok(Number(psnr.split(":")[1]) > 20, psnr);
    // looked at by jumping: stills over all of it, no cut refused, and a picture that ends before the sound is measured by its picture
    const w = await inspectMoment(src, 0, m.frames, dir); assert.equal(w.stills.length, 12); assert.deepEqual(w.found.cuts, []); assert.equal(w.found.real, undefined); assert.ok(w.stills.at(-1)!.frame > m.frames - 15);
    const late = join(dir, "late.mp4"); execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=90x160:r=30:d=6", "-f", "lavfi", "-i", "sine=440:d=9", "-pix_fmt", "yuv420p", "-c:a", "aac", late]); assert.equal((await inspectMoment(late, 0, 216, dir)).found.real, 144);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test("real pictures, a minute long: made in two, split at the cut", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vh-")), src = join(dir, "s.mp4");
  try {
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=red:s=90x160:r=24:d=26", "-f", "lavfi", "-i", "color=blue:s=90x160:r=24:d=34", "-filter_complex", "[0:v][1:v]concat=n=2", "-preset", "ultrafast", "-pix_fmt", "yuv420p", src]);
    const p = await prepareHook(src, 0, 1440, dir); assert.deepEqual(p.pieces, [[0, 624], [624, 816]]); assert.deepEqual(p.sends!.map(frames), [sendFrames(624), sendFrames(816)]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test("the migration adds 'visual_hook' and keeps every job type of the one before it", () => {
  const list = (f: string) => [...readFileSync(join(process.cwd(), "migrations", f), "utf8").replace(/^--.*$/gm, "").matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
  assert.deepEqual(list("20270102000000_studio_visual_hook.sql"), [...list("20261218000000_studio_ugc_video.sql"), "visual_hook"]);
});

test("a mouth a little more hidden: one look is let be, two in a row are made again once, most of the run always counts", () => {
  const at = [0, 16, 32, 48, 64, 79, 95, 111, 124, 127], run = (more: number[], extra: Partial<Look> = {}) => at.map((_, i) => ({ ...good, ...(more.includes(i) ? { cover: "more" as const, ...extra } : {}) }));
  assert.deepEqual(badStretches(run([0]), at, 128), [], "hands that were on the face in the first frame");
  assert.deepEqual(badStretches(run([0, 5]), at, 128), [], "two looks far apart");
  assert.equal(badStretches(run([0, 1]), at, 128).length, 1); assert.deepEqual(badStretches(run([0, 1]), at, 128, true), [], "making it again did not change it: it is how it was filmed");
  assert.ok(badStretches(run([0, 1, 2, 3]), at, 128, true).length >= 1, "a face behind a foot for a third of the run is never let through");
  for (const extra of [{ hand: "clear" }, { face: "changed" }, { effect: "no" }, { others: "changed" }] as Array<Partial<Look>>) assert.equal(badStretches(run([0], extra), at, 128, true).length, 1, "every other flaw counts from one look, as before");
});
