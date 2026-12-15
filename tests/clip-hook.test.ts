// Clip hooks: the rules, the price, the finishing's picture maths, and the job with every outside call faked.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLANS } from "../src/studio.js";
import { PACK_ENDPOINT, PACK_MAX, clipsCan, quoteClipHookPack } from "../src/studio-clip-hook-run.js";
import { creditValueFloor } from "../src/studio-pricing.js";
import { hookPrompt, quickScreen, REFUSALS, HOOK_REALISM, HOOK_KEEP, HOOK_KEEP_TOUCH, HOOK_TOUCH, isTouch, kindFits, HOOK_CATALOG, HOOK_KINDS, SURPRISE_KINDS, HOOK_WIDE, isWide, cleanKinds, ideasBrief, sceneOf, SKY_LEAD, SKY_ROTATE, surpriseFor, HOOK_SCENES } from "../src/clip-hook-rules.js";
import { costUsd, credits, requestBody, routeFor, takeUsd, endpointOf } from "../src/clip-studio-engines.js";
import { cameraSteps, cameraWay, screenApart, cameraSpeeds, fastFrames, shiftTrack, stepsOf, leftOut, refusalOf, blur, bestOffset, findShift, fitGain, components, strongestTrack, softPatch, FINISH, eventSpan, boxMorph, peopleCore, blockShifts, similarityOf, lineOver, similarityOverTake, finishHook, finishGraph, roomProbe } from "../src/clip-hook-finish.js";
import { facePart, bandPart, HOOK_BRIEF, faceCrop, faceArgs, layBackArgs, HOOK_FACE, FACE_NO_ROOM, ClipHookError, cleanIdeas, clipCant, clipHookKinds, clipHookScenes, clipHooksEnabled, clipHooksOpen, loadClip, quoteClipHook, roomsReady, runClipHookJob, screenEvent, sendSize, withHook, HOOK_LIMITS, clipTitle, askModel, LOOK_PATIENCE, LOOK_FAILED, HOOK_ENGINE_TWICE, HOOK_OPENING, windowSeconds, openingArgs, clipIdeas, clipFails, clipTriedWhy, cameraKind, HOOK_PAN, HOOK_MOVING_LOOK } from "../src/studio-clip-hook.js";

const ENV = { STUDIO_CLIP_HOOKS_ENABLED: "true", HIGGSFIELD_API_KEY: "k", ANTHROPIC_API_KEY: "k" };

// ---- rules -------------------------------------------------------------------------------------------
test("every request to the engine carries the realism instruction and what must not change", () => {
  const p = hookPrompt("A meteor streaks down behind the towers");
  assert.ok(p.includes("A meteor streaks down behind the towers."));
  assert.ok(p.includes(HOOK_REALISM) && p.includes(HOOK_KEEP));
  assert.ok(/far away and small in the frame/.test(p));
  assert.ok(/text, logos or overlays/.test(p)); // the engine erased a watermark in the bake-off
});
test("the quick screen leaves everyday words alone and still catches the harmful use of the same words", () => {
  // owner, Dec 9 2026: "fix the word filter". Left: what it refused before and must not. Right: what it must still refuse.
  const yes = (t: string) => assert.equal(quickScreen(t).ok, true, `refused, and should not be: ${t}`);
  const no = (t: string, cls: string) => { const r: any = quickScreen(t); assert.equal(r.ok, false, `let through, and should not be: ${t}`); assert.equal(r.cls, cls, t); };
  // shooting
  yes("A rocket shoots up from behind the far buildings and out of the top of the picture");
  yes("A white fountain of water shoots straight up into the sky and falls back as mist");
  yes("A shooting star crosses the dark sky and is gone"); yes("Sparks shoot out of the lamp and go dark");
  no("a man shoots at the crowd", "harm"); no("someone is shot behind them", "harm"); no("a shot is fired in the distance", "harm");
  no("a man shoots up the mall behind them", "harm"); no("gunshots ring out", "harm"); no("a gunman walks past", "harm"); no("shots ring out across the street", "harm");
  // water and aircraft
  yes("A jet of water rises above the low white building and falls back"); yes("Two fighter jets fly past low behind the skyline");
  no("a jet flies into the tower", "attack_news"); no("two planes crash through the skyscrapers", "attack_news"); no("a helicopter crashes into the building", "attack_news");
  // light, colour, cloth
  yes("The glow dies down and the sky is dark again"); yes("A huge blood moon rises behind the towers"); yes("The sky turns blood-red for a second");
  yes("A thin strip of cloud lights up"); yes("A dozen striped hot-air balloons rise"); yes("A baby-blue balloon floats up"); yes("A minor flash behind the hill");
  yes("It hangs dead still for a moment and then drops");
  no("the man dies in the street", "harm"); no("a dead body lies in the road", "harm"); no("blood pours down the wall", "harm"); no("he bleeds... blood everywhere", "harm");
  no("she strips in the window", "sexual"); no("a stripper dances on the roof", "sexual"); no("a naked man runs past", "sexual");
  // the old list missed these: a word edge stood after "injur", "wound", "bomb", "kid", "plane"
  no("an injured man crawls past", "harm"); no("a wounded soldier limps by", "harm"); no("two bombs go off", "attack_news"); no("three kids run through the back", "child"); no("a baby crawls past", "child");
  no("a minor walks past the window", "child"); no("the children wave from the roof", "child");
});
test("the quick screen refuses the classes that are never allowed, with the reason shown to the person", () => {
  const no = (t: string, cls: string) => { const r: any = quickScreen(t); assert.equal(r.ok, false, t); assert.equal(r.cls, cls, t); assert.equal(r.reason, (REFUSALS as any)[cls]); };
  no("a plane flies into the tall building on the left", "attack_news");
  no("a jet crashes through the tower", "attack_news");
  no("the man gets shot in the head", "harm");
  no("she is suddenly naked", "sexual");
  no("a bomb goes off downtown, terrorist attack", "attack_news");
  no("the kid floats away", "child");
  assert.equal(quickScreen("Far away on a distant rooftop a fireball erupts and turns into black smoke").ok, true);
  assert.equal(quickScreen("Two fighter jets fly past low behind the skyline").ok, true);
});

// ---- price -------------------------------------------------------------------------------------------
test("a hook is priced so the hooks that are made carry the ones that are not: 100 credits for 3 s", () => {
  const r = routeFor("hook");
  assert.deepEqual([r.engine, r.seconds, r.res], ["kling_40", 3, "720p"]);
  assert.equal(takeUsd("hook"), 0.4632);
  assert.equal(costUsd("hook"), 0.7943); // 0.4632 / (1 - 0.30 refused) + 5 looks x 0.0241 (measured Dec 8 2026: rooms on, twenty outdoor hooks) + 0.0121 around it
  assert.equal(credits("hook", PLANS), 100); // the floor needs 99, sold in steps of 5; owner, Dec 8 2026, shown the measured look: "Yes, 100 credits" (it was 95 from Dec 7, on a look of $0.0146)
  assert.ok(costUsd("hook") <= 0.5 * credits("hook", PLANS) * creditValueFloor(PLANS) + 1e-9, "at least 50 % margin at the cheapest credit");
  assert.equal(endpointOf("hook"), "kling-video/v4.0/video-edit");
  assert.deepEqual(requestBody("hook", "https://x/v.mp4", "p"), { prompt: "p", video_url: "https://x/v.mp4", duration: 3, resolution: "720p", aspect_ratio: "adaptive" });
});

// ---- the finishing's picture maths ---------------------------------------------------------------------
const W = 60, H = 80, N = W * H;
const flat = (v: number) => new Float32Array(N).fill(v);
const withBlob = (base: Float32Array, cx: number, cy: number, r: number, v: number) => { const o = base.slice(); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) o[y * W + x] = v; return o; };
const noise = (seed: number) => { let s = seed; const o = new Float32Array(N); for (let i = 0; i < N; i++) { s = (s * 1664525 + 1013904223) >>> 0; o[i] = 60 + (s % 120); } return blur(o, W, H, 1.5); };

test("the take's time offset is found once for the whole take", () => {
  // a picture that brightens steadily; the take is the same film two 60ths of a second late, at 24 frames a second
  const level = (t: number) => 40 + 60 * t, clip = Array.from({ length: 60 }, (_, i) => flat(level(i / 30))), take = Array.from({ length: 60 }, (_, j) => flat(level(j / 24 - 2 / 60)));
  assert.ok(Math.abs(bestOffset(clip, take, 24) - 2 / 60) < 1e-9);
});
test("one position shift for the whole take, to a fraction of a pixel", () => {
  const a = noise(7), b = new Float32Array(N);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) b[y * W + x] = a[Math.max(0, Math.min(H - 1, y - 1)) * W + Math.max(0, Math.min(W - 1, x - 2))]; // take(x + 2, y + 1) = clip(x, y)
  const [dx, dy] = findShift(a, b, W, H);
  assert.ok(Math.abs(dx - 2) < 0.3 && Math.abs(dy - 1) < 0.3, `${dx}, ${dy}`);
});
test("one colour gain per channel, fitted only where the two pictures agree", () => {
  const clip = noise(3), take = Float32Array.from(clip, (v, i) => (i % 97 === 0 ? 255 : v / 1.04 - 2)); // 4 % darker and 2 lower, with a few wild pixels (the event)
  const [g, o] = fitGain(take, clip);
  assert.ok(Math.abs(g - 1.04) < 0.01 && Math.abs(o - 2.08) < 0.5, `${g}, ${o}`);
});
test("only solid areas of strong change count; thin lines and specks do not", () => {
  const d = new Float32Array(N); for (let y = 20; y < 32; y++) for (let x = 20; x < 34; x++) d[y * W + x] = 60; // a solid patch
  for (let y = 5; y < 70; y++) d[y * W + 50] = 80; // a one-pixel line (an outline a hair off)
  d[10 * W + 10] = 90; // a speck
  const c = components(d, W, H);
  assert.equal(c.length, 1);
  assert.ok(c[0].px.length > 100 && c[0].px.length <= 12 * 14);
  assert.equal(components(d, W, H, { x0: 0, y0: 0.6, x1: 1, y1: 1 }).length, 0, "nothing outside the zone the event may be in");
});
test("the event is followed through time: a weaker separate patch (a smudged watermark) never gets in, even while the event is still small", () => {
  const frame = (ev: number) => { const d = new Float32Array(N); for (let y = 10; y < 10 + ev; y++) for (let x = 10; x < 10 + ev; x++) d[y * W + x] = 70; for (let y = 70; y < 76; y++) for (let x = 20; x < 40; x++) d[y * W + x] = 40; return components(d, W, H); };
  const kept = strongestTrack([frame(6), frame(8), frame(14), frame(20), frame(24)], W, H); // the watermark patch (120 px) is bigger than the event in the first frames
  for (const k of kept) { assert.equal(k[72 * W + 30], 0, "the watermark patch is dropped in every frame"); assert.equal(k[12 * W + 12], 1, "the event is kept from its first frame"); }
});
test("the patch is soft, changes smoothly, and lets go at the end", () => {
  const kept = Array.from({ length: 40 }, (_, i) => { const m = new Uint8Array(N); for (let y = 20; y < 30; y++) for (let x = 20 + (i >> 2); x < 30 + (i >> 2); x++) m[y * W + x] = 1; return m; });
  const p = softPatch(kept, W, H, 10), share = p.map((m) => m.reduce((a, b) => a + b, 0) / N);
  assert.ok(p[10][25 * W + 26] > 0.95, "the thing itself is fully the engine's");
  assert.ok(p[10][25 * W + 5] < 0.05, "far from it the clip is untouched");
  const mid = p[10][25 * W + 18]; assert.ok(mid > 0.02 && mid < 0.98, "a soft edge, not a cut-out");
  assert.ok(Math.max(...share.slice(1, 28).map((v, i) => Math.abs(v - share[i]))) < 0.01, "no popping between frames");
  assert.ok(share[39] < share[20] * 0.1, "it has let go by the last frame");
  assert.deepEqual([FINISH.max_share_pct, FINISH.max_mean_pct], [40, 25]);
});

// ---- the job's pure parts -------------------------------------------------------------------------------
const COMP: any = { v: 2, kind: "composition", engine: "studios-1", canvas: { w: 1080, h: 1920, fps: 30, format: "9:16" }, duck_db: -12, made_by: {},
  media: { m1: { key: "u1/edit/p1/source.mp4", bucket: "studio-outputs", seconds: 60, width: 1920, height: 1080, fps: 30, has_audio: true } },
  tracks: [{ id: "main", kind: "video", items: [{ id: "v1", type: "video", media: "m1", in: 15, out: 45, at: 0, speed: 1, volume: 1 }] }, { id: "captions", kind: "captions", source: "main", on: false, style: null, keys: [], fixes: [], censor: false, items: [] }], layers: [] };
test("the finished opening sits over the first seconds as the top layer, and the sound is its own quiet piece", () => {
  const c = withHook(COMP, { seconds: 3, key: "u1/j/t/opening.mp4", w: 720, h: 1280, sfx: { key: "u1/j/t/sfx.mp3", seconds: 4 } });
  const L = c.layers!.at(-1)!; assert.deepEqual([L.from, L.to, L.gen.take, L.lane], [0, 3, "hook1", 1e9]);
  assert.equal((c.media as any).take_hook1.seconds, 3);
  const a: any = c.tracks.find((t: any) => t.kind === "audio"); assert.equal(a.items.length, 1); assert.equal(a.items[0].media, "hook_sfx"); assert.ok(a.items[0].gain < 0.5 && a.items[0].duck);
  assert.equal(COMP.layers.length, 0, "the clip's own composition is not changed");
  assert.equal(withHook(COMP, { seconds: 3, key: "k", w: 720, h: 1280 }).tracks.some((t: any) => t.kind === "audio"), false);
});
test("the take is made at 720 on the short side, in the clip's own shape", () => {
  assert.deepEqual(sendSize(1080, 1920), { w: 720, h: 1280 }); assert.deepEqual(sendSize(720, 1280), { w: 720, h: 1280 }); assert.deepEqual(sendSize(1920, 1080), { w: 1280, h: 720 });
});
test("ideas: no zone or no usable idea means the clip is not a candidate; ideas outside the rules are dropped", () => {
  const ok = cleanIdeas({ candidate: true, why: "open sky", zone: { x0: 0, y0: 0, x1: 1, y1: 0.3 }, ideas: [{ title: "Meteor", event: "A meteor streaks down behind the towers and bursts far away.", sound: "boom" }, { title: "Bad", event: "A plane flies into the tall building on the left side.", sound: "x" }] });
  assert.equal(ok.candidate, true); assert.equal(ok.ideas.length, 1); assert.ok(ok.zone!.y1 > 0.3 && ok.zone!.y1 <= 0.4, "the zone is widened a little");
  assert.equal(cleanIdeas({ candidate: true, zone: null, ideas: [{ title: "Meteor", event: "A meteor streaks down behind the towers.", sound: "" }] }).candidate, false);
  assert.equal(cleanIdeas({ candidate: false, why: "a room", zone: { x0: 0, y0: 0, x1: 1, y1: 1 }, ideas: [] }).ideas.length, 0);
});

