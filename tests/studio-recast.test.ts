import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { higgsfieldAuth, submitRecast, pollRecast, runRecastJob, muxAudio, probeSeconds, fitClip, FIT_TOLERANCE, needsFit, makePoster, prescaleSource, probeDimensions, probeStream, inputScaleFilter, INPUT_MIN_PIXELS, sceneCuts, openingShot, planPieces, chooseEngine, shotPieces, planLongPath, refineJoins, JOIN_OVERLAP, isGenericFailure, ANCHOR_PROMPT, LONG_ENDPOINT, concatVideos, castPrompt, MODELS, MAX_SECONDS, HF_BASE, endpointFor, SWAP_DEFAULT_PROMPT, isTransientFailure, retryCeilingUsd, estimateRequestUsd, billedUsdOf } from "../src/studio-recast.js";
import { quote } from "../src/studio.js";
import { lightPieceMax, planAnchor } from "../src/studio-longpath.js";

const ANN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", JOB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", TOKEN = "cccccccc-cccc-4ccc-8ccc-cccccccccccc", ASSET = "dddddddd-dddd-4ddd-8ddd-dddddddddddd", PHOTO = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const ENV = { HIGGSFIELD_API_KEY: "id123:secret456", DASHBOARD_URL: "https://app.clone8.io" };

/** A scripted Higgsfield: records calls, answers submit, then each poll from a queue of statuses. */
function fakeHiggsfield(polls: any[], opts: { submitStatus?: number; presetOk?: boolean; videoBytes?: Buffer } = {}) {
  const calls: any[] = [];
  const fetchFn: any = async (url: string, init: any = {}) => {
    calls.push({ url, method: init.method ?? "GET", headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    const res = (status: number, body: any, raw = false) => ({ ok: status >= 200 && status < 300, status, text: async () => (raw ? body : JSON.stringify(body)), arrayBuffer: async () => body });
    if (init.method === "HEAD") return { ok: opts.presetOk !== false, status: opts.presetOk === false ? 404 : 200 };
    if (url.startsWith(`${HF_BASE}/higgsfield/`)) return opts.submitStatus && opts.submitStatus !== 200 ? res(opts.submitStatus, { error: "nope" }) : res(200, { status: "queued", request_id: "req_1", status_url: `${HF_BASE}/requests/req_1/status`, cancel_url: "x" });
    if (url.startsWith(`${HF_BASE}/requests/`)) { const next = polls.shift() ?? { status: "completed", video: { url: "https://cdn.example/out.mp4" } }; return typeof next === "number" ? res(next, { error: "busy" }) : res(200, next); }
    if (url === "https://cdn.example/out.mp4") return res(200, opts.videoBytes ?? Buffer.from("video-bytes"), true);
    throw new Error(`unexpected fetch ${url}`);
  };
  return { fetchFn, calls };
}

function fakeSb(job: any, opts: { renew?: boolean; completeError?: any; failError?: any; assets?: any[] } = {}) {
  const calls: any[] = [], uploads: any[] = [];
  const assets = opts.assets ?? [{ id: ASSET, user_id: ANN, kind: "video", status: "ready", object_key: `${ANN}/${ASSET}.mp4`, probe: { duration: 20 }, name: "talk.mp4" }, { id: PHOTO, user_id: ANN, kind: "image", status: "ready", object_key: `${ANN}/${PHOTO}.jpg` }];
  const sb: any = {
    calls, uploads,
    rpc: async (name: string, args: any) => {
      calls.push({ name, args });
      if (name === "studio_renew") return { data: opts.renew !== false, error: null };
      if (name === "studio_complete") return opts.completeError ? { data: null, error: opts.completeError } : { data: { ...job, status: "done" }, error: null };
      if (name === "studio_fail") return opts.failError ? { data: null, error: opts.failError } : { data: { ...job, status: "failed" }, error: null };
      return { data: null, error: null };
    },
    from: (table: string) => { const f: any = {}; const q: any = { select: () => q, eq: (k: string, v: any) => { f[k] = v; return q; }, maybeSingle: async () => ({ data: (table === "studio_assets" ? assets : []).find((a) => Object.entries(f).every(([k, v]) => a[k] === v)) ?? null, error: null }) }; return q; },
    storage: { from: (bucket: string) => ({
      createSignedUrl: async (key: string) => ({ data: { signedUrl: `https://signed/${bucket}/${key}` }, error: null }),
      download: async (key: string) => ({ data: { arrayBuffer: async () => Buffer.from(`source:${key}`) }, error: null }),
      upload: async (key: string, body: Buffer, o: any) => { uploads.push({ bucket, key, bytes: body.length, type: o.contentType }); return { data: { path: key }, error: null }; },
    }) },
  };
  return sb;
}

const job = (over: any = {}) => ({ id: JOB, user_id: ANN, lease_token: TOKEN, asset_id: ASSET, options: { model: "full", seconds: 20, character: "noah", character_asset_id: null }, credits_reserved: 240, progress: {}, attempts: 1, ...over });
const deps = (fetchFn: any, over: any = {}) => ({ fetch: fetchFn, env: ENV, log: () => undefined, estimateUsd: async () => null, sleep: async () => undefined, prescale: async (_s: string, t: string, max?: number) => { (globalThis as any).__lastPrescaleMax = max; await (await import("node:fs/promises")).writeFile(t, "scaled"); }, mux: async (_r: string, _s: string, t: string) => { await (await import("node:fs/promises")).writeFile(t, "muxed"); }, probeSeconds: async () => 19.4, probeTracks: async () => null, fit: async (_s: string, t: string) => { await (await import("node:fs/promises")).writeFile(t, "fit"); }, poster: async (_v: string, t: string) => { await (await import("node:fs/promises")).writeFile(t, "jpg"); }, motion: async () => [], frame: async (_v: string, t: string) => { await (await import("node:fs/promises")).writeFile(t, "still"); }, ...over });

test("auth header follows the key shape; quotes stop at Higgsfield's limits", () => {
  assert.equal(higgsfieldAuth("id:secret"), "Key id:secret");
  assert.equal(higgsfieldAuth(" hf_token "), "Bearer hf_token");
  assert.equal(MODELS.full, "higgsfield/genjutsu/motion-transfer/v1.0");
  assert.deepEqual(MAX_SECONDS, { full: 30, light: 15 });
  assert.equal(quote("recast", { character: "noah" }, { kind: "video", probe: { duration: 95 } }).options.seconds, 30, "full is priced on the 30 s Higgsfield renders");
  assert.equal(quote("recast", { character: "noah", model: "light" }, { kind: "video", probe: { duration: 95 } }).options.seconds, 95, "light takes the whole clip, in pieces (95.0 s is 95 s: no extra second since Dec 17 2026)");
  assert.equal(quote("recast", { character: "noah", model: "light" }, { kind: "video", probe: { duration: 300 } }).options.seconds, 120, "light caps at 2 minutes");
});

test("submit sends the documented body and idempotency key; poll reads the video url", async () => {
  const h = fakeHiggsfield([{ status: "in_progress" }]);
  const sub = await submitRecast(deps(h.fetchFn), { model: "full", videoUrl: "https://v", imageUrls: ["https://i"], idempotencyKey: JOB, resolution: "720p" });
  assert.equal(sub.request_id, "req_1");
  assert.equal(h.calls[0].url, `${HF_BASE}/${MODELS.full}`);
  assert.deepEqual(h.calls[0].body, { video_url: "https://v", image_urls: ["https://i"], resolution: "720p" });
  assert.equal(h.calls[0].headers.authorization, "Key id123:secret456");
  assert.equal(h.calls[0].headers["idempotency-key"], JOB);
  assert.equal(h.calls[0].body.resolution, "720p");
  assert.deepEqual(await pollRecast(deps(h.fetchFn), "req_1").then((r) => [r.status, r.videoUrl]), ["in_progress", null]);
  assert.deepEqual(await pollRecast(deps(h.fetchFn), "req_1").then((r) => [r.status, r.videoUrl]), ["completed", "https://cdn.example/out.mp4"]);
});

test("a full recast: submit, wait, fetch, mux the sound back, store, charge the seconds rendered", async () => {
  const h = fakeHiggsfield([{ status: "queued" }, { status: "in_progress" }, { status: "completed", video: { url: "https://cdn.example/out.mp4" } }]);
  const sb = fakeSb(job());
  const mux: any[] = [];
  assert.equal(await runRecastJob(sb, deps(h.fetchFn, { mux: async (r: string, s: string, t: string) => { mux.push([r, s]); await (await import("node:fs/promises")).writeFile(t, "muxed"); } }), job()), "done");
  const submit = h.calls.find((c) => c.method === "POST");
  assert.equal(submit.body.video_url, `https://signed/studio-outputs/${ANN}/${JOB}/${TOKEN}/input-720p.mp4`, "the 720p copy is what Higgsfield sees");
  assert.deepEqual(submit.body.image_urls, ["https://app.clone8.io/presets/noah.jpg"]);
  assert.equal(h.calls.filter((c) => c.url.endsWith("/status")).length, 3);
  assert.equal(mux.length, 1, "the full model gets its sound back");
  assert.equal((globalThis as any).__lastPrescaleMax, 30, "the scaled copy is cut to what the model uses, so the bill matches the quote");
  assert.deepEqual(sb.uploads.map((u: any) => [u.bucket, u.key, u.type]), [["studio-outputs", `${ANN}/${JOB}/${TOKEN}/input-720p.mp4`, "video/mp4"], ["studio-outputs", `${ANN}/${JOB}/${TOKEN}/1.mp4`, "video/mp4"], ["studio-outputs", `${ANN}/${JOB}/${TOKEN}/1.jpg`, "image/jpeg"]]);
  assert.equal(sb.calls.find((c: any) => c.name === "studio_complete").args.p_outputs[0].input_key, `${ANN}/${JOB}/${TOKEN}/input-720p.mp4`);
  const done = sb.calls.find((c: any) => c.name === "studio_complete").args;
  assert.equal(done.p_credits_charged, 240, "a 20 s source bills 21 at Higgsfield; the charge is capped at the reservation");
  assert.equal(done.p_outputs[0].audio, "muxed_from_source");
  assert.equal(done.p_outputs[0].request_id, "req_1");
  const notes = sb.calls.filter((c: any) => c.name === "studio_renew").map((c: any) => c.args.p_progress.note);
  assert.ok(notes.includes("Preparing your video") && notes.includes("Sending your video to the renderer") && notes.includes("Rendering your recast") && notes.includes("Putting your sound back"), notes.join(" | "));
  assert.equal(sb.calls.find((c: any) => c.name === "studio_renew" && c.args.p_progress.request_id).args.p_progress.request_id, "req_1", "the request id is written down for a restart");
});

test("light keeps its own audio, a photo is signed, and the charge never exceeds the reservation", async () => {
  const h = fakeHiggsfield([]);
  const sb = fakeSb(job({ options: { model: "light", seconds: 15, character: null, character_asset_id: PHOTO }, credits_reserved: 45 }));
  const mux: any[] = [];
  assert.equal(await runRecastJob(sb, deps(h.fetchFn, { mux: async () => { mux.push(1); }, probeSeconds: async () => 15.9, sceneCuts: async () => [] }), job({ options: { model: "light", seconds: 15, max_seconds: 15, character: null, character_asset_id: PHOTO }, credits_reserved: 45 })), "done");
  assert.equal(mux.length, 0);
  assert.equal(h.calls.find((c) => c.method === "POST").url, `${HF_BASE}/${MODELS.light}`);
  assert.deepEqual(h.calls.find((c) => c.method === "POST").body.image_urls, [`https://signed/studio-uploads/${ANN}/${PHOTO}.jpg`]);
  assert.equal(sb.calls.find((c: any) => c.name === "studio_complete").args.p_credits_charged, 45, "16 s at the Light rate would exceed the 45 reserved");
});

test("a restart resumes polling instead of submitting again", async () => {
  const h = fakeHiggsfield([{ status: "completed", video: { url: "https://cdn.example/out.mp4" } }]);
  const sb = fakeSb(job());
  assert.equal(await runRecastJob(sb, deps(h.fetchFn), job({ progress: { request_id: "req_1", submitted_at: new Date().toISOString() }, attempts: 2 })), "done");
  assert.equal(h.calls.filter((c) => c.method === "POST").length, 0);
});

test("failures: Higgsfield failed/nsfw refund for good, a 429 while polling is retried, a bad key is not", async () => {
  // a bare "failed" on the first claim (attempts 1) is tried once more; on the second claim (attempts 2) it fails for good
  const first = fakeHiggsfield([{ status: "failed" }]);
  const sbFirst = fakeSb(job());
  assert.equal(await runRecastJob(sbFirst, deps(first.fetchFn), job()), "requeued");
  assert.deepEqual([sbFirst.calls.at(-1).args.p_reason, sbFirst.calls.at(-1).args.p_retry], ["recast_failed", true]);
  assert.equal(sbFirst.calls.filter((c: any) => c.name === "studio_renew").at(-1).args.p_progress.request_id, null, "the next claim submits afresh");
  for (const [status, code] of [["failed", "recast_failed"], ["nsfw", "recast_nsfw"]] as const) {
    const h = fakeHiggsfield([{ status }]);
    const sb = fakeSb(job({ attempts: 2 }));
    assert.equal(await runRecastJob(sb, deps(h.fetchFn), job({ attempts: 2 })), "failed");
    assert.deepEqual([sb.calls.at(-1).args.p_reason, sb.calls.at(-1).args.p_retry], [code, false]);
  }
  const broke = fakeHiggsfield([{ status: "failed", error: "Your credit balance is too low to complete this request. Please top up your balance and try again." }]);
  const sbb = fakeSb(job());
  assert.equal(await runRecastJob(sbb, deps(broke.fetchFn), job()), "failed");
  assert.deepEqual([sbb.calls.at(-1).args.p_reason, sbb.calls.at(-1).args.p_retry], ["recast_balance", false], "our empty platform balance is not blamed on the customer's video");
  const h = fakeHiggsfield([429, { status: "completed", video: { url: "https://cdn.example/out.mp4" } }]);
  const sb = fakeSb(job());
  assert.equal(await runRecastJob(sb, deps(h.fetchFn), job()), "done", "a transient 429 is waited out");
  const bad = fakeHiggsfield([], { submitStatus: 401 });
  const sb2 = fakeSb(job());
  assert.equal(await runRecastJob(sb2, deps(bad.fetchFn), job()), "failed");
  assert.deepEqual([sb2.calls.at(-1).args.p_reason, sb2.calls.at(-1).args.p_retry], ["recast_auth", false]);
  const h3 = fakeHiggsfield([], { submitStatus: 503 });
  const sb3 = fakeSb(job());
  assert.equal(await runRecastJob(sb3, deps(h3.fetchFn), job()), "requeued", "a 503 on submit goes back to the queue");
  assert.equal(sb3.calls.at(-1).args.p_retry, true);
});

test("an unpublished preset, a short source and a lost lease each stop cleanly", async () => {
  const h = fakeHiggsfield([], { presetOk: false });
  let sb = fakeSb(job());
  assert.equal(await runRecastJob(sb, deps(h.fetchFn), job()), "failed");
  assert.equal(sb.calls.at(-1).args.p_reason, "character_unavailable");
  assert.equal(h.calls.filter((c) => c.method === "POST").length, 0, "nothing was sent to Higgsfield");
  sb = fakeSb(job(), { assets: [{ id: ASSET, user_id: ANN, kind: "video", status: "ready", object_key: "k", probe: { duration: 2.5 } }] });
  assert.equal(await runRecastJob(sb, deps(fakeHiggsfield([]).fetchFn), job()), "failed");
  assert.equal(sb.calls.at(-1).args.p_reason, "source_too_short_recast");
  sb = fakeSb(job(), { renew: false });
  assert.equal(await runRecastJob(sb, deps(fakeHiggsfield([]).fetchFn), job()), "lease_lost");
  assert.equal(sb.calls.filter((c: any) => c.name === "studio_fail").length, 0, "a lost lease never refunds: someone else owns the job now");
});

test("an uncertain completion is reported, never turned into a refund", async () => {
  const sb = fakeSb(job(), { completeError: new Error("socket hang up") });
  assert.equal(await runRecastJob(sb, deps(fakeHiggsfield([]).fetchFn), job()), "completion_unconfirmed");
  assert.equal(sb.calls.filter((c: any) => c.name === "studio_fail").length, 0);
  const sb2 = fakeSb(job(), { failError: new Error("down") });
  assert.equal(await runRecastJob(sb2, deps(fakeHiggsfield([{ status: "failed" }]).fetchFn), job()), "failure_unconfirmed");
});

test("real ffmpeg: a 1080×1920 source is scaled to 720×1280 and a landscape one to 1280×720, sound kept", { skip: !hasFfmpeg() }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "recast-scale-"));
  try {
    for (const [size, want] of [["1080x1920", [720, 1280]], ["1920x1080", [1280, 720]], ["540x960", [540, 960]], ["360x640", [640, 1138]]] as const) {
      const src = join(dir, `src-${size}.mp4`), out = join(dir, `out-${size}.mp4`);
      execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `testsrc=size=${size}:rate=30`, "-f", "lavfi", "-i", "sine=frequency=440", "-t", "1", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-c:a", "aac", "-shortest", src]);
      await prescaleSource(src, out, size === "540x960" ? 0.5 : undefined);
      const d = await probeDimensions(out);
      if (size === "540x960") assert.ok((await probeSeconds(out)) < 0.8, "the copy is cut to the cap");
      assert.deepEqual([d.width, d.height], want, size);
      const streams = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", out]).toString().trim().split("\n").sort();
      assert.deepEqual(streams, ["audio", "video"]);
      const st = await probeStream(out); assert.ok(st.width * st.height >= INPUT_MIN_PIXELS, `${size}: ${st.width}x${st.height} meets the renderer floor`); assert.ok(st.fps && st.fps <= 30.01 && !st.vfr, `${size}: constant rate ${st.fps}`);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("real ffmpeg: the source audio is muxed onto a silent output, probed and postered", { skip: !hasFfmpeg() }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "recast-mux-"));
  try {
    const source = join(dir, "source.mp4"), silent = join(dir, "silent.mp4"), out = join(dir, "out.mp4"), still = join(dir, "out.jpg");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x568:rate=30", "-f", "lavfi", "-i", "sine=frequency=440", "-t", "3", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-c:a", "aac", "-shortest", source]);
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x568:rate=30", "-t", "2.5", "-pix_fmt", "yuv420p", "-c:v", "libx264", silent]);
    await muxAudio(silent, source, out);
    const seconds = await probeSeconds(out);
    assert.ok(seconds > 2.3 && seconds < 2.7, `output keeps its own length (${seconds})`);
    const streams = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", out]).toString().trim().split("\n").sort();
    assert.deepEqual(streams, ["audio", "video"]);
    await makePoster(out, still);
    assert.ok((await stat(still)).size > 500);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

function hasFfmpeg() { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); execFileSync("ffprobe", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } }

test("the suite picks the right Genjutsu endpoint and body per tool", async () => {
  assert.equal(endpointFor("swap", "full"), "higgsfield/genjutsu/object-swap/v1.0");
  assert.equal(endpointFor("swap", "light"), "higgsfield/genjutsu-light/object-swap/v1.0");
  assert.equal(endpointFor("trend", "light"), "higgsfield/genjutsu-light/motion-transfer/v1.0");
  assert.equal(endpointFor("restyle", "light"), "higgsfield/genjutsu/restyle/v1.0", "restyle has no light model");
  const calls: any[] = [];
  const fetchFn: any = async (url: string, init: any) => { calls.push({ url, body: JSON.parse(init.body) }); return new Response(JSON.stringify({ request_id: "r1", status: "queued" }), { status: 200 }); };
  await submitRecast({ fetch: fetchFn, estimateUsd: async () => null, env: { HIGGSFIELD_API_KEY: "id:secret" } }, { tool: "swap", model: "full", videoUrl: "https://v/1.mp4", imageUrls: ["https://i/cat.jpg"], prompt: SWAP_DEFAULT_PROMPT, idempotencyKey: "job-1", resolution: "720p" });
  await submitRecast({ fetch: fetchFn, estimateUsd: async () => null, env: { HIGGSFIELD_API_KEY: "id:secret" } }, { tool: "restyle", model: "full", videoUrl: "https://v/1.mp4", imageUrls: [], presetId: "11111111-1111-4111-8111-111111111111", idempotencyKey: "job-2", resolution: "720p" });
  assert.match(calls[0].url, /object-swap\/v1\.0$/); assert.deepEqual(Object.keys(calls[0].body).sort(), ["image_urls", "prompt", "resolution", "video_url"]);
  assert.match(calls[1].url, /restyle\/v1\.0$/); assert.deepEqual(calls[1].body, { video_url: "https://v/1.mp4", preset_id: "11111111-1111-4111-8111-111111111111", resolution: "720p" }, "restyle sends the style id and no empty image list");
});


test("the input scale filter: down to 720p, up to the renderer pixel floor, never past 720 on the short side", () => {
  assert.match(inputScaleFilter(1080, 1920), /min\(1280,iw\)/);
  assert.match(inputScaleFilter(540, 960), /min\(1280,iw\)/, "540x960 is 518k pixels, above the floor: left alone");
  assert.equal(inputScaleFilter(360, 640), "scale=640:-2");
  assert.equal(inputScaleFilter(640, 360), "scale=-2:640");
  assert.equal(inputScaleFilter(480, 852), "scale=640:-2", "a 480p phone rendition is scaled up");
  assert.match(inputScaleFilter(720, 1280), /min\(1280,iw\)/, "720p stays as it is");
  assert.match(inputScaleFilter(0, 0), /min\(1280,iw\)/, "unknown size: the plain downscale");
});


test("a refused Full clip with a shot change is retried on its opening shot only: the cut is found, kept on the job, used for the cut and the bill", async () => {
  // first claim: refused; the shot changes at 6.9, 7.37 and 9.7 s inside the 20 s window, so the retry is set up on the first 6.9 s
  const first = fakeHiggsfield([{ status: "failed" }]);
  const sbFirst = fakeSb(job());
  const seen: any[] = [];
  const out1 = await runRecastJob(sbFirst, deps(first.fetchFn, { sceneCuts: async (_p: string, within: number) => { seen.push(within); return [6.9, 7.37, 9.7]; } }), job({ options: { model: "full", seconds: 20, character: "noah", character_asset_id: null }, credits_reserved: 1440 }));
  assert.equal(out1, "requeued"); assert.deepEqual(seen, [30], "Full's window is 30 s whatever the quote said");
  const renewed = sbFirst.calls.filter((c: any) => c.name === "studio_renew").at(-1).args.p_progress;
  assert.equal(renewed.cut_at, 6.9); assert.match(renewed.note, /opening shot only \(6\.9 s\)/); assert.equal(renewed.request_id, null);
  // second claim: the cut travels in progress, the copy is cut there, and the charge follows the cut, not the 15 s window
  const second = fakeHiggsfield([{ status: "completed", video: { url: "https://cdn.example/out.mp4" } }]);
  const sbSecond = fakeSb(job());
  const out2 = await runRecastJob(sbSecond, deps(second.fetchFn, { probeSeconds: async () => 6.9 }), job({ attempts: 2, progress: { cut_at: 6.9 }, options: { model: "full", seconds: 20, character: "noah", character_asset_id: null }, credits_reserved: 1440 }));
  assert.equal(out2, "done");
  assert.equal((globalThis as any).__lastPrescaleMax, 6.9, "the copy sent is cut at the shot change");
  const done = sbSecond.calls.find((c: any) => c.name === "studio_complete").args;
  assert.ok(done.p_credits_charged % 7 === 0 && done.p_credits_charged < 1440, `7 billed seconds at the Full rate, under the 20 s reservation: ${done.p_credits_charged}`);
  assert.equal(done.p_outputs[0].cut_at, 6.9); assert.match(done.p_outputs[0].note, /first shot change \(6\.9 s\)/);
  // no cut inside the window, or a cut too early to leave 4 s: the plain retry
  const h3 = fakeHiggsfield([{ status: "failed" }]); const sb3 = fakeSb(job());
  assert.equal(await runRecastJob(sb3, deps(h3.fetchFn, { sceneCuts: async () => [2.1] }), job({ options: { model: "full", seconds: 20, character: "noah", character_asset_id: null } })), "requeued");
  const r3 = sb3.calls.filter((c: any) => c.name === "studio_renew").at(-1).args.p_progress; assert.equal(r3.cut_at, null); assert.equal(r3.note, "The renderer gave up once; trying again");
  assert.equal(openingShot([2.1, 6.9]), 6.9); assert.equal(openingShot([]), null); assert.equal(openingShot([3.9]), null); assert.equal(openingShot([12.26]), 12.2);
});

