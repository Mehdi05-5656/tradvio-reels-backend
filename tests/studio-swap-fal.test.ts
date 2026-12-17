import test from "node:test";
import assert from "node:assert/strict";
import { isCopyrightRefusal, recastProPlan, recastProBody, likenessCheck, swapFalEnabled, swapFalResolution, upscaleBody, RECASTPRO_ENDPOINT, UPSCALE_ENDPOINT } from "../src/studio-swap-fal.js";
import { runRecastJob, HF_BASE, retryCeilingUsd } from "../src/studio-recast.js";
import { studioCosts } from "../src/studio-pricing.js";
import { PLANS } from "../src/studio.js";

const ON = { STUDIO_SWAP_FAL_ENABLED: "1", FAL_KEY: "k" };

test("a copyright refusal is told apart from other failures", () => {
  assert.ok(isCopyrightRefusal("failed", { error: "Rejected due to copyright restrictions." }));
  assert.ok(isCopyrightRefusal("ip_detected", {}));
  assert.ok(isCopyrightRefusal("nsfw", "Possible intellectual property violation"));
  assert.ok(!isCopyrightRefusal("failed", { error: "Generation failed" }));
  assert.ok(!isCopyrightRefusal("nsfw", { error: "Output may contain sensitive content" }));
  assert.ok(!isCopyrightRefusal("failed", { error: "The renderer took too long, try again" }));
});

test("the second renderer: switch, tools, length and our cost ceiling", () => {
  assert.equal(swapFalEnabled({}), false); assert.equal(swapFalEnabled({ STUDIO_SWAP_FAL_ENABLED: "1" }), false, "needs the key too");
  assert.equal(swapFalEnabled(ON), true);
  const base = { tool: "swap", seconds: 20, ceilingUsd: 10, env: ON };
  assert.deepEqual(recastProPlan({ ...base, env: {} }), { ok: false, why: "switch off" });
  assert.equal((recastProPlan({ ...base, tool: "restyle" }) as any).ok, false);
  assert.equal((recastProPlan({ ...base, seconds: 4 }) as any).ok, false, "under the renderer's 5 s");
  assert.equal((recastProPlan({ ...base, seconds: 46 }) as any).ok, false, "over its 45 s");
  assert.deepEqual(recastProPlan(base), { ok: true, usd: 2.544, resolution: "480p", render_usd: 2.4, upscale_usd: 0.144 }, "480p (20 s x $0.12) + the upscale (20 s x $0.0072)");
  assert.equal((recastProPlan({ ...base, ceilingUsd: 2.5 }) as any).ok, false, "never costs more than the job pays, upscale included");
  assert.deepEqual(recastProPlan({ ...base, resolution: "720p" }), { ok: true, usd: 4.8, resolution: "720p", render_usd: 4.8, upscale_usd: 0 }, "720p: no upscale");
  assert.deepEqual(recastProPlan({ ...base, seconds: 14.2, resolution: "1080p" }), { ok: true, usd: 7.2, resolution: "1080p", render_usd: 7.2, upscale_usd: 0 }, "whole seconds, rounded up");
  assert.equal(swapFalResolution({}), "480p"); assert.equal(swapFalResolution({ STUDIO_SWAP_FAL_RES: "720P" }), "720p"); assert.equal(swapFalResolution({ STUDIO_SWAP_FAL_RES: "4k" }), "480p");
  assert.equal((recastProPlan({ ...base, env: { ...ON, STUDIO_SWAP_FAL_RES: "720p" } }) as any).resolution, "720p", "the switch moves it back to 720p without a deploy");
  assert.deepEqual(upscaleBody("https://r"), { video_url: "https://r", target_resolution: "1080p", enhancement_preset: "aigc", enhancement_tier: "standard", fidelity: "high", target_fps: 24 });
  const b = recastProBody("https://v", Array.from({ length: 12 }, (_, i) => `https://i${i}`), "Replace the man", "720p");
  assert.equal(b.reference_image_urls.length, 10); assert.equal(b.keep_original_outfit, false); assert.equal(b.video_url, "https://v");
});

const claudeReply = (obj: any, status = 200) => ({ ok: status === 200, status, json: async () => ({ model: "claude-haiku-5-5", usage: {}, content: [{ type: "text", text: JSON.stringify(obj) }] }), text: async () => "err" });