// ---- the gate, the screen, the quote and the run, with a fake database ---------------------------------
const UID = "11111111-1111-4111-8111-111111111111", AID = "22222222-2222-4222-8222-222222222222", PID = "33333333-3333-4333-8333-333333333333";
function fakeSb(o: { asset?: any; project?: any; ideas?: any } = {}) {
  const asset = o.asset === null ? null : { id: AID, user_id: UID, kind: "video", status: "ready", object_key: `${UID}/${AID}.mp4`, name: "Clip.mp4", collection_id: "c1", probe: { duration: 30, title: "Speed on the roof", cuts: [12.5], /* opening already measured: one shot (opening-cut.test.ts tests the measuring) */ opening_cut: null, opening_cut_key: `${UID}/${AID}.mp4` }, ...(o.asset ?? {}) };
  const project = o.project === null ? null : { id: PID, user_id: UID, asset_id: AID, source_key: `${UID}/edit/${PID}/source.mp4`, source_expires_at: new Date(Date.now() + 864e5).toISOString(), doc: { source: { bucket: "studio-outputs" } }, ai_doc: null, composition: { ...COMP, media: { m1: { ...COMP.media.m1, key: `${UID}/edit/${PID}/source.mp4` } } }, composition_rev: 4, ...(o.project ?? {}) };
  const log: any = { uploads: [] as string[], inserts: [] as any[], updates: [] as any[], rpc: [] as any[] };
  const table = (name: string) => { const q: any = { select: () => q, eq: () => q, gte: () => q, in: () => q, order: () => q, limit: () => q,
    maybeSingle: async () => ({ data: name === "studio_assets" ? asset : name === "studio_projects" ? project : null, error: null }),
    insert: async (row: any) => { log.inserts.push({ name, row }); return { error: null }; }, update: (row: any) => { log.updates.push({ name, row }); return q; }, then: (f: any) => f({ data: [], error: null, count: 0 }) }; return q; };
  const sb: any = { from: table, rpc: async (fn: string, args: any) => { log.rpc.push({ fn, args }); return { data: true, error: null }; },
    storage: { from: (bucket: string) => ({
      download: async (key: string) => key.endsWith("ideas.txt") ? (o.ideas ? { data: { text: async () => JSON.stringify(o.ideas) }, error: null } : { data: null, error: { message: "not found" } }) : { data: { arrayBuffer: async () => new ArrayBuffer(8) }, error: null },
      upload: async (key: string) => { log.uploads.push(`${bucket}:${key}`); return { error: null }; }, createSignedUrl: async (key: string) => ({ data: { signedUrl: `https://signed/${key}` }, error: null }), remove: async () => ({ error: null }) }) } };
  return { sb, log };
}
test("the switch: off without the keys, admins only until it is opened", () => {
  assert.equal(clipHooksEnabled({}), false); assert.equal(clipHooksEnabled({ STUDIO_CLIP_HOOKS_ENABLED: "true" }), false);
  assert.equal(clipHooksEnabled(ENV), true); assert.equal(clipHooksOpen(ENV), false); assert.equal(clipHooksOpen({ ...ENV, STUDIO_CLIP_HOOKS_OPEN: "true" }), true);
});
test("a clip that cannot take a hook is refused with the reason, before any price", async () => {
  const code = (c: string) => (e: any) => e instanceof ClipHookError && e.code === c;
  await assert.rejects(loadClip(fakeSb({ asset: null }).sb, UID, AID), code("hook_clip_not_found"));
  await assert.rejects(loadClip(fakeSb().sb, UID, "nope"), code("hook_clip_not_found"));
  await assert.rejects(loadClip(fakeSb({ project: null }).sb, UID, AID), code("hook_no_recording"));
  await assert.rejects(loadClip(fakeSb({ project: { source_expires_at: new Date(Date.now() - 1000).toISOString() } }).sb, UID, AID), code("hook_no_recording"));
  await assert.rejects(loadClip(fakeSb({ asset: { probe: { duration: 30, cuts: [2.1] } } }).sb, UID, AID), (e: any) => code("hook_cut")(e) && /2\.1 s/.test(e.message));
  await assert.rejects(loadClip(fakeSb({ asset: { probe: { duration: 3.5, cuts: [] } } }).sb, UID, AID), code("hook_too_short"));
  await assert.rejects(loadClip(fakeSb({ asset: { probe: { duration: 30, clip_hook: { job_id: "x" } } } }).sb, UID, AID), code("hook_already"));
  assert.equal((await loadClip(fakeSb().sb, UID, AID)).title, "Speed on the roof");
});
test("a typed idea is screened before a price: refused ideas cost nothing, and the model is asked once per idea", async () => {
  let asked = 0; const ask = async (_b: any, feature: string) => { asked++; assert.equal(feature, "clip_hook_screen"); return { allowed: true, class: "ok", event: "Far away behind the towers a giant waterspout turns slowly on the horizon.", sound: "distant wind" }; };
  const a = await screenEvent({ env: ENV, ask }, "a huge waterspout far away on the horizon behind the towers", UID);
  await screenEvent({ env: ENV, ask }, "A huge waterspout far away on the horizon behind the towers", UID);
  assert.equal(asked, 1); assert.ok(a.event.startsWith("Far away"));
  await assert.rejects(screenEvent({ env: ENV, ask }, "the plane crashes into the tower", UID), (e: any) => e.code === "hook_refused" && e.status === 422);
  assert.equal(asked, 1, "the word list refuses before the model is asked");
  await assert.rejects(screenEvent({ env: ENV, ask: async () => ({ allowed: false, class: "near_person", event: "", sound: "" }) }, "a pigeon lands on top of his head and sits there", UID), (e: any) => e.code === "hook_refused" && e.message === REFUSALS.near_person);
  await assert.rejects(screenEvent({ env: ENV, ask }, "boom", UID), (e: any) => e.code === "hook_event_required");
});
test("the quote: an instrument job at 100 credits; our own idea is sent as written; closed to non-admins", async () => {
  const idea = { title: "Rooftop explosion", event: "Far away on a distant rooftop a fireball erupts and turns into a column of black smoke.", sound: "a distant boom" };
  const { sb } = fakeSb({ ideas: { candidate: true, why: "sky", zone: { x0: 0, y0: 0, x1: 1, y1: 0.3 }, ideas: [idea] } });
  const q = await quoteClipHook(sb, UID, { asset_id: AID, event: idea.event }, PLANS, { admin: true, env: ENV, deps: { ask: async () => { throw new Error("our own idea must not be screened again"); } } });
  assert.equal(q.tool, "instrument"); assert.equal(q.credits, 100); assert.equal(q.options.endpoint, "clone8/clip-hook");
  assert.equal(q.options.clip_hook.event, idea.event); assert.equal(q.options.clip_hook.from_ideas, true); assert.ok(q.options.clip_hook.zone); assert.equal(q.options.clip_hook.project_id, PID);
  await assert.rejects(quoteClipHook(sb, UID, { asset_id: AID, event: idea.event }, PLANS, { admin: false, env: ENV }), (e: any) => e.code === "hook_unknown" && e.status === 404);
  await assert.rejects(quoteClipHook(sb, UID, { asset_id: AID, event: idea.event }, PLANS, { admin: true, env: {} }), (e: any) => e.code === "hook_unknown");
});

function runFakes(o: { finish: Array<"ok" | "redrawn" | "no_event">; status?: string; /** how long the opening that is sent came out, in seconds (3 unless said) */ opening?: number; /** what the engine answers for the 1st, 2nd... take it is sent (the rest come out) */ takes?: any[] }) {
  const calls: any = { hf: [] as string[], finish: 0, renew: [] as any[], fail: [] as any[], ran: 0 };
  let n = 0;
  const hooks = { renew: async (p: any) => { calls.renew.push(p); }, fail: async (code: string, retry: boolean) => { calls.fail.push({ code, retry }); return "failed"; },
    hf: async (path: string, init: any) => { calls.hf.push(`${init?.method} ${path} ${init?.idempotency ?? ""}`.trim()); if (init?.method === "POST") return { status: 200, body: { request_id: `r${++n}` } };
      const k = Number(/\/requests\/r(\d+)\//.exec(path)?.[1]) - 1, own = o.takes?.[k];
      return { status: 200, body: own ?? { status: o.status ?? "completed", video: { url: "https://engine/take.mp4" } } }; } };
  const deps: any = { env: ENV, sleep: async () => undefined, log: () => undefined, fetch: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(16) }),
    run: async (args: string[]) => { calls.ran++; (calls.args ??= []).push(args); await writeFile(args.at(-1)!, "x"); },
    probe: async (file: string) => (file.endsWith("base.mp4") ? { w: 720, h: 1280, fps: 30, seconds: o.opening ?? 3, vSeconds: o.opening ?? 3, start: 0 } : { w: 720, h: 1280, fps: 30, seconds: 30, start: 0 }), audio: async () => true, cuts: async () => [],
    finish: async (_b: string, _t: string, out: string) => { const r = o.finish[calls.finish++] ?? "ok"; if (r === "ok") { await writeFile(out, "x"); return { ok: true, stats: { patch_peak_pct: 8.5 } }; } return { ok: false, reason: r, stats: {} }; },
    camera: async () => ({ speeds: Array(90).fill(0.5), frames: 90, fast_frames: 0, fastest: 0.5, too_fast: false }),
    sound: async () => Buffer.from("mp3"), gate: async (work: any) => work() };
  return { calls, hooks, deps };
}
const JOB = (extra: any = {}) => ({ id: "job1", user_id: UID, tool: "instrument", lease_token: "lease1", credits_reserved: 90, attempts: 1, progress: {}, created_at: new Date().toISOString(),
  options: { clip_hook: { asset_id: AID, project_id: PID, event: "Far away on a distant rooftop a fireball erupts and turns into black smoke.", sound: "a distant boom", zone: { x0: 0, y0: 0, x1: 1, y1: 0.35 }, title: "Speed on the roof", from_ideas: true } }, ...extra });

