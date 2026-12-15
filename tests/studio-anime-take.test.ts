import test from "node:test";
import assert from "node:assert/strict";
import { KLING_DRAFT, KLING_FINALIZE, UPSCALER, quoteAnimeTake, runAnimeTakeJob } from "../src/studio-anime-take.js";
import { cleanShots, cutSeconds, moveExpr, renderCut, segmentArgs } from "../src/studio-anime-cut.js";

const PLANS = [{ id: "starter", credits: 1000, monthly_usd: 29, annual_usd_per_month: 24 }, { id: "studio", credits: 10000, monthly_usd: 199, annual_usd_per_month: 166 }] as any;
const ENV = { STUDIO_ANIME_ENABLED: "true", HIGGSFIELD_API_KEY: "h", ANTHROPIC_API_KEY: "a", FAL_KEY: "f" };
const SHOW = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", KEY = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", TAKE = "dddddddd-dddd-4ddd-8ddd-dddddddddddd", OTHER = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const showRow = { id: SHOW, user_id: "u1", name: "Lantern Courier", look: "anime", studio: "anime", cast: [], bible: null };
const JOBS: Record<string, any> = {
  [KEY]: { id: KEY, user_id: "u1", status: "done", options: { anime_paint: { show_id: SHOW, kind: "keyframe" } }, outputs: [{ index: 1, kind: "image", key: "u1/k/t/1.jpg" }] },
  [TAKE]: { id: TAKE, user_id: "u1", status: "done", options: { anime_take: { show_id: SHOW, kind: "draft", seconds: 10 } }, outputs: [{ index: 1, kind: "video", key: "u1/d/t/1.mp4", duration: 10, draft_id: "req-draft" }] },
  [OTHER]: { id: OTHER, user_id: "u1", status: "done", options: { anime_paint: { show_id: "someone-else" } }, outputs: [{ index: 1, kind: "image", key: "x" }] },
};
function db() {
  const updates: any[] = [], uploads: string[] = [];
  const sb: any = { from: (t: string) => { const f: any = {}; const q: any = { select: () => q, eq: (k: string, v: any) => { f[k] = v; return q; }, in: () => q,
      maybeSingle: async () => ({ data: t === "studio_shows" ? showRow : JOBS[f.id] ?? null, error: null }) }; return q; },
    storage: { from: () => ({ createSignedUrl: async (k: string) => (k.includes("/frames/") && !uploads.includes(k) ? { data: null, error: { message: "not found" } } : { data: { signedUrl: `https://signed/${k}` } }),
      upload: async (k: string) => { uploads.push(k); return { error: null }; }, download: async () => ({ data: new Blob([Buffer.from("mp4")]), error: null }) }) },
    rpc: async (n: string, a: any) => { updates.push([n, a]); return { data: true, error: null }; } };
  return { sb, updates, uploads };
}

