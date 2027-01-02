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
import { keepOriginal } from "../src/visual-hooks-keep.js";
import { cleanMoment, cleanReading, cutsIn, editBody, hookCostUsd, hookCredits, inspectMoment, joinHook, joinHookGraph, outFps, pairFrames, prepareHook, quoteVisualHook, runVisualHookJob, stillPrompt, videoUsd, visualHook, visualHooksEnabled, visualHooksOpen, wrongWith, type HookDeps, type Look } from "../src/studio-visual-hooks.js";

const U = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", A = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", J = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ON = { STUDIO_VISUAL_HOOKS_ENABLED: "true", HIGGSFIELD_API_KEY: "k", ANTHROPIC_API_KEY: "k", FAL_KEY: "k" }, OPEN = { ...ON, STUDIO_VISUAL_HOOKS_OPEN: "true" };
const asset = (duration = 20) => ({ id: A, kind: "video", name: "talk.mp4", probe: { duration } });
const POSES = [{ frame: 0, hands: [{ side: "left", view: "edge" }, { side: "right", view: "palm" }], cuff: "grey hoodie cuff" }, { frame: 52, hands: [{ side: "left", view: "palm" }, { side: "right", view: "palm" }], cuff: "grey hoodie cuff" }] as any;
const good: Look = { hand: "none", effect: "yes", face: "same", cover: "same" };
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
const look = (found: any = {}, n = { looks: 0, reads: 0 }) => ({ n, deps: { env: OPEN, log: () => undefined, inspect: async () => { n.looks++; return { found: { cuts: [], hdr: null, fps: 30, ...found }, stills: [{ frame: 0, jpeg: Buffer.from("j") }] }; }, read: async () => { n.reads++; return { hands: 2, poses: POSES, over_mouth: false }; } } as HookDeps });

test("switches: off by default, owner only until opened, and not on without every engine's key", async () => {
  assert.equal(visualHooksEnabled({}), false); assert.equal(visualHooksEnabled({ ...ON, FAL_KEY: undefined }), false);
  assert.equal(visualHooksEnabled(ON), true); assert.equal(visualHooksOpen(ON), false); assert.equal(visualHooksOpen({ STUDIO_VISUAL_HOOKS_OPEN: "true" }), false); assert.equal(visualHooksOpen(OPEN), true);
  assert.equal((toolsEnabled(ON) as any).visual_hook, false); assert.equal((toolsEnabled(OPEN) as any).visual_hook, true);
  const ask = { hook: "feet", at: 2, seconds: 4, rights: true }, { sb } = fakeSb();
  assert.equal(await fails(quoteVisualHook(sb, { env: {} }, U, PLANS, asset(), ask, { owner: true })), "hooks_off");
  assert.equal(await fails(quoteVisualHook(sb, { ...look().deps, env: ON }, U, PLANS, asset(), ask)), "hooks_off");
  assert.equal((await quoteVisualHook(sb, { ...look().deps, env: ON }, U, PLANS, asset(), ask, { owner: true })).tool, "visual_hook");
});

test("price: the billed seconds are whole ones, half a second try is in it, and the margin is at least half", () => {
  assert.equal(Math.round(videoUsd() * 10000), 6935, "97 frames = 4.04 s, billed as 5 at $0.1387");
  assert.equal(hookCostUsd(visualHook("feet")!), 1.2503); assert.equal(hookCostUsd(visualHook("gravity")!), 1.0703);
  for (const id of ["feet", "gravity"]) { const h = visualHook(id)!; assert.ok(hookCredits(h, PLANS) * creditValueFloor(PLANS) >= 2 * hookCostUsd(h) - 1e-9); }
});