test("a hook that comes out right: one take, a new library file beside the clip, charged in full", async () => {
  const { sb, log } = fakeSb(), f = runFakes({ finish: ["ok"] });
  assert.equal(await runClipHookJob(sb, f.deps, JOB(), f.hooks), "done");
  assert.deepEqual(f.calls.hf.filter((c: string) => c.startsWith("POST")), ["POST /kling-video/v4.0/video-edit job1-hook-1"]);
  const row = log.inserts.find((i: any) => i.name === "studio_assets").row;
  assert.equal(row.name, "Speed on the roof (with hook).mp4"); assert.equal(row.collection_id, "c1"); assert.equal(row.probe.edited_from.asset_id, AID);
  assert.equal(row.probe.clip_hook.job_id, "job1"); assert.equal(row.probe.clip_hook.ai_label, true); assert.equal(row.probe.title, "Speed on the roof");
  assert.ok(log.uploads.some((k: string) => k === `studio-uploads:${UID}/${row.id}.mp4`)); assert.ok(log.uploads.some((k: string) => k.startsWith("studio-outputs:") && k.endsWith("/1.mp4")));
  const done = log.rpc.find((r: any) => r.fn === "studio_complete").args;
  assert.equal(done.p_credits_charged, 90); assert.equal(done.p_outputs[0].asset_id, row.id); assert.equal(done.p_outputs[0].source_asset, AID);
  assert.equal(f.calls.fail.length, 0);
});
test("a take the check refuses is made once more; a second refusal fails the job (which refunds it) and nothing is saved", async () => {
  let { sb, log } = fakeSb(), f = runFakes({ finish: ["redrawn", "ok"] });
  assert.equal(await runClipHookJob(sb, f.deps, JOB(), f.hooks), "done");
  assert.deepEqual(f.calls.hf.filter((c: string) => c.startsWith("POST")).map((c: string) => c.split(" ").at(-1)), ["job1-hook-1", "job1-hook-2"]);
  assert.ok(log.rpc.some((r: any) => r.fn === "studio_complete"));
  ({ sb, log } = fakeSb()); f = runFakes({ finish: ["redrawn", "no_event"] });
  assert.equal(await runClipHookJob(sb, f.deps, JOB(), f.hooks), "failed");
  assert.deepEqual(f.calls.fail, [{ code: "hook_take_rejected", retry: false }]);
  assert.equal(log.inserts.length, 0); assert.equal(log.rpc.some((r: any) => r.fn === "studio_complete"), false);
  assert.equal(f.calls.hf.filter((c: string) => c.startsWith("POST")).length, HOOK_LIMITS.tries, "never a third take");
});
test("an engine refusal fails the job without a retry; a restart picks the same request up instead of paying again", async () => {
  let { sb } = fakeSb(), f = runFakes({ finish: ["ok"], status: "nsfw" });
  assert.equal(await runClipHookJob(sb, f.deps, JOB(), f.hooks), "failed");
  assert.deepEqual(f.calls.fail, [{ code: "hook_engine_refused", retry: false }]);
  ({ sb } = fakeSb()); f = runFakes({ finish: ["ok"] });
  assert.equal(await runClipHookJob(sb, f.deps, JOB({ progress: { request: "r-earlier", attempt: 1, submitted_at: Date.now() } }), f.hooks), "done");
  assert.equal(f.calls.hf.filter((c: string) => c.startsWith("POST")).length, 0, "the take already sent is not sent again");
  assert.ok(f.calls.hf.some((c: string) => c.includes("/requests/r-earlier/status")));
});
test("a take the engine fails without a reason is sent once more (it is not billed); twice, or with a reason, and the hook ends", async () => {
  // Dec 8 2026, the first real job from the page: {"status":"failed","error":"Generation failed"} on the first take ended the hook
  const NOREASON = { status: "failed", error: "Generation failed", request_id: "x" };
  let { sb, log } = fakeSb(), f = runFakes({ finish: ["ok"], takes: [NOREASON] });
  assert.equal(await runClipHookJob(sb, f.deps, JOB(), f.hooks), "done");
  assert.deepEqual(f.calls.hf.filter((c: string) => c.startsWith("POST")).map((c: string) => c.split(" ").at(-1)), ["job1-hook-1", "job1-hook-2"], "a second take, under its own key");
  assert.deepEqual(f.calls.renew.find((r: any) => r.rejected)?.rejected, ["engine_failed"]); assert.equal(f.calls.finish, 1, "the lost take is never finished");
  assert.equal(log.rpc.find((r: any) => r.fn === "studio_complete").args.p_credits_charged, 90); assert.equal(f.calls.fail.length, 0);
  // the engine's queue timing out is the same case
  ({ sb, log } = fakeSb()); f = runFakes({ finish: ["ok"], takes: [{ status: "failed", error: "The request took too long, try again" }] });
  assert.equal(await runClipHookJob(sb, f.deps, JOB(), f.hooks), "done");
  // twice: the hook ends, nothing saved, never a third take
  ({ sb, log } = fakeSb()); f = runFakes({ finish: ["ok"], takes: [NOREASON, NOREASON] });
  assert.equal(await runClipHookJob(sb, f.deps, JOB(), f.hooks), "failed");
  assert.deepEqual(f.calls.fail, [{ code: "hook_engine_twice", retry: false }]); assert.equal(log.inserts.length, 0);
  assert.equal(f.calls.hf.filter((c: string) => c.startsWith("POST")).length, HOOK_LIMITS.tries, "never a third take");
  // ... and nothing is written on the clip: two failures with no reason are not proof that the engine cannot work on it
  // (Dec 8 2026: a clip that failed 5 takes of 5 was about to be locked for a day; the cause was our own file, a frame short)
  assert.equal(log.updates.length, 0);
  // a take the check refused has used a try too: a reasonless failure on the second take ends the hook as a plain
  // failure (one engine failure is not two)
  ({ sb, log } = fakeSb()); f = runFakes({ finish: ["redrawn"], takes: [undefined, NOREASON] });
  assert.equal(await runClipHookJob(sb, f.deps, JOB(), f.hooks), "failed"); assert.equal(f.calls.hf.filter((c: string) => c.startsWith("POST")).length, 2);
  assert.deepEqual(f.calls.fail, [{ code: "recast_failed", retry: false }]); assert.equal(log.updates.length, 0);
  // the engine's queue timing out, twice or once before a reasonless failure, is the engine being busy: a plain failure
  const BUSY = { status: "failed", error: "The request took too long, try again" };
  for (const takes of [[BUSY, BUSY], [BUSY, NOREASON], [NOREASON, BUSY]]) {
    ({ sb, log } = fakeSb()); f = runFakes({ finish: ["ok"], takes });
    assert.equal(await runClipHookJob(sb, f.deps, JOB(), f.hooks), "failed");
    assert.deepEqual(f.calls.fail, [{ code: "recast_failed", retry: false }], JSON.stringify(takes)); assert.equal(log.updates.length, 0, JSON.stringify(takes));
  }
  // a failure with a reason (about the clip, or about our account), or a cancelled take, is not sent again
  for (const body of [{ status: "failed", error: "The input video could not be read" }, { status: "failed", error: "Insufficient credits, please top up" }, { status: "canceled" }]) {
    ({ sb, log } = fakeSb()); f = runFakes({ finish: ["ok"], takes: [body] });
    assert.equal(await runClipHookJob(sb, f.deps, JOB(), f.hooks), "failed");
    assert.equal(f.calls.hf.filter((c: string) => c.startsWith("POST")).length, 1, JSON.stringify(body));
  }
});
test("the opening sent to the engine is 3 seconds to the frame: the window is cut longer, a short one is filled, and a short opening is never sent", async () => {
  // Dec 8 2026: 89 frames (2.967 s) instead of 90 on every clip rendered with one picture laid over another (36.5 % of
  // clips); the engine refuses anything under 3 s at once with a bare "Generation failed"
  assert.equal(windowSeconds(3, 30), 3 + HOOK_OPENING.spare_s); assert.equal(windowSeconds(3, 3.2), 3.2, "never past the clip's own end"); assert.equal(windowSeconds(3, 0), 3 + HOOK_OPENING.spare_s);
  const a = openingArgs("win.mp4", "base.mp4", 3, { w: 720, h: 1280 }), vf = a[a.indexOf("-vf") + 1];
  assert.equal(a[a.indexOf("-t") + 1], "3"); assert.ok(a.indexOf("-t") > a.indexOf("-i"), "the length is cut on the way out, after the fill");
  assert.match(vf, /^fps=30,tpad=stop_mode=clone:stop_duration=1,scale=720:1280/, "30 frames a second first, then the last frame held if the window is short");
  // in a job: the window render covers the opening and the spare, the opening is cut from it
  let { sb } = fakeSb(), f = runFakes({ finish: ["ok"] });
  assert.equal(await runClipHookJob(sb, f.deps, JOB(), f.hooks), "done");
  const win = f.calls.args.find((x: string[]) => String(x.at(-1)).endsWith("window.mp4"))!, base = f.calls.args.find((x: string[]) => String(x.at(-1)).endsWith("base.mp4"))!;
  assert.equal(win[win.lastIndexOf("-t") + 1], String(3 + HOOK_OPENING.spare_s), "the window is the opening and a little more"); assert.equal(base[base.indexOf("-t") + 1], "3");
  // an opening that still comes out short is not sent: the engine would refuse it, and the person would wait for nothing
  ({ sb } = fakeSb()); f = runFakes({ finish: ["ok"], opening: 2.966667 });
  assert.equal(await runClipHookJob(sb, f.deps, JOB(), f.hooks), "failed");
  assert.equal(f.calls.hf.filter((c: string) => c.startsWith("POST")).length, 0, "nothing is sent to the engine");
  // a frame's rounding is not "short"
  ({ sb } = fakeSb()); f = runFakes({ finish: ["ok"], opening: 2.9999 });
  assert.equal(await runClipHookJob(sb, f.deps, JOB(), f.hooks), "done");
});
test("two engine failures with no reason: the outcome says what happened and that it can be tried again, and no clip is ever refused for it", () => {
  assert.ok(/twice/.test(HOOK_ENGINE_TWICE) && /try it again/.test(HOOK_ENGINE_TWICE) && !/charged/i.test(HOOK_ENGINE_TWICE), "the page adds 'Not charged.' itself");
  // whatever an earlier build may have left on a clip, it does not stop a hook
  const asset = { id: AID, kind: "video", status: "ready", object_key: "k", probe: { duration: 30, clip_hook_refused: { at: "2026-12-08T23:16:37Z", until: "2099-01-01T00:00:00Z", times: 1 } } };
  assert.equal(clipCant(asset, { source_key: "s", source_expires_at: null }), null);
});
test("a clip's name in a hook's outcome: its own title, else its file name without the ending", () => {
  assert.equal(clipTitle({ name: "speed-roof.mp4", probe: { title: "Speed on the roof" } }), "Speed on the roof");
  assert.equal(clipTitle({ name: "speed-roof.mp4", probe: {} }), "speed-roof"); assert.equal(clipTitle({ name: "x.mp4", title: "From the column" }), "From the column");
  assert.equal(clipTitle(null), "Clip");
});
test("how long the event shows is measured for every take: the frames it is found in and the first of them", () => {
  const none = new Uint8Array(12), some = new Uint8Array(12); some[5] = 1;
  assert.deepEqual(eventSpan([none, none, some, some, none, some, none]), { frames: 3, first: 2 });
  assert.deepEqual(eventSpan([none, none]), { frames: 0, first: -1 });
});
test("the look has a person's patience: an attempt that gives no answer is given up and asked once more, both are logged, and after two the person is told plainly", async () => {
  const answer = (o: any) => new Response(JSON.stringify({ model: "claude-sonnet-5-5", usage: { input_tokens: 10, output_tokens: 5 }, content: [{ type: "text", text: JSON.stringify(o) }] }), { status: 200 });
  const run = async (replies: Array<Response | "no answer">) => { const log: string[] = [], seen: any[] = []; let n = 0;
    const fetchFake: any = async (_url: string, init: any) => { seen.push(init); const r = replies[n++]; if (r === "no answer" || !r) throw new Error("timed out"); return r; };
    const got = await askModel({ env: ENV, fetch: fetchFake, log: (l) => log.push(l), sleep: async () => undefined }, { model: "claude-sonnet-5-5", max_tokens: 10, messages: [] }, "clip_hook_ideas", UID).then((v) => ({ v }), (e) => ({ e }));
    return { got: got as any, log, calls: n, seen }; };
  // the first attempt never answers, the second does: the person gets the answer, and the log says an attempt was lost
  const a = await run(["no answer", answer({ scene: "room" })]);
  assert.deepEqual(a.got.v, { scene: "room" }); assert.equal(a.calls, 2);
  assert.ok(a.seen.every((i) => i.signal instanceof AbortSignal), "every attempt carries its own time limit");
  assert.ok(a.log.some((l) => l.startsWith("[clip-hook] ask lost") && l.includes('"attempt":1') && l.includes("no answer")));
  assert.ok(a.log.some((l) => l.startsWith("[clip-hook] ask {") && l.includes('"attempt":2')));
  // a quick answer on the first attempt says nothing in the log beyond its cost
  const q = await run([answer({ ok: 1 })]); assert.deepEqual(q.got.v, { ok: 1 }); assert.equal(q.log.filter((l) => l.startsWith("[clip-hook] ask")).length, 0);
  // the model is busy, then silent: two attempts and no more, and the words are the page's own
  const b = await run([new Response("overloaded", { status: 529 }), "no answer", answer({ never: 1 })]);
  assert.ok(b.got.e instanceof ClipHookError); assert.equal(b.got.e.code, "hook_look_failed"); assert.equal(b.got.e.status, 503); assert.equal(b.got.e.message, LOOK_FAILED);
  assert.equal(b.calls, LOOK_PATIENCE.tries); assert.equal(b.log.filter((l) => l.startsWith("[clip-hook] ask lost")).length, 2);
  // a request the model turns down as wrong is not asked again
  const c = await run([new Response("bad request", { status: 400 }), answer({ never: 1 })]);
  assert.equal(c.got.e.code, "hook_look_failed"); assert.equal(c.calls, 1);
  // an answer that is not the form asked for is asked once more
  const d = await run([new Response(JSON.stringify({ model: "claude-sonnet-5-5", content: [{ type: "text", text: "not json" }] }), { status: 200 }), answer({ ok: 2 })]);
  assert.deepEqual(d.got.v, { ok: 2 });
  assert.ok(LOOK_PATIENCE.attempt_ms * LOOK_PATIENCE.tries + LOOK_PATIENCE.pause_ms < 90_000, "the longest a person can wait stays under a minute and a half");
});
// ---- a camera that moves (Dec 9 2026: the first customer clip that failed; HOOKS_AFTER.md "A camera that moves") ----
test("a clip whose camera swings through nearly all of its opening is told so before the engine is called; a calmer one goes on with its speeds", async () => {
  const { sb } = fakeSb(), f = runFakes({ finish: ["ok"] }); f.deps.camera = async () => ({ speeds: Array(90).fill(12), frames: 90, fast_frames: 90, fastest: 12, too_fast: true });
  assert.equal(await runClipHookJob(sb, f.deps, JOB(), f.hooks), "failed");
  assert.deepEqual(f.calls.fail, [{ code: "hook_moving", retry: false }]); assert.equal(f.calls.hf.length, 0, "nothing was sent, so nothing was spent");
  // a swing in the first second only: the hook is made, and the finishing is handed the speeds it was measured with
  const g = runFakes({ finish: ["ok"] }), speeds = Array.from({ length: 90 }, (_, i) => (i > 5 && i < 30 ? 11 : 1)); let got: any = null;
  g.deps.camera = async () => ({ speeds, frames: 90, fast_frames: 30, fastest: 11, too_fast: false }); const fin = g.deps.finish; g.deps.finish = async (b: string, t: string, out: string, o: any) => { got = o; return fin(b, t, out); };
  assert.equal(await runClipHookJob(fakeSb().sb, g.deps, JOB(), g.hooks), "done"); assert.deepEqual(got.speeds, speeds);
  // the measure itself failing is never a reason to lose the hook
  const h = runFakes({ finish: ["ok"] }); h.deps.camera = async () => { throw new Error("no ffmpeg"); };
  assert.equal(await runClipHookJob(fakeSb().sb, h.deps, JOB(), h.hooks), "done");
});
test("the frames a camera swings through: a swing down and back is one stretch, a jolt a few frames, a steady or drifting camera none", () => {
  // the customer's clip, as measured: fast from frame 6 to 11 and 24 to 30 (the swing down and back), one jolt at 54
  const sw = Array.from({ length: 90 }, (_, i) => ((i >= 6 && i <= 11) || (i >= 24 && i <= 30) ? 10 : i === 54 ? 17 : i >= 12 && i <= 23 ? 2.5 : 1)), f = fastFrames(sw);
  const on = (a: number, b: number) => Array.from(f.slice(a, b + 1)).every((v) => v === 1), off = (a: number, b: number) => Array.from(f.slice(a, b + 1)).every((v) => v === 0);
  assert.ok(on(3, 33), "the calm turn of the swing belongs to it, and three frames either side"); assert.ok(off(0, 2) && off(34, 50)); assert.ok(on(51, 57) && off(58, 89));
  assert.equal(f.reduce((a, v) => a + v, 0), 38);
  assert.equal(fastFrames(Array(90).fill(6)).reduce((a, v) => a + v, 0), 0, "the fastest test opening a take lined up on moved 6 a frame");
  assert.equal(fastFrames(Array(90).fill(0)).reduce((a, v) => a + v, 0), 0);
  // two fast stretches far apart stay two
  const two = Array.from({ length: 90 }, (_, i) => (i === 10 || i === 60 ? 9 : 0)); assert.equal(fastFrames(two).reduce((a, v) => a + v, 0), 14);
});
test("the camera's speed and the take's place are measured frame by frame; frames of a swing take their place from the calm ones", () => {
  const w = 60, h = 80, tex = (ox: number, oy: number) => blur(Float32Array.from({ length: w * h }, (_, q) => { const x = (q % w) + ox, y = Math.floor(q / w) + oy; return 128 + 60 * Math.sin(x * 0.45) * Math.cos(y * 0.37) + 40 * Math.sin((x + 2 * y) * 0.21); }), w, h, 1);
  // the picture slides 2 px a frame to the right: speed 2 on every frame but the first
  const clip = Array.from({ length: 12 }, (_, i) => tex(2 * i, 0)), v = cameraSpeeds(clip, w, h);
  assert.equal(v[0], 0); for (let i = 1; i < v.length; i++) assert.ok(Math.abs(v[i] - 2) < 0.3, `frame ${i}: ${v[i]}`);
  // a still clip; the take drifts from 0 to 3 px across it (clip(x, y) ~ take(x + dx, y)), with two frames of a swing in the middle
  const still = Array.from({ length: 12 }, () => tex(0, 0)), drift = Array.from({ length: 12 }, (_, i) => (3 * i) / 11), take = drift.map((d) => tex(-d, 0)), idx = still.map((_, i) => i);
  const t = shiftTrack(still, take, idx, w, h, null);
  for (let i = 2; i < 10; i++) { assert.ok(Math.abs(t[i][0] - drift[i]) < 0.35, `frame ${i}: ${t[i][0]} for ${drift[i]}`); assert.ok(Math.abs(t[i][1]) < 0.2); }
  const fast = new Uint8Array(12); fast[5] = fast[6] = 1; take[5] = tex(40, 13); take[6] = tex(-31, 7); // nothing like the clip
  const u = shiftTrack(still, take, idx, w, h, fast); assert.ok(Math.abs(u[5][0] - drift[5]) < 0.6 && Math.abs(u[6][0] - drift[6]) < 0.6, "the swing's frames follow their calm neighbours");
  assert.deepEqual(shiftTrack(still, take, idx, w, h, new Uint8Array(12).fill(1)), still.map(() => [0, 0]), "no calm frame at all: no shift");
});
test("a place per frame in the merge: runs of one value are written once, and the margin grows with the farthest place", () => {
  assert.equal(stepsOf([0, 0, 0]), "0"); assert.equal(stepsOf([3, 3, 3]), "(between(n\\,0\\,999999)*3)");
  assert.equal(stepsOf([0, 0, 2, 2, -1]), "(between(n\\,2\\,3)*2+between(n\\,4\\,999999)*(-1))");
  const track: Array<[number, number]> = Array.from({ length: 90 }, (_, i) => [i < 40 ? 0 : 5, i < 60 ? -2 : -30]);
  const g = finishGraph({ w: 720, h: 1280, n: 90, off: 0.0417, gains: [[1, 0], [1, 0], [1, 0]], S: 4, ix: 0, iy: -2, line: null, track });
  assert.ok(g.includes("pad=796:1356:38:38,fillborders=38:38:38:38:mode=smear,format=gbrp,crop=720:1280:'38+(between(n\\,40\\,999999)*5)':'38+(between(n\\,0\\,59)*(-2)+between(n\\,60\\,999999)*(-30))',lutrgb="), g);
  // no track: word for word the graph as it was (the test below)
  assert.ok(finishGraph({ w: 720, h: 1280, n: 90, off: 0, gains: [[1, 0], [1, 0], [1, 0]], S: 4, ix: 3, iy: -2, line: null, track: null }).includes("fillborders=16:16:16:16:mode=smear,crop=720:1280:19:14,format=gbrp"));
});
test("a take is refused from its numbers: the measured takes keep the verdicts they were given by eye", () => {
  const v = (peak: number, mean: number, outside: number | null, left_out: number | null) => refusalOf({ peak, mean, outside, left_out });
  // re-framed by the engine: the two old limits, or a lot changed outside the zone AND a large patch on average
  assert.equal(v(49.12, 38.87, 59.95, 9.32), "redrawn"); assert.equal(v(37.4, 28.56, 13.79, 14.41), "redrawn"); assert.equal(v(27.32, 19.26, 19.99, 21.56), "redrawn", "the re-framed geyser, under both old limits");
  // Dec 9 2026, the first job on live after the fix: a good Explosion take, two people moving under the zone. On its own
  // "14 % changed outside the zone" refused it; the code before would have made the hook.
  assert.equal(v(19.44, 11.85, 14.36, 46.55), null); assert.equal(v(17.68, 10.36, 12.9, 46.01), null);
  // a large patch with nothing changed outside (a smoke ring), and the kept take with the most left out (the giant)
  assert.equal(v(29.7, 17.96, 0.57, 3.82), null); assert.equal(v(6.14, 2.97, 5.07, 56.24), null);
  // faint: most of the change left out AND a small patch (the customer's rockets, the "tiny" shower)
  assert.equal(v(3.15, 1.09, 0.29, 85.95), "faint"); assert.equal(v(2.04, 0.64, 0.08, 91.59), "faint"); assert.equal(v(0.78, 0.4, 0.25, 71.85), "faint");
  assert.equal(v(14.38, 6.99, 0.06, 70), null, "much left out on a busy clip, but the event is plainly there");
  // nothing appeared; nothing measured (a room, or a hook with no zone): the old limits alone
  assert.equal(v(0.1, 0.05, 0, 0), "no_event"); assert.equal(v(12, 6, null, null), null); assert.equal(v(41, 6, null, null), "redrawn");
  assert.equal(refusalOf({ peak: 45, mean: 20, outside: null, left_out: null, max_share_pct: 60, max_mean_pct: 40 }), null, "a wide room hook brings its own limits");
});
test("what the patch leaves out: change inside the patch is let in, clear change outside it is counted, specks and the frames of a swing are not", () => {
  const w = 40, h = 40, px = w * h, blank = () => new Float32Array(px), sq = (d: Float32Array, x0: number, y0: number, n: number, v: number) => { for (let y = y0; y < y0 + n; y++) for (let x = x0; x < x0 + n; x++) d[y * w + x] = v; return d; };
  const patch = sq(blank(), 4, 4, 10, 1), zone = { x0: 0, y0: 0, x1: 1, y1: 0.5 };
  const all = leftOut([sq(blank(), 5, 5, 8, 30)], [patch], w, h, zone); assert.equal(all.share, 0); assert.equal(all.peak, 0);
  // a second area as strong and as big, outside the patch: half of the change is left out
  const half = leftOut([sq(sq(blank(), 5, 5, 8, 30), 25, 5, 8, 30)], [patch], w, h, zone); assert.ok(Math.abs(half.share - 0.5) < 0.01); assert.ok(Math.abs(half.peak - 64 / px) < 1e-6);
  // under half the seed threshold, a speck, below the zone, or a frame not looked at: none of them counts
  assert.equal(leftOut([sq(sq(blank(), 5, 5, 8, 30), 25, 5, 8, FINISH.seed_threshold / 2 - 1)], [patch], w, h, zone).share, 0);
  assert.equal(leftOut([sq(sq(blank(), 5, 5, 8, 30), 25, 5, 1, 30)], [patch], w, h, zone).share, 0);
  assert.equal(leftOut([sq(sq(blank(), 5, 5, 8, 30), 25, 28, 8, 30)], [patch], w, h, zone).share, 0);
  assert.equal(leftOut([null], [patch], w, h, zone).share, 0);
});
test("a cut found in the rendered opening refuses the hook before the engine is called", async () => {
  const { sb } = fakeSb(), f = runFakes({ finish: ["ok"] }); f.deps.cuts = async () => [1.4];
  assert.equal(await runClipHookJob(sb, f.deps, JOB(), f.hooks), "failed");
  assert.deepEqual(f.calls.fail, [{ code: "hook_cut", retry: false }]); assert.equal(f.calls.hf.length, 0);
});

// ---- the room finishing (Dec 7 2026; a port of bakeoff/rooms/steady_room.py) ------------------------------------
const RW = 180, RH = 320, RN = RW * RH;   // the size the finishing analyses a 720 x 1280 clip at
const room = (seed: number) => { let s = seed; const o = new Float32Array(RN); for (let i = 0; i < RN; i++) { s = (s * 1664525 + 1013904223) >>> 0; o[i] = 40 + (s % 170); } return blur(o, RW, RH, 2.2); };
const bil = (p: Float32Array, x: number, y: number) => { x = Math.max(0, Math.min(RW - 1, x)); y = Math.max(0, Math.min(RH - 1, y)); const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(RW - 1, x0 + 1), y1 = Math.min(RH - 1, y0 + 1), fx = x - x0, fy = y - y0; return (p[y0 * RW + x0] * (1 - fx) + p[y0 * RW + x1] * fx) * (1 - fy) + (p[y1 * RW + x0] * (1 - fx) + p[y1 * RW + x1] * fx) * fy; };
/** A take of `clip` that the engine made `zoom` bigger about the centre and moved by (tx, ty): clip(p) = take(c + (1 + zoom)(p - c) + t). */
const zoomed = (clip: Float32Array, zoom: number, tx: number, ty: number) => { const cx = (RW - 1) / 2, cy = (RH - 1) / 2, t = new Float32Array(RN), k = 1 + zoom;
  for (let y = 0; y < RH; y++) for (let x = 0; x < RW; x++) t[y * RW + x] = bil(clip, cx + (x - cx - tx) / k, cy + (y - cy - ty) / k); return t; };