test("the likeness check: a realistic human is blocked, a character passes, no answer blocks", async () => {
  const env = { ANTHROPIC_API_KEY: "a" };
  let sent: any = null;
  const yes = await likenessCheck({ env, fetch: (async (_u: string, i: any) => { sent = JSON.parse(i.body); return claudeReply({ realistic_human: true, reason: "a real-looking man's face" }); }) as any, log: () => undefined }, ["https://img/1"]);
  assert.equal(yes.blocked, true);
  assert.equal(sent.messages[0].content[0].source.url, "https://img/1", "the picture itself is looked at");
  const no = await likenessCheck({ env, fetch: (async () => claudeReply({ realistic_human: false, reason: "a furry cartoon character" })) as any, log: () => undefined }, ["https://img/1"]);
  assert.equal(no.blocked, false);
  const broken = await likenessCheck({ env, fetch: (async () => claudeReply({}, 400)) as any, log: () => undefined }, ["https://img/1"]);
  assert.equal(broken.blocked, true, "fails closed");
  const nokey = await likenessCheck({ env: {}, fetch: (async () => { throw new Error("never"); }) as any, log: () => undefined }, ["https://img/1"]);
  assert.equal(nokey.blocked, true, "no key: not sent");
});

// ---- the runner, end to end with fakes (same shapes as tests/studio-recast.test.ts)
const ANN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", JOB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", TOKEN = "cccccccc-cccc-4ccc-8ccc-cccccccccccc", ASSET = "dddddddd-dddd-4ddd-8ddd-dddddddddddd", PHOTO = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const ENV = { HIGGSFIELD_API_KEY: "id123:secret456", DASHBOARD_URL: "https://app.clone8.io", ANTHROPIC_API_KEY: "a", ...ON };
function fakeSb(job: any) {
  const calls: any[] = [], uploads: any[] = [];
  const assets = [{ id: ASSET, user_id: ANN, kind: "video", status: "ready", object_key: `${ANN}/${ASSET}.mp4`, probe: { duration: 20 }, name: "tip.mp4" }, { id: PHOTO, user_id: ANN, kind: "image", status: "ready", object_key: `${ANN}/${PHOTO}.jpg` }];
  const sb: any = {
    calls, uploads,
    rpc: async (name: string, args: any) => { calls.push({ name, args }); if (name === "studio_renew") return { data: true, error: null }; return { data: { ...job, status: name === "studio_complete" ? "done" : "failed" }, error: null }; },
    from: (table: string) => { const f: any = {}; const q: any = { select: () => q, eq: (k: string, v: any) => { f[k] = v; return q; }, in: () => q, insert: async () => ({ error: null }), maybeSingle: async () => ({ data: (table === "studio_assets" ? assets : []).find((a) => Object.entries(f).every(([k, v]) => (a as any)[k] === v)) ?? null, error: null }) }; return q; },
    storage: { from: (bucket: string) => ({
      createSignedUrl: async (key: string) => ({ data: { signedUrl: `https://signed/${bucket}/${key}` }, error: null }),
      download: async (key: string) => ({ data: { arrayBuffer: async () => Buffer.from(`source:${key}`) }, error: null }),
      upload: async (key: string, body: Buffer, o: any) => { uploads.push({ bucket, key, bytes: body.length, type: o.contentType }); return { data: { path: key }, error: null }; },
    }) },
  };
  return sb;
}
/** Higgsfield refuses with `refusal`; the second renderer completes; Claude answers the real-person check with `real`;
 *  the upscale completes unless `upFails`. */