test("real ffmpeg: a hard cut between two different pictures is found, a steady picture reports none", { skip: !hasFfmpeg() }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "recast-cuts-"));
  try {
    const a = join(dir, "a.mp4"), b = join(dir, "b.mp4"), both = join(dir, "both.mp4"), list = join(dir, "list.txt");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=25", "-t", "3", "-pix_fmt", "yuv420p", "-c:v", "libx264", a]);
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "smptebars=size=320x240:rate=25", "-t", "3", "-pix_fmt", "yuv420p", "-c:v", "libx264", b]);
    await writeFile(list, `file '${a}'\nfile '${b}'\n`);
    execFileSync("ffmpeg", ["-v", "error", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", both]);
    const cuts = await sceneCuts(both, 6);
    assert.equal(cuts.length, 1); assert.ok(Math.abs(cuts[0] - 3) < 0.1, `cut near 3 s, got ${cuts[0]}`);
    assert.deepEqual(await sceneCuts(a, 3), []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});


test("pieces: at most 30 s each, ending on a camera change when one falls late in a piece, never shorter than 4 s", () => {
  assert.deepEqual(planPieces(12, []), [{ start: 0, end: 12 }]);
  assert.deepEqual(planPieces(43.5, [6.9, 7.37, 9.7, 22.1]), [{ start: 0, end: 22.1 }, { start: 22.1, end: 43.5 }], "the podcast clip: two pieces, split at the last cut before 30 s");
  assert.deepEqual(planPieces(60, []), [{ start: 0, end: 30 }, { start: 30, end: 60 }]);
  assert.deepEqual(planPieces(62, []), [{ start: 0, end: 30 }, { start: 30, end: 58 }, { start: 58, end: 62 }], "a short tail keeps at least 4 s");
  assert.deepEqual(planPieces(31, []), [{ start: 0, end: 27 }, { start: 27, end: 31 }]);
  assert.deepEqual(planPieces(40, [2, 38.5]), [{ start: 0, end: 30 }, { start: 30, end: 40 }], "cuts too early or too close to the end are not used");
  for (const p of planPieces(120, [29, 59.5, 90])) assert.ok(p.end - p.start <= 30.001 && p.end - p.start >= 3.999, JSON.stringify(p));
  assert.equal(chooseEngine("swap", "light", 12, []), "genjutsu"); assert.equal(chooseEngine("swap", "light", 15, [6.9]), "seedance"); assert.equal(chooseEngine("swap", "light", 44, []), "seedance");
  assert.equal(chooseEngine("swap", "full", 44, [6.9]), "genjutsu", "Full stays on Genjutsu"); assert.equal(chooseEngine("restyle", "light", 44, []), "genjutsu");
  assert.equal(chooseEngine("recast", "light", 10, [0.2]), "genjutsu", "a cut in the first half second is the clip starting, not a shot change");
});

test("the long path by cost: a 44 s multi-shot Light swap renders shot by shot on Light (about $10.20, not about $16 on Seedance), short shots padded and cut back", async () => {
  const calls: any[] = [];
  const LIGHT = `${HF_BASE}/${endpointFor("swap", "light")}`;
  const fetchFn: any = async (url: string, init: any = {}) => {
    calls.push({ url, method: init.method ?? "GET", headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    const res = (status: number, body: any, raw = false) => ({ ok: status < 300, status, text: async () => (raw ? body : JSON.stringify(body)), arrayBuffer: async () => body });
    if (init.method === "HEAD") return { ok: true, status: 200 };
    if (url === LIGHT || url === `${HF_BASE}/${LONG_ENDPOINT}`) { const n = calls.filter((c) => c.method === "POST").length; return res(200, { status: "queued", request_id: `piece_${n}` }); }
    const m = url.match(/\/requests\/(piece_\d+)\/status$/); if (m) return res(200, { status: "completed", video: { url: `https://cdn.example/${m[1]}.mp4` } });
    if (url.startsWith("https://cdn.example/piece_")) return res(200, Buffer.from("video"), true);
    throw new Error(`unexpected fetch ${url}`);
  };
  const { writeFile: wf } = await import("node:fs/promises");
  const prescales: any[] = [], joined: any[] = [], muxed: any[] = [], padded: number[] = [], fitted: number[] = [];
  const sb = fakeSb(job(), { assets: [{ id: ASSET, user_id: ANN, kind: "video", status: "ready", object_key: `${ANN}/${ASSET}.mp4`, probe: { duration: 43.5 }, name: "podcast.mp4" }] });
  const d = deps(fetchFn, {
    sceneCuts: async () => [6.9, 7.37, 9.7, 22.1],
    prescale: async (_s: string, t: string, max?: number, start?: number) => { prescales.push([start ?? 0, max]); await wf(t, "piece"); },
    pad: async (_s: string, t: string, secs: number) => { padded.push(secs); await wf(t, "padded"); },
    fit: async (_s: string, t: string, secs: number) => { fitted.push(secs); await wf(t, "fitted"); },
    join: async (files: string[], blends: number[], t: string) => { joined.push([files.length, blends]); await wf(t, "joined"); },
    mux: async (r: string, s: string, t: string) => { muxed.push([r.split("/").pop(), s.split("/").pop()]); await wf(t, "final"); },
    probeSeconds: async () => 43.4,
    probeTracks: async () => ({ v_start: 0, v_seconds: 5, v_frames: 150, a_seconds: 4.03 }),
    log: (l: string) => logs.push(l),
  });
  const logs: string[] = [];
  const out = await runRecastJob(sb, d, job({ tool: "swap", options: { model: "light", seconds: 44, character: "noah", character_asset_id: null }, credits_reserved: 44 * 22 }));
  // Dec 15 2026: every returned piece is logged against its plan and kept beside what was sent (the live check could not
  // be explained afterwards because the renderer's own files were gone)
  const pieceLines = logs.filter((l) => l.startsWith("[recast] piece ")).map((l) => JSON.parse(l.slice("[recast] piece ".length)));
  assert.deepEqual(pieceLines.map((x) => [x.piece, x.planned, x.container, x.v_frames, x.fit]), [[1, 6.9, 43.4, 150, true], [2, 0.47, 43.4, 150, true], [3, 2.33, 43.4, 150, true], [4, 12.4, 43.4, 150, true], [5, 10.7, 43.4, 150, true], [6, 11.2, 43.4, 150, true]]);
  assert.deepEqual(sb.uploads.filter((u: any) => /returned-\d+\.mp4$/.test(u.key)).map((u: any) => u.key.split("/").pop()), ["returned-1.mp4", "returned-2.mp4", "returned-3.mp4", "returned-4.mp4", "returned-5.mp4", "returned-6.mp4"]);
  assert.equal(out, "done");
  { const p = sb.calls.filter((c: any) => c.name === "studio_renew").at(-1).args.p_progress; assert.deepEqual(p.pending_spend, {}, "every piece that finished is booked, the anchor too"); assert.ok(p.spend_usd > 10 && p.spend_usd < 12.5, `booked about $11 (${p.spend_usd}): 51 billed seconds plus the 4 s anchor`); }
  assert.deepEqual(prescales, [[13.9, 4], [0, 6.9], [6.9, 0.47], [7.37, 2.33], [9.7, 12.4], [22.1, 10.7], [32.3, 11.2]], "a 4 s anchor from the middle of the longest shot renders first (the character reference), then every shot at once; the 21.4 s shot split in two, the second half starting 0.5 s early to fade over");
  assert.deepEqual(padded, [4, 4], "the two shots under 4 s are held to 4 s");
  assert.deepEqual(fitted, [6.9, 0.47, 2.33, 12.4, 10.7, 11.2], "every piece is cut back to its own stretch (Light pads renders up to a whole second; until Dec 15 2026 only the short ones were, and later pieces played late against the sound)");
  const submits = calls.filter((c) => c.method === "POST");
  assert.ok(submits.every((c) => c.url === LIGHT), "every piece goes to Light, the anchor too");
  assert.match(submits[0].body.prompt, /Replace the person/); assert.equal(submits[0].body.resolution, "720p");
  assert.equal(submits[0].headers["idempotency-key"], `${JOB}:1:anchor`, "the anchor render comes first"); assert.equal(submits[1].headers["idempotency-key"], `${JOB}:1:1`);
  assert.equal(submits[0].body.image_urls.length, 1, "the anchor render has only the character");
  for (const sub of submits.slice(1)) { assert.equal(sub.body.image_urls.length, 2); assert.match(sub.body.image_urls[1], /anchor\.jpg/); assert.ok(sub.body.prompt.endsWith(ANCHOR_PROMPT)); }
  assert.deepEqual(joined, [[6, [0, 0, 0, 0, 0, 0.5]]], "hard cuts at the camera changes, one fade inside the long shot"); assert.deepEqual(muxed, [["joined.mp4", "original.mp4"]], "the person's own sound goes back on the joined picture");
  const done = sb.calls.find((c: any) => c.name === "studio_complete").args;
  assert.equal(done.p_outputs[0].piece_engine, "light"); assert.equal(done.p_outputs[0].pieces, 6); assert.equal(done.p_outputs[0].audio, "muxed_from_source");
  // settled on what the plan cost us ($11: 51 billed Light seconds plus the 4 s anchor) at the premium margin, which is
  // above 44 s x the per-second price and under the 968 reserved
  assert.equal(done.p_credits_charged, 855, "the long path is charged on its real plan, the anchor included");
  const plan = planLongPath(43.5, [6.9, 7.37, 9.7, 22.1], {});
  assert.equal(plan.engine, "light"); assert.equal(plan.usd, 11, "51 billed seconds (the fade overlap adds one) plus a 4 s anchor"); assert.ok(plan.other_usd > 15 && plan.other_usd < 17, `Seedance with its own anchor (${plan.other_usd})`);
  assert.deepEqual(plan.anchor, { piece: null, start: 13.9, end: 17.9 }); assert.equal(plan.anchor_usd, 0.8);
  assert.equal(planLongPath(43.5, [6.9, 7.37, 9.7, 22.1], { STUDIO_RECAST_ANCHOR: "longest" }).usd, 10.2, "the longest-piece anchor costs nothing extra: it is a piece of the video");
  assert.equal(planLongPath(43.5, [6.9, 7.37, 9.7, 22.1], { HIGGSFIELD_DISCOUNT: "0.15" }).usd, 9.35, "the account's Genjutsu discount lowers Light, not Seedance");
});

test("the long path by cost: many very short shots stay on Seedance, in up to 30 s pieces", async () => {
  const calls: any[] = [];
  const fetchFn: any = async (url: string, init: any = {}) => {
    calls.push({ url, method: init.method ?? "GET", headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    const res = (status: number, body: any, raw = false) => ({ ok: status < 300, status, text: async () => (raw ? body : JSON.stringify(body)), arrayBuffer: async () => body });
    if (init.method === "HEAD") return { ok: true, status: 200 };
    if (url === `${HF_BASE}/${LONG_ENDPOINT}`) { const n = calls.filter((c) => c.url === url).length; return res(200, { status: "queued", request_id: `piece_${n}` }); }
    const m = url.match(/\/requests\/(piece_\d+)\/status$/); if (m) return res(200, { status: "completed", video: { url: `https://cdn.example/${m[1]}.mp4` } });
    if (url.startsWith("https://cdn.example/piece_")) return res(200, Buffer.from("video"), true);
    throw new Error(`unexpected fetch ${url}`);
  };
  const { writeFile: wf } = await import("node:fs/promises");
  const cuts = Array.from({ length: 39 }, (_, i) => i + 1); // a cut every second: 40 one-second shots
  const sb = fakeSb(job(), { assets: [{ id: ASSET, user_id: ANN, kind: "video", status: "ready", object_key: `${ANN}/${ASSET}.mp4`, probe: { duration: 40 }, name: "fast.mp4" }] });
  const out = await runRecastJob(sb, deps(fetchFn, { sceneCuts: async () => cuts, prescale: async (_s: string, t: string) => { await wf(t, "piece"); }, concat: async (_f: string[], t: string) => { await wf(t, "j"); }, mux: async (_r: string, _s: string, t: string) => { await wf(t, "f"); }, probeSeconds: async () => 40 }), job({ options: { model: "light", seconds: 40, character: "noah", character_asset_id: null }, credits_reserved: 40 * 22 }));
  assert.equal(out, "done");
  const submits = calls.filter((c) => c.method === "POST");
  assert.ok(submits.length === 3 && submits.every((c) => c.url === `${HF_BASE}/${LONG_ENDPOINT}`), "the 4 s anchor and two Seedance pieces, all on Seedance (the still looks the way the pieces will)");
  assert.equal(submits[0].headers["idempotency-key"], `${JOB}:1:anchor`); assert.equal(submits[0].body.image_urls.length, 1); assert.equal(submits[1].body.image_urls.length, 2);
  assert.equal(submits[0].body.generate_audio, false); assert.equal(submits[0].body.resolution, "720p");
  assert.equal(sb.calls.find((c: any) => c.name === "studio_complete").args.p_outputs[0].piece_engine, "seedance");
});

test("the long path: shots, costs and the Seedance-only retry", () => {
  assert.deepEqual(shotPieces(12, []), [{ start: 0, end: 12 }]);
  assert.deepEqual(shotPieces(31, []), [{ start: 0, end: 10.33 }, { start: 10.33, end: 20.67 }, { start: 20.67, end: 31 }], "a long shot in even parts, leaving room for the fade-in overlap");
  assert.equal(shotPieces(29, []).length, 2); assert.equal(shotPieces(29.5, []).length, 3, "two 14.75 s halves plus a 0.5 s overlap would pass Light's 15 s");
  assert.deepEqual(shotPieces(10, [0.2, 5, 9.8]), [{ start: 0, end: 5 }, { start: 5, end: 10 }], "cuts at the very start or end are not shots");
  assert.equal(planLongPath(44, [], {}).engine, "light");
  assert.equal(planLongPath(44, [], {}, true).engine, "seedance", "after Light refused the clip, Seedance only");
  assert.equal(planLongPath(60, Array.from({ length: 14 }, (_, i) => (i + 1) * 4), {}).engine, "seedance", "more pieces than the platform runs together");
  const cheapSeed = planLongPath(20, [5, 10, 15], { HIGGSFIELD_SEEDANCE_DISCOUNT: "0.9" });
  assert.equal(cheapSeed.engine, "seedance", "the cheaper one wins when the discounts change");
});

test("a Light clip refused by Genjutsu is not moved to the dearer renderer on its own: refunded, with the high-capacity route offered at its price", async () => {
  const h = fakeHiggsfield([{ status: "failed" }]);
  const sb = fakeSb(job(), { assets: [{ id: ASSET, user_id: ANN, kind: "video", status: "ready", object_key: `${ANN}/${ASSET}.mp4`, probe: { duration: 15 }, name: "clip.mp4" }] });
  const out = await runRecastJob(sb, deps(h.fetchFn, { sceneCuts: async () => [] }), job({ options: { model: "light", seconds: 15, max_seconds: 15, character: "noah", character_asset_id: null }, credits_reserved: 240 }));
  assert.equal(out, "failed");
  assert.equal(sb.calls.find((c: any) => c.name === "studio_fail").args.p_reason, "light_refused");
  const offer = sb.calls.filter((c: any) => c.name === "studio_renew").at(-1).args.p_progress.offer;
  assert.equal(offer.engine, "seedance"); assert.ok(offer.credits > 240, "the dearer route costs more, and says so");
  assert.ok(!h.calls.some((c: any) => c.url.includes("seedance")), "nothing was sent to the dearer renderer");
});


test("real ffmpeg: a piece is cut from the middle of a clip, and two rendered pieces join into one track of the summed length", { skip: !hasFfmpeg() }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "recast-join-"));
  try {
    const src = join(dir, "src.mp4"), piece = join(dir, "piece.mp4"), a = join(dir, "a.mp4"), b = join(dir, "b.mp4"), out = join(dir, "out.mp4");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=360x640:rate=30", "-f", "lavfi", "-i", "sine=frequency=440", "-t", "6", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-c:a", "aac", "-shortest", src]);
    await prescaleSource(src, piece, 2.5, 3);
    const d = await probeSeconds(piece); assert.ok(Math.abs(d - 2.5) < 0.15, `a 2.5 s piece from second 3, got ${d}`);
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=720x1280:rate=24", "-t", "2", "-pix_fmt", "yuv420p", "-c:v", "libx264", a]);
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "smptebars=size=720x1280:rate=30", "-t", "3", "-pix_fmt", "yuv420p", "-c:v", "libx264", b]);
    await concatVideos([a, b], out);
    const total = await probeSeconds(out); assert.ok(Math.abs(total - 5) < 0.2, `2 s + 3 s joins to ${total}`);
    const st = await probeStream(out); assert.deepEqual([st.width, st.height, st.hasAudio], [720, 1280, false], "one picture track, 720 wide, sound added later");
  } finally { await rm(dir, { recursive: true, force: true }); }
});