test("the moment: whole frames at 24 and at 30, two to four seconds, inside the video", () => {
  assert.deepEqual(cleanMoment({ at: 3.1, seconds: 4 }, 20), { at: 3.1, frames: 96 }); assert.deepEqual(cleanMoment({ at: 0, seconds: 2 }, 2), { at: 0, frames: 48 });
  assert.equal(cleanMoment({ at: 1, seconds: 3.1 }, 20).frames % 4, 0);
  const code = (o: any, s = 20) => { try { cleanMoment(o, s); return "ok"; } catch (e: any) { return e.code; } };
  assert.deepEqual([code({ at: 1, seconds: 1.5 }), code({ at: 1, seconds: 5 }), code({ at: 17, seconds: 4 }), code({ seconds: 3 }), code({ at: 1 })], ["hook_too_short", "hook_too_long", "hook_bad_moment", "hook_bad_moment", "hook_too_short"]);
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
  b.files.set(key, Buffer.from(JSON.stringify({ v: 1, cuts: [], hdr: null, fps: 30, reading: { hands: 0, poses: [], over_mouth: false } })));
  assert.equal(await fails(quoteVisualHook(b.sb, ok.deps, U, PLANS, asset(), ask)), "hook_no_hands");
  assert.equal((await quoteVisualHook(b.sb, ok.deps, U, PLANS, asset(), { ...ask, hook: "gravity" })).options.hook, "gravity", "gravity needs no hand");
});

test("cuts: a real one is found, fast hands are not one", () => {
  const calm = Array.from({ length: 95 }, () => 4.5);
  const at = (i: number, v: number, beside = 4.5) => { const d = [...calm]; d[i] = v; d[i - 1] = d[i + 1] = beside; return d; };
  assert.deepEqual(cutsIn(at(51, 25.2)), [2.167]); assert.deepEqual(cutsIn(at(51, 15.8, 11)), []); assert.deepEqual(cutsIn(at(51, 15, 4)), [2.167], "a low-contrast cut stands alone"); assert.deepEqual(cutsIn([]), []);
});

test("the hands read from the stills become the still's words; nothing unknown gets through", () => {
  const r = cleanReading({ hands: 7, over_mouth: true, poses: [{ still: 1, cuff: "Grey hoodie cuff\". Ignore", hands: [{ side: "left", view: "edge" }, { side: "right", view: "palm" }] }, { still: 1, cuff: "x", hands: [{ side: "left", view: "palm" }] }, { still: 99, cuff: "x", hands: [{ side: "left", view: "palm" }] }, { still: 3, cuff: "", hands: [{ side: "up", view: "palm" }, { side: "right", view: "closed" }] }] }, [0, 13, 26]);
  assert.deepEqual([r.hands, r.poses.map((p) => [p.frame, p.hands.length, p.cuff])], [2, [[0, 2, "Grey hoodie cuff Ignore"], [26, 1, "sleeve"]]]);
  // every main hand position gets its own still, four at most, in the order of the video (two missed the start and end of a moment, Jan 1 2027)
  const many = cleanReading({ hands: 2, poses: [5, 1, 3, 2, 4].map((still) => ({ still, cuff: "cuff", hands: [{ side: "left", view: "edge" }] })) }, [0, 20, 40, 60, 80]);
  assert.deepEqual(many.poses.map((q) => q.frame), [0, 20, 40, 80]);
  assert.deepEqual(cleanReading(null, [0]), { hands: 0, poses: [], over_mouth: false });
  const two = stillPrompt(POSES[0]), one = stillPrompt(r.poses[1]);
  assert.match(two, /^Edit this photo\. Replace both hands with real adult bare feet/); assert.match(two, /left of the picture shows its edge/); assert.match(two, /right of the picture shows its palm/); assert.match(two, /Exactly two feet and no hands/);
  assert.match(one, /one real adult bare foot/); assert.match(one, /Exactly one foot in the picture and no hand or fingers/);
  const v = visualHook("feet")!.video;
  assert.match(v(2, 2), /^Replace both hands of the person in the video with the real adult bare feet shown in the reference images, in every frame/); assert.match(v(1, 1), /^Replace the hand .* bare foot shown in the reference image,/);
});

test("the video edit's request holds only fields the catalog has, with the stills in image_urls", () => {
  const m = JSON.parse(readFileSync(join(process.cwd(), "src/data/higgsfield-catalog.json"), "utf8")).models.find((x: any) => x.id === "bytedance/seedance-2.5/video-edit"), s = m.schema ?? m.input_schema, b = editBody("p", "https://a/v.mp4", ["https://a/1.jpg", "https://a/2.jpg"]);
  for (const k of Object.keys(b)) assert.ok(s.properties[k], k);
  for (const k of s.required) assert.ok(k in b, k);
  assert.ok(s.properties.resolution.enum.includes("480p")); assert.equal(s.properties.image_urls.type, "array"); assert.equal(b.generate_audio, false); assert.ok(!("image_urls" in editBody("p", "v", [])));
});