function world(refusal: any, real = false, upFails = false) {
  const calls: any[] = [];
  const res = (status: number, body: any, raw = false) => ({ ok: status >= 200 && status < 300, status, text: async () => (raw ? body : JSON.stringify(body)), json: async () => body, arrayBuffer: async () => body });
  const fetchFn: any = async (url: string, init: any = {}) => {
    calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : undefined });
    if (url.startsWith(`${HF_BASE}/higgsfield/`)) return res(200, { status: "queued", request_id: "req_1", status_url: `${HF_BASE}/requests/req_1/status` });
    if (url.startsWith(`${HF_BASE}/requests/`)) return res(200, refusal);
    if (url === "https://api.anthropic.com/v1/messages") return claudeReply({ realistic_human: real, reason: "test" });
    if (url === `https://queue.fal.run/${RECASTPRO_ENDPOINT}`) return res(200, { request_id: "fal_1", status_url: "https://queue.fal.run/fal-ai/recast-pro/requests/fal_1/status", response_url: "https://queue.fal.run/fal-ai/recast-pro/requests/fal_1" });
    if (url.endsWith("/fal_1/status")) return res(200, { status: "COMPLETED" });
    if (url.endsWith("/fal_1")) return res(200, { video: { url: "https://fal.media/out.mp4" } });
    if (url === "https://fal.media/out.mp4") return res(200, Buffer.from("second-renderer-video"), true);
    if (url === `https://queue.fal.run/${UPSCALE_ENDPOINT}`) return upFails ? res(500, { detail: "down" }) : res(200, { request_id: "fal_2", status_url: "https://queue.fal.run/fal-ai/bytedance-upscaler/requests/fal_2/status", response_url: "https://queue.fal.run/fal-ai/bytedance-upscaler/requests/fal_2" });
    if (url.endsWith("/fal_2/status")) return res(200, { status: "COMPLETED" });
    if (url.endsWith("/fal_2")) return res(200, { video: { url: "https://fal.media/up.mp4" } });
    if (url === "https://fal.media/up.mp4") return res(200, Buffer.from("upscaled-video"), true);
    throw new Error(`unexpected fetch ${url}`);
  };
  return { fetchFn, calls };
}
const deps = (fetchFn: any, env: any = ENV) => ({ fetch: fetchFn, env, log: () => undefined, estimateUsd: async () => null, sleep: async () => undefined, prescale: async (_s: string, t: string) => { await (await import("node:fs/promises")).writeFile(t, "scaled"); }, mux: async (_r: string, _s: string, t: string) => { await (await import("node:fs/promises")).writeFile(t, "muxed"); }, probeSeconds: async () => 20, probeTracks: async () => null, fit: async (_s: string, t: string) => { await (await import("node:fs/promises")).writeFile(t, "fit"); }, poster: async (_v: string, t: string) => { await (await import("node:fs/promises")).writeFile(t, "jpg"); }, motion: async () => [], frame: async (_v: string, t: string) => { await (await import("node:fs/promises")).writeFile(t, "still"); }, sceneCuts: async () => [] });
const swapJob = (credits = 2400) => ({ id: JOB, user_id: ANN, tool: "swap", lease_token: TOKEN, asset_id: ASSET, options: { model: "full", seconds: 20, character: null, character_asset_id: PHOTO }, credits_reserved: credits, progress: {}, attempts: 1 });
const COPYRIGHT = { status: "failed", error: "Rejected due to copyright restrictions." };

test("a swap refused for copyright is rendered on the second renderer and delivered", async () => {
  const w = world(COPYRIGHT), sb = fakeSb(swapJob());
  const out = await runRecastJob(sb, deps(w.fetchFn), swapJob());
  assert.equal(out, "done");
  const sub = w.calls.find((c) => c.url === `https://queue.fal.run/${RECASTPRO_ENDPOINT}`);
  assert.ok(sub, "sent to the second renderer");
  assert.match(sub.body.video_url, /input-720p\.mp4$/, "the same input Higgsfield got");
  assert.equal(sub.body.reference_image_urls[0], `https://signed/studio-uploads/${ANN}/${PHOTO}.jpg`);
  assert.equal(sub.body.resolution, "480p", "drawn at 480p");
  const up = w.calls.find((c) => c.url === `https://queue.fal.run/${UPSCALE_ENDPOINT}`);
  assert.ok(up, "then upscaled"); assert.equal(up.body.video_url, "https://fal.media/out.mp4"); assert.equal(up.body.target_resolution, "1080p");
  assert.ok(w.calls.some((c) => c.url === "https://fal.media/up.mp4"), "the upscaled video is the one delivered");
  assert.ok(!w.calls.some((c) => c.url === "https://fal.media/out.mp4"), "the 480p render is never downloaded");
  const anth = w.calls.findIndex((c) => c.url.includes("anthropic")), fal = w.calls.indexOf(sub);
  assert.ok(anth >= 0 && anth < fal, "the likeness check runs before anything is sent");
  const done = sb.calls.find((c: any) => c.name === "studio_complete");
  assert.ok(done, "completed");
  const last = sb.calls.filter((c: any) => c.name === "studio_renew").at(-1).args.p_progress;
  assert.equal(last.renderer, "second"); assert.equal(last.fal.request_id, "fal_1"); assert.ok(!last.pending_spend?.req_1, "the refused request is not booked as spend");
  assert.equal(last.upscaled, true); assert.equal(last.spend_usd, 2.544, "render + upscale, 20 s");
});