test("take quotes: drafts from a painting of this show; pickups need both frames; 1080p needs a finished draft", async () => {
  const { sb } = db(), o = { admin: true, env: ENV };
  const d = await quoteAnimeTake(sb, "u1", { show_id: SHOW, kind: "draft", prompt: "Sora leaps over the taxi and his chain lights up", seconds: 10, start: { job_id: KEY, index: 1 } }, PLANS, o);
  assert.equal(d.options.endpoint, KLING_DRAFT);
  assert.equal(d.options.usd, 0.49);
  assert.deepEqual(d.options.anime_take.start, { job_id: KEY, index: 1, key: "u1/k/t/1.jpg", kind: "image", at: null });
  await assert.rejects(quoteAnimeTake(sb, "u1", { show_id: SHOW, kind: "draft", prompt: "Sora leaps over the taxi", seconds: 60, start: { job_id: KEY } }, PLANS, o), /3 to 45 seconds/);
  await assert.rejects(quoteAnimeTake(sb, "u1", { show_id: SHOW, kind: "draft", prompt: "Sora leaps over the taxi", seconds: 5, start: { job_id: OTHER } }, PLANS, o), /could not be found/);
  await assert.rejects(quoteAnimeTake(sb, "u1", { show_id: SHOW, kind: "draft", prompt: "a close-up of the dismembered arm", seconds: 5, start: { job_id: KEY } }, PLANS, o), /no gore close-ups/);
  const p = await quoteAnimeTake(sb, "u1", { show_id: SHOW, kind: "pickup", prompt: "The snow clears slowly and the eye is already open", seconds: 3, start: { job_id: TAKE, index: 1, at: 7 }, end: { job_id: TAKE, index: 1, at: 8.8 }, fixes: { job_id: TAKE, from: 7, to: 8.8 } }, PLANS, o);
  assert.equal(p.options.usd, 0.147, "a pickup pays only its own seconds");
  assert.deepEqual(p.options.anime_take.fixes, { job_id: TAKE, from: 7, to: 8.8 });
  await assert.rejects(quoteAnimeTake(sb, "u1", { show_id: SHOW, kind: "pickup", prompt: "The snow clears slowly", seconds: 3, start: { job_id: TAKE, at: 7 } }, PLANS, o), /pick the last one too/);
  await assert.rejects(quoteAnimeTake(sb, "u1", { show_id: SHOW, kind: "pickup", prompt: "The snow clears slowly", seconds: 3, start: { job_id: TAKE, at: 40 }, end: { job_id: TAKE, at: 8 } }, PLANS, o), /inside the take/);
  const f = await quoteAnimeTake(sb, "u1", { show_id: SHOW, kind: "finalize", take: { job_id: TAKE } }, PLANS, o);
  assert.equal(f.options.endpoint, KLING_FINALIZE);
  assert.equal(f.options.usd, 1.97);
  assert.equal(f.options.anime_take.from.draft_id, "req-draft");
  const up = await quoteAnimeTake(sb, "u1", { show_id: SHOW, kind: "upscale", take: { job_id: TAKE } }, PLANS, o);
  assert.equal(up.options.endpoint, UPSCALER);
  assert.equal(up.options.usd, 0.072);
  assert.ok(f.credits > up.credits && d.credits > p.credits);
  await assert.rejects(quoteAnimeTake(sb, "u1", { show_id: SHOW, kind: "finalize", take: { job_id: KEY } }, PLANS, o), /finished draft/);
});

const hfOK = (calls: any[]) => async (path: string, init: any) => {
  calls.push([path, init?.body ? JSON.parse(init.body) : null]);
  if (path.includes("/status")) return { status: 200, body: { status: "completed", video: { url: "https://cdn/take.mp4" } } };
  return { status: 200, body: { request_id: path.includes("finalize") ? "req-final" : "req-draft" } };
};
const fx = async () => new Response(Buffer.from("mp4"), { status: 200 });

test("draft job: a pickup's frames are cut from the take and kept; one request, kept for a restart; the draft id is kept for 1080p", async () => {
  const { sb, updates, uploads } = db(), calls: any[] = [], grabs: number[] = [], renews: any[] = [];
  const job = { id: "j1", user_id: "u1", lease_token: "t", credits_reserved: 6, progress: {}, options: { anime_take: { show_id: SHOW, kind: "pickup", seconds: 3, prompt: "the eye opens", start: { job_id: TAKE, index: 1, key: "u1/d/t/1.mp4", kind: "video", at: 7 }, end: { job_id: TAKE, index: 1, key: "u1/d/t/1.mp4", kind: "video", at: 8.8 }, fixes: { job_id: TAKE, from: 7, to: 8.8 } } } };
  const out = await runAnimeTakeJob(sb, { env: ENV, fetch: fx as any, sleep: async () => undefined, grab: async (_v, at) => { grabs.push(at); return Buffer.from("jpg"); } }, job, { renew: async (p) => { renews.push(p); }, fail: async (c) => `failed:${c}`, hf: hfOK(calls) });
  assert.equal(out, "done");
  assert.deepEqual(grabs, [7, 8.8]);
  assert.ok(uploads.includes("u1/j1/frames/start.jpg") && uploads.includes("u1/j1/frames/end.jpg"));
  const submit = calls.find((c) => c[0] === `/${KLING_DRAFT}`)![1];
  assert.deepEqual([submit.duration, submit.draft, submit.image_url, submit.end_image_url], [3, true, "https://signed/u1/j1/frames/start.jpg", "https://signed/u1/j1/frames/end.jpg"]);
  assert.ok(renews.some((p) => p.request?.request_id === "req-draft"));
  const done = updates.find((u) => u[0] === "studio_complete")![1];
  assert.deepEqual([done.p_outputs[0].draft_id, done.p_outputs[0].take, done.p_outputs[0].fixes.to], ["req-draft", "pickup", 8.8]);
  // a restart with the request kept: polls, never submits again
  const calls2: any[] = [];
  assert.equal(await runAnimeTakeJob(sb, { env: ENV, fetch: fx as any, sleep: async () => undefined }, { ...job, progress: { request: { host: "hf", request_id: "req-draft", started: Date.now() } } }, { renew: async () => undefined, fail: async (c) => `failed:${c}`, hf: hfOK(calls2) }), "done");
  assert.equal(calls2.filter((c) => c[0] === `/${KLING_DRAFT}`).length, 0);
});