test("cast: each person's character goes to the renderer in left-to-right order with words saying who plays whom", async () => {
  const PHOTO2 = "ffffffff-ffff-4fff-8fff-ffffffffffff";
  const h = fakeHiggsfield([{ status: "completed", video: { url: "https://cdn.example/out.mp4" } }]);
  const sb = fakeSb(job(), { assets: [{ id: ASSET, user_id: ANN, kind: "video", status: "ready", object_key: `${ANN}/${ASSET}.mp4`, probe: { duration: 8 }, name: "trio.mp4" }, { id: PHOTO, user_id: ANN, kind: "image", status: "ready", object_key: `${ANN}/${PHOTO}.jpg` }, { id: PHOTO2, user_id: ANN, kind: "image", status: "ready", object_key: `${ANN}/${PHOTO2}.jpg` }] });
  const cast = [{ character: null, character_asset_id: PHOTO2, label: "left, blue top" }, { character: "noah", character_asset_id: null, label: "middle" }, { character: null, character_asset_id: PHOTO, label: "right, cap" }];
  const out = await runRecastJob(sb, deps(h.fetchFn, { sceneCuts: async () => [] }), job({ tool: "recast", options: { model: "light", seconds: 8, character: null, character_asset_id: PHOTO2, cast }, credits_reserved: 8 * 22 }));
  assert.equal(out, "done");
  const submit = h.calls.find((c) => c.method === "POST");
  assert.deepEqual(submit.body.image_urls, [`https://signed/studio-uploads/${ANN}/${PHOTO2}.jpg`, "https://app.clone8.io/presets/noah.jpg", `https://signed/studio-uploads/${ANN}/${PHOTO}.jpg`], "one reference per person, in order");
  assert.match(submit.body.prompt, /reference image 1 plays: left, blue top; reference image 2 plays: middle; reference image 3 plays: right, cap\. .*Anyone not listed stays exactly as filmed/);
  assert.equal(sb.calls.find((c: any) => c.name === "studio_complete").args.p_outputs[0].cast, 3);
  assert.equal(castPrompt([{ label: "x" }]), "", "one person needs no words");
  assert.match(castPrompt([{ label: null }, { label: null }]), /reference image 2 is the second person from the left/, "a catalog trend has no descriptions: by position");
});