test("the upscale fails: the 480p render is delivered (it is paid for), never a refund", async () => {
  const w = world(COPYRIGHT, false, true), sb = fakeSb(swapJob());
  const out = await runRecastJob(sb, deps(w.fetchFn), swapJob());
  assert.equal(out, "done");
  assert.ok(w.calls.some((c) => c.url === "https://fal.media/out.mp4"), "the render is fetched");
  const last = sb.calls.filter((c: any) => c.name === "studio_renew").at(-1).args.p_progress;
  assert.equal(last.upscaled, false); assert.equal(last.spend_usd, 2.4, "only the render is spent");
});

test("a restart after the render finished picks up at the upscale, nothing rendered twice", async () => {
  const w = world(COPYRIGHT);
  const job = { ...swapJob(), progress: { request_id: "req_1", input_key: `${ANN}/${JOB}/input-720p.mp4`, spend_usd: 2.4,
    fal: { request_id: "fal_1", status_url: "https://queue.fal.run/fal-ai/recast-pro/requests/fal_1/status", response_url: "https://queue.fal.run/fal-ai/recast-pro/requests/fal_1", submitted_at: new Date().toISOString(), usd: 2.544, render_usd: 2.4, upscale_usd: 0.144, resolution: "480p", video_url: "https://fal.media/out.mp4" } } };
  const sb = fakeSb(job);
  const out = await runRecastJob(sb, deps(w.fetchFn), job);
  assert.equal(out, "done");
  assert.ok(!w.calls.some((c) => c.url === `https://queue.fal.run/${RECASTPRO_ENDPOINT}`), "not rendered again");
  assert.ok(!w.calls.some((c) => c.url.startsWith(`${HF_BASE}/higgsfield/`)), "not sent to Higgsfield again");
  assert.ok(w.calls.some((c) => c.url === `https://queue.fal.run/${UPSCALE_ENDPOINT}`), "the upscale runs");
  const last = sb.calls.filter((c: any) => c.name === "studio_renew").at(-1).args.p_progress;
  assert.equal(last.spend_usd, 2.544, "the render is not booked twice");
});

test("switch off, a realistic human, or over the ceiling: refunded as before, nothing sent to the second renderer", async () => {
  for (const [label, w, env, credits] of [
    ["switch off", world(COPYRIGHT), { ...ENV, STUDIO_SWAP_FAL_ENABLED: "" }, 2400],
    ["realistic human", world(COPYRIGHT, true), ENV, 2400],
    ["over the ceiling", world(COPYRIGHT), ENV, 10],
  ] as const) {
    const sb = fakeSb(swapJob(credits));
    const out = await runRecastJob(sb, deps(w.fetchFn, env), swapJob(credits));
    assert.equal(out, "failed", label);
    assert.ok(!w.calls.some((c) => c.url.includes("queue.fal.run")), `${label}: nothing sent`);
  }
  // the ceiling really is what the job pays at our smallest margin
  assert.ok(retryCeilingUsd(10, studioCosts(ENV, PLANS).credit_floor) < 4.8);
});

test("ip_detected is a final status (it used to be polled until the timeout)", async () => {
  const w = world({ status: "ip_detected" }), sb = fakeSb(swapJob());
  const out = await runRecastJob(sb, deps(w.fetchFn, { ...ENV, STUDIO_SWAP_FAL_ENABLED: "" }), swapJob());
  assert.equal(out, "failed");
  assert.equal(w.calls.filter((c) => c.url.startsWith(`${HF_BASE}/requests/`)).length, 1, "one look, then it stops");
});