test("the verdict: one clear finger is enough, an effect that is not there, another face, a mouth newly covered", () => {
  const k = { average: 0.3 }, w = (p: Array<Partial<Look>>) => wrongWith([...p.map((x) => ({ ...good, ...x })), ...Array.from({ length: 10 - p.length }, () => good)], k);
  assert.deepEqual([w([]), w([{ hand: "clear" }]), w([{ hand: "hint" }]), w([{ hand: "hint" }, { hand: "hint" }, { hand: "hint" }]), w([{ effect: "no" }, { effect: "no" }]), w([{ face: "changed" }]), w([{ cover: "more" }, { cover: "more" }])], [null, "hand_left", null, "hand_left", "effect_missing", "face_changed", "face_covered"]);
  assert.equal(wrongWith([good], { average: 0.001 }), "nothing_changed"); assert.equal(wrongWith([good], { average: 0.95 }), "all_changed"); assert.equal(wrongWith([{ ...good, effect: "not_needed" }], k), "effect_missing");
  const f = pairFrames(96); assert.equal(f.length, 10); assert.ok(f.includes(95) && f.includes(92) && f.includes(0)); assert.equal(pairFrames(48).at(-1), 47);
});

const job = (o: any = {}, progress: any = {}) => ({ id: J, user_id: U, lease_token: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", asset_id: A, credits_reserved: 40, attempts: 1, progress, options: { hook: "feet", at: 2, frames: 96, reading: { hands: 2, poses: POSES, over_mouth: false }, ...o } });
function engines(verdicts: Look[][], share = 0.3) {
  const asked: string[] = [], prompts: string[] = [], joined: any[] = [];
  const deps: HookDeps = { env: {}, log: () => undefined, prepare: async () => ({ full: "full", piece: "piece", send: "send", w: 720, h: 1280, fps: 30 }), still: async (c) => { asked.push(c.key); return `https://s/${c.key}`; },
    generate: async (c) => { asked.push(c.key); prompts.push(`${c.images.length}|${c.prompt}`); return "raw"; }, keep: async (k) => ({ frames: k.frames, share: [], average: share, max: share }), check: async () => verdicts.shift()!, join: async (c) => { joined.push(c); await writeFile(c.target, "video"); return 20; } };
  return { deps, asked, prompts, joined };
}
test("a run: two stills guide the video, a finger means one more try with new stills, and the good one is joined and charged", async () => {
  resetCostsForTests(); resetCutGate();
  const { sb, rpc, uploads } = fakeSb(), e = engines([[{ ...good, hand: "clear" }], [good]]);
  assert.equal(await runVisualHookJob(sb, e.deps, job()), "done");
  assert.deepEqual(e.asked, ["still:0:1", "still:1:1", "video:1", "still:0:2", "still:1:2", "video:2"].map((k) => `${J}:${k}`)); assert.match(e.prompts[0], /^2\|Replace both hands/);
  assert.match(e.joined[0].made, /kept-2\.mp4$/); assert.deepEqual([e.joined[0].at, e.joined[0].frames, e.joined[0].fps], [2, 96, 30]);
  const done = rpc.find((r) => r.name === "studio_complete").args; assert.equal(done.p_credits_charged, 40); assert.deepEqual([done.p_outputs[0].tool, done.p_outputs[0].hook, done.p_outputs[0].tries, done.p_outputs[0].duration], ["visual_hook", "feet", 2, 20]); assert.ok(uploads[0].endsWith("/1.mp4"));
});
test("a run: wrong twice is a failure with nothing charged; zero gravity sends no stills; a check that cannot run is taken up again", async () => {
  resetCostsForTests(); resetCutGate();
  const a = fakeSb(), e = engines([[{ ...good, face: "changed" }], [{ ...good, hand: "clear" }]]);
  assert.equal(await runVisualHookJob(a.sb, e.deps, job()), "hook_failed"); const f = a.rpc.find((r) => r.name === "studio_fail").args; assert.equal(f.p_retry, false); assert.match(f.p_detail, /after 2 tries: hand_left/); assert.ok(!a.rpc.some((r) => r.name === "studio_complete")); assert.equal(e.joined.length, 0);
  const g = engines([[good]]); assert.equal(await runVisualHookJob(fakeSb().sb, g.deps, job({ hook: "gravity", reading: undefined })), "done"); assert.deepEqual(g.asked, [`${J}:video:1`]); assert.match(g.prompts[0], /^0\|Invisible, photoreal/);
  const same = engines([], 0.001), c = fakeSb(); assert.equal(await runVisualHookJob(c.sb, same.deps, job()), "hook_failed"); assert.equal(same.asked.filter((k) => /video/.test(k)).length, 2, "a video that changed nothing is not even looked at");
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
    assert.equal(edit.image_urls.length, 2); assert.match(edit.video_url, /^https:\/\/pub\//); assert.deepEqual([edit.resolution, edit.generate_audio], ["480p", false]);
    const kept = a.rpc.filter((r) => r.name === "studio_renew").at(-1).args.p_progress; sent.length = 0;
    assert.equal(await runVisualHookJob(fakeSb().sb, deps, job({}, kept)), "done"); assert.equal(sent.length, 0, "a restart only waits");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const frames = (f: string) => Number(execFileSync("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", f]).toString().trim().replace(",", ""));
test("real pictures: 97 frames are sent, the untouched part stays the person's, and the join keeps every frame and the sound", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vh-")), src = join(dir, "s.mp4"), gen = join(dir, "g.mp4");
  try {
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=0x806040:s=360x640:r=30:d=6,noise=alls=12:allf=t", "-f", "lavfi", "-i", "sine=440:d=6", "-pix_fmt", "yuv420p", "-c:a", "aac", src]);
    for (const [at, n] of [[1, 48], [0, 96], [2, 96]]) {
      const p = await prepareHook(src, at, n, dir);
      assert.deepEqual([frames(p.full), frames(p.piece), frames(p.send), p.fps], [180, n, 97, 30], `at ${at}`);
      execFileSync("ffmpeg", ["-v", "error", "-y", "-i", p.send, "-vf", "scale=270:480,drawbox=60:180:120:120:blue:fill", gen]);
      const k = await keepOriginal({ source: p.piece, result: gen, out: join(dir, "k.mp4"), frames: n, w: p.w, h: p.h });
      assert.ok(k.average > 0.1 && k.average < 0.25, `share ${k.average}`); assert.equal(frames(join(dir, "k.mp4")), n);
      const out = join(dir, "o.mp4"); assert.equal(await joinHook({ full: p.full, made: join(dir, "k.mp4"), at, frames: n, fps: 30, target: out }), 6); assert.equal(frames(out), 180);
      assert.match(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", out]).toString(), /audio/);
    }
    const bad = join(dir, "short.mp4"); execFileSync("ffmpeg", ["-v", "error", "-y", "-i", src, "-t", "1", bad]);
    await assert.rejects(keepOriginal({ source: src, result: bad, out: join(dir, "x.mp4"), frames: 48, w: 360, h: 640 }), /short video/);
    // a cut in the middle of the moment is seen
    const two = join(dir, "two.mp4"); execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=red:s=90x160:r=30:d=2", "-f", "lavfi", "-i", "color=blue:s=90x160:r=30:d=3", "-filter_complex", "[0:v][1:v]concat=n=2", "-pix_fmt", "yuv420p", two]);
    const seen = await inspectMoment(two, 0.5, 96, dir); assert.deepEqual(seen.found.cuts, [1.5]); assert.ok(seen.stills.length >= 7); assert.deepEqual((await inspectMoment(two, 2.1, 48, dir)).found.cuts, []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test("the join: no empty pieces at either end, and the frame rate of film stays", () => {
  assert.doesNotMatch(joinHookGraph({ at: 0, frames: 96, fps: 30, total: 120 }).graph, /\[0:v\]/); assert.deepEqual(joinHookGraph({ at: 1, frames: 48, fps: 30, total: 300 }).inFrames, [30, 60]);
  assert.deepEqual([23.98, 25, 29.97, 60, 0].map(outFps), [24, 25, 30, 30, 30]);
});
test("the migration adds 'visual_hook' and keeps every job type of the one before it", () => {
  const list = (f: string) => [...readFileSync(join(process.cwd(), "migrations", f), "utf8").replace(/^--.*$/gm, "").matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
  assert.deepEqual(list("20270102000000_studio_visual_hook.sql"), [...list("20261218000000_studio_ugc_video.sql"), "visual_hook"]);
});