test("a trend the person brought is rendered from their clip, not the catalog, and long ones take the long path", async () => {
  const h = fakeHiggsfield([{ status: "completed", video: { url: "https://cdn.example/out.mp4" } }]);
  const sb = fakeSb(job());
  const out = await runRecastJob(sb, deps(h.fetchFn, { sceneCuts: async () => [] }), job({ tool: "trend", options: { model: "light", seconds: 15, max_seconds: 15, trend_id: null, trend_name: "Car 24", character: "noah", character_asset_id: null } }));
  assert.equal(out, "done");
  assert.ok(!h.calls.some((c) => c.method === "HEAD" && /\/trends\//.test(c.url)), "no catalog clip is looked up");
  assert.equal(h.calls.find((c) => c.method === "POST").url, `${HF_BASE}/${MODELS.light}`, "a short single-shot brought trend stays on Genjutsu");
  assert.equal(chooseEngine("trend", "light", 40, []), "seedance");
});

test("the long path stops paying for the other pieces when one is refused", async () => {
  const calls: any[] = [];
  const fetchFn: any = async (url: string, init: any = {}) => {
    calls.push({ url, method: init.method ?? "GET" });
    const res = (status: number, body: any) => ({ ok: status < 300, status, text: async () => JSON.stringify(body), arrayBuffer: async () => body });
    if (init.method === "HEAD") return { ok: true, status: 200 };
    if (init.method === "POST" && (url === `${HF_BASE}/${LONG_ENDPOINT}` || /genjutsu-light\//.test(url))) { const n = calls.filter((c) => c.method === "POST").length; return res(200, { status: "queued", request_id: `piece_${n}` }); }
    if (/\/requests\/piece_[34]\/status$/.test(url)) return res(200, { status: "in_progress" });
    if (/\/requests\/piece_[34]\/cancel$/.test(url)) return res(200, { status: "cancelled" });
    if (url.endsWith("/requests/piece_1/status")) return res(200, { status: "in_progress" });
    if (url.endsWith("/requests/piece_2/status")) return res(200, { status: "failed", error: "Generation failed" });
    if (url.endsWith("/requests/piece_1/cancel")) return res(200, { status: "cancelled" });
    throw new Error(`unexpected fetch ${url}`);
  };
  const { writeFile: wf } = await import("node:fs/promises");
  const sb = fakeSb(job(), { assets: [{ id: ASSET, user_id: ANN, kind: "video", status: "ready", object_key: `${ANN}/${ASSET}.mp4`, probe: { duration: 50 }, name: "long.mp4" }] });
  const out = await runRecastJob(sb, deps(fetchFn, { env: { ...ENV, STUDIO_RECAST_ANCHOR: "off" }, sceneCuts: async () => [], prescale: async (_s: string, t: string) => { await wf(t, "piece"); } }), job({ attempts: 3, options: { model: "light", seconds: 50, character: "noah", character_asset_id: null }, credits_reserved: 50 * 22 }));
  assert.equal(out, "failed");
  assert.ok(calls.some((c) => c.method === "POST" && c.url.endsWith("/requests/piece_1/cancel")), "the piece still rendering is cancelled");
  assert.equal(sb.calls.at(-1).args.p_reason, "light_refused", "a refused Light piece offers the high-capacity route");
});

test("a long-path piece that fails with no reason is sent again, alone, before the job gives up (Oct 31: identical files went through minutes later)", async () => {
  const calls: any[] = [];
  const fetchFn: any = async (url: string, init: any = {}) => {
    calls.push({ url, method: init.method ?? "GET" });
    const res = (status: number, body: any) => ({ ok: status < 300, status, text: async () => JSON.stringify(body), arrayBuffer: async () => body });
    if (init.method === "HEAD") return { ok: true, status: 200 };
    if (init.method === "POST" && (url === `${HF_BASE}/${LONG_ENDPOINT}` || /genjutsu-light\//.test(url))) { const n = calls.filter((c) => c.method === "POST").length; return res(200, { status: "queued", request_id: `piece_${n}` }); }
    if (url.endsWith("/requests/piece_1/status")) return res(200, { status: "in_progress" });
    if (url.endsWith("/requests/piece_2/status")) return res(200, { status: "failed", error: "Generation failed" });
    if (/\/cancel$/.test(url)) return res(200, { status: "cancelled" });
    throw new Error(`unexpected fetch ${url}`);
  };
  const { writeFile: wf } = await import("node:fs/promises");
  const sb = fakeSb(job(), { assets: [{ id: ASSET, user_id: ANN, kind: "video", status: "ready", object_key: `${ANN}/${ASSET}.mp4`, probe: { duration: 50 }, name: "long.mp4" }] });
  const out = await runRecastJob(sb, deps(fetchFn, { env: { ...ENV, STUDIO_RECAST_ANCHOR: "off" }, sceneCuts: async () => [], prescale: async (_s: string, t: string) => { await wf(t, "piece"); } }), job({ attempts: 1, options: { model: "light", seconds: 50, cast: [{ label: "1", character: "noah" }, { label: "2", character: "maya" }], character: "noah", character_asset_id: null }, credits_reserved: 50 * 22 }));
  assert.equal(out, "requeued", "not failed: the next attempt sends that piece again");
  assert.equal(sb.calls.at(-1).args.p_reason, "recast_failed"); assert.equal(sb.calls.at(-1).args.p_retry, true);
  assert.ok(!calls.some((c) => c.url.endsWith("/requests/piece_1/cancel")), "the piece still rendering keeps rendering");
  const pieces = sb.calls.filter((c: any) => c.name === "studio_renew" && c.args.p_progress?.pieces).at(-1)?.args.p_progress.pieces;
  assert.equal(pieces[1].request_id, null, "only the failed piece is cleared"); assert.equal(pieces[0].request_id, "piece_1");
  assert.equal(isGenericFailure({ status: "failed", error: "Generation failed" }), true);
  assert.equal(isGenericFailure({ status: "failed", error: "Content policy violation: faces" }), false);
});

test("a long-path job that stopped half way through sending sends only the pieces still missing", async () => {
  const calls: any[] = [];
  const LIGHT = `${HF_BASE}/${endpointFor("swap", "light")}`;
  const fetchFn: any = async (url: string, init: any = {}) => {
    calls.push({ url, method: init.method ?? "GET" });
    const res = (status: number, body: any, raw = false) => ({ ok: status < 300, status, text: async () => (raw ? body : JSON.stringify(body)), arrayBuffer: async () => body });
    if (init.method === "HEAD") return { ok: true, status: 200 };
    if (url === LIGHT) return res(200, { status: "queued", request_id: "piece_new" });
    const m = url.match(/\/requests\/(piece_\w+)\/status$/); if (m) return res(200, { status: "completed", video: { url: `https://cdn.example/${m[1]}.mp4` } });
    if (url.startsWith("https://cdn.example/")) return res(200, Buffer.from("video"), true);
    throw new Error(`unexpected fetch ${url}`);
  };
  const { writeFile: wf } = await import("node:fs/promises");
  const sb = fakeSb(job(), { assets: [{ id: ASSET, user_id: ANN, kind: "video", status: "ready", object_key: `${ANN}/${ASSET}.mp4`, probe: { duration: 30 }, name: "two.mp4" }] });
  const half = { engine: "seedance", piece_engine: "light", submitted_at: new Date().toISOString(), pieces: [{ start: 0, end: 15, request_id: "piece_old", input_key: "k1", engine: "light" }, { start: 15, end: 30, request_id: null, input_key: null, engine: "light" }] };
  const out = await runRecastJob(sb, deps(fetchFn, { env: { ...ENV, STUDIO_RECAST_ANCHOR: "off" }, sceneCuts: async () => [15], prescale: async (_s: string, t: string) => { await wf(t, "piece"); }, join: async (f: string[], _b: number[], t: string) => { assert.equal(f.length, 2); await wf(t, "j"); }, concat: async (f: string[], t: string) => { assert.equal(f.length, 2); await wf(t, "j"); }, mux: async (_r: string, _s: string, t: string) => { await wf(t, "f"); }, probeSeconds: async () => 30 }), job({ tool: "swap", attempts: 2, progress: half, options: { model: "light", seconds: 30, character: "noah", character_asset_id: null }, credits_reserved: 30 * 22 }));
  assert.equal(out, "done");
  assert.equal(calls.filter((c) => c.method === "POST").length, 1, "only the missing piece is sent; the first is not paid for twice");
});

test("joins inside a shot move to the calmest moment nearby and overlap for a fade; joins on camera changes stay hard cuts", () => {
  // a 30 s single shot split in three; the picture is busy around 10 s and 20 s and still at 9 s and 21.5 s
  const motion: Array<[number, number]> = Array.from({ length: 301 }, (_, i) => { const t = i / 10; return [t, Math.abs(t - 9) < 0.3 || Math.abs(t - 21.5) < 0.3 ? 0.001 : 0.2]; });
  const out = refineJoins([{ start: 0, end: 10 }, { start: 10, end: 20 }, { start: 20, end: 30 }], [], motion, 15);
  assert.deepEqual(out.map((p) => [p.start, p.end, p.blend]), [[0, 9], [8.5, 21.5], [21, 30]].map(([a, b], i) => [a, b, i ? JOIN_OVERLAP : 0]));
  for (const p of out) assert.ok(p.end - p.start <= 15 && p.end - p.start >= 4, JSON.stringify(p));
  const cut = refineJoins([{ start: 0, end: 7 }, { start: 7, end: 14 }], [7], motion, 15);
  assert.deepEqual(cut.map((p) => [p.start, p.end, p.blend]), [[0, 7, 0], [7, 14, 0]], "a join on a camera change is left alone");
  const flat = refineJoins([{ start: 0, end: 10 }, { start: 10, end: 20 }], [], [], 15);
  assert.deepEqual(flat.map((p) => [p.start, p.end, p.blend]), [[0, 10, 0], [9.5, 20, JOIN_OVERLAP]], "without motion data the join stays, still faded");
});

test("the character reference: off by setting, and never with several people", async () => {
  const LIGHT = `${HF_BASE}/${endpointFor("swap", "light")}`;
  const run = async (env: any, cast: any) => {
    const calls: any[] = [];
    const fetchFn: any = async (url: string, init: any = {}) => {
      calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : undefined });
      const res = (status: number, body: any, raw = false) => ({ ok: status < 300, status, text: async () => (raw ? body : JSON.stringify(body)), arrayBuffer: async () => body });
      if (init.method === "HEAD") return { ok: true, status: 200 };
      if (url === LIGHT) { const n = calls.filter((c) => c.method === "POST").length; return res(200, { status: "queued", request_id: `piece_${n}` }); }
      const m = url.match(/\/requests\/(piece_\d+)\/status$/); if (m) return res(200, { status: "completed", video: { url: `https://cdn.example/${m[1]}.mp4` } });
      if (url.startsWith("https://cdn.example/")) return res(200, Buffer.from("video"), true);
      if (/presets|signed/.test(url)) return res(200, {});
      throw new Error(`unexpected fetch ${url}`);
    };
    const { writeFile: wf } = await import("node:fs/promises");
    const sb = fakeSb(job(), { assets: [{ id: ASSET, user_id: ANN, kind: "video", status: "ready", object_key: `${ANN}/${ASSET}.mp4`, probe: { duration: 24 }, name: "two.mp4" }, { id: PHOTO, user_id: ANN, kind: "image", status: "ready", object_key: `${ANN}/${PHOTO}.jpg` }] });
    const out = await runRecastJob(sb, deps(fetchFn, { env: { ...ENV, ...env }, sceneCuts: async () => [12], prescale: async (_s: string, t: string) => { await wf(t, "p"); }, concat: async (_f: string[], t: string) => { await wf(t, "j"); }, probeSeconds: async () => 24 }), job({ tool: "swap", options: { model: "light", seconds: 24, character: "noah", character_asset_id: null, ...(cast ? { cast } : {}) }, credits_reserved: 24 * 22 }));
    assert.equal(out, "done");
    return calls.filter((c) => c.method === "POST").map((c) => c.body.image_urls.length);
  };
  assert.deepEqual(await run({}, null), [1, 2, 2], "on by default (short): a 4 s anchor render first, then both pieces at once with its still");
  assert.deepEqual(await run({ STUDIO_RECAST_ANCHOR: "longest" }, null), [1, 2], "the old way: the longest piece renders first, the other gets its still");
  assert.deepEqual(await run({ STUDIO_RECAST_ANCHOR: "off" }, null), [1, 1]);
  assert.deepEqual(await run({}, [{ character: "noah", character_asset_id: null }, { character: null, character_asset_id: PHOTO }]), [2, 2], "two people: no extra still");
});

test("the short anchor: a piece near the floor is the anchor itself (nothing extra rendered); a restart polls the anchor already paid for; the piece length setting", async () => {
  const LIGHT = `${HF_BASE}/${endpointFor("swap", "light")}`;
  const { writeFile: wf } = await import("node:fs/promises");
  const mk = () => {
    const calls: any[] = [];
    const fetchFn: any = async (url: string, init: any = {}) => {
      calls.push({ url, method: init.method ?? "GET", headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
      const res = (status: number, body: any, raw = false) => ({ ok: status < 300, status, text: async () => (raw ? body : JSON.stringify(body)), arrayBuffer: async () => body });
      if (init.method === "HEAD") return { ok: true, status: 200 };
      if (url === LIGHT) { const n = calls.filter((c) => c.method === "POST").length; return res(200, { status: "queued", request_id: `piece_${n}` }); }
      const m = url.match(/\/requests\/(piece_\w+)\/status$/); if (m) return res(200, { status: "completed", video: { url: `https://cdn.example/${m[1]}.mp4` } });
      if (url.startsWith("https://cdn.example/")) return res(200, Buffer.from("video"), true);
      throw new Error(`unexpected fetch ${url}`);
    };
    return { calls, fetchFn };
  };
  // 24 s with a cut at 4.5 s: the 4.5 s opening shot is the anchor itself, so nothing extra is rendered or charged
  {
    const { calls, fetchFn } = mk(); const prescales: any[] = [];
    const sb = fakeSb(job(), { assets: [{ id: ASSET, user_id: ANN, kind: "video", status: "ready", object_key: `${ANN}/${ASSET}.mp4`, probe: { duration: 24 }, name: "two.mp4" }] });
    const out = await runRecastJob(sb, deps(fetchFn, { sceneCuts: async () => [4.5], prescale: async (_s: string, t: string, max?: number, start?: number) => { prescales.push([start ?? 0, max]); await wf(t, "p"); }, join: async (_f: string[], _b: number[], t: string) => { await wf(t, "j"); }, concat: async (_f: string[], t: string) => { await wf(t, "j"); }, probeSeconds: async () => 24 }), job({ tool: "swap", options: { model: "light", seconds: 24, character: "noah", character_asset_id: null }, credits_reserved: 24 * 22 }));
    assert.equal(out, "done");
    const submits = calls.filter((c) => c.method === "POST");
    assert.deepEqual(submits.map((c) => c.body.image_urls.length), [1, 2, 2], "the opening shot renders first; its still goes to the two halves of the long shot, sent together");
    assert.equal(submits[0].headers["idempotency-key"], `${JOB}:1:1`); assert.deepEqual(prescales[0], [0, 4.5]);
    assert.equal(planLongPath(24, [4.5], {}).anchor_usd, 0, "no extra render, nothing extra on the quote");
  }
  // a restart after the anchor render was sent: it is polled, never paid for twice, and the pieces then go out with its still
  {
    const { calls, fetchFn } = mk();
    const sb = fakeSb(job(), { assets: [{ id: ASSET, user_id: ANN, kind: "video", status: "ready", object_key: `${ANN}/${ASSET}.mp4`, probe: { duration: 30 }, name: "two.mp4" }] });
    const progress = { engine: "seedance", piece_engine: "light", submitted_at: new Date().toISOString(), anchor_request: "piece_old", anchor_seconds: 4, anchor_engine: "light", pending_spend: { piece_old: { usd: 0.8, priced: "table" } }, pieces: [{ start: 0, end: 15, request_id: null, input_key: null, engine: "light" }, { start: 15, end: 30, request_id: null, input_key: null, engine: "light" }] };
    const out = await runRecastJob(sb, deps(fetchFn, { sceneCuts: async () => [15], prescale: async (_s: string, t: string) => { await wf(t, "p"); }, join: async (_f: string[], _b: number[], t: string) => { await wf(t, "j"); }, concat: async (_f: string[], t: string) => { await wf(t, "j"); }, probeSeconds: async () => 30 }), job({ tool: "swap", attempts: 2, progress, options: { model: "light", seconds: 30, character: "noah", character_asset_id: null }, credits_reserved: 30 * 22 }));
    assert.equal(out, "done");
    const submits = calls.filter((c) => c.method === "POST");
    assert.deepEqual(submits.map((c) => [c.headers["idempotency-key"], c.body.image_urls.length]), [[`${JOB}:2:1`, 2], [`${JOB}:2:2`, 2]], "no second anchor: both pieces go out with the still of the one already rendered");
    assert.ok(calls.some((c) => /piece_old\/status/.test(c.url)), "the anchor already sent is polled");
    const last = sb.calls.filter((c: any) => c.name === "studio_renew").at(-1).args.p_progress; assert.deepEqual(last.pending_spend, {}, "the anchor's spend is booked with the rest");
  }
  // the plan: where the anchor comes from, and the piece length setting (shorter pieces finish sooner, with more fades)
  assert.deepEqual(planAnchor([{ start: 0, end: 10 }, { start: 10, end: 20 }], "short"), { piece: null, start: 3, end: 7 }, "no piece near the floor: a 4 s window in the middle of the longest");
  assert.deepEqual(planAnchor([{ start: 0, end: 5 }, { start: 5, end: 20 }], "short"), { piece: 0 }); assert.deepEqual(planAnchor([{ start: 0, end: 5 }, { start: 5, end: 20 }], "longest"), { piece: 1 });
  assert.equal(planAnchor([{ start: 0, end: 5 }], "short"), null, "one piece needs no anchor"); assert.equal(planAnchor([{ start: 0, end: 2 }, { start: 2, end: 20 }], "off"), null);
  assert.equal(shotPieces(27, [], lightPieceMax({ STUDIO_LIGHT_PIECE_SECONDS: "8" }) - JOIN_OVERLAP).length, 4, "27 s in four pieces of about 7 s instead of two of 13.5");
  assert.equal(lightPieceMax({ STUDIO_LIGHT_PIECE_SECONDS: "3" }), 6, "never under 6 s: a piece must clear the 4 s floor and the fade"); assert.equal(lightPieceMax({ STUDIO_LIGHT_PIECE_SECONDS: "40" }), 15); assert.equal(lightPieceMax({}), 15);
  assert.equal(planLongPath(27, [], { STUDIO_LIGHT_PIECE_SECONDS: "8" }).pieces.length, 4);
});


test("retries: a renderer that timed out or was busy goes again on the same engine; only a plain refusal moves route", async () => {
  assert.equal(isTransientFailure({ status: "failed", error: "Generation took too long to complete. Please try again later." }), true);
  assert.equal(isTransientFailure({ error: "Service temporarily unavailable" }), true);
  assert.equal(isTransientFailure({ error: "Too many requests" }), true);
  assert.equal(isTransientFailure({ status: "failed" }), false, "a bare failure is the clip being refused");
  assert.equal(isTransientFailure({ error: "Generation failed" }), false);
  // the kid's swap on Oct 30: Light timed out, and the old code moved it to Seedance at 2.7x the cost
  const h = fakeHiggsfield([{ status: "failed", error: "Generation took too long to complete. Please try again later." }]);
  const sb = fakeSb(job(), { assets: [{ id: ASSET, user_id: ANN, kind: "video", status: "ready", object_key: `${ANN}/${ASSET}.mp4`, probe: { duration: 4.4 }, name: "dance.mp4" }] });
  const out = await runRecastJob(sb, deps(h.fetchFn, { sceneCuts: async () => [], probeSeconds: async () => 4.4 }), job({ tool: "swap", options: { model: "light", seconds: 5, character: "noah", character_asset_id: null }, credits_reserved: 80 }));
  assert.equal(out, "requeued");
  const renewed = sb.calls.filter((c: any) => c.name === "studio_renew").at(-1).args.p_progress;
  assert.notEqual(renewed.engine, "seedance"); assert.equal(renewed.seedance_only, undefined, "same engine, same price"); assert.match(renewed.note, /busy/);
  assert.equal(renewed.request_id, null, "a fresh request on the next attempt");
});

test("a retry forced onto Seedance must pay for itself: the cheaper plan when it fits, a refund when nothing does", async () => {
  // 80 credits at the lowest net price a credit sells for, less the 20% minimum margin: about $1.03 to spend
  const ceiling = retryCeilingUsd(80, 0.016089);
  assert.ok(ceiling > 1 && ceiling < 1.05);
  assert.equal(retryCeilingUsd(80, null), Infinity, "no price known: no cap");
  const LIGHT = `${HF_BASE}/${endpointFor("swap", "light")}`, LONG = `${HF_BASE}/${LONG_ENDPOINT}`;
  const run = async (credits: number) => {
    const calls: any[] = [];
    const fetchFn: any = async (url: string, init: any = {}) => {
      calls.push({ url, method: init.method ?? "GET" });
      const res = (status: number, body: any, raw = false) => ({ ok: status < 300, status, text: async () => (raw ? body : JSON.stringify(body)), arrayBuffer: async () => body });
      if (init.method === "HEAD") return { ok: true, status: 200 };
      if (url === LIGHT || url === LONG) return res(200, { status: "queued", request_id: "piece_1" });
      if (/\/requests\/piece_1\/status$/.test(url)) return res(200, { status: "completed", video: { url: "https://cdn.example/piece_1.mp4" } });
      if (url === "https://cdn.example/piece_1.mp4") return res(200, Buffer.from("video"), true);
      throw new Error(`unexpected fetch ${url}`);
    };
    const { writeFile: wf } = await import("node:fs/promises");
    const sb = fakeSb(job(), { assets: [{ id: ASSET, user_id: ANN, kind: "video", status: "ready", object_key: `${ANN}/${ASSET}.mp4`, probe: { duration: 4.4 }, name: "dance.mp4" }] });
    const d = deps(fetchFn, { sceneCuts: async () => [], prescale: async (_s: string, t: string) => { await wf(t, "piece"); }, pad: async (_s: string, t: string) => { await wf(t, "p"); }, trim: async (_s: string, t: string) => { await wf(t, "t"); }, join: async (_f: string[], _b: number[], t: string) => { await wf(t, "j"); }, concat: async (_f: string[], t: string) => { await wf(t, "j"); }, mux: async (_r: string, _s: string, t: string) => { await wf(t, "f"); }, probeSeconds: async () => 4.4 });
    const out = await runRecastJob(sb, d, job({ tool: "swap", options: { model: "light", seconds: 5, character: "noah", character_asset_id: null }, credits_reserved: credits, attempts: 2, progress: { engine: "seedance", seedance_only: true } }));
    return { out, posts: calls.filter((c) => c.method === "POST").map((c) => c.url), sb };
  };
  const fits = await run(80);
  assert.equal(fits.out, "done");
  assert.ok(fits.posts.length > 0 && fits.posts.every((u) => u === LIGHT), "Seedance (about $2.30) is over budget, so the clip goes to Light (about $0.50)");
  const none = await run(5);
  assert.notEqual(none.out, "done");
  assert.equal(none.posts.length, 0, "nothing is sent when even the cheaper plan would lose money");
  assert.ok(none.sb.calls.some((c: any) => c.name === "studio_fail"), "the job fails and the reserved credits are refunded");
});


test("the long path: a piece the renderer timed out on is sent again on its own; the others keep rendering", async () => {
  const LIGHT = `${HF_BASE}/${endpointFor("swap", "light")}`;
  const calls: any[] = [];
  const fetchFn: any = async (url: string, init: any = {}) => {
    calls.push({ url, method: init.method ?? "GET" });
    const res = (status: number, body: any, raw = false) => ({ ok: status < 300, status, text: async () => (raw ? body : JSON.stringify(body)), arrayBuffer: async () => body });
    if (init.method === "HEAD") return { ok: true, status: 200 };
    if (url === LIGHT) { const n = calls.filter((c) => c.method === "POST").length; return res(200, { status: "queued", request_id: `piece_${n}` }); }
    if (/piece_2\/status$/.test(url)) return res(200, { status: "failed", error: "Generation took too long to complete. Please try again later." });
    if (/piece_\d+\/status$/.test(url)) return res(200, { status: "in_progress" });
    throw new Error(`unexpected fetch ${url}`);
  };
  const { writeFile: wf } = await import("node:fs/promises");
  const sb = fakeSb(job(), { assets: [{ id: ASSET, user_id: ANN, kind: "video", status: "ready", object_key: `${ANN}/${ASSET}.mp4`, probe: { duration: 20 }, name: "long.mp4" }] });
  const out = await runRecastJob(sb, deps(fetchFn, { sceneCuts: async () => [], prescale: async (_s: string, t: string) => { await wf(t, "piece"); }, env: { ...ENV, STUDIO_RECAST_ANCHOR: "off" } }), job({ tool: "swap", options: { model: "light", seconds: 20, character: "noah", character_asset_id: null }, credits_reserved: 20 * 22 }));
  assert.equal(out, "requeued", "not failed: nothing is refunded and nothing already paid for is thrown away");
  const pieces = sb.calls.filter((c: any) => c.name === "studio_renew").at(-1).args.p_progress.pieces;
  assert.equal(pieces.length, 2);
  assert.equal(pieces[0].request_id, "piece_1", "the healthy piece keeps its request");
  assert.equal(pieces[1].request_id, null, "only the timed-out piece is sent again");
  assert.ok(!calls.some((c) => /\/cancel$/.test(c.url)), "nothing is cancelled");
});


test("busy after every retry: refunded as renderer_busy, with the high-capacity route offered", async () => {
  const h = fakeHiggsfield([{ status: "failed", error: "Generation took too long to complete. Please try again later." }]);
  const sb = fakeSb(job(), { assets: [{ id: ASSET, user_id: ANN, kind: "video", status: "ready", object_key: `${ANN}/${ASSET}.mp4`, probe: { duration: 4.4 }, name: "dance.mp4" }] });
  const out = await runRecastJob(sb, deps(h.fetchFn, { sceneCuts: async () => [], probeSeconds: async () => 4.4 }), job({ tool: "swap", attempts: 3, options: { model: "light", seconds: 5, character: "noah", character_asset_id: null }, credits_reserved: 80 }));
  assert.equal(out, "failed");
  assert.equal(sb.calls.find((c: any) => c.name === "studio_fail").args.p_reason, "renderer_busy");
  const p = sb.calls.filter((c: any) => c.name === "studio_renew").at(-1).args.p_progress;
  assert.ok(p.offer.credits > 80); assert.ok(!p.spend_usd, "Higgsfield does not bill a failed request, so the attempt cost us nothing");
});

test("the high-capacity route, once the person picks it: priced on the quote, sent to Seedance from the start", async () => {
  const video = { kind: "video", probe: { duration: 4.4 } };
  const std = quote("swap", { model: "light", character: "noah" }, video), high = quote("swap", { model: "light", character: "noah", engine: "seedance" }, video);
  assert.equal(high.options.engine, "seedance"); assert.equal(std.options.engine, undefined);
  assert.ok(high.credits > std.credits * 1.5, `the dearer route is priced as such (${std.credits} vs ${high.credits})`);
  assert.equal(quote("swap", { model: "full", character: "noah", engine: "seedance" }, video).options.engine, undefined, "only Light has the option");
  const posts: string[] = [];
  const fetchFn: any = async (url: string, init: any = {}) => {
    if (init.method === "POST") posts.push(url);
    const res = (status: number, body: any, raw = false) => ({ ok: status < 300, status, text: async () => (raw ? body : JSON.stringify(body)), arrayBuffer: async () => body });
    if (init.method === "HEAD") return { ok: true, status: 200 };
    if (init.method === "POST") return res(200, { status: "queued", request_id: "piece_1" });
    if (/piece_1\/status$/.test(url)) return res(200, { status: "completed", video: { url: "https://cdn.example/piece_1.mp4" } });
    if (url === "https://cdn.example/piece_1.mp4") return res(200, Buffer.from("video"), true);
    throw new Error(`unexpected fetch ${url}`);
  };
  const { writeFile: wf } = await import("node:fs/promises");
  const sb = fakeSb(job(), { assets: [{ id: ASSET, user_id: ANN, kind: "video", status: "ready", object_key: `${ANN}/${ASSET}.mp4`, probe: { duration: 4.4 }, name: "dance.mp4" }] });
  const out = await runRecastJob(sb, deps(fetchFn, { sceneCuts: async () => [], prescale: async (_s: string, t: string) => { await wf(t, "piece"); }, concat: async (_f: string[], t: string) => { await wf(t, "j"); }, join: async (_f: string[], _b: number[], t: string) => { await wf(t, "j"); }, mux: async (_r: string, _s: string, t: string) => { await wf(t, "f"); }, probeSeconds: async () => 4.4 }), job({ tool: "swap", options: high.options, credits_reserved: high.credits }));
  assert.equal(out, "done");
  assert.ok(posts.length && posts.every((u) => u === `${HF_BASE}/${LONG_ENDPOINT}`), "straight to the high-capacity renderer, no Light attempt first");
  assert.ok(sb.calls.find((c: any) => c.name === "studio_complete").args.p_credits_charged <= high.credits, "never more than the price on the button");
});

test("spend is what Higgsfield charges: its estimate is held when a request is sent and booked only when it completes", async () => {
  const lastProgress = (sb: any) => sb.calls.filter((c: any) => c.name === "studio_renew").at(-1).args.p_progress;
  const seen: any[] = [];
  const estimateUsd = async (path: string, body: any) => { seen.push([path, body]); return 1.234; };
  // held at the estimate while it renders, booked at the estimate when it completes
  const h = fakeHiggsfield([{ status: "in_progress" }, { status: "completed", video: { url: "https://cdn.example/out.mp4" } }]);
  const sb = fakeSb(job());
  assert.equal(await runRecastJob(sb, deps(h.fetchFn, { estimateUsd }), job()), "done");
  assert.equal(seen.length, 1); assert.equal(`${HF_BASE}/${seen[0][0]}`, h.calls.find((c) => c.method === "POST").url);
  assert.deepEqual(seen[0][1], h.calls.find((c) => c.method === "POST").body, "the estimate is asked for the exact body that is sent");
  const held = sb.calls.find((c: any) => c.name === "studio_renew" && c.args.p_progress.pending_spend?.req_1).args.p_progress;
  assert.deepEqual(held.pending_spend.req_1, { usd: 1.234, priced: "estimate" }); assert.ok(!held.spend_usd, "nothing is booked before it completes");
  const booked = lastProgress(sb);
  assert.equal(booked.spend_usd, 1.234); assert.equal(booked.spend_priced, "estimate"); assert.deepEqual(booked.pending_spend, {});
  // a charge reported on the finished request wins over the estimate
  const billed = fakeHiggsfield([{ status: "completed", video: { url: "https://cdn.example/out.mp4" }, cost: { usd: "0.98" } }]);
  const sbb = fakeSb(job());
  assert.equal(await runRecastJob(sbb, deps(billed.fetchFn, { estimateUsd }), job()), "done");
  assert.equal(lastProgress(sbb).spend_usd, 0.98); assert.equal(lastProgress(sbb).spend_priced, "billed");
  // no estimate: the rate table holds it instead
  const t = fakeHiggsfield([{ status: "completed", video: { url: "https://cdn.example/out.mp4" } }]);
  const sbt = fakeSb(job());
  assert.equal(await runRecastJob(sbt, deps(t.fetchFn), job()), "done");
  assert.equal(lastProgress(sbt).spend_priced, "table"); assert.ok(lastProgress(sbt).spend_usd > 0);
  // a failed request is free
  const f = fakeHiggsfield([{ status: "failed" }]);
  const sbf = fakeSb(job({ attempts: 2 }));
  assert.equal(await runRecastJob(sbf, deps(f.fetchFn, { estimateUsd }), job({ attempts: 2 })), "failed");
  assert.ok(!sbf.calls.filter((c: any) => c.name === "studio_renew").some((c: any) => c.args.p_progress.spend_usd), "nothing booked for a failed render");
});

test("the estimate endpoint: same path under /estimate, usd read as a number, never throws", async () => {
  const calls: any[] = [];
  const ok: any = async (url: string, init: any) => { calls.push([url, init.method, JSON.parse(init.body)]); return { ok: true, status: 200, text: async () => JSON.stringify({ usd: "2.3125" }) }; };
  assert.equal(await estimateRequestUsd({ fetch: ok, env: { HIGGSFIELD_API_KEY: "id:secret" } }, "higgsfield/genjutsu-light/motion-transfer/v1.0", { a: 1 }), 2.3125);
  assert.deepEqual(calls[0], [`${HF_BASE}/estimate/higgsfield/genjutsu-light/motion-transfer/v1.0`, "POST", { a: 1 }]);
  const bad: any = async () => ({ ok: false, status: 404, text: async () => "{}" });
  assert.equal(await estimateRequestUsd({ fetch: bad, env: { HIGGSFIELD_API_KEY: "id:secret" } }, "x", {}), null);
  const odd: any = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ credits: 4 }) });
  assert.equal(await estimateRequestUsd({ fetch: odd, env: { HIGGSFIELD_API_KEY: "id:secret" } }, "x", {}), null);
  assert.equal(await estimateRequestUsd({ fetch: ok, env: { HIGGSFIELD_API_KEY: "id:secret", STUDIO_HF_ESTIMATE: "off" } }, "x", {}), null, "it can be switched off");
  assert.equal(billedUsdOf({ status: "completed" }), null); assert.equal(billedUsdOf({ cost: { usd: 1.5 } }), 1.5); assert.equal(billedUsdOf({ usd: "0" }), 0);
});

test("one person in a group: Recast and Trends keep who changes, like Swap; a cast (a character each) ignores it", () => {
  const video = { kind: "video", probe: { duration: 8 } };
  const r = quote("recast", { model: "light", character: "noah", targets: ["Black cap, gray jacket, left", " "] }, video);
  assert.deepEqual(r.options.targets, ["Black cap, gray jacket, left"]);
  const s = quote("swap", { model: "light", character: "noah", targets: ["Short dark hair, right"] }, video);
  assert.deepEqual(s.options.targets, ["Short dark hair, right"]);
  const each = quote("recast", { model: "light", cast: [{ character: "noah", label: "a" }, { character: "maya", label: "b" }], targets: ["a"] }, video);
  assert.equal(each.options.targets, undefined);
  assert.equal(quote("recast", { model: "light", character: "noah" }, video).options.targets, undefined, "nobody picked: everyone");
});

// Dec 15 2026 (docs/trendjack/REMAKE_DRIFT.md): renders come back a different length from what was sent. Light pads up to a
// whole second (silent, moving frames); the full model returns the clip a little short, playing faster. Laid under the
// person's own sound as they came, later pieces played up to ~1 s late. Every render is now brought back to what was sent.
test("a full render that comes back short has its picture stretched back before the person's sound goes under it", async () => {
  const h = fakeHiggsfield([{ status: "completed", video: { url: "https://cdn.example/out.mp4" } }]);
  const sb = fakeSb(job());
  const fits: any[] = [], mux: any[] = [];
  const { writeFile: wf } = await import("node:fs/promises");
  const d = deps(h.fetchFn, {
    probeSeconds: async (p: string) => (p.endsWith("raw.mp4") ? 19.7 : 20),
    fit: async (s: string, t: string, secs: number, keep?: boolean) => { fits.push([s.split("/").pop(), secs, !!keep]); await wf(t, "fit"); },
    mux: async (r: string, _s: string, t: string) => { mux.push(r.split("/").pop()); await wf(t, "muxed"); },
  });
  assert.equal(await runRecastJob(sb, d, job()), "done");
  assert.deepEqual(fits, [["raw.mp4", 20, false]], "the 19.7 s picture is brought to the 20 s that was sent, without sound");
  assert.deepEqual(mux, ["raw-fit.mp4"], "and it is the fitted picture that gets the person's sound");
});

test("a Light render padded past what was sent is cut back, keeping its own sound; one of the right length is left alone", async () => {
  for (const [rendered, expect] of [[16.0, [["raw.mp4", 15, true]]], [15.02, []]] as const) {
    const h = fakeHiggsfield([]);
    const options = { model: "light", seconds: 15, max_seconds: 15, character: null, character_asset_id: PHOTO };
    const sb = fakeSb(job({ options, credits_reserved: 45 }));
    const fits: any[] = [];
    const d = deps(h.fetchFn, { probeSeconds: async () => rendered, sceneCuts: async () => [], fit: async (s: string, t: string, secs: number, keep?: boolean) => { fits.push([s.split("/").pop(), secs, !!keep]); await (await import("node:fs/promises")).writeFile(t, "fit"); } });
    assert.equal(await runRecastJob(sb, d, job({ options, credits_reserved: 45 })), "done");
    assert.deepEqual(fits, expect, `rendered ${rendered} s for a 15 s window (tolerance ${FIT_TOLERANCE} s)`);
  }
});

test("fitClip: a long render is cut back with its sound, a slightly short one stretched, a much shorter one held (real ffmpeg)", async () => {
  const { mkdtemp } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "fitclip-"));
  const make = (secs: number, f: string) => execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc=size=160x284:rate=30:duration=${secs}`, "-f", "lavfi", "-i", `sine=frequency=440:duration=${secs}`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", f]);
  const streams = (f: string) => execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", f]).toString().trim().split("\n").sort();
  const long = join(dir, "long.mp4"), short = join(dir, "short.mp4"), tiny = join(dir, "tiny.mp4");
  make(6, long); make(4.85, short); make(3, tiny);
  const a = join(dir, "a.mp4"), b = join(dir, "b.mp4"), c = join(dir, "c.mp4");
  await fitClip(long, a, 5, true); await fitClip(short, b, 5); await fitClip(tiny, c, 5);
  for (const f of [a, b, c]) { const d = await probeSeconds(f); assert.ok(Math.abs(d - 5) < 0.08, `${f.split("/").pop()} is 5 s, got ${d}`); }
  assert.deepEqual(streams(a), ["audio", "video"], "cut back with its own sound kept");
  assert.deepEqual(streams(b), ["video"], "stretched picture only (the person's sound goes under it later)");
});

test("a render is fitted on its picture's length: the server's ffprobe reports Light's padded files at their sound's length", () => {
  // job 1e38712f, Dec 15 2026: piece 1 planned 8.11 s; the server's ffprobe 5.1 read the file as 8.11 s (its sound) while
  // its picture held 270 frames, 9.00 s. Decided on the file's length the piece was left alone, and joined end to end
  // (a video with camera cuts) it played the extra 0.89 s, putting every later piece late (job fafb722c, 0.97 s).
  assert.equal(needsFit(8.11, 8.11, 9), true, "the file says 8.11 but the picture is 9.00: cut back");
  assert.equal(needsFit(4.03, 4.03, 5), true, "the HydroJug piece: 4.03 planned, a whole 5 s of picture");
  assert.equal(needsFit(8.11, 8.11, 8.11), false, "picture and file both right: left alone");
  assert.equal(needsFit(8.11, 8.11, null), false, "no picture length read: the file's length decides, as before");
  assert.equal(needsFit(4.03, 5, null), true, "the file itself long");
  assert.equal(needsFit(20, 19.7, 19.7), true, "the full model's short picture is stretched back");
  assert.equal(needsFit(8.11, 8.11, 8.11 + FIT_TOLERANCE / 2), false, "inside the tolerance");
});

test("Trendjack: a swap on a template copy sends the template's words (who changes), a plain swap the default", async () => {
  const run = async (probe: any) => {
    const h = fakeHiggsfield([]);
    const sb = fakeSb(job(), { assets: [{ id: ASSET, user_id: ANN, kind: "video", status: "ready", object_key: `${ANN}/${ASSET}.mp4`, probe, name: "Trendjack · Couch pickup helper.mp4" }] });
    await runRecastJob(sb, deps(h.fetchFn, { sceneCuts: async () => [], probeSeconds: async () => 4.4, mux: async (_r: string, _s: string, t: string) => { await (await import("node:fs/promises")).writeFile(t, "muxed"); } }), job({ tool: "swap", options: { model: "light", prompt: "", seconds: 5, character: "noah", character_asset_id: null }, credits_reserved: 80 }));
    return h.calls.find((c: any) => c.url.startsWith(`${HF_BASE}/higgsfield/`))?.body?.prompt as string;
  };
  // incident 2026-12-16-trendjack-who-gets-swapped: "Replace the person" never touched the dog
  const tj = await run({ duration: 4.4, trendjack: "couchdog" });
  assert.match(tj, /^Replace the white long-haired dog standing on its hind legs like a person with the character/);
  assert.equal(await run({ duration: 4.4 }), SWAP_DEFAULT_PROMPT, "an ordinary video keeps the default words");
});

test("Trendjack: a template with kept shots gets them back from the template after the swap; others, and a failure, deliver the swap", async () => {
  const fs = await import("node:fs/promises");
  const run = async (probe: any, keepShots?: any) => {
    const h = fakeHiggsfield([]);
    const lines: string[] = [];
    const sb = fakeSb(job(), { assets: [{ id: ASSET, user_id: ANN, kind: "video", status: "ready", object_key: `${ANN}/${ASSET}.mp4`, probe, name: "Trendjack · Closer dance.mp4" }] });
    const calls: any[] = [];
    const status = await runRecastJob(sb, deps(h.fetchFn, { log: (l: string) => lines.push(l), sceneCuts: async () => [], probeSeconds: async () => 15, keepShots: async (swap: string, tpl: string, ranges: any, target: string) => { calls.push({ swap, tpl: await fs.readFile(tpl, "utf8"), ranges }); if (keepShots) return keepShots(); await fs.writeFile(target, "kept-picture-with-the-swap-sound"); return [{ from: "template", start: 79, end: 168, frames: 90 }]; } }), job({ tool: "swap", options: { model: "light", prompt: "", seconds: 15, character: "santa", character_asset_id: null }, credits_reserved: 400 }));
    const stored = sb.uploads.find((u: any) => u.key.endsWith("/1.mp4"));
    return { status, calls, lines, storedBytes: stored?.bytes };
  };
  const closer = await run({ duration: 15.04, trendjack: "closer" });
  assert.equal(closer.status, "done");
  assert.equal(closer.calls.length, 1);
  assert.deepEqual(closer.calls[0].ranges, [[2.633, 5.6], [9.133, 9.7], [12.1, 13.267]]);
  assert.equal(closer.calls[0].tpl, `source:${ANN}/${ASSET}.mp4`, "the template is the job's own source (the person's copy of it)");
  assert.equal(closer.storedBytes, "kept-picture-with-the-swap-sound".length, "the kept file is what is delivered");
  assert.ok(closer.lines.some((l) => l.startsWith("[trendjack] kept shots ") && l.includes('"template":"closer"')));
  const couch = await run({ duration: 4.4, trendjack: "couchdog" });
  assert.equal(couch.calls.length, 0, "no kept shots listed: nothing done");
  const plain = await run({ duration: 15 });
  assert.equal(plain.calls.length, 0, "an ordinary video is never touched");
  const broken = await run({ duration: 15.04, trendjack: "closer" }, async () => { throw new Error("media_process_failed"); });
  assert.equal(broken.status, "done", "a failed keep never fails the swap");
  assert.notEqual(broken.storedBytes, "kept-picture-with-the-swap-sound".length);
  assert.ok(broken.lines.some((l) => l.startsWith("[trendjack] keep shots failed ")));
});

test("Trendjack: a shot the swap missed is made again on its own, at our cost, and put in; a failed or still-missed redo delivers the swap", async () => {
  // Dec 16 2026 (owner: "redo the missed shot at our cost"): Closer b9561fd3 left the named man as filmed at 5.6-6.5 s
  const fs = await import("node:fs/promises");
  const MISS = [{ at: [0, 1.367], frames: [0, 41], span: [0, 41], score: 22, missed: false }, { at: [5.6, 6.5], frames: [168, 195], span: [170, 199], score: 1.6, missed: true }];
  const run = async (o: { polls?: any[]; after?: number | null; progress?: any; checks?: any[] } = {}) => {
    const h = fakeHiggsfield(o.polls ?? []);
    const lines: string[] = [], keepCalls: any[] = [], prescales: any[] = [], pads: any[] = [], trims: any[] = [];
    const sb = fakeSb(job(), { assets: [{ id: ASSET, user_id: ANN, kind: "video", status: "ready", object_key: `${ANN}/${ASSET}.mp4`, probe: { duration: 15.04, trendjack: "closer" }, name: "Trendjack · Closer dance.mp4" }] });
    const status = await runRecastJob(sb, deps(h.fetchFn, {
      log: (l: string) => lines.push(l), sceneCuts: async () => [], probeSeconds: async () => 15,
      prescale: async (_s: string, t: string, max?: number, start?: number) => { prescales.push([max, start]); await fs.writeFile(t, "scaled"); },
      pad: async (_s: string, t: string, sec: number) => { pads.push(sec); await fs.writeFile(t, "padded"); },
      trim: async (_s: string, t: string, sec: number) => { trims.push(sec); await fs.writeFile(t, "redo-clip"); },
      shotCheck: async () => o.checks ?? MISS,
      clipCheck: async () => (o.after === undefined ? 41.5 : o.after),
      keepShots: async (_swap: string, _tpl: string, ranges: any, target: string, clips: any[] = []) => { keepCalls.push({ ranges, clips: await Promise.all(clips.map(async (c) => ({ at: c.at, bytes: await fs.readFile(c.path, "utf8") }))) }); await fs.writeFile(target, "final"); return []; },
    }), job({ tool: "swap", options: { model: "light", prompt: "", seconds: 15, character: "santa", character_asset_id: null }, credits_reserved: 406, progress: o.progress ?? {} }));
    const submits = h.calls.filter((c: any) => c.url.startsWith(`${HF_BASE}/higgsfield/`));
    const complete = sb.calls.find((c: any) => c.name === "studio_complete");
    const renews = sb.calls.filter((c: any) => c.name === "studio_renew");
    return { status, lines, keepCalls, prescales, pads, trims, submits, charged: complete?.args?.p_credits_charged, progress: renews[renews.length - 1]?.args?.p_progress, uploads: sb.uploads };
  };

  const fixed = await run();
  assert.equal(fixed.status, "done");
  assert.equal(fixed.submits.length, 2, "the swap, then the missed shot alone");
  assert.equal(fixed.submits[1].body.prompt, fixed.submits[0].body.prompt, "the same words: the template's who line");
  assert.deepEqual(fixed.submits[1].body.image_urls, fixed.submits[0].body.image_urls, "the same character");
  assert.match(fixed.submits[1].body.video_url, /\/redo-input-1\.mp4$/);
  assert.deepEqual(fixed.prescales.at(-1), [0.9, 5.6], "the template's shot, from its first frame");
  assert.deepEqual(fixed.pads, [4], "held to Light's 4 s floor");
  assert.deepEqual(fixed.trims, [0.9], "cut back to the shot");
  assert.deepEqual(fixed.keepCalls, [{ ranges: [[2.633, 5.6], [9.133, 9.7], [12.1, 13.267]], clips: [{ at: [5.6, 6.5], bytes: "redo-clip" }] }]);
  assert.ok(fixed.lines.some((l) => l.startsWith("[trendjack] shot check ") && l.includes('"missed":[[5.6,6.5]]')));
  assert.ok(fixed.lines.some((l) => l.startsWith("[trendjack] redo submitted ")));
  assert.ok(fixed.lines.some((l) => l.startsWith("[trendjack] redo done ") && l.includes('"after":41.5')));
  assert.ok(fixed.lines.some((l) => l.startsWith("[trendjack] kept shots ") && l.includes('"redone":[[5.6,6.5]]')));
  assert.equal(fixed.progress.spend_usd, 3.8, "our cost: the 15 s swap ($3.00) and the 4 s redo ($0.80), both booked");
  assert.deepEqual(fixed.progress.redo.map((r: any) => r.at), [[5.6, 6.5]], "remembered on the job for a restart");
  assert.ok(fixed.uploads.some((u: any) => u.key.endsWith("/redo-input-1.mp4")));

  const clean = await run({ checks: MISS.map((c) => ({ ...c, missed: false, score: 30 })) });
  assert.equal(clean.submits.length, 1, "nothing missed: nothing sent again");
  assert.equal(clean.charged, fixed.charged, "the person pays the same either way: a redo is ours");
  assert.equal(clean.progress.spend_usd, 3);
  assert.deepEqual(clean.keepCalls[0].clips, []);

  const refused = await run({ polls: [{ status: "completed", video: { url: "https://cdn.example/out.mp4" } }, { status: "failed", error: "Generation failed" }] });
  assert.equal(refused.status, "done", "a refused redo never fails the swap");
  assert.deepEqual(refused.keepCalls[0].clips, [], "the swap keeps that shot as it came");
  assert.ok(refused.lines.some((l) => l.startsWith("[trendjack] redo failed ")));
  assert.equal(refused.progress.spend_usd, 3, "a refused render is not billed, so not booked");
  assert.deepEqual(refused.progress.pending_spend, {});

  const still = await run({ after: 2.0 });
  assert.deepEqual(still.keepCalls[0].clips, [], "a redo that missed again is not put in");
  assert.ok(still.lines.some((l) => l.startsWith("[trendjack] redo still missed ")));

  // a restart after the redo was sent: the same render is waited for, nothing is sent again
  const resumed = await run({ progress: { request_id: "req_1", submitted_at: new Date().toISOString(), redo: [{ at: [5.6, 6.5], request_id: "req_9", input_key: "k", submitted_at: new Date().toISOString() }] } });
  assert.equal(resumed.submits.length, 0);
  assert.deepEqual(resumed.keepCalls[0].clips.map((c: any) => c.at), [[5.6, 6.5]]);

  // at most MAX_REDO_SHOTS (2) per job
  const many = await run({ checks: [0, 1, 2].map((i) => ({ at: [i * 2, i * 2 + 1], frames: [i * 60, i * 60 + 30], span: [i * 60, i * 60 + 30], score: 1, missed: true })) });
  assert.equal(many.submits.length, 3, "the swap and two redos");
});

test("only the picked person changes: empty shots kept as filmed (never sent, or put back), doubtful shots checked, no target = no render (incident 2026-12-17)", async () => {
  const LIGHT = `${HF_BASE}/${endpointFor("swap", "light")}`;
  const run = async (options: any, presence: any, verify: any = null, switchOn = "on") => {
    const calls: any[] = [];
    const fetchFn: any = async (url: string, init: any = {}) => {
      calls.push({ url, method: init.method ?? "GET", headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
      const res = (status: number, body: any, raw = false) => ({ ok: status < 300, status, text: async () => (raw ? body : JSON.stringify(body)), arrayBuffer: async () => body });
      if (init.method === "HEAD") return { ok: true, status: 200 };
      if (url === LIGHT || url === `${HF_BASE}/${LONG_ENDPOINT}`) { const n = calls.filter((c) => c.method === "POST").length; return res(200, { status: "queued", request_id: `piece_${n}` }); }
      const m = url.match(/\/requests\/(piece_\d+)\/status$/); if (m) return res(200, { status: "completed", video: { url: `https://cdn.example/${m[1]}.mp4` } });
      if (url.startsWith("https://cdn.example/piece_")) return res(200, Buffer.from("video"), true);
      throw new Error(`unexpected fetch ${url}`);
    };
    const { writeFile: wf } = await import("node:fs/promises");
    const prescales: any[] = [], joined: any[] = [], looked: any[] = [], kept: any[] = [], verified: any[] = [], logs: string[] = [];
    const people = [{ index: 1, label: "black vest, glasses", key: "k1" }, { index: 2, label: "gray striped tee", key: "k2" }];
    const sb = fakeSb(job(), { assets: [{ id: ASSET, user_id: ANN, kind: "video", status: "ready", object_key: `${ANN}/${ASSET}.mp4`, probe: { duration: 43.5, people, people_v: 4 }, name: "two-people.mp4" }] });
    const d = deps(fetchFn, {
      env: { ...ENV, STUDIO_PRESENCE: switchOn },
      sceneCuts: async () => [6.9, 7.37, 9.7, 22.1],
      prescale: async (_s: string, t: string, max?: number, start?: number) => { prescales.push([start ?? 0, max, t.split("/").pop()]); await wf(t, "piece"); },
      pad: async (_s: string, t: string) => { await wf(t, "padded"); },
      fit: async (_s: string, t: string) => { await wf(t, "fitted"); },
      join: async (files: string[], _b: number[], t: string) => { joined.push(files.map((f) => f.split("/").pop())); await wf(t, "joined"); },
      mux: async (_r: string, _s: string, t: string) => { await wf(t, "final"); },
      probeSeconds: async () => 43.4, probeTracks: async () => null, log: (l: string) => logs.push(l),
      presence: async (_sb: any, _d: any, _j: any, _v: string, pieces: any[], sel: any, cuts: number[]) => { looked.push([pieces.length, sel.selected.map((x: any) => x.label), cuts]); if (presence instanceof Error) throw presence; return presence; },
      verify: async (_sb: any, _d: any, _j: any, _r: string, _s: string, shots: any[]) => { verified.push(shots); return verify ?? { restore: [], answers: [] }; },
      keepShots: async (_sw: string, _src: string, ranges: any[], t: string) => { kept.push(ranges); await wf(t, "restored"); return [{ from: "swap", start: 0, end: null }]; },
    });
    const out = await runRecastJob(sb, d, job({ tool: "swap", options: { model: "light", seconds: 44, character: "noah", character_asset_id: null, ...options }, credits_reserved: 44 * 22 }));
    const submits = calls.filter((c) => c.method === "POST").map((c) => c.headers["idempotency-key"]);
    const last = sb.calls.filter((c: any) => c.name === "studio_renew").at(-1)?.args.p_progress;
    return { out, submits, prescales, joined, looked, kept, verified, logs, last, fail: sb.calls.find((c: any) => c.name === "studio_fail")?.args, uploads: sb.uploads };
  };
  const shots = (list: string[]) => list.map((present, i) => ({ shot: i + 1, present, why: "", pass: 1, seen: true }));
  // the picked man is not in parts 1 and 3: never sent, joined from the source; one empty shot inside a rendered part put back, a doubtful one checked and put back
  const a = await run({ targets: ["gray striped tee"] }, { v: 2, established: true, shots: shots(["no", "yes", "no", "yes", "yes", "unsure"]), keep: [0, 2], restore: [[24, 26]], verify: [[32.3, 43.5]], passes: 2 },
    { restore: [[32.3, 43.5]], answers: [{ at: [32.3, 43.5], result: "wrong", why: "the other man changed" }] });
  assert.equal(a.out, "done"); assert.deepEqual(a.looked, [[6, ["gray striped tee"], [6.9, 7.37, 9.7, 22.1]]], "looked once, with the plan's cuts");
  assert.ok(!a.submits.includes(`${JOB}:1:1`) && !a.submits.includes(`${JOB}:1:3`), "parts 1 and 3 never reach the renderer");
  assert.deepEqual(a.prescales.filter((p: any) => /^kept-/.test(p[2])), [[0, 6.9, "kept-1.mp4"], [7.37, 2.33, "kept-3.mp4"]]);
  assert.deepEqual(a.joined[0], ["kept-1.mp4", "out-2-fit.mp4", "kept-3.mp4", "out-4-fit.mp4", "out-5-fit.mp4", "out-6-fit.mp4"]);
  assert.deepEqual(a.verified, [[[32.3, 43.5]]], "the doubtful shot is checked against the source after the render");
  assert.deepEqual(a.kept, [[[24, 26], [32.3, 43.5]]], "the empty shot and the shot the check flagged go back as filmed, in one pass");
  assert.equal(a.last.total, 4); assert.equal(a.last.presence_verified.answers[0].result, "wrong", "the check is kept on the job (a retry does not pay again)");
  assert.ok(a.uploads.some((u: any) => /\/1\.mp4$/.test(u.key)), "the restored video is what is delivered");
  // nobody found, even on the second look: nothing rendered, the job ends (every credit back), not "render everyone"
  const b = await run({ targets: ["gray striped tee"] }, { v: 2, established: false, shots: shots(["no", "no", "unsure", "no", "no", "no"]), keep: [], restore: [], verify: [], passes: 2 });
  assert.equal(b.out, "failed"); assert.equal(b.submits.length, 0, "nothing sent"); assert.equal(b.fail.p_reason, "target_not_found"); assert.equal(b.fail.p_retry, false);
  // the check cannot run: nothing sent, the job is tried again later
  const c = await run({ targets: ["gray striped tee"] }, new Error("model down"));
  assert.equal(c.out, "requeued"); assert.equal(c.submits.length, 0); assert.equal(c.fail.p_reason, "target_check_unavailable"); assert.equal(c.fail.p_retry, true);
  // the switch off (or this account not on its list): exactly as before the check existed
  const off = await run({ targets: ["gray striped tee"] }, { keep: [0] }, null, "someone-else");
  assert.equal(off.looked.length, 0); assert.equal(off.submits.filter((k: string) => /:\d+$/.test(k)).length, 6);
  // nobody picked (one character for whoever is there): nothing looked at, every part rendered
  const e = await run({}, { keep: [0] });
  assert.equal(e.looked.length, 0); assert.equal(e.submits.filter((k: string) => /:\d+$/.test(k)).length, 6); assert.equal(e.kept.length, 0);
});