test("finalize job: asks for the kept draft by its id; an engine refusal fails the job (credits back)", async () => {
  const { sb } = db(), calls: any[] = [];
  const job = { id: "j2", user_id: "u1", lease_token: "t", credits_reserved: 25, progress: {}, options: { anime_take: { show_id: SHOW, kind: "finalize", seconds: 10, from: { job_id: TAKE, key: "u1/d/t/1.mp4", draft_id: "req-draft" } } } };
  assert.equal(await runAnimeTakeJob(sb, { env: ENV, fetch: fx as any, sleep: async () => undefined }, job, { renew: async () => undefined, fail: async (c) => `failed:${c}`, hf: hfOK(calls) }), "done");
  assert.deepEqual(calls[0], [`/${KLING_FINALIZE}`, { draft_id: "req-draft" }]);
  const refuse = async (path: string) => (path.includes("/status") ? { status: 200, body: { status: "nsfw" } } : { status: 200, body: { request_id: "r" } });
  assert.equal(await runAnimeTakeJob(sb, { env: ENV, fetch: fx as any, sleep: async () => undefined }, { ...job, id: "j3" }, { renew: async () => undefined, fail: async (c) => `failed:${c}`, hf: refuse as any }), "failed:recast_nsfw");
});

test("cut: moves, ink impact frames and flashes become segments joined in order; lengths kept exact", async () => {
  assert.match(moveExpr("push_in", 48).z, /1\.0\+0\.12\*\(on\/47\)/);
  assert.match(moveExpr("shake", 24).x, /sin/);
  const shots = cleanShots([{ image: "/a.png", seconds: 2, move: "pan_left" }, { image: "/b.png", seconds: 1, move: "spin", impact: 3, flash: 2 }, { image: "", seconds: 1 }, { image: "/c.png", seconds: 99, crop: { x: 0.2, y: 0.1, w: 0.5, h: 0.5 } }]);
  assert.deepEqual(shots.map((s) => [s.image, s.seconds, s.move, s.impact, s.flash]), [["/a.png", 2, "pan_left", 0, 0], ["/b.png", 1, "hold", 3, 2], ["/c.png", 12, "hold", 0, 0]]);
  assert.equal(cutSeconds(shots), 15 + 5 / 24);
  const imp = segmentArgs(shots[1], "/o.mp4", { width: 1920, height: 1080, fps: 24, kind: "impact", frames: 3 }).join(" ");
  assert.match(imp, /edgedetect.*negate.*erosion.*lutyuv/);
  assert.match(imp, /-frames:v 3/);
  assert.match(segmentArgs(shots[2], "/o.mp4", { width: 1920, height: 1080, fps: 24 }).join(" "), /crop=iw\*0\.5:ih\*0\.5:iw\*0\.2:ih\*0\.1,scale=3840:2160/);
  assert.match(segmentArgs(shots[1], "/o.mp4", { width: 1080, height: 1920, fps: 24, kind: "flash", frames: 2 }).join(" "), /color=c=white:s=1080x1920/);
  const runs: string[][] = [];
  const r = await renderCut(shots, "/tmp/never.mp4", { run: async (_b, a) => { runs.push(a); } });
  assert.equal(r.segments, 5, "shot, flash, impact, shot, shot");
  assert.ok(runs.at(-1)!.includes("concat"));
});