test("rooms: nothing may start on or beside a person", () => {
  const d = new Float32Array(N); for (let y = 20; y < 32; y++) for (let x = 20; x < 34; x++) d[y * W + x] = 60;
  const person = new Uint8Array(N); for (let y = 24; y < 80; y++) for (let x = 30; x < 50; x++) person[y * W + x] = 1;
  const band = boxMorph(person, W, H, FINISH.person_band, false);
  assert.equal(band[20 * W + 26], 1, "the strip reaches 6 pixels out from the person"); assert.equal(band[10 * W + 10], 0);
  const c = components(d, W, H, null, band);
  assert.ok(c.length <= 1 && (c[0]?.px.length ?? 0) < 12 * 14, "the part of the change beside the person is not a seed");
  for (const k of c) for (const q of k.px) assert.equal(band[q], 0);
  const shrunk = boxMorph(person, W, H, 5, true); assert.equal(shrunk[24 * W + 30], 0, "pulled in from the outline"); assert.equal(shrunk[40 * W + 40], 1); assert.equal(shrunk[79 * W + 40], 1, "the picture's edge does not eat into a person");
});
test("rooms: the people stay the footage: fully inside them, not at all away from them, and one flickering frame of the outline does not show", () => {
  const person = () => { const m = new Uint8Array(RN); for (let y = 100; y < 320; y++) for (let x = 40; x < 140; x++) m[y * RW + x] = 1; return m; };
  const frames = Array.from({ length: 9 }, person); frames[4] = new Uint8Array(RN);   // the model misses the person in one frame
  const core = peopleCore(frames, RW, RH);
  assert.ok(core[0][200 * RW + 90] > 0.99, "inside"); assert.equal(core[0][20 * RW + 20], 0); assert.ok(core[0][100 * RW + 90] < 0.2, "the outline itself is left to the event (pulled in, then feathered)");
  assert.ok(core[4][200 * RW + 90] > 0.9, `steadied over ${FINISH.core_frames} frames: ${core[4][200 * RW + 90]}`);
});
test("rooms: the take is lined up by a shift AND a scale; an event and a moved person do not throw it off", () => {
  const clip = room(11), take = zoomed(clip, 0.016, 1.3, -0.9);
  for (let y = 60; y < 130; y++) for (let x = 20; x < 80; x++) take[y * RW + x] = 230;   // the event, in the take only
  const s = similarityOf(blockShifts(clip, take, RW, RH), RW, RH)!;
  assert.ok(s, "measured"); assert.ok(Math.abs(s.a - 0.016) < 0.0015, `zoom ${s.a}`); assert.ok(Math.abs(s.tx - 1.3) < 0.12 && Math.abs(s.ty + 0.9) < 0.12, `shift ${s.tx}, ${s.ty}`);
  assert.equal(similarityOf(blockShifts(room(5), room(6), RW, RH), RW, RH), null, "two unrelated pictures: no answer, not a wrong one");
  assert.equal(blockShifts(new Float32Array(RN).fill(120), new Float32Array(RN).fill(120), RW, RH).length, 0, "a plain wall says nothing about where it sits");
});
test("rooms: one straight line over the take, never per frame: a zoom that drifts is followed, a frame measured wrong is left out", () => {
  assert.deepEqual(lineOver([0, 5, 10, 15, 20, 25, 30, 35], [1, 2, 3, 4, 99, 6, 7, 8], 0.1).map((v) => Math.round(v * 1000) / 1000), [0.2, 1]);
  const clip = room(23), n = 45, clips = Array.from({ length: n }, () => clip), takes = Array.from({ length: n }, (_, i) => zoomed(clip, 0.004 + 0.012 * (i / (n - 1)), 0.5, 0.2));
  const sim = similarityOverTake(clips, takes, Array.from({ length: n }, (_, i) => i), RW, RH)!;
  assert.ok(sim && sim.frames >= FINISH.sim_min_frames); assert.ok(Math.abs(sim.k[0] - 1.004) < 0.0015 && Math.abs(sim.k[n - 1] - 1.016) < 0.0015, `${sim.k[0]} to ${sim.k[n - 1]}`);
  // take(k x + u, k y + v) ~ clip(x, y): checked at a corner, where a wrong scale shows most
  const i = n - 1, x = 20, y = 30, cx = (RW - 1) / 2, cy = (RH - 1) / 2, wantX = cx + 1.016 * (x - cx) + 0.5, wantY = cy + 1.016 * (y - cy) + 0.2;
  assert.ok(Math.abs(sim.k[i] * x + sim.u[i] - wantX) < 0.25 && Math.abs(sim.k[i] * y + sim.v[i] - wantY) < 0.25, `${sim.k[i] * x + sim.u[i]} for ${wantX}, ${sim.k[i] * y + sim.v[i]} for ${wantY}`);
  assert.equal(similarityOverTake(clips.slice(0, 20), takes.slice(0, 20), Array.from({ length: 20 }, (_, j) => j), RW, RH), null, "too few frames to draw a line through: a shift only");
});
test("rooms: a room take is never finished without the people's outline, and a hook that is big by nature gets a wider limit", async () => {
  await assert.rejects(finishHook("base.mp4", "take.mp4", "out.mp4", { seconds: 3, scene: "room" }, { run: async () => { throw new Error("ffmpeg must not be reached"); } }), /people's outline/);
  assert.deepEqual(HOOK_CATALOG.filter((h: any) => h.wide).map((h) => h.kind), ["dust", "bighand", "creature", "balls", "trex", "shadow"]);
  assert.ok(isWide("dust") && !isWide("purple") && !isWide("explosion") && !isWide("nope"));
  assert.ok(HOOK_WIDE.max_share_pct > FINISH.max_share_pct && HOOK_WIDE.max_mean_pct > FINISH.max_mean_pct);   // the ceiling dust the owner called "great" peaks at 40.5 %
});

// ---- the catalog and the scene (Dec 7 2026) ----------------------------------------------------------------
test("the catalog: 36 hooks, each of one scene, each written so the server's own word filter lets it through", () => {
  assert.equal(HOOK_CATALOG.length, 36); assert.equal(new Set(HOOK_KINDS).size, 36);
  assert.deepEqual(HOOK_KINDS.filter((k) => sceneOf(k) === "sky"), ["explosion", "meteor", "rocket", "jetpack", "duck", "booster", "ring", "geyser", "giant", "chain", "fireworks", "bats", "dragon", "shower", "whale", "robot", "flyer", "ufo", "beam", "balloons"], "twenty outdoors (owner, Dec 8 2026): his four first, then the sixteen new ones, strongest first by our read");
  // owner, Dec 8 2026, on the sixteen new outdoor hooks: "Yes, open them": Surprise me and the free look choose from all twenty
  assert.deepEqual(SURPRISE_KINDS.filter((k) => sceneOf(k) === "sky"), HOOK_KINDS.filter((k) => sceneOf(k) === "sky"));
  assert.equal(HOOK_KINDS.filter((k) => sceneOf(k) === "room").length, 14); assert.deepEqual(HOOK_KINDS.filter((k) => sceneOf(k) === "person"), ["sparrow", "plane"]);   // fourteen behind the people; two that happen to a person have their own scene since Dec 10 2026
  for (const h of HOOK_CATALOG) assert.ok(quickScreen(h.how).ok, `${h.kind}: its own wording would be thrown away by the quick screen`);
  assert.deepEqual(cleanKinds(["purple", "nope", "meteor", "purple", 7]), ["purple", "meteor"]);
  assert.deepEqual(cleanKinds(["purple", "meteor"], ["sky"]), ["meteor"]);
  assert.equal(sceneOf("nope"), null);
});
test("the words to the engine: a sky event is far and small, a room event is behind everyone", () => {
  assert.match(hookPrompt("A meteor streaks down."), /far away and small in the frame/);
  const room = hookPrompt("Two hands curl around the post", "room");
  assert.match(room, /^Make this happen in the video/); assert.match(room, /in the background of the room, behind everyone in the video, and touches nobody/);
  assert.doesNotMatch(room, /far away and small/); assert.ok(room.includes(HOOK_REALISM) && room.includes(HOOK_KEEP));
});
test("the writer's brief: the scene is decided first, each scene lists only its own hooks, and only the hooks asked about", () => {
  const all = ideasBrief();
  assert.match(all.system, /FIRST decide the scene/); assert.match(all.system, /An outdoor hook is never put on an indoor clip/);
  assert.ok(all.system.indexOf('Kinds for scene "sky"') < all.system.indexOf('kind "jetpack"') && all.system.indexOf('kind "jetpack"') < all.system.indexOf('Kinds for scene "room"') && all.system.indexOf('Kinds for scene "room"') < all.system.indexOf('kind "purple"'));
  assert.deepEqual(all.schema.properties.scene.enum, ["sky", "room", "person", "none"], "every hook: the person scene too"); assert.equal(all.schema.properties.ideas.items.properties.kind.enum.length, 36);
  const picks = ideasBrief(["purple", "explosion"]);
  assert.deepEqual(picks.kinds, ["purple", "explosion"]); assert.deepEqual(picks.schema.properties.ideas.items.properties.kind.enum, ["purple", "explosion"]);
  assert.ok(!picks.system.includes('kind "meteor"') && !picks.system.includes('kind "hands"'));
  const skyOnly = ideasBrief(HOOK_KINDS, ["sky"]);
  assert.equal(skyOnly.kinds.length, 20); assert.ok(!skyOnly.system.includes('Kinds for scene "room"')); assert.match(skyOnly.system, /a clip that is indoors is scene "none"/);
  // it never asks for the things the test rounds showed the engine gets wrong
  assert.match(all.system, /It is ONE thing/); assert.match(all.system, /may never move, fall, break, open, switch on or change/); assert.match(all.system, /Never write "glowing"/);
});
// ---- hooks that happen TO a person (Dec 10 2026) -------------------------------------------------------------
test("hooks that happen to a person: two, of their own scene, made only when picked, and never part of a look nobody picked them for", () => {
  // owner, Dec 10 2026: "do things TO the user / or a person already in a shot", then "Yes, build it"
  const touch = HOOK_CATALOG.filter((h: any) => h.touch);
  assert.deepEqual(touch.map((h) => h.kind), ["sparrow", "plane"]);
  for (const h of touch as any[]) { assert.equal(h.scene, "person", h.kind); assert.equal(h.picked_only, true, h.kind); assert.ok(quickScreen(h.how).ok, h.kind); }
  assert.ok(isTouch("sparrow") && isTouch("plane") && !isTouch("deer") && !isTouch("explosion") && !isTouch("nope"));
  assert.ok(!SURPRISE_KINDS.includes("sparrow" as any) && !SURPRISE_KINDS.includes("plane" as any));
  // the look nobody picked for is word for word what it was: no clip's kept answer is asked again because of these two
  for (const id of ["840402e7-0000-4000-8000-000000000000", "7292fb8b-0000-4000-8000-000000000000"]) { const k = surpriseFor(id); assert.ok(!k.includes("sparrow" as any) && !k.includes("plane" as any)); const b = ideasBrief(k, HOOK_SCENES, { lead: true }).system; assert.doesNotMatch(b, /happen TO one person/); assert.match(b, /anything on or touching the people in the clip, and nothing/); }
  assert.deepEqual(cleanKinds(["sparrow", "plane"], ["sky"]), [], "only where the scene is offered");
  assert.deepEqual(cleanKinds(["sparrow", "plane"], ["sky", "person"]), ["sparrow", "plane"], "the person scene needs no room: no people outline, no switch");
  // an answer the look kept while these two were room hooks (Dec 10 21:12 PT to the person scene) still stands
  assert.ok(kindFits("sparrow", "person") && kindFits("sparrow", "room") && !kindFits("sparrow", "sky") && !kindFits("sparrow", null));
  assert.ok(kindFits("purple", "room") && !kindFits("purple", "person") && !kindFits("explosion", "room"));
});
test("hooks that happen to a person: the engine is told it happens to the people, in the words the test proved", () => {
  const p = hookPrompt("A small brown sparrow lands on his left shoulder, hops once, and flies off", "room", { touch: true });
  assert.match(p, /^Make this happen in the video, as if it really happened when the video was filmed: A small brown sparrow lands on his left shoulder, hops once, and flies off\. It happens to the people in the video themselves, in front of what is behind them\./);
  assert.ok(p.includes(HOOK_REALISM) && p.includes(HOOK_KEEP_TOUCH) && !p.includes(HOOK_KEEP));
  assert.doesNotMatch(p, /behind everyone|touches nobody|far away and small/);
  assert.match(HOOK_KEEP_TOUCH, /except where this touches them/); assert.doesNotMatch(HOOK_KEEP_TOUCH, /hair/, "hair may move where a thing lands on it");
  // every other hook is told what it was told before
  assert.equal(hookPrompt("Two hands curl around the post", "room", {}), hookPrompt("Two hands curl around the post", "room"));
  assert.match(hookPrompt("Two hands curl around the post", "room", { touch: false }), /behind everyone in the video, and touches nobody/);
});
test("hooks that happen to a person: the writer's brief gives them their own scene, any clip with one adult in clear view", () => {
  // Dec 10 2026: the owner's MrBeast clips (close people, a racetrack, a car) had no sky and no room, and got nothing;
  // with this scene the look offered the two hooks on 4 of 6 such clips and still refused a cut and a turning camera
  const only = ideasBrief(["sparrow"]);
  assert.deepEqual(only.kinds, ["sparrow"]); assert.deepEqual(only.schema.properties.scene.enum, ["sky", "person", "none"]);
  assert.match(only.system, /- scene "person": one adult shows clearly from the chest up \(indoors, outdoors or in a car\) and stays in view/);
  assert.match(only.system, /Take it when the clip is not "sky" or "room", or when it is but no hooks are listed below for that scene/);
  assert.match(only.system, /the inside of a car or people filling the frame with only a thin strip around them, unless it is scene "person"/);
  assert.match(only.system, /Choose only from the list under the scene you found\./); assert.doesNotMatch(only.system, /On this run only the scene "sky" can be made/);
  assert.match(only.system, /or the free background beside the person's head and shoulder \(scene "person"\)/);
  assert.match(only.system, /Kinds for scene "person", which happen TO one person in the clip \(the only kinds that may touch anyone/);
  assert.doesNotMatch(only.system, /each happens BEHIND the people/, "no list of hooks behind the people when none was picked");
  assert.match(only.system, /It never crosses or covers a face, it never changes the person, their hair or their clothes/);
  assert.match(only.system, /Something that comes in comes from outside the picture/, "the rule on how a thing comes in holds for them too");
  assert.match(only.system, /anything on or touching the people in the clip except the kinds listed as happening to one person/);
  const both = ideasBrief(["purple", "plane", "meteor"]);
  assert.deepEqual(both.schema.properties.scene.enum, ["sky", "room", "person", "none"]);
  assert.ok(both.system.indexOf("each happens BEHIND the people") < both.system.indexOf('kind "purple"') && both.system.indexOf('kind "purple"') < both.system.indexOf('Kinds for scene "person"') && both.system.indexOf('Kinds for scene "person"') < both.system.indexOf('kind "plane"'));
  assert.equal(both.system.split('kind "plane"').length, 2, "listed once, under its own heading");
  // no person hook asked about: not a word of the person scene
  for (const b of [ideasBrief(["purple", "meteor"]), ideasBrief(SURPRISE_KINDS), ideasBrief(HOOK_KINDS, ["sky"])]) { assert.doesNotMatch(b.system, /scene "person"/); assert.ok(!b.schema.properties.scene.enum.includes("person")); }
});
test("hooks that happen to a person: the job sends the engine the person's words and finishes over the whole picture, the person included", async () => {
  // Dec 10 2026: finished the room way (people as filmed) a bird that landed inside MrBeast's outline was erased and the
  // take passed; finished this way the bird and the airplane stayed whole on both test takes
  for (const scene of ["person", "room", "sky"]) {   // "room": a look kept while they were room hooks
    const { sb } = fakeSb(), f = runFakes({ finish: ["ok"] }); f.deps.roomsReady = scene === "room";
    const j: any = JOB(); j.options.clip_hook = { ...j.options.clip_hook, scene, kind: "sparrow", touch: true, zone: { x0: 0.5, y0: 0.1, x1: 0.9, y1: 0.4 }, event: "A small brown sparrow lands on his left shoulder, hops once, and flies off out of the top of the picture." };
    const sent: any[] = [], hf = f.hooks.hf; f.hooks.hf = async (path: string, init: any) => { if (init?.method === "POST") sent.push(JSON.parse(init.body)); return hf(path, init); };
    const seen: any[] = []; f.deps.finish = async (b: string, t: string, out: string, o: any, d: any) => { seen.push({ o, d }); await writeFile(out, "x"); return { ok: true, stats: { patch_peak_pct: 7.4, event_seconds: 1.33 } }; };
    f.deps.people = async () => { throw new Error("the people's outline is not used"); };
    assert.equal(await runClipHookJob(sb, f.deps, j, f.hooks), "done", scene);
    assert.equal(sent.length, 1); assert.match(JSON.stringify(sent[0]), /It happens to the people in the video themselves, in front of what is behind them/); assert.doesNotMatch(JSON.stringify(sent[0]), /touches nobody/);
    assert.equal(seen.length, 1); assert.equal(seen[0].o.scene, undefined, `${scene}: not the room way`); assert.deepEqual(seen[0].o.zone, HOOK_TOUCH.zone, "the whole picture, not the look's zone");
    assert.ok(Array.isArray(seen[0].o.speeds), "the camera is measured, as for an outdoor hook"); assert.equal(seen[0].d, undefined);
  }
  // the same job without the mark is a hook behind everyone, as before
  const g = runFakes({ finish: ["ok"] }); g.deps.roomsReady = true; g.deps.people = async (fr: Uint8Array[], w: number, h: number) => fr.map(() => new Float32Array(w * h));
  const k: any = JOB(); k.options.clip_hook = { ...k.options.clip_hook, scene: "room", kind: "purple", event: "A tall thin purple man strolls across the back of the room and is gone." };
  const sent2: any[] = [], hf2 = g.hooks.hf; g.hooks.hf = async (path: string, init: any) => { if (init?.method === "POST") sent2.push(JSON.parse(init.body)); return hf2(path, init); };
  const seen2: any[] = [], fin2 = g.deps.finish; g.deps.finish = async (b: string, t: string, out: string, o: any, d: any) => { seen2.push(o); return fin2(b, t, out); };
  assert.equal(await runClipHookJob(fakeSb().sb, g.deps, k, g.hooks), "done");
  assert.match(JSON.stringify(sent2[0]), /behind everyone in the video, and touches nobody/); assert.equal(seen2[0].scene, "room");
});
test("hooks that happen to a person: a take where it shows for under 0.8 s is refused, a second take is asked for, and two such takes charge nothing", async () => {
  const mk = (secs: number[]) => { const { sb, log } = fakeSb(), f = runFakes({ finish: [] }); let n = 0;
    f.deps.finish = async (_b: string, _t: string, out: string) => { await writeFile(out, "x"); return { ok: true, stats: { patch_peak_pct: 5.3, event_seconds: secs[n++] } }; };
    const j: any = JOB(); j.options.clip_hook = { ...j.options.clip_hook, scene: "person", kind: "sparrow", touch: true, event: "A small brown sparrow lands on his left shoulder, hops once, and flies off out of the top of the picture." };
    return { sb, log, f, j }; };
  const a = mk([0.13, 1.33]);
  assert.equal(await runClipHookJob(a.sb, a.f.deps, a.j, a.f.hooks), "done");
  assert.equal(a.f.calls.hf.filter((c: string) => c.startsWith("POST")).length, 2, "the 0.13 s take is refused, a second one made");
  const b = mk([0.13, 0.5]);
  assert.equal(await runClipHookJob(b.sb, b.f.deps, b.j, b.f.hooks), "failed");
  assert.deepEqual(b.f.calls.fail.map((x: any) => x.code), ["hook_take_rejected"]);
  // every other hook keeps its short events (the owner's Sparks on a face cam showed for 0.5 s and was good)
  const c = mk([0.5]); c.j.options.clip_hook = { ...c.j.options.clip_hook, scene: "sky", kind: "explosion", touch: undefined, event: "Far away on a distant rooftop a fireball erupts and turns into black smoke." };
  assert.equal(await runClipHookJob(c.sb, c.f.deps, c.j, c.f.hooks), "done");
});
test("Surprise me never makes the five hooks the owner turned down; a person can still pick them", () => {
  // owner, Dec 7 2026: plain shadow "looks normal", giant hand "sucks", demon and dinosaur "not believable", balls "no good";
  // "let's add [them] anyways to the library/selection the users can choose from"
  const turnedDown = ["bighand", "creature", "balls", "trex", "shadow"];
  assert.equal(SURPRISE_KINDS.length, 29);   // 36 less the five he turned down and the two that happen to a person
  for (const k of turnedDown) assert.ok(!SURPRISE_KINDS.includes(k as any) && HOOK_KINDS.includes(k as any), k);
  const surprise = ideasBrief(SURPRISE_KINDS); for (const k of turnedDown) assert.ok(!surprise.system.includes(`kind "${k}"`) && !surprise.schema.properties.ideas.items.properties.kind.enum.includes(k), k);
  assert.deepEqual(ideasBrief(["shadow", "trex"]).kinds, ["shadow", "trex"], "picked, they are asked about");
});
test("the writer's brief after the real-model run of Dec 7 2026: a moving camera, near buildings and a picture in a band are scene none", () => {
  // that run (29 of the owner's clips): a panning street was called sky by the writer's own words ("although the camera
  // pans and turns"); a crowded street with a patch of sky between near buildings was called sky; the low-rated hooks led
  const b = ideasBrief().system;
  // the first wording ("nearly still ... at about the same place in every still") was run the same day and refused 4 of the
  // 7 good sky clips, the rooftop the Explosion card was made on among them (its background moves about a fifth of the
  // width in 2.6 s, measured). So the rule names the degree: drift is fine, a view that has changed is not.
  assert.match(b, /A hand-held camera that drifts a little is fine/); assert.match(b, /has left the picture by the last, or has moved across more than about a third of the picture's width/);
  assert.doesNotMatch(b, /nearly still/); assert.match(b, /it is "none" even when sky or a wall stays in view the whole time/);
  assert.ok(b.indexOf("check the camera") < b.indexOf('- scene "sky"'), "the camera comes before the scene");
  assert.match(b, /Say why in one short sentence/);
  assert.match(b, /Buildings on the same street as the people are near, not distance/);
  assert.match(b, /a band between blurred or black bars/);
  assert.match(b, /Each list is in order, the hooks that work best first/);
  // while rooms are off the brief does not carry the room-only rule (a look is paid by its length)
  const skyOnly = ideasBrief(HOOK_KINDS, ["sky"]), sky = skyOnly.system; assert.ok(!sky.includes("Never from behind a plant") && b.includes("Never from behind a plant"));
  assert.ok(!sky.includes('- scene "room"') && !sky.includes("may never move, fall, break")); assert.deepEqual(skyOnly.schema.properties.scene.enum, ["sky", "none"]);
  // The look a person gets for free asks about every hook Surprise me may choose, and every look is paid by its
  // length. Until Dec 8 2026 that was 4 outdoor hooks (5,109 characters with rooms off). The owner then opened the
  // sixteen new outdoor hooks ("Yes, open them"): 9,817 characters, and with rooms on (as on live) 13,100.
  // MEASURED the same night, rooms on, four of his clips: $0.0210 a look before, $0.0241 after. The price was 95
  // credits on a look of $0.0146 and went to 100 on the measured look (owner: "Yes, 100 credits"). This bound stops
  // the brief growing further unnoticed: a longer brief is a dearer look, and the price has about a cent to spare.
  // Since "Yes, vary them" a clip's look asks about his four and six of the other outdoor hooks (surpriseFor), not all
  // twenty: measured that night at $0.0235 a look on average (6 of his clips, rooms on); the price counts $0.0241.
  const mine = surpriseFor("00000001-bbbb-4bbb-8bbb-bbbbbbbbbbbb"), paid = ideasBrief(mine.filter((k) => sceneOf(k) === "sky"), ["sky"], { lead: true }).system, live = ideasBrief(mine, HOOK_SCENES, { lead: true }).system;
  assert.ok(paid.length < 8000, `the sky-only brief is ${paid.length} characters`); assert.ok(live.length < 11300, `the brief with rooms on is ${live.length} characters`);
  assert.ok(live.length < ideasBrief(SURPRISE_KINDS).system.length, "shorter than asking about all twenty");
  assert.match(sky, /A hand-held camera that drifts a little is fine/);
});
test("an idea the word screen holds back is said in the log; a look that loses all its ideas that way failed, it did not find \"nothing fits\"", async () => {
  // Dec 8 2026: every Geyser idea was dropped silently and four good clips were stored as "no hook fits"
  const dir = await mkdtemp(join(tmpdir(), "hook-held-")), lines: string[] = [];
  const run = async (args: string[]) => { await writeFile(args[args.length - 1], "jpg"); return { stdout: "", stderr: "" } as any; };
  const good = { kind: "explosion", title: "Rooftop blast", event: "Far away behind the tall grey tower an orange fireball rises and turns into black smoke.", sound: "a far boom" };
  const bad = { kind: "geyser", title: "Water", event: "A man is shot and a fountain of water rises behind the far buildings.", sound: "a hiss" };
  const answer = (ideas: any[]) => async () => ({ scene: "sky", why: "Outdoors with open sky and a steady camera.", zone: { x0: 0, y0: 0, x1: 1, y1: 0.5 }, ideas });
  // one of two held back: the other is kept, and the log names what was held
  const a = fakeSb(), one = await clipIdeas(a.sb, { env: ENV, ask: answer([good, bad]), run, log: (l: string) => { if (!/look camera/.test(l)) lines.push(l); } } as any, UID, AID, { run: true });
  assert.equal(one.candidate, true); assert.deepEqual(one.ideas.map((i) => i.kind), ["explosion"]);
  assert.equal(lines.length, 1); assert.match(lines[0], /\[clip-hook\] ideas held back by the word screen/); assert.match(lines[0], /"kind":"geyser","class":"harm"/); assert.match(lines[0], /"kept":1/);
  assert.equal(a.log.uploads.length, 1, "kept, as any look");
  // all held back: the look failed; nothing is kept, so the next try asks again
  const b = fakeSb(); lines.length = 0;
  await assert.rejects(clipIdeas(b.sb, { env: ENV, ask: answer([bad]), run, log: (l: string) => { if (!/look camera/.test(l)) lines.push(l); } } as any, UID, AID, { run: true }), (e: any) => e.code === "hook_look_failed" && e.status === 503);
  assert.equal(b.log.uploads.length, 0, "not stored as \"no hook fits\""); assert.match(lines[0], /"kept":0/);
  // a clip the writer itself says is no scene is still an honest "none": no ideas were held back
  const c = fakeSb(); lines.length = 0;
  const none = await clipIdeas(c.sb, { env: ENV, ask: async () => ({ scene: "none", why: "The camera pans away.", zone: { x0: 0, y0: 0, x1: 1, y1: 1 }, ideas: [] }), run, log: (l: string) => { if (!/look camera/.test(l)) lines.push(l); } } as any, UID, AID, { run: true });
  assert.equal(none.candidate, false); assert.equal(lines.length, 0); assert.equal(c.log.uploads.length, 1);
  void dir;
});
test("each clip's look asks about the owner's four and its own handful of the other outdoor hooks, the same handful every time", () => {
  // owner, Dec 8 2026: "Yes, vary them" (opening the sixteen had changed 2 of 12 first cards: his four lead the list)
  const id = (n: number) => `${String(n).padStart(8, "0")}-bbbb-4bbb-8bbb-bbbbbbbbbbbb`;
  const a = surpriseFor(id(1)), sky = a.filter((k) => sceneOf(k) === "sky"), rest = sky.filter((k) => !SKY_LEAD.includes(k));
  assert.deepEqual(sky.slice(0, 4), [...SKY_LEAD], "his four, first and whole"); assert.equal(rest.length, SKY_ROTATE);
  assert.deepEqual(a.filter((k) => sceneOf(k) === "room"), SURPRISE_KINDS.filter((k) => sceneOf(k) === "room"), "indoors, every hook Surprise me may choose, as before");
  assert.deepEqual(surpriseFor(id(1)), a, "the same clip, the same list: its kept look still counts"); assert.deepEqual(surpriseFor(id(1).toUpperCase()), a);
  assert.deepEqual(a, [...a].sort((x, y) => HOOK_KINDS.indexOf(x) - HOOK_KINDS.indexOf(y)), "in the catalog's order");
  // across clips every one of the other outdoor hooks gets its turn, and clips differ
  const seen = new Map<string, number>(), lists = new Set<string>();
  for (let n = 0; n < 200; n++) { const r = surpriseFor(id(n)).filter((k) => sceneOf(k) === "sky" && !SKY_LEAD.includes(k)); lists.add(r.join(",")); for (const k of r) seen.set(k, (seen.get(k) ?? 0) + 1); }
  const others = SURPRISE_KINDS.filter((k) => sceneOf(k) === "sky" && !SKY_LEAD.includes(k));
  assert.equal(seen.size, others.length, "every hook is asked about for some clip"); assert.ok(lists.size >= 8, `only ${lists.size} different handfuls`);
  for (const k of others) assert.ok(seen.get(k)! > 200 * SKY_ROTATE / others.length / 2, `${k} is asked about for ${seen.get(k)} of 200 clips`);
  // a handful is spread over the list, not six neighbours: it reaches into both halves
  for (let n = 0; n < 20; n++) { const r = surpriseFor(id(n)).filter((k) => others.includes(k)).map((k) => others.indexOf(k)); assert.ok(Math.min(...r) < others.length / 2 && Math.max(...r) >= others.length / 2, `clip ${n}: ${r}`); }
  // rooms off: sky only, the same rule
  const skyOnly = surpriseFor(id(1), ["sky"]); assert.ok(skyOnly.every((k) => sceneOf(k) === "sky")); assert.equal(skyOnly.length, 4 + SKY_ROTATE);
});
test("the look's brief for a clip: one of his four leads, the other two come from the rest by what the picture holds", () => {
  const kinds = surpriseFor("00000001-bbbb-4bbb-8bbb-bbbbbbbbbbbb"), b = ideasBrief(kinds, HOOK_SCENES, { lead: true });
  assert.deepEqual(b.kinds, kinds); assert.deepEqual(b.schema.properties.ideas.items.properties.kind.enum, kinds);
  assert.match(b.system, /FIRST GROUP\. Your first hook is the one of these that fits this picture best:\n- kind "explosion"/);
  assert.match(b.system, /SECOND GROUP\. Your second and third hooks are the two of these that fit this exact picture best/); assert.match(b.system, /in this group the order means nothing/);
  assert.match(b.system, /if none fits, take your second and third hooks from the first group/);
  assert.ok(b.system.indexOf('kind "jetpack"') < b.system.indexOf("SECOND GROUP") && b.system.indexOf("SECOND GROUP") < b.system.indexOf('Kinds for scene "room"'));
  // a person's picks are asked about plainly, and so is a list without both groups
  assert.doesNotMatch(ideasBrief(["duck", "ring"]).system, /FIRST GROUP/); assert.doesNotMatch(ideasBrief(["explosion", "duck"]).system, /FIRST GROUP/);
  assert.doesNotMatch(ideasBrief(["explosion", "meteor"], HOOK_SCENES, { lead: true }).system, /FIRST GROUP/);
});
test("the writer's answer: an idea is kept only if its hook belongs to the scene found, so a surprise can never be of the wrong scene", () => {
  const zone = { x0: 0, y0: 0, x1: 1, y1: 0.6 }, idea = (kind: string) => ({ kind, title: "A hook", event: "It comes in from the edge of the picture, holds, and goes out again.", sound: "a soft shuffle" });
  const room = cleanIdeas({ scene: "room", why: "a living room", zone, ideas: [idea("purple"), idea("explosion"), idea("face")] });
  assert.equal(room.scene, "room"); assert.deepEqual(room.ideas.map((i) => i.kind), ["purple", "face"], "the sky hook the model slipped in is dropped");
  const sky = cleanIdeas({ scene: "sky", why: "a rooftop", zone, ideas: [idea("hands"), idea("jetpack")] });
  assert.equal(sky.scene, "sky"); assert.deepEqual(sky.ideas.map((i) => i.kind), ["jetpack"]);
  const none = cleanIdeas({ scene: "none", why: "gameplay", zone, ideas: [idea("purple")] });
  assert.equal(none.candidate, false); assert.equal(none.scene, null); assert.equal(none.ideas.length, 0);
  // a room where rooms cannot be made is not a candidate
  assert.equal(cleanIdeas({ scene: "room", why: "a room", zone, ideas: [idea("purple")] }, ["sky"]).candidate, false);
  // an answer kept before the scene existed was an open-sky clip
  const old = cleanIdeas({ candidate: true, why: "open sky", zone, ideas: [idea("meteor")] });
  assert.equal(old.scene, "sky"); assert.equal(old.candidate, true);
  // only wrong-scene ideas: nothing is left, so the clip is not a candidate
  assert.equal(cleanIdeas({ scene: "room", why: "a room", zone, ideas: [idea("meteor")] }).candidate, false);
});
test("rooms are offered only when the server can finish them AND the switch is on", () => {
  // "person" needs neither the switch nor the people's outline: it is finished the outdoor way
  assert.deepEqual(clipHookScenes({}), ["sky", "person"]);
  assert.deepEqual(clipHookScenes({ STUDIO_CLIP_HOOK_ROOMS: "true" }), ["sky", "person"], "the switch alone is not enough: the server must have proven it can finish a room hook");
  assert.deepEqual(clipHookScenes({ STUDIO_CLIP_HOOK_ROOMS: "true" }, true), ["sky", "room", "person"]);
  assert.deepEqual(clipHookScenes({}, true), ["sky", "person"]);
  assert.deepEqual(clipHookKinds({}).filter((k) => sceneOf(k) !== "person"), ["explosion", "meteor", "rocket", "jetpack", "duck", "booster", "ring", "geyser", "giant", "chain", "fireworks", "bats", "dragon", "shower", "whale", "robot", "flyer", "ufo", "beam", "balloons"]);
  assert.equal(clipHookKinds({ STUDIO_CLIP_HOOK_ROOMS: "true" }, true).length, 36);
});

// ---- rooms: the server proves it can finish one before it offers one (Dec 7 2026) ----------------------------
test("the ffmpeg graph: the sky way is word for word what the live code sent; the room way sizes and places the take frame by frame", () => {
  const sky = finishGraph({ w: 720, h: 1280, n: 90, off: 0.0417, gains: [[1.0123, -0.5], [0.99, 1.25], [1, 0]], S: 4, ix: 3, iy: -2, line: null });
  assert.equal(sky, [
    "[0:v]fps=30,trim=end_frame=90,setpts=PTS-STARTPTS,format=gbrp[b]",
    "[1:v]setpts=PTS-STARTPTS-0.0417/TB,fps=30:round=near:start_time=0,tpad=stop_mode=clone:stop_duration=2,trim=end_frame=90,setpts=PTS-STARTPTS,scale=720:1280:flags=lanczos,pad=752:1312:16:16,fillborders=16:16:16:16:mode=smear,crop=720:1280:19:14,format=gbrp,lutrgb=r='clip(val*1.0123+-0.50\\,0\\,255)':g='clip(val*0.9900+1.25\\,0\\,255)':b='clip(val*1.0000+0.00\\,0\\,255)'[t]",
    "[2:v]scale=720:1280:flags=bilinear,format=gbrp[m]",
    "[b][t][m]maskedmerge,format=yuv420p[v]"].join(";"));
  const roomG = finishGraph({ w: 720, h: 1280, n: 90, off: 0, gains: [[1, 0], [1, 0], [1, 0]], S: 4, ix: 0, iy: 0, line: { k: [0.0001, 0.99], u: [0.01, 0.5], v: [0, 0.25] } });
  const P = FINISH.margin_px;
  assert.ok(roomG.includes(`pad=${720 + 2 * P}:${1280 + 2 * P}:${P}:${P},fillborders=${P}:${P}:${P}:${P}:mode=smear`));
  assert.ok(roomG.includes(`scale=w='${720 + 2 * P}/(0.990000+0.00010000*n)':h='${1280 + 2 * P}/(0.990000+0.00010000*n)':eval=frame:flags=bicubic[ts]`));
  assert.ok(roomG.includes(`[c][ts]overlay=x='-((2.000000+0.04000000*n)+${P})/(0.990000+0.00010000*n)':y='-((1.000000+0.00000000*n)+${P})/(0.990000+0.00010000*n)':eval=frame:format=gbrp[t]`), "the place is in real pixels: small ones times S");
  assert.ok(!roomG.includes("crop="));
});
test("the server's proof: the outline must answer and ffmpeg must run the room graph; either failing says why", async () => {
  const good = async (f: Uint8Array[], w: number, h: number) => f.map(() => new Float32Array(w * h).fill(0.5));
  const ran: string[][] = [], run = async (_bin: string, args: string[]) => { ran.push(args); return Buffer.alloc(0); };
  assert.deepEqual(await roomProbe({ people: good, run }), { ok: true, why: null });
  assert.equal(ran.length, 1); const g = ran[0][ran[0].indexOf("-filter_complex") + 1];
  assert.ok(g.includes("eval=frame") && g.includes("maskedmerge") && g.includes("mode=smear"), "the graph tried is the room graph a hook uses");
  assert.ok(ran[0].includes("libx264") && ran[0].includes("-fps_mode"));
  assert.deepEqual(await roomProbe({ run }), { ok: false, why: "no people's outline" });
  const noModel = await roomProbe({ people: async () => { throw new Error("the model file is missing"); }, run });
  assert.equal(noModel.ok, false); assert.match(noModel.why!, /^outline: .*model file is missing/);
  assert.equal((await roomProbe({ people: async (f, w, h) => f.map(() => new Float32Array(w * h).fill(NaN)), run })).ok, false);
  assert.equal((await roomProbe({ people: async (f, w, h) => [new Float32Array(w * h)], run })).ok, false, "a plane for every frame");
  const old = await roomProbe({ people: good, run: async () => { throw new Error("ffmpeg 1: Option 'eval' not found"); } });
  assert.equal(old.ok, false); assert.match(old.why!, /^ffmpeg: .*eval/);
  assert.equal(ran.length, 1, "ffmpeg is not tried when the outline has already failed");
});
test("rooms are ready only with the switch on; without it the server is not even asked", async () => {
  const never = { people: async () => { throw new Error("the outline must not be asked"); } } as any;
  assert.equal(await roomsReady(never, {}), false);
  assert.equal(await roomsReady(never, { STUDIO_CLIP_HOOK_ROOMS: "false" }), false);
  assert.equal(await roomsReady({ roomsReady: true }, {}), true, "tests say so themselves");
  assert.equal(await roomsReady({ roomsReady: false }, { STUDIO_CLIP_HOOK_ROOMS: "true" }), false);
});
const ROOM_JOB = () => { const j: any = JOB(); j.options.clip_hook = { ...j.options.clip_hook, scene: "room", kind: "dust", wide: true, event: "A stream of dust and plaster rains down in front of the wall behind them and stops." }; return j; };
test("a room hook on a server that cannot finish one is refused before anything is rendered or paid for", async () => {
  const { sb } = fakeSb(), f = runFakes({ finish: ["ok"] }); f.deps.roomsReady = false;
  assert.equal(await runClipHookJob(sb, f.deps, ROOM_JOB(), f.hooks), "failed");
  assert.deepEqual(f.calls.fail, [{ code: "hook_take_rejected", retry: false }]);
  assert.equal(f.calls.hf.length, 0, "the engine is never called"); assert.equal(f.calls.ran, 0); assert.equal(f.calls.finish, 0);
});
test("a room hook on a ready server: finished the room way, with the people's outline and the wider limit of a big hook", async () => {
  const { sb } = fakeSb(), f = runFakes({ finish: ["ok"] }); f.deps.roomsReady = true;
  const seen: any[] = [], fin = f.deps.finish; f.deps.finish = async (b: string, t: string, out: string, o: any, d: any) => { seen.push({ o, d }); return fin(b, t, out); };
  const mine = async (fr: Uint8Array[], w: number, h: number) => fr.map(() => new Float32Array(w * h)); f.deps.people = mine;
  assert.equal(await runClipHookJob(sb, f.deps, ROOM_JOB(), f.hooks), "done");
  assert.equal(seen.length, 1); assert.equal(seen[0].o.scene, "room"); assert.equal(seen[0].o.zone, undefined, "a room event has no zone");
  assert.equal(seen[0].o.max_share_pct, HOOK_WIDE.max_share_pct); assert.equal(seen[0].d.people, mine);
  // with no outline handed in, the job brings the server's own (clip-hook-people.ts)
  const g = runFakes({ finish: ["ok"] }); g.deps.roomsReady = true; const seen2: any[] = [], fin2 = g.deps.finish; g.deps.finish = async (b: string, t: string, out: string, o: any, d: any) => { seen2.push(d); return fin2(b, t, out); };
  assert.equal(await runClipHookJob(fakeSb().sb, g.deps, ROOM_JOB(), g.hooks), "done"); assert.equal(typeof seen2[0].people, "function");
});

// ---- the Viral Hook page: hooks on chosen clips, a hook per clip (Dec 7 2026; docs/clipping-studio/HOOKS_AFTER.md) ----
const B = (n: number) => `${String(n).repeat(8)}-bbbb-4bbb-8bbb-bbbbbbbbbbbb`;
/** A database with several clips: each row is what fakeSb makes, changed by `rows[id]` (null = no such clip). */
function manySb(rows: Record<string, { asset?: any; project?: any } | null>) {
  const one = (id: string) => { const r = rows[id]; if (r == null) return { a: null, p: null };
    const base = fakeSb({ asset: { id, ...(r.asset ?? {}) }, project: r.project === null ? null : { asset_id: id, id: `p-${id.slice(0, 8)}`, ...(r.project ?? {}) } }).sb;
    return { a: base.from("studio_assets"), p: base.from("studio_projects") }; };
  const table = (name: string) => { const f: any = {}; const q: any = { select: () => q, eq: (k: string, v: any) => { f[k] = v; return q; }, in: (k: string, v: any[]) => { f[k] = v; return q; }, order: () => q, limit: () => q,
    maybeSingle: async () => { const r = one(String(f.id ?? f.asset_id)); const t = name === "studio_assets" ? r.a : r.p; return t ? t.maybeSingle() : { data: null, error: null }; },
    then: async (done: any) => { const ids: string[] = f.id ?? f.asset_id ?? []; const out: any[] = []; for (const id of ids) { const r = one(id), t = name === "studio_assets" ? r.a : r.p; const d = t ? (await t.maybeSingle()).data : null; if (d) out.push(d); } return done({ data: out, error: null }); } }; return q; };
  return { from: table, storage: fakeSb().sb.storage, rpc: async () => ({ data: true, error: null }) } as any;
}
test("what stops a clip is read from what is stored, in a fixed order, and a clip that can take a hook stops at nothing", () => {
  const a = { status: "ready", kind: "video", object_key: "k", probe: { duration: 30, cuts: [12.5] } }, p = { source_key: "s", source_expires_at: new Date(Date.now() + 864e5).toISOString() };
  assert.equal(clipCant(a, p), null);
  assert.equal(clipCant(null, p)!.code, "hook_clip_not_found"); assert.equal(clipCant({ ...a, kind: "image" }, p)!.status, 404);
  assert.equal(clipCant({ ...a, probe: { ...a.probe, clip_hook: { job_id: "j" } } }, p)!.code, "hook_already");
  assert.equal(clipCant(a, null)!.code, "hook_no_recording"); assert.equal(clipCant(a, { ...p, source_expires_at: new Date(Date.now() - 1000).toISOString() })!.code, "hook_no_recording");
  assert.match(clipCant(a, { source_key: null })!.message, /30 days/);
  assert.equal(clipCant({ ...a, probe: { duration: 4 } }, p)!.code, "hook_too_short");
  assert.match(clipCant({ ...a, probe: { duration: 30, cuts: [1.4] } }, p)!.message, /changes shot at 1\.4 s/);
  assert.equal(clipCant({ ...a, probe: { duration: 30, cuts: [0.1, 3.3] } }, p), null, "a cut after the hook's 3 seconds is fine");
});
test("the page's list: for a run's clips, which can take a hook and why the others cannot, without looking at any", async () => {
  const sb = manySb({ [B(1)]: {}, [B(2)]: { asset: { probe: { duration: 30, clip_hook: { job_id: "j" } } } }, [B(3)]: { project: null }, [B(4)]: { asset: { probe: { duration: 3 } } }, [B(5)]: null });
  const r = await clipsCan(sb, UID, [B(1), B(2), B(3), B(4), B(5), B(1), "not-an-id"]);
  assert.deepEqual(Object.keys(r), [B(1), B(2), B(3), B(4), B(5)], "each clip once, only real ids");
  assert.deepEqual(r[B(1)], { ok: true });
  assert.deepEqual([B(2), B(3), B(4), B(5)].map((id) => (r[id] as any).code), ["hook_already", "hook_no_recording", "hook_too_short", "hook_clip_not_found"]);
  assert.match((r[B(3)] as any).why, /30 days/);
  assert.deepEqual(await clipsCan(sb, UID, null), {});
});
// ---- the retry limit per clip (owner, Dec 9 2026: "add the retry limit per clip") ---------------------------------
const TAKE_NO = "The hook did not come out right twice (the scene changed, or nothing appeared), so it was not used. Nothing was charged.";
const packJob = (items: any[], ago = 600_000) => ({ id: `j${Math.random()}`, status: items.some((i) => i.state === "made") ? "done" : "failed", error_code: null, created_at: new Date(Date.now() - ago).toISOString(), options: { endpoint: "clone8/clip-hook-pack", clip_hook_pack: { clips: items.map((i) => i.asset_id) } }, progress: { items } });
function withJobs(sb: any, jobs: any[] | Error) { const from = sb.from; let since = "";
  sb.from = (name: string) => { if (name !== "studio_jobs") return from(name); const q: any = { select: () => q, eq: () => q, gte: (_k: string, v: string) => { since = v; return q; }, order: () => q, limit: () => q, then: (f: any) => { if (jobs instanceof Error) throw jobs; return f({ data: jobs.filter((j) => j.created_at >= since), error: null }); } }; return q; };
  return sb; }
test("a clip's tries today: one for each job it came out of with no hook after takes were made; our own failures, other tools and older jobs are not counted", async () => {
  const jobs = [
    packJob([{ asset_id: B(1), state: "failed", tried: true, why: TAKE_NO }, { asset_id: B(2), state: "made" }, { asset_id: B(3), state: "skipped", why: "This clip changes shot at 1.4 s." }]),
    packJob([{ asset_id: B(1), state: "failed", why: TAKE_NO }]),                                        // written before the flag: counted by its words
    packJob([{ asset_id: B(2), state: "failed", why: "something went wrong on our side" }]),            // ours, not the clip's
    packJob([{ asset_id: B(4), state: "failed", tried: true, why: TAKE_NO }], 25 * 3600_000),            // yesterday
    { id: "s1", status: "failed", error_code: "hook_take_rejected", created_at: new Date().toISOString(), options: { endpoint: "clone8/clip-hook", clip_hook: { asset_id: B(5) } }, progress: {} },
    { id: "s2", status: "failed", error_code: "hook_cut", created_at: new Date().toISOString(), options: { endpoint: "clone8/clip-hook", clip_hook: { asset_id: B(5) } }, progress: {} },
    { id: "x", status: "failed", error_code: "x", created_at: new Date().toISOString(), options: { endpoint: "clone8/kling" }, progress: { items: [{ asset_id: B(1), state: "failed", tried: true }] } }];
  const n = await clipFails(withJobs(fakeSb().sb, jobs), UID);
  assert.deepEqual([...n.entries()].sort(), [[B(1), 2], [B(5), 1]]);
  // tries from before the finishing could follow a moving camera were our failures: never counted, however recent "now" is
  const early = { ...packJob([{ asset_id: B(6), state: "failed", tried: true, why: TAKE_NO }]), created_at: "2026-12-10T02:15:47.000Z" };
  assert.equal((await clipFails(withJobs(fakeSb().sb, [early]), UID, Date.parse("2026-12-10T05:00:00Z"))).size, 0);
  assert.equal((await clipFails(withJobs(fakeSb().sb, new Error("database down")), UID)).size, 0, "if the jobs cannot be read nothing is counted: the limit never blocks by mistake");
});
test("a clip tried twice today with no hook is set aside until tomorrow: on its tile and at the price, before anything is asked or spent; admins are not held to it", async () => {
  assert.equal(HOOK_LIMITS.clip_fails_per_day, 2);
  const twice = [packJob([{ asset_id: B(1), state: "failed", tried: true, why: TAKE_NO }]), packJob([{ asset_id: B(1), state: "failed", tried: true, why: TAKE_NO }, { asset_id: B(2), state: "failed", tried: true, why: TAKE_NO }])];
  const sb = () => withJobs(manySb({ [B(1)]: {}, [B(2)]: {} }), twice);
  const r = await clipsCan(sb(), UID, [B(1), B(2)]);
  assert.deepEqual(r[B(1)], { ok: false, code: "hook_clip_tried", why: clipTriedWhy(2) }); assert.match((r[B(1)] as any).why, /did not take a hook in 2 tries today.*tomorrow/);
  assert.deepEqual(r[B(2)], { ok: true }, "once is not twice");
  assert.deepEqual((await clipsCan(sb(), UID, [B(1)], { admin: true }))[B(1)], { ok: true });
  // the price: refused with the same words, and nothing is looked at or screened for it
  const OPEN = { ...ENV, STUDIO_CLIP_HOOKS_OPEN: "true" }; // a customer: hooks are open to everyone
  const deps = { env: OPEN, roomsReady: false, ask: async () => { throw new Error("nothing may be asked for a clip that is set aside"); } } as any;
  await assert.rejects(quoteClipHookPack(sb(), UID, { items: [{ asset_id: B(2) }, { asset_id: B(1) }] }, PLANS, { admin: false, env: OPEN, deps }), (e: any) => e.code === "hook_clip_tried" && e.status === 429 && e.message === clipTriedWhy(2));
  const ok = await quoteClipHookPack(sb(), UID, { items: [{ asset_id: B(2) }] }, PLANS, { admin: false, env: OPEN, deps }); assert.equal(ok.options.clip_hook_pack.count, 1);
  const own = await quoteClipHookPack(sb(), UID, { items: [{ asset_id: B(1) }] }, PLANS, { admin: true, env: OPEN, deps }); assert.equal(own.options.clip_hook_pack.count, 1);
});
test("hooks on chosen clips: one price for all of them, the hook chosen for each kept with its clip, the others left to us", async () => {
  const sb = manySb({ [B(1)]: {}, [B(2)]: {}, [B(3)]: {} });
  const q: any = await quoteClipHookPack(sb, UID, { items: [{ asset_id: B(1), kind: "meteor" }, { asset_id: B(2) }, { asset_id: B(3), kind: "surprise" }, { asset_id: B(1), kind: "rocket" }] }, PLANS, { admin: true, env: ENV });
  assert.equal(q.tool, "instrument"); assert.equal(q.credits, 3 * 100, "three clips, the same clip named twice is one hook");
  assert.equal(q.options.endpoint, PACK_ENDPOINT);
  assert.deepEqual(q.options.clip_hook_pack, { run: "", from: "page", collection_id: null, clips: [B(1), B(2), B(3)], count: 3, mode: "surprise", picks: { [B(1)]: "meteor" }, per_hook: 100 });
  assert.equal(q.options.usd, Math.round(costUsd("hook") * 3 * 10000) / 10000); assert.match(q.summary, /3 hooks · 100 credits each · only hooks that are made are charged/);
  assert.equal(q.options.look_title, "Viral hooks · 3 clips");
  const none: any = await quoteClipHookPack(sb, UID, { items: [{ asset_id: B(2) }] }, PLANS, { admin: true, env: ENV });
  assert.equal(none.options.clip_hook_pack.picks, undefined); assert.equal(none.credits, 100); assert.match(none.summary, /^1 hook /);
});
test("hooks on chosen clips, one in the person's own words: screened before the price, kept with its clip, refused on a clip seen to be indoors", async () => {
  const sb = manySb({ [B(1)]: {}, [B(2)]: {}, [B(3)]: {} });
  const screenedWith: string[] = [];
  const ask = async (body: any) => { screenedWith.push(body.messages[0].content[0].text); return { allowed: true, class: "ok", event: "Far beyond the last buildings a duck-shaped balloon rises and drifts off.", sound: "a faint whoosh" }; };
  const kept = async (_sb: any, _d: any, _u: string, id: string) => (id === B(3) ? { candidate: true, why: "", scene: "room", zone: null, ideas: [] } : null);
  const o = { admin: true, env: ENV, deps: { ask, kept } as any };
  const typed = "a duck shaped balloon rises far away behind the buildings";
  const q: any = await quoteClipHookPack(sb, UID, { items: [{ asset_id: B(1), event: typed, kind: "meteor" }, { asset_id: B(2), kind: "meteor" }] }, PLANS, o);
  assert.equal(q.credits, 2 * 100, "their own hook costs what any hook costs");
  assert.deepEqual(q.options.clip_hook_pack.events, { [B(1)]: { event: "Far beyond the last buildings a duck-shaped balloon rises and drifts off.", sound: "a faint whoosh" } }, "the words as they came out of the screen");
  assert.deepEqual(q.options.clip_hook_pack.picks, { [B(2)]: "meteor" }, "their words win over a pick for the same clip");
  assert.equal(screenedWith.length, 1); assert.match(screenedWith[0], /duck shaped balloon/);
  const bad = async (raw: any, code: string, oo: any = o) => assert.rejects(quoteClipHookPack(sb, UID, raw, PLANS, oo), (e: any) => e instanceof ClipHookError && e.code === code);
  await bad({ items: [{ asset_id: B(3), event: typed }] }, "hook_no_sky");                      // the page's look said indoors
  await bad({ items: [{ asset_id: B(1), event: "too short" }] }, "hook_event_required");
  await bad({ items: [{ asset_id: B(1), event: "a pigeon lands on his shoulder and pecks at his ear twice" }] }, "hook_refused", { admin: true, env: ENV, deps: { ask: async () => ({ allowed: false, class: "near_person", event: "", sound: "" }), kept } as any });
  // no words is no words: the kind is used as before
  const plain: any = await quoteClipHookPack(sb, UID, { items: [{ asset_id: B(1), event: "   ", kind: "meteor" }] }, PLANS, o);
  assert.equal(plain.options.clip_hook_pack.events, undefined); assert.deepEqual(plain.options.clip_hook_pack.picks, { [B(1)]: "meteor" });
});
test("hooks on chosen clips are refused with the reason, before any price: nothing chosen, too many, a clip that cannot, a hook that cannot be made here, closed", async () => {
  const sb = manySb({ ...Object.fromEntries(Array.from({ length: 9 }, (_, k) => [B(k + 1), {}])), [`${"a".repeat(8)}-bbbb-4bbb-8bbb-bbbbbbbbbbbb`]: {}, [`${"c".repeat(8)}-bbbb-4bbb-8bbb-bbbbbbbbbbbb`]: {}, [`${"d".repeat(8)}-bbbb-4bbb-8bbb-bbbbbbbbbbbb`]: { asset: { probe: { duration: 30, cuts: [1.2] } } } });
  const ids = [...Array.from({ length: 9 }, (_, k) => B(k + 1)), `${"a".repeat(8)}-bbbb-4bbb-8bbb-bbbbbbbbbbbb`, `${"c".repeat(8)}-bbbb-4bbb-8bbb-bbbbbbbbbbbb`];
  const bad = async (raw: any, code: string, o: any = { admin: true, env: ENV }) => assert.rejects(quoteClipHookPack(sb, UID, raw, PLANS, o), (e: any) => e instanceof ClipHookError && e.code === code);
  await bad({}, "hook_bad_request"); await bad({ items: [] }, "hook_bad_request");
  assert.equal(PACK_MAX, 10); await bad({ items: ids.map((asset_id) => ({ asset_id })) }, "hook_bad_request");
  assert.equal(((await quoteClipHookPack(sb, UID, { items: ids.slice(0, 10).map((asset_id) => ({ asset_id })) }, PLANS, { admin: true, env: ENV })) as any).credits, 1000);
  await bad({ items: [{ asset_id: B(1) }, { asset_id: `${"d".repeat(8)}-bbbb-4bbb-8bbb-bbbbbbbbbbbb` }] }, "hook_cut");
  await bad({ items: [{ asset_id: `${"e".repeat(8)}-bbbb-4bbb-8bbb-bbbbbbbbbbbb` }] }, "hook_clip_not_found");
  await bad({ items: [{ asset_id: B(1), kind: "nope" }] }, "hook_bad_request");
  await bad({ items: [{ asset_id: B(1), kind: "purple" }] }, "hook_bad_request");   // a room hook where rooms are not switched on
  const rooms: any = await quoteClipHookPack(sb, UID, { items: [{ asset_id: B(1), kind: "purple" }] }, PLANS, { admin: true, env: { ...ENV, STUDIO_CLIP_HOOK_ROOMS: "true" }, deps: { roomsReady: true } });
  assert.deepEqual(rooms.options.clip_hook_pack.picks, { [B(1)]: "purple" });
  await bad({ items: [{ asset_id: B(1) }] }, "hook_unknown", { admin: false, env: ENV });
  await bad({ items: [{ asset_id: B(1) }] }, "hook_unknown", { admin: true, env: {} });
});

// ---- a camera that pans, and what sits on the screen (Dec 10 2026: HOOKS_AFTER.md "Panning clips tested") ----
test("the camera's way: the steps added up, and the box that holds the whole way", () => {
  const way = cameraWay([[0, 0], [2, 0], [2, 1], [-1, 0], [-5, -3]]);
  assert.deepEqual(way.at, [[0, 0], [2, 0], [4, 1], [3, 1], [-2, -2]]); assert.deepEqual(way.travel, [6, 3]);
  assert.deepEqual(cameraWay([]).travel, [0, 0]);
  // the steps are the speeds' own measure: the same shifts, kept as they are
  const w = 48, h = 32, tex = (ox: number) => { const f = new Float32Array(w * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) f[y * w + x] = 128 + 60 * Math.sin((x + ox) * 0.45) * Math.cos(y * 0.5) + 40 * Math.sin((x + ox) * 0.17 + y * 0.31); return f; };
  const clip = [0, 2, 4, 6].map((o) => tex(o)), steps = cameraSteps(clip, w, h), speeds = cameraSpeeds(clip, w, h);
  assert.deepEqual(steps[0], [0, 0]); for (let i = 1; i < 4; i++) { assert.ok(Math.abs(steps[i][0] + 2) < 0.3 && Math.abs(steps[i][1]) < 0.3, `step ${i}: ${steps[i]}`); assert.ok(Math.abs(speeds[i] - Math.hypot(...steps[i])) < 1e-9); }
});
test("what sits on the screen while the camera pans is found and squared off; the far background is not; a camera that does not really pan finds nothing", () => {
  const w = 120, h = 80, px = w * h, n = 60;
  // a background with detail everywhere, panning one pixel a frame; a box of "chat" that stays put on the screen
  const bg = (x: number, y: number) => 128 + 50 * Math.sin(x * 0.61 + y * 0.23) + 45 * Math.cos(x * 0.29 - y * 0.47) + 25 * Math.sin(x * 1.3) * Math.cos(y * 1.1);
  const box = { x0: 84, x1: 112, y0: 6, y1: 26 }, inBox = (x: number, y: number) => x >= box.x0 && x < box.x1 && y >= box.y0 && y < box.y1;
  const frame = (i: number, withBox = true, pan = 1) => { const f = new Uint8Array(px * 3); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let v = Math.max(0, Math.min(255, Math.round(bg(x + i * pan, y)))); let r = v, g = v, b = v;
    if (withBox && inBox(x, y)) { const k = (Math.imul((x >> 1) + 1, 73856093) ^ Math.imul((y >> 1) + 1, 19349663) ^ Math.imul((i >> 3) + 1, 83492791)) >>> 0; r = k & 255; g = (k >> 8) & 255; b = (k >> 16) & 255; }   // words and badges of many colours, changing every few frames, as a chat's do
    f[3 * (y * w + x)] = r; f[3 * (y * w + x) + 1] = g; f[3 * (y * w + x) + 2] = b; } return f; };
  const frames = Array.from({ length: n }, (_, i) => frame(i)), at = Array.from({ length: n }, (_, i) => [-i, 0] as [number, number]);   // frame i-1 at x is frame i at x - 1
  const m = screenApart(frames, at, w, h); assert.ok(m, "a pan of half the width: looked at"); assert.equal(m!.length, n);
  for (const i of [0, 20, 40, 59]) {
    const k = m![i]; let inside = 0, outside = 0; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { if (!k[y * w + x]) continue; if (x >= box.x0 - 12 && x < box.x1 + 12 && y >= box.y0 - 12 && y < box.y1 + 12) inside++; else outside++; }
    for (const [x, y] of [[90, 10], [98, 16], [108, 22]]) assert.equal(k[y * w + x], 1, `frame ${i}: the box at ${x},${y}`);
    assert.equal(outside, 0, `frame ${i}: nothing of the far background`); assert.ok(inside >= (box.x1 - box.x0) * (box.y1 - box.y0), `frame ${i}: the whole box (${inside})`);
  }
  // nothing on the screen: nothing found
  assert.equal(screenApart(Array.from({ length: n }, (_, i) => frame(i, false)), at, w, h), null);
  // the camera travels less than four tenths of the width: not looked at, the finishing stays as it was
  assert.ok(FINISH.screen_min_travel * w > 20); assert.equal(screenApart(frames.slice(0, 20), at.slice(0, 20), w, h), null);
  // the way says "panning" but the picture stands still (the measure was fooled): no pair is trusted, nothing found
  assert.equal(screenApart(Array.from({ length: n }, () => frame(0)), at, w, h), null);
});
test("the measured camera for the look: a pan between an eighth and four fifths of the picture, a fast swing, or nothing to say", () => {
  assert.equal(cameraKind(null), null); assert.equal(cameraKind({ too_fast: false }), null);
  assert.equal(cameraKind({ too_fast: false, travel: [0.08, 0.05] }), null, "a drifting camera: judged by eye, as before");
  assert.deepEqual(cameraKind({ too_fast: false, travel: [0.574, 0.049] }), { kind: "pans", share: 0.574, axis: "width" });   // the first customer's clip that took four hooks
  assert.deepEqual(cameraKind({ too_fast: false, travel: [0.05, 0.3] }), { kind: "pans", share: 0.3, axis: "height" });
  assert.equal(cameraKind({ too_fast: false, travel: [0.982, 0.043] }), null, "nothing of the first view is left: the writer's own rule turns it down");
  assert.equal(cameraKind({ too_fast: true, travel: [1.634, 0.315] })?.kind, "fast");
  assert.ok(HOOK_PAN.min < 0.2 && HOOK_PAN.max > 0.6 && HOOK_PAN.max < 0.98);
});
test("the writer's brief with a measured camera: an outdoor pan is no reason to refuse, indoors stays judged by eye, a fast swing is none outdoors", () => {
  const plain = ideasBrief(SURPRISE_KINDS, HOOK_SCENES, { lead: true }).system, pans = ideasBrief(SURPRISE_KINDS, HOOK_SCENES, { lead: true, camera: { kind: "pans", share: 0.574, axis: "width" } }).system, fast = ideasBrief(SURPRISE_KINDS, HOOK_SCENES, { lead: true, camera: { kind: "fast", share: 1.6, axis: "width" } }).system;
  // not measured, or steady: the rule of Dec 7 word for word
  assert.match(plain, /Before anything else, check the camera\. A hand-held camera that drifts a little is fine/); assert.doesNotMatch(plain, /has been measured/); assert.doesNotMatch(plain, /The camera pans: place every hook/);
  assert.equal(ideasBrief(SURPRISE_KINDS, HOOK_SCENES, { lead: true, camera: null }).system, plain);
  // a pan
  assert.match(pans, /It has been measured over these three seconds: it pans or turns steadily, by about 57 % of the picture's width/);
  assert.match(pans, /Outdoors that is fine: an outdoor effect follows a pan\. Do not turn an outdoor clip down for the camera/); assert.match(pans, /one far thing \(a light pole, a tall tree, a tower, a far roofline\) that you can see in EVERY still/);
  assert.match(pans, /If no far thing stays in view from the first still to the last, the scene is "none"/); assert.match(pans, /Indoors, check the camera yourself\. A hand-held camera that drifts a little is fine/);
  assert.match(pans, /The camera pans: place every hook beside the far thing that stays in view in every still, and name that thing\. Keep it clear of where any person is in ANY of the stills/);
  assert.match(pans, /where that sky or distance is in every still/);
  assert.ok(pans.indexOf("the camera. It has been measured") < pans.indexOf('- scene "sky"'), "the camera comes before the scene");
  // a fast swing
  assert.match(fast, /it swings fast through most of them/); assert.match(fast, /Outdoors the scene is "none": say that the camera moves too fast/); assert.match(fast, /Indoors, check the camera yourself/); assert.doesNotMatch(fast, /The camera pans: place every hook/);
  // every brief: nothing beside what sits on the screen
  for (const b of [plain, pans, fast]) assert.match(b, /Keep it clear of anything that sits on the screen and not in the scene: a chat column, words, a counter, a logo, a small inset picture/);
  // the same kinds whatever the camera, so a clip's look is kept under one name
  assert.deepEqual(ideasBrief(SURPRISE_KINDS, HOOK_SCENES, { lead: true, camera: { kind: "pans", share: 0.3, axis: "width" } }).kinds, ideasBrief(SURPRISE_KINDS, HOOK_SCENES, { lead: true }).kinds);
});
test("the free look measures the camera: a pan is told to the writer as a fact, a fast swing is turned down outdoors, and a \"no\" kept from before is asked again once", async () => {
  const run = async (args: string[]) => { await writeFile(args[args.length - 1], "jpg"); return { stdout: "", stderr: "" } as any; };
  const good = { kind: "explosion", title: "Treeline blast", event: "Far away behind the tree line next to the tall light pole an orange fireball rises and turns into black smoke.", sound: "a far boom" };
  const sky = { scene: "sky", why: "Open sky above a tree line; the light pole stays in view.", zone: { x0: 0, y0: 0, x1: 1, y1: 0.46 }, ideas: [good] };
  const store = (kept: any = null) => { const f = fakeSb(), saved: string[] = [], from = f.sb.storage.from; f.sb.storage.from = (b: string) => { const x = from(b); return { ...x,
    download: async (key: string) => (/ideas-v4-/.test(key) ? (kept ? { data: { text: async () => JSON.stringify(kept) }, error: null } : { data: null, error: { message: "not found" } }) : x.download(key)),
    upload: async (key: string, body: any) => { saved.push(Buffer.from(body).toString()); return x.upload(key); } }; }; return { ...f, saved }; };
  const cam = (o: any) => async () => ({ speeds: Array(90).fill(1.9), frames: 90, fast_frames: 0, fastest: 6.2, too_fast: false, ...o });
  // a pan of 57 %: the writer is told so before the stills, with the pan's own rules; the answer is kept with what was measured
  const a = store(), asks: any[] = [], lines: string[] = [];
  const one = await clipIdeas(a.sb, { env: ENV, run, camera: cam({ travel: [0.574, 0.049] }), ask: async (body: any) => { asks.push(body); return sky; }, log: (l: string) => lines.push(l) } as any, UID, AID, { run: true });
  assert.equal(one.candidate, true); assert.equal(asks.length, 1); assert.match(asks[0].system, /it pans or turns steadily, by about 57 % of the picture's width/);
  assert.equal(asks[0].messages[0].content[0].text, "Measured: the camera pans by about 57 % of the picture's width over these three seconds."); assert.equal(asks[0].messages[0].content.filter((c: any) => c.type === "image").length, 3);
  assert.match(lines[0], /\[clip-hook\] look camera/); assert.match(lines[0], /"said":"pans"/); assert.match(lines[0], /"travel":\[0\.574,0\.049\]/);
  assert.equal(a.saved.length, 1); const kept1 = JSON.parse(a.saved[0]); assert.equal(kept1.candidate, true); assert.deepEqual(kept1.cam, { said: "pans", travel: [0.574, 0.049], fast_frames: 0 });
  // a steady camera: the brief as it was, nothing said before the stills
  const b = store(), asks2: any[] = [];
  await clipIdeas(b.sb, { env: ENV, run, camera: cam({ travel: [0.03, 0.01] }), ask: async (body: any) => { asks2.push(body); return sky; }, log: () => undefined } as any, UID, AID, { run: true });
  assert.match(asks2[0].system, /Before anything else, check the camera\. A hand-held camera/); assert.equal(asks2[0].messages[0].content[0].text, "Still at 0.2 s"); assert.equal(JSON.parse(b.saved[0]).cam.said, "steady");
  // a camera that swings through the whole opening: outdoors it is a "no" with the camera's own reason, whatever the writer said
  const c = store(), fast = await clipIdeas(c.sb, { env: ENV, run, camera: cam({ travel: [1.6, 0.3], fast_frames: 74, too_fast: true }), ask: async () => sky, log: () => undefined } as any, UID, AID, { run: true });
  assert.deepEqual(fast, { candidate: false, why: HOOK_MOVING_LOOK, zone: null, ideas: [], scene: null }); assert.equal(JSON.parse(c.saved[0]).cam.said, "fast");
  // the camera could not be measured: the look goes on as before
  const d = store(), asks4: any[] = [], unm = await clipIdeas(d.sb, { env: ENV, run, camera: async () => { throw new Error("no ffmpeg"); }, ask: async (body: any) => { asks4.push(body); return sky; }, log: () => undefined } as any, UID, AID, { run: true });
  assert.equal(unm.candidate, true); assert.match(asks4[0].system, /check the camera\. A hand-held camera/); assert.equal(JSON.parse(d.saved[0]).cam.said, "not measured");
  // kept answers: a "no" from before the camera was measured is asked again; a "no" since is kept; a "yes" is kept either way
  const none = { candidate: false, why: "The camera pans a long way to the right.", zone: null, ideas: [], scene: null };
  let n = 0; const deps = { env: ENV, run, camera: cam({ travel: [0.574, 0.049] }), ask: async () => { n++; return sky; }, log: () => undefined } as any;
  const again = await clipIdeas(store(none).sb, deps, UID, AID, { run: true }); assert.equal(n, 1); assert.equal(again.candidate, true);
  const since = await clipIdeas(store({ ...none, cam: { said: "pans", travel: [0.9, 0], fast_frames: 0 }, brief: HOOK_BRIEF }).sb, deps, UID, AID, { run: true }); assert.equal(n, 1, "not asked"); assert.equal(since.candidate, false);
  const yes = await clipIdeas(store({ ...sky, candidate: true }).sb, deps, UID, AID, { run: true }); assert.equal(n, 1, "not asked"); assert.equal(yes.candidate, true);
  // a "no" given under the brief that turned every game down (it does not say which brief): asked again, once
  const old = await clipIdeas(store({ ...none, why: "This is gameplay footage.", cam: { said: "steady", travel: [0, 0], fast_frames: 0 } }).sb, deps, UID, AID, { run: true }); assert.equal(n, 2, "asked again"); assert.equal(old.candidate, true);
});

// ---- the face cam part of a split-screen clip (Dec 10 2026; docs/clipping-studio/STATUS.md, "Hooks on gameplay clips") ----
const STACKED = (divider: number | null = 0.333) => ({ type: "stacked", divider, panes: [{ role: "cam", from: { x: 0, y: 0.605, w: 0.293, h: 0.395 } }], path: [] });
const SPLIT = (extra: any = {}) => ({ project: { doc: { source: { bucket: "studio-outputs" }, layout: STACKED() } }, ...extra });
const ROOMS_ENV = { ...ENV, STUDIO_CLIP_HOOK_ROOMS: "true" };
const vfOf = (a: string[]) => a[a.indexOf("-vf") + 1] ?? "", inOf = (a: string[]) => a[a.indexOf("-i") + 1] ?? "", nameOf = (f: string) => f.split("/").pop()!;

test("the face cam part: the largest 16:9 rectangle inside the camera part across the top; none for a clip that is one picture or a camera part too small", () => {
  const of = { w: 1080, h: 1920 };
  // the cutter's camera part is 600 to 640 lines of 1920 (studio-live-clips.ts stackedLayout)
  assert.deepEqual(facePart(STACKED(0.333), of), { x: 0, y: 0, w: 1080, h: 606, of });
  assert.deepEqual(facePart(STACKED(0.316), of), { x: 0, y: 0, w: 1080, h: 606, of });
  assert.deepEqual(facePart(STACKED(0.313), of), { x: 6, y: 0, w: 1066, h: 600, of }, "a camera part flatter than 16:9 gives up a little width, in the middle");
  assert.deepEqual(facePart(STACKED(0.6), of), { x: 0, y: 0, w: 1080, h: 606, of }, "a taller one: its top");
  assert.deepEqual(facePart(STACKED(0.333), { w: 720, h: 1280 }), { x: 0, y: 0, w: 720, h: 404, of: { w: 720, h: 1280 } });
  assert.equal(facePart(STACKED(0.15), of), null, `under ${HOOK_FACE.min_share} of the height there is nothing to put a hook behind`);
  assert.equal(facePart(STACKED(null), of), null); assert.equal(facePart({ type: "follow", divider: null, panes: [], path: [] }, of), null);
  assert.equal(facePart({ type: "stacked", divider: 0.333, panes: [{ role: "content", from: {} }] }, of), null, "stacked without a camera box"); assert.equal(facePart(null, of), null);
  // cut out by shares of the picture, so the same rectangle is taken from a rendering of any size; always 1280x720 for the engine
  assert.equal(faceCrop(facePart(STACKED(0.333), of)!), "crop=trunc(iw*1.000000/2)*2:trunc(ih*0.315625/2)*2:trunc(iw*0.000000/2)*2:trunc(ih*0.000000/2)*2,scale=1280:720:flags=lanczos,setsar=1");
  assert.deepEqual(HOOK_FACE.send, { w: 1280, h: 720 }, "the engine refused 1282x720 and 1218x720 at once (Dec 10 2026)");
});
test("the face cam part goes to the engine as 3 seconds to the frame, and comes back over the whole opening with its last frame held", () => {
  const f = facePart(STACKED(0.333), { w: 1080, h: 1920 })!;
  const cut = faceArgs("/t/whole.mp4", "/t/base.mp4", f, 3);
  assert.equal(inOf(cut), "/t/whole.mp4"); assert.equal(cut[cut.indexOf("-t") + 1], "3"); assert.ok(vfOf(cut).startsWith("crop=") && vfOf(cut).includes("scale=1280:720")); assert.ok(!cut.includes("-filter_complex"), "no picture laid over another: no frame lost");
  const back = layBackArgs("/t/whole.mp4", "/t/opening.mp4", "/t/opening-whole.mp4", f, { w: 1080, h: 1920 }, 3), g = back[back.indexOf("-filter_complex") + 1];
  assert.equal(g, "[1:v]scale=1080:606:flags=lanczos,setsar=1[f];[0:v][f]overlay=0:0:eof_action=repeat,tpad=stop_mode=clone:stop_duration=1,fps=30,format=yuv420p[v]");
  assert.equal(back[back.indexOf("-frames:v") + 1], "90", "the server's ffmpeg drops the last frame of an overlay: the frame is held and the count is set");
  // a camera part that gave up width goes back in the middle
  const n = facePart(STACKED(0.313), { w: 1080, h: 1920 })!, gn = layBackArgs("a", "b", "c", n, { w: 1080, h: 1920 }, 3); assert.match(gn[gn.indexOf("-filter_complex") + 1], /scale=1066:600.*overlay=6:0:/);
});
test("what stops a clip: a split-screen clip is not stopped by the game's cuts; a clip that is one picture still is", () => {
  const a = { id: AID, kind: "video", status: "ready", object_key: "k", probe: { duration: 30, cuts: [1.2], width: 1080, height: 1920 } }, p = { source_key: "s", source_expires_at: null };
  assert.equal(clipCant(a, p)?.code, "hook_cut");
  assert.equal(clipCant(a, { ...p, doc: { layout: STACKED() } }), null); assert.equal(clipCant(a, { ...p, layout: STACKED() }), null, "the page's list reads the layout alone");
  assert.equal(clipCant(a, { ...p, doc: { layout: STACKED(0.15) } })?.code, "hook_cut", "a camera part too small to work in: the clip is one picture again");
});
test("the look on a split-screen clip: its camera part is cut out, and the cuts, the camera and the stills are all taken from that part", async () => {
  const ran: string[][] = [], seen: string[] = [], lines: string[] = [], asked: any[] = [];
  const run = async (args: string[]) => { ran.push(args); await writeFile(args[args.length - 1], "x"); return { stdout: "", stderr: "" } as any; };
  const idea = { kind: "purple", title: "Purple man", event: "A very tall, very thin man with bright purple skin in a neat grey suit strolls across the back of the kitchen behind him and leaves.", sound: "soft steps" };
  const deps = (o: { cuts?: number[]; answer?: any } = {}): any => ({ env: ROOMS_ENV, roomsReady: true, run, log: (l: string) => lines.push(l),
    ask: async (req: any) => { asked.push(req); return o.answer ?? { scene: "room", why: "A dark kitchen behind the man, steady camera.", zone: { x0: 0, y0: 0.05, x1: 1, y1: 0.7 }, ideas: [idea] }; },
    cuts: async (f: string) => { seen.push(`cuts:${nameOf(f)}`); return o.cuts ?? []; }, camera: async (f: string) => { seen.push(`camera:${nameOf(f)}`); return { speeds: [], frames: 90, fast_frames: 0, fastest: 0.3, too_fast: false, travel: [0.01, 0.01] }; } });
  // the game cuts at 1.2 s: stored on the clip, and no reason to stop
  const split = () => fakeSb(SPLIT({ asset: { probe: { duration: 30, title: "GTA", cuts: [1.2], width: 1080, height: 1920 } } }));
  const out = await clipIdeas(split().sb, deps(), UID, AID, { run: true });
  assert.equal(out.candidate, true); assert.equal(out.scene, "room"); assert.equal(out.ideas[0].kind, "purple");
  assert.equal(nameOf(inOf(ran[0])), "clip.mp4"); assert.equal(nameOf(ran[0].at(-1)!), "face.mp4"); assert.ok(vfOf(ran[0]).startsWith("crop=trunc(iw*1.000000/2)*2:trunc(ih*0.315625/2)*2") && vfOf(ran[0]).includes("scale=1280:720"));
  assert.deepEqual(seen, ["cuts:face.mp4", "camera:face.mp4"]);
  assert.equal(ran.length, 4); assert.ok(ran.slice(1).every((a) => nameOf(inOf(a)) === "face.mp4"), "the three stills are of the camera part");
  assert.match(lines.find((l) => /look camera/.test(l))!, /"face":\[0,0,1080,606\]/);
  assert.match(asked[0].system, /Kinds for scene "sky"/, "the writer's brief is the one every clip gets");
  // the camera part itself changes shot: said at the look, in the camera's own words
  await assert.rejects(clipIdeas(split().sb, deps({ cuts: [1.4] }), UID, AID, { run: true }), (e: any) => e instanceof ClipHookError && e.code === "hook_cut" && /camera changes shot at 1\.4 s/.test(e.message));
  // a camera part with open sky in it: only a room hook can be made there, so it is a "no" with the reason
  const sky = await clipIdeas(split().sb, deps({ answer: { scene: "sky", why: "Open sky behind him.", zone: { x0: 0, y0: 0, x1: 1, y1: 0.4 }, ideas: [{ kind: "explosion", title: "Blast", event: "Far away behind the far hills an orange fireball rises and turns to black smoke.", sound: "a far boom" }] } }), UID, AID, { run: true });
  assert.deepEqual([sky.candidate, sky.why], [false, FACE_NO_ROOM]);
  // a clip that is one picture: nothing is cut out, and its stored cut stops it as before
  ran.length = 0; seen.length = 0;
  const whole = await clipIdeas(fakeSb().sb, deps(), UID, AID, { run: true }); assert.equal(whole.candidate, true);
  assert.equal(ran.length, 3); assert.ok(ran.every((a) => nameOf(inOf(a)) === "clip.mp4")); assert.deepEqual(seen, ["camera:clip.mp4"]);
  await assert.rejects(clipIdeas(fakeSb({ asset: { probe: { duration: 30, cuts: [1.2] } } }).sb, deps(), UID, AID, { run: true }), (e: any) => e.code === "hook_cut");
  // a server that cannot finish rooms: a split screen is looked at whole, as before (and its stored cut is not a stop here either)
  ran.length = 0; await clipIdeas(split().sb, { ...deps(), env: ENV, roomsReady: false }, UID, AID, { run: true }); assert.ok(ran.every((a) => nameOf(inOf(a)) === "clip.mp4"));
});
test("a split-screen clip's answer from before its camera part was looked at alone is asked again, once; the new one is kept", async () => {
  let asks = 0; const run = async (args: string[]) => { await writeFile(args[args.length - 1], "x"); return { stdout: "", stderr: "" } as any; };
  const deps: any = { env: ROOMS_ENV, roomsReady: true, run, log: () => undefined, cuts: async () => [], camera: async () => ({ speeds: [], frames: 90, fast_frames: 0, fastest: 0.3, too_fast: false, travel: [0, 0] }),
    ask: async () => { asks++; return { scene: "none", why: "A face fills the camera part.", zone: null, ideas: [] }; } };
  const kept = (body: any) => { const f = fakeSb(SPLIT()); const dl = f.sb.storage.from; f.sb.storage.from = (b: string) => ({ ...dl(b), download: async (key: string) => (/ideas/.test(key) ? { data: { text: async () => JSON.stringify(body) }, error: null } : { data: { arrayBuffer: async () => new ArrayBuffer(8) }, error: null }) }); return f.sb; };
  // "no" for being a split screen, with the camera measured on the whole picture: asked again on the camera part
  await clipIdeas(kept({ candidate: false, why: "This is a split screen: gameplay.", zone: null, ideas: [], scene: null, cam: { said: "turns away" } }), deps, UID, AID, { run: true }); assert.equal(asks, 1);
  // the answer about the camera part (it says so) is kept: nothing is asked
  await clipIdeas(kept({ candidate: false, why: "A face fills the camera part.", zone: null, ideas: [], scene: null, cam: { said: "steady" }, face: [0, 0, 1080, 606] }), deps, UID, AID, { run: true }); assert.equal(asks, 1);
});
test("a room hook on a split-screen clip is made on its camera part: cut out for the engine, finished, laid back over the whole opening; every other hook is made on the whole picture", async () => {
  const { sb } = fakeSb(SPLIT()), f = runFakes({ finish: ["ok"] }); f.deps.roomsReady = true;
  const fin: any[] = [], base = f.deps.finish; f.deps.finish = async (b: string, t: string, out: string, o: any) => { fin.push({ b: nameOf(b), out: nameOf(out), o }); return base(b, t, out); };
  const lines: string[] = []; f.deps.log = (l: string) => lines.push(l);
  assert.equal(await runClipHookJob(sb, f.deps, ROOM_JOB(), f.hooks), "done");
  const args: string[][] = f.calls.args, to = (n: string) => args.find((a) => nameOf(a.at(-1)!) === n)!, at = (n: string) => args.findIndex((a) => nameOf(a.at(-1)!) === n);
  assert.match(vfOf(to("whole.mp4")), /scale=1080:1920/, "the whole opening at the clip's own size");
  assert.equal(nameOf(inOf(to("base.mp4"))), "whole.mp4"); assert.ok(vfOf(to("base.mp4")).includes("trunc(ih*0.315625/2)*2") && vfOf(to("base.mp4")).includes("scale=1280:720"));
  assert.deepEqual(fin.map((x) => [x.b, x.out, x.o.scene]), [["base.mp4", "opening.mp4", "room"]], "the room finishing works on the camera part");
  const back = to("opening-whole.mp4"); assert.deepEqual([nameOf(back[back.indexOf("-i") + 1]), nameOf(back[back.indexOf("-i") + 3])], ["whole.mp4", "opening.mp4"]); assert.match(back[back.indexOf("-filter_complex") + 1], /scale=1080:606.*overlay=0:0/);
  assert.ok(at("whole.mp4") < at("base.mp4") && at("base.mp4") < at("opening-whole.mp4") && at("opening-whole.mp4") < at("out.mp4"), "in that order, before the clip is put together");
  assert.ok(to("out.mp4").some((x) => /opening-whole\.mp4$/.test(x)), "the clip is put together with the whole opening, not the camera part alone");
  assert.match(lines.find((l) => /\[clip-hook\] opening/.test(l))!, /"face":\[0,0,1080,606\]/);
  // an outdoor hook on the same clip, and a room hook on a clip that is one picture: the whole picture at 720, as before
  for (const [db, job] of [[fakeSb(SPLIT()).sb, JOB()], [fakeSb().sb, ROOM_JOB()]] as const) {
    const g = runFakes({ finish: ["ok"] }); g.deps.roomsReady = true; assert.equal(await runClipHookJob(db, g.deps, job, g.hooks), "done");
    const ga: string[][] = g.calls.args; assert.ok(!ga.some((a) => /whole\.mp4$/.test(a.at(-1)!))); assert.match(vfOf(ga.find((a) => nameOf(a.at(-1)!) === "base.mp4")!), /scale=720:1280/);
  }
});
test("a split-screen opening that comes back short after its camera part is laid over it is never used", async () => {
  const { sb, log } = fakeSb(SPLIT()), f = runFakes({ finish: ["ok"] }); f.deps.roomsReady = true;
  const probe = f.deps.probe; f.deps.probe = async (file: string) => (file.endsWith("opening-whole.mp4") ? { w: 1080, h: 1920, fps: 30, seconds: 2.967, vSeconds: 2.967, start: 0 } : probe(file));
  assert.notEqual(await runClipHookJob(sb, f.deps, ROOM_JOB(), f.hooks), "done");
  assert.ok(!log.inserts.some((i: any) => i.name === "studio_assets"), "no clip is saved");
});

// ---- game pictures, and the band a whole picture is shown in (Dec 10 2026; clipping-studio-rnd/case-game) ----
const BAND = (path: any[] = [{ start: 0, end: 5.8, mode: "fit", x0: 0.5, x1: 0.5 }, { start: 5.8, end: 30, mode: "crop", x0: 0.5, x1: 0.5 }]) => ({ type: "follow", divider: null, panes: [], path });
const BANDED = (extra: any = {}) => ({ project: { doc: { source: { bucket: "studio-outputs" }, layout: BAND() } }, ...extra });
test("the writer's brief: a game's picture is judged like a filmed one; only a screen recording that is not a game's world is turned down for what it is", () => {
  const b = ideasBrief().system;
  assert.match(b, /The clip may instead be footage of a video game: judge a game's picture exactly as you would a filmed one\./);
  assert.match(b, /Keep every hook clear of what the game or the stream puts on the screen \(a map, bars, numbers, button prompts, chat, a small window with the streamer's camera\)/);
  assert.ok(!/Gameplay, a screen recording/.test(b), "the sentence that turned every game down is gone");
  assert.match(b, /scene "none": anything else\. A screen recording that is not a game's world \(a desktop, a web page, a board, a map, a menu\) or a split screen;/);
  assert.equal(HOOK_BRIEF, 2);
});
test("the band: where a whole picture is shown over a blurred fill, the largest 16:9 rectangle inside it; none when the opening is cropped to fill, or changes, or the band is a sliver", () => {
  const hd = { w: 1920, h: 1080 }, tall = { w: 1080, h: 1920 }, small = { w: 720, h: 1280 };
  // the recording scaled to the frame's width, in the middle (studio-clips.ts buildClipFilter: scale=W:-2, overlay (H-h)/2)
  assert.deepEqual(bandPart(BAND(), tall, hd, 3), { x: 0, y: 656, w: 1080, h: 606, of: tall, kind: "band" });
  assert.deepEqual(bandPart(BAND(), small, hd, 3), { x: 0, y: 436, w: 720, h: 404, of: small, kind: "band" });
  assert.deepEqual(bandPart({ type: "fit", divider: null, panes: [], path: [] }, small, hd, 3), { x: 0, y: 436, w: 720, h: 404, of: small, kind: "band" }, "a clip that is a band all the way");
  // a 4:3 recording makes a taller band: 16:9 from its middle
  assert.deepEqual(bandPart(BAND(), small, { w: 1440, h: 1080 }, 3), { x: 0, y: 438, w: 720, h: 404, of: small, kind: "band" });
  // the opening must be a band for all of it (and a little more: the window the job cuts)
  assert.equal(bandPart(BAND([{ start: 0, end: 30, mode: "crop", x0: 0.5, x1: 0.5 }]), small, hd, 3), null);
  assert.equal(bandPart(BAND([{ start: 0, end: 2, mode: "fit", x0: 0.5, x1: 0.5 }, { start: 2, end: 30, mode: "crop", x0: 0.5, x1: 0.5 }]), small, hd, 3), null, "band, then cropped inside the opening");
  assert.equal(bandPart(BAND([{ start: 0, end: 3.2, mode: "fit", x0: 0.5, x1: 0.5 }, { start: 3.2, end: 30, mode: "crop", x0: 0.5, x1: 0.5 }]), small, hd, 3), null, "the job's window runs half a second past the opening");
  assert.equal(bandPart(BAND(), small, { w: 1080, h: 1920 }, 3), null, "an upright recording fills the frame");
  assert.equal(bandPart(BAND(), small, { w: 3840, h: 1080 }, 3), null, `a band under ${HOOK_FACE.min_share} of the height`);
  assert.equal(bandPart(BAND(), small, null, 3), null); assert.equal(bandPart(STACKED(), small, hd, 3), null); assert.equal(bandPart(null, small, hd, 3), null);
  // back over the whole opening where it was cut from
  const g = layBackArgs("a", "b", "c", bandPart(BAND(), small, hd, 3)!, small, 3); assert.match(g[g.indexOf("-filter_complex") + 1], /scale=720:404.*overlay=0:436:/);
});
test("the look on a band clip: the band is cut out and judged as a picture of its own; an outdoor answer counts there", async () => {
  const ran: string[][] = [], seen: string[] = [], lines: string[] = [];
  const run = async (args: string[]) => { ran.push(args); await writeFile(args[args.length - 1], "x"); return { stdout: "", stderr: "" } as any; };
  const blast = { kind: "explosion", title: "Blast", event: "Far down the road behind the distant tree line an orange fireball bursts and turns into black smoke.", sound: "a far boom" };
  const deps: any = { env: ENV, run, log: (l: string) => lines.push(l), ask: async () => ({ scene: "sky", why: "A game's highway with open sky and a far tree line.", zone: { x0: 0.35, y0: 0.05, x1: 1, y1: 0.48 }, ideas: [blast] }),
    cuts: async (f: string) => { seen.push(`cuts:${nameOf(f)}`); return []; }, camera: async (f: string) => { seen.push(`camera:${nameOf(f)}`); return { speeds: [], frames: 90, fast_frames: 0, fastest: 0.6, too_fast: false, travel: [0.03, 0.02] }; } };
  const out = await clipIdeas(fakeSb(BANDED()).sb, deps, UID, AID, { run: true });
  assert.deepEqual([out.candidate, out.scene, out.ideas[0].kind], [true, "sky", "explosion"]);
  assert.equal(nameOf(inOf(ran[0])), "clip.mp4"); assert.equal(nameOf(ran[0].at(-1)!), "face.mp4"); assert.ok(vfOf(ran[0]).includes("trunc(ih*0.315625/2)*2:trunc(iw*0.000000/2)*2:trunc(ih*0.341667/2)*2") && vfOf(ran[0]).includes("scale=1280:720"));
  assert.deepEqual(seen, ["camera:face.mp4"], "the clip's stored cuts are the picture's own: nothing more to look for");
  assert.ok(ran.slice(1).every((a) => nameOf(inOf(a)) === "face.mp4")); assert.match(lines.find((l) => /look camera/.test(l))!, /"band":\[0,656,1080,606\]/);
  // a stored cut in the opening stops a band clip as it stops any clip that is one picture
  await assert.rejects(clipIdeas(fakeSb(BANDED({ asset: { probe: { duration: 30, cuts: [1.2] } } })).sb, deps, UID, AID, { run: true }), (e: any) => e.code === "hook_cut");
});
test("a hook on a band clip is made on the band, outdoor or indoor: cut out for the engine, the camera measured and the take finished there, laid back where it was cut from", async () => {
  const SKY_JOB = () => { const j: any = JOB(); j.options.clip_hook = { ...j.options.clip_hook, zone: { x0: 0.35, y0: 0.05, x1: 1, y1: 0.48 } }; return j; };
  for (const [job, scene] of [[SKY_JOB(), "sky"], [ROOM_JOB(), "room"]] as const) {
    const { sb } = fakeSb(BANDED()), f = runFakes({ finish: ["ok"] }); f.deps.roomsReady = true;
    const fin: any[] = [], cams: string[] = [], base = f.deps.finish, cam0 = f.deps.camera, lines: string[] = [];
    f.deps.finish = async (b: string, t: string, out: string, o: any) => { fin.push({ b: nameOf(b), o }); return base(b, t, out); };
    f.deps.camera = async (b: string, s: number) => { cams.push(nameOf(b)); return cam0(b, s); }; f.deps.log = (l: string) => lines.push(l);
    assert.equal(await runClipHookJob(sb, f.deps, job, f.hooks), "done");
    const args: string[][] = f.calls.args, to = (n: string) => args.find((a) => nameOf(a.at(-1)!) === n)!;
    assert.match(vfOf(to("whole.mp4")), /scale=1080:1920/); assert.equal(nameOf(inOf(to("base.mp4"))), "whole.mp4"); assert.ok(vfOf(to("base.mp4")).includes("trunc(ih*0.341667/2)*2") && vfOf(to("base.mp4")).includes("scale=1280:720"));
    assert.equal(fin[0].b, "base.mp4");
    if (scene === "sky") { assert.deepEqual(cams, ["base.mp4"], "the camera is measured on the band"); assert.deepEqual(fin[0].o.zone, { x0: 0.35, y0: 0.05, x1: 1, y1: 0.48 }, "the zone is the band's own"); assert.equal(fin[0].o.scene, undefined); }
    else { assert.deepEqual(cams, []); assert.equal(fin[0].o.scene, "room"); }
    const back = to("opening-whole.mp4"); assert.match(back[back.indexOf("-filter_complex") + 1], /scale=1080:606.*overlay=0:656:/);
    assert.match(lines.find((l) => /\[clip-hook\] opening/.test(l))!, /"band":\[0,656,1080,606\]/);
  }
});
test("a band clip's answer from before its band was looked at alone is asked again, once", async () => {
  let asks = 0; const run = async (args: string[]) => { await writeFile(args[args.length - 1], "x"); return { stdout: "", stderr: "" } as any; };
  const deps: any = { env: ENV, run, log: () => undefined, camera: async () => ({ speeds: [], frames: 90, fast_frames: 0, fastest: 0.3, too_fast: false, travel: [0, 0] }), ask: async () => { asks++; return { scene: "none", why: "Near buildings fill the band.", zone: null, ideas: [] }; } };
  const kept = (body: any) => { const f = fakeSb(BANDED()); const dl = f.sb.storage.from; f.sb.storage.from = (b: string) => ({ ...dl(b), download: async (key: string) => (/ideas/.test(key) ? { data: { text: async () => JSON.stringify(body) }, error: null } : { data: { arrayBuffer: async () => new ArrayBuffer(8) }, error: null }) }); return f.sb; };
  await clipIdeas(kept({ candidate: false, why: "A picture shown small as a band.", zone: null, ideas: [], scene: null, cam: { said: "steady" }, brief: 2 }), deps, UID, AID, { run: true }); assert.equal(asks, 1);
  await clipIdeas(kept({ candidate: false, why: "Near buildings fill the band.", zone: null, ideas: [], scene: null, cam: { said: "steady" }, brief: 2, band: [0, 656, 1080, 606] }), deps, UID, AID, { run: true }); assert.equal(asks, 1);
});

