import test from "node:test";
import assert from "node:assert/strict";
import { isCopyrightRefusal, recastProPlan, recastProBody, likenessCheck, swapFalEnabled, swapFalDirect, swapFalResolution, upscaleBody, RECASTPRO_ENDPOINT, UPSCALE_ENDPOINT } from "../src/studio-swap-fal.js";
import { characterRefs, pictureEligibility, fileSig, LIKENESS_CHECK_VERSION, PROMPT_SCREEN_VERSION } from "../src/studio-likeness.js";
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
  assert.equal(b.reference_image_urls.length, 10); assert.equal(b.keep_original_outfit, false); assert.equal(b.enable_safety_checker, true, "the renderer's own content check is always on");
  assert.match(b.prompt, /^Replace the man The character wears their own clothing/, "the clothing line is always sent");
  assert.ok(recastProBody("v", ["i"], "x".repeat(5000), "480p").prompt.endsWith("hair stays."), "never cut off, even after a long prompt");
  assert.ok(recastProBody("v", ["i"], "x".repeat(5000), "480p").prompt.length <= 2000); assert.equal(b.video_url, "https://v");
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
function fakeSb(job: any, opts: { approvals?: any[]; seconds?: number; sha?: string; verdicts?: any[] } = {}) {
  const calls: any[] = [], uploads: any[] = [];
  const tables: Record<string, any[]> = {
    studio_assets: [{ id: ASSET, user_id: ANN, kind: "video", status: "ready", object_key: `${ANN}/${ASSET}.mp4`, probe: { duration: opts.seconds ?? 20 }, name: "tip.mp4" },
      { id: PHOTO, user_id: ANN, kind: "image", status: "ready", object_key: `${ANN}/${PHOTO}.jpg`, sha256: opts.sha ?? "abc", bytes: 1000 }],
    studio_likeness_approvals: opts.approvals ?? [],
    studio_character_verdicts: opts.verdicts ?? [],
  };
  const sb: any = {
    calls, uploads, tables,
    rpc: async (name: string, args: any) => { calls.push({ name, args }); if (name === "studio_renew") return { data: true, error: null }; return { data: { ...job, status: name === "studio_complete" ? "done" : "failed" }, error: null }; },
    from: (table: string) => {
      const tests: Array<(r: any) => boolean> = [];
      const rows = () => (tables[table] ?? []).filter((r) => tests.every((t) => t(r)));
      const q: any = { select: () => q, insert: async () => ({ error: null }),
        upsert: async (row: any) => { const t = (tables[table] ??= []); const i = t.findIndex((r) => r.asset_id === row.asset_id); if (i >= 0) t[i] = row; else t.push(row); return { error: null }; },
        eq: (k: string, v: any) => { tests.push((r) => r[k] === v); return q; },
        in: (k: string, v: any[]) => { tests.push((r) => v.includes(r[k])); return q; },
        is: (k: string, v: any) => { tests.push((r) => (r[k] ?? null) === v); return q; },
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        then: (ok: any, bad: any) => Promise.resolve({ data: rows(), error: null }).then(ok, bad) };
      return q;
    },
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
function world(refusal: any, real = false, upFails = false, falDown = false) {
  const calls: any[] = [];
  const res = (status: number, body: any, raw = false) => ({ ok: status >= 200 && status < 300, status, text: async () => (raw ? body : JSON.stringify(body)), json: async () => body, arrayBuffer: async () => body });
  const fetchFn: any = async (url: string, init: any = {}) => {
    calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : undefined });
    if (url.startsWith(`${HF_BASE}/higgsfield/`)) return res(200, { status: "queued", request_id: "req_1", status_url: `${HF_BASE}/requests/req_1/status` });
    if (url.startsWith(`${HF_BASE}/requests/`)) return res(200, refusal);
    if (url === "https://api.anthropic.com/v1/messages") return claudeReply({ realistic_human: real, reason: "test" });
    if (url === "https://app.clone8.io/presets/santa.jpg") return res(200, "");
    if (url === "https://cdn.example/hf.mp4") return res(200, Buffer.from("higgsfield-video"), true);
    if (url === `https://queue.fal.run/${RECASTPRO_ENDPOINT}` && falDown) return res(503, { detail: "down" });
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
const pads: number[] = [];
const deps = (fetchFn: any, env: any = ENV, secs = 20) => ({ fetch: fetchFn, env, log: () => undefined, estimateUsd: async () => null, sleep: async () => undefined, prescale: async (_s: string, t: string) => { await (await import("node:fs/promises")).writeFile(t, "scaled"); }, mux: async (_r: string, _s: string, t: string) => { await (await import("node:fs/promises")).writeFile(t, "muxed"); }, probeSeconds: async () => secs, probeTracks: async () => null, fit: async (_s: string, t: string) => { await (await import("node:fs/promises")).writeFile(t, "fit"); }, pad: async (_s: string, t: string, secs: number) => { pads.push(secs); await (await import("node:fs/promises")).writeFile(t, "padded"); }, poster: async (_v: string, t: string) => { await (await import("node:fs/promises")).writeFile(t, "jpg"); }, motion: async () => [], frame: async (_v: string, t: string) => { await (await import("node:fs/promises")).writeFile(t, "still"); }, sceneCuts: async () => [] });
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

// ---- Dec 17 2026: the direct route (Light, no Higgsfield first), the library and admin approvals, the safety fallback
const DIRECT = { ...ENV, STUDIO_SWAP_FAL_DIRECT: "1" };
const lightJob = (o: any = {}) => ({ ...swapJob(), credits_reserved: 192, options: { model: "light", seconds: 12, character: null, character_asset_id: PHOTO, ...o } });
const HF_DONE = { status: "completed", video: { url: "https://cdn.example/hf.mp4" } };
const hfSubmits = (w: any) => w.calls.filter((c: any) => c.url.startsWith(`${HF_BASE}/higgsfield/`)).length;
const falSubmits = (w: any) => w.calls.filter((c: any) => c.url === `https://queue.fal.run/${RECASTPRO_ENDPOINT}`).length;
const lastProgress = (sb: any) => sb.calls.filter((c: any) => c.name === "studio_renew").at(-1).args.p_progress;
const outputsOf = (sb: any) => sb.calls.find((c: any) => c.name === "studio_complete")?.args.p_outputs?.[0];

test("where a job's characters come from: library presets and the person's own pictures", () => {
  assert.deepEqual(characterRefs({ character: "santa" }), { presets: ["santa"], assets: [] });
  assert.deepEqual(characterRefs({ character_asset_id: PHOTO }), { presets: [], assets: [PHOTO] });
  assert.deepEqual(characterRefs({ clone: { refs: [{ asset_id: PHOTO }, { asset_id: ASSET }] } }), { presets: [], assets: [PHOTO, ASSET] });
  assert.deepEqual(characterRefs({ cast: [{ character: "elf" }, { character_asset_id: PHOTO }] }), { presets: ["elf"], assets: [PHOTO] });
  assert.equal(swapFalDirect(ENV), false, "its own switch"); assert.equal(swapFalDirect(DIRECT), true); assert.equal(swapFalDirect({ STUDIO_SWAP_FAL_DIRECT: "1" }), false, "needs the main switch too");
});

test("eligibility (V2): library, live approval, expiry, revocation, a changed file, another person's job, a failed check", async () => {
  const approval = { asset_id: PHOTO, object_key: `${ANN}/${PHOTO}.jpg`, sha256: "abc", bytes: 1000, revoked_at: null, expires_at: null };
  let checks = 0;
  const human = { env: { ANTHROPIC_API_KEY: "a" }, fetch: (async () => { checks++; return claudeReply({ realistic_human: true, reason: "a real-looking face" }); }) as any, log: () => undefined };
  const el = (sb: any, o: any, d: any = human, user = ANN) => pictureEligibility(sb, d, { user_id: user, options: o });
  assert.deepEqual(await el(fakeSb({}), { character: "santa" }).then((r) => [r.eligible, r.reason]), [true, "library"]);
  assert.deepEqual(await el(fakeSb({}, { approvals: [approval] }), { character_asset_id: PHOTO }).then((r) => [r.eligible, r.reason]), [true, "approved"]);
  assert.equal(checks, 0, "an approved picture is not looked at");
  assert.deepEqual(await el(fakeSb({}, { approvals: [{ ...approval, expires_at: "2026-01-01T00:00:00Z" }] }), { character_asset_id: PHOTO }).then((r) => [r.eligible, r.reason]), [false, "realistic_human"], "expired: looked at, a real-looking face");
  assert.deepEqual(await el(fakeSb({}, { approvals: [{ ...approval, revoked_at: "2026-12-17T00:00:00Z" }] }), { character_asset_id: PHOTO }).then((r) => r.eligible), false, "revoked");
  assert.deepEqual(await el(fakeSb({}, { approvals: [approval], sha: "changed" }), { character_asset_id: PHOTO }).then((r) => r.eligible), false, "the file changed");
  assert.deepEqual(await el(fakeSb({}, { approvals: [approval] }), { character_asset_id: PHOTO }, human, "someone-else").then((r) => [r.eligible, r.reason]), [false, "missing"], "another person's job never reads my pictures");
  assert.equal((await el(fakeSb({}, { approvals: [{ ...approval, expires_at: "2099-01-01T00:00:00Z" }] }), { character_asset_id: PHOTO })).eligible, true, "not yet expired");
  const down = { env: {}, fetch: (async () => { throw new Error("no"); }) as any, log: () => undefined };
  const sbDown = fakeSb({});
  assert.deepEqual(await el(sbDown, { character_asset_id: PHOTO }, down).then((r) => [r.eligible, r.reason]), [false, "check_failed"], "a failed check is never eligible");
  assert.equal(sbDown.tables.studio_character_verdicts.length, 0, "and never kept");
  const broken: any = { from: () => { throw new Error("db down"); }, storage: { from: () => ({}) } };
  assert.equal((await el(broken, { character_asset_id: PHOTO })).eligible, false, "a read error is not eligible");
});

test("eligibility (V2): the picture check is kept per file and version; a new file or a new version looks again; text-made", async () => {
  const sig = fileSig({ object_key: `${ANN}/${PHOTO}.jpg`, sha256: "abc", bytes: 1000 });
  let checks = 0;
  const cartoon = { env: { ANTHROPIC_API_KEY: "a" }, fetch: (async () => { checks++; return claudeReply({ realistic_human: false, reason: "a cartoon" }); }) as any, log: () => undefined };
  const sb = fakeSb({});
  assert.deepEqual(await pictureEligibility(sb, cartoon, { user_id: ANN, options: { character_asset_id: PHOTO } }).then((r) => [r.eligible, r.reason]), [true, "not_human"]);
  assert.deepEqual(sb.tables.studio_character_verdicts.map((v: any) => [v.kind, v.sig, v.check_version]), [["not_human", sig, LIKENESS_CHECK_VERSION]], "kept, pinned to the file");
  await pictureEligibility(sb, cartoon, { user_id: ANN, options: { character_asset_id: PHOTO } });
  assert.equal(checks, 1, "the same file is not looked at twice");
  const stale = fakeSb({}, { verdicts: [{ asset_id: PHOTO, sig: "old|file|1", check_version: LIKENESS_CHECK_VERSION, kind: "not_human" }] });
  await pictureEligibility(stale, cartoon, { user_id: ANN, options: { character_asset_id: PHOTO } }); assert.equal(checks, 2, "a different file is looked at again");
  const oldVersion = fakeSb({}, { verdicts: [{ asset_id: PHOTO, sig, check_version: 0, kind: "not_human" }] });
  await pictureEligibility(oldVersion, cartoon, { user_id: ANN, options: { character_asset_id: PHOTO } }); assert.equal(checks, 3, "an older check version is looked at again");
  const madePass = fakeSb({}, { verdicts: [{ asset_id: PHOTO, sig, check_version: PROMPT_SCREEN_VERSION, kind: "text_made_pass" }] });
  assert.deepEqual(await pictureEligibility(madePass, cartoon, { user_id: ANN, options: { character_asset_id: PHOTO } }).then((r) => [r.eligible, r.reason]), [true, "text_made"]);
  const madeFail = fakeSb({}, { verdicts: [{ asset_id: PHOTO, sig, check_version: PROMPT_SCREEN_VERSION, kind: "text_made_fail" }] });
  assert.deepEqual(await pictureEligibility(madeFail, cartoon, { user_id: ANN, options: { character_asset_id: PHOTO } }).then((r) => [r.eligible, r.reason]), [false, "text_made_real_person"]);
  assert.equal(checks, 3, "a screened text-made character is not looked at");
});

test("direct: a Light swap of a non-human character goes straight to the second renderer, Higgsfield never sees it", async () => {
  const w = world(HF_DONE), job = lightJob(), sb = fakeSb(job, { seconds: 12 });
  assert.equal(await runRecastJob(sb, deps(w.fetchFn, DIRECT, 12), job), "done");
  assert.equal(hfSubmits(w), 0, "no Higgsfield request"); assert.equal(falSubmits(w), 1);
  assert.ok(w.calls.some((c: any) => c.url.includes("anthropic")), "a new upload is looked at");
  const p = lastProgress(sb); assert.equal(p.renderer, "second"); assert.equal(p.upscaled, true); assert.equal(p.spend_usd, 1.5264, "12 s x ($0.12 + $0.0072): a 12.000 s clip is not held by default (it would add a billed second)");
  assert.equal(p.render_pad, undefined); assert.ok(!pads.includes(12.083), "not padded");
  assert.equal(outputsOf(sb).audio, "muxed_from_source", "the person's own sound goes under it");
  assert.equal(outputsOf(sb).renderer, "second"); assert.equal(outputsOf(sb).request_id, "fal_1");
});

test("direct: a realistic human (new upload) renders on Higgsfield as before, at once and without a second look", async () => {
  const w = world(HF_DONE, true), job = lightJob(), sb = fakeSb(job, { seconds: 12 });
  assert.equal(await runRecastJob(sb, deps(w.fetchFn, DIRECT, 12), job), "done");
  assert.equal(falSubmits(w), 0); assert.equal(hfSubmits(w), 1, "Higgsfield takes it");
  assert.equal(w.calls.filter((c: any) => c.url.includes("anthropic")).length, 1, "the check runs once");
  assert.equal(lastProgress(sb).second_renderer.refused, "realistic_human");
});

test("direct: Clone8's library and an approved picture skip the check; a revoked one does not", async () => {
  const lib = world(HF_DONE, true), job1 = lightJob({ character: "santa", character_asset_id: null }), sb1 = fakeSb(job1, { seconds: 12 });
  assert.equal(await runRecastJob(sb1, deps(lib.fetchFn, DIRECT, 12), job1), "done");
  assert.ok(!lib.calls.some((c: any) => c.url.includes("anthropic")), "library: no check"); assert.equal(falSubmits(lib), 1); assert.equal(hfSubmits(lib), 0);
  const approval = { asset_id: PHOTO, object_key: `${ANN}/${PHOTO}.jpg`, sha256: "abc", bytes: 1000, revoked_at: null };
  const ok = world(HF_DONE, true), job2 = lightJob(), sb2 = fakeSb(job2, { seconds: 12, approvals: [approval] });
  assert.equal(await runRecastJob(sb2, deps(ok.fetchFn, DIRECT, 12), job2), "done");
  assert.ok(!ok.calls.some((c: any) => c.url.includes("anthropic")), "approved: no check"); assert.equal(falSubmits(ok), 1); assert.equal(hfSubmits(ok), 0);
  const gone = world(HF_DONE, true), job3 = lightJob(), sb3 = fakeSb(job3, { seconds: 12, approvals: [{ ...approval, revoked_at: "2026-12-17T00:00:00Z" }] });
  assert.equal(await runRecastJob(sb3, deps(gone.fetchFn, DIRECT, 12), job3), "done");
  assert.equal(falSubmits(gone), 0, "revoked: the check runs and keeps a realistic human on Higgsfield"); assert.equal(hfSubmits(gone), 1);
});

test("direct: the second renderer down -> tried again on the usual path, never back here; the direct switch off -> Higgsfield as before", async () => {
  const down = world(HF_DONE, false, false, true), job: any = lightJob(), sb = fakeSb(job, { seconds: 12 });
  assert.equal(await runRecastJob(sb, deps(down.fetchFn, DIRECT, 12), job), "requeued", "nothing charged, the queue tries again");
  assert.equal(falSubmits(down), 1); assert.equal(hfSubmits(down), 0); assert.match(job.progress.second_renderer.refused, /^failed/); assert.equal(job.progress.direct_window, null);
  const again = { ...job, attempts: 2 };
  assert.equal(await runRecastJob(fakeSb(again, { seconds: 12 }), deps(down.fetchFn, DIRECT, 12), again), "done", "second attempt: Higgsfield");
  assert.equal(falSubmits(down), 1, "not sent to the second renderer again"); assert.equal(hfSubmits(down), 1);
  const off = world(HF_DONE), job2 = lightJob(), sb2 = fakeSb(job2, { seconds: 12 });
  assert.equal(await runRecastJob(sb2, deps(off.fetchFn, ENV, 12), job2), "done");
  assert.equal(falSubmits(off), 0); assert.equal(hfSubmits(off), 1);
});

test("direct: a 30 s clip with camera cuts (a Trendjack) goes whole, not cut to 15 s and not in pieces", async () => {
  const w = world(HF_DONE), job = lightJob({ seconds: 30 }), sb = fakeSb(job, { seconds: 30 });
  let sentWindow = 0, fittedTo = 0;
  const d: any = { ...deps(w.fetchFn, DIRECT, 30), sceneCuts: async () => [8.2, 19.5], prescale: async (_s: string, t: string, win: number) => { sentWindow = win; await (await import("node:fs/promises")).writeFile(t, "scaled"); }, fit: async (_s: string, t: string, secs: number) => { fittedTo = secs; await (await import("node:fs/promises")).writeFile(t, "fit"); } };
  const credits = { ...job, credits_reserved: 560 };
  assert.equal(await runRecastJob(sb, d, credits), "done");
  assert.equal(sentWindow, 30, "the whole 30 s is sent"); assert.equal(falSubmits(w), 1); assert.equal(hfSubmits(w), 0);
  assert.ok(!Array.isArray(credits.progress?.pieces), "no long path"); assert.equal(fittedTo, 30, "cut to exactly the 30 s picked, never to 15 s");
  assert.equal(credits.progress.spend_usd, 3.816, "30 s x $0.1272 (no hold by default: it would add a billed second)");
});

test("direct: over 45 s, or a realistic human over 15 s, keeps the long path", async () => {
  for (const [label, secs, real] of [["50 s", 50, false], ["30 s realistic human", 30, true]] as const) {
    const w = world(HF_DONE, real), job: any = { ...lightJob({ seconds: secs }), credits_reserved: 900 }, sb = fakeSb(job, { seconds: secs });
    await runRecastJob(sb, { ...deps(w.fetchFn, DIRECT, secs), sceneCuts: async () => [] } as any, job).catch(() => undefined);
    assert.equal(falSubmits(w), 0, `${label}: not direct`); assert.equal(job.progress.engine, "seedance", `${label}: the long path as before`);
  }
});

test("Full stays on Higgsfield (premium); its content-safety refusal of a character goes to the second renderer", async () => {
  const w = world({ status: "nsfw", error: "The generated result was blocked by content safety checks. Try a different prompt or reference media." });
  const sb = fakeSb(swapJob());
  assert.equal(await runRecastJob(sb, deps(w.fetchFn, DIRECT), swapJob()), "done");
  assert.equal(hfSubmits(w), 1, "Full went to Higgsfield first"); assert.equal(falSubmits(w), 1, "then the second renderer");
  const human = world({ status: "nsfw", error: "blocked by content safety checks" }, true), sb2 = fakeSb(swapJob());
  assert.equal(await runRecastJob(sb2, deps(human.fetchFn, DIRECT), swapJob()), "failed", "a realistic human: refunded as before");
  assert.equal(falSubmits(human), 0);
});

test("a render that never finishes: cancelled at the time limit (no late bill on top of the fallback), then the usual path", async () => {
  const w = world(HF_DONE); let t = Date.parse("2026-12-17T08:00:00Z"); const cancels: string[] = [];
  const slow: any = async (url: string, init: any = {}) => {
    if (url.endsWith("/fal_1/status")) return { ok: true, status: 200, json: async () => ({ status: "IN_QUEUE" }), text: async () => JSON.stringify({ status: "IN_QUEUE" }) };
    if (url.endsWith("/fal_1/cancel")) { cancels.push(init.method); return { ok: true, status: 202, json: async () => ({}), text: async () => "{}" }; }
    return w.fetchFn(url, init);
  };
  const job: any = lightJob(), sb = fakeSb(job, { seconds: 12 });
  const d: any = { ...deps(slow, DIRECT, 12), now: () => (t += 6 * 60_000), sleep: async () => undefined };
  assert.equal(await runRecastJob(sb, d, job), "requeued");
  assert.deepEqual(cancels, ["PUT"], "the request is cancelled once");
  assert.match(job.progress.second_renderer.refused, /recast_timeout/); assert.equal(job.progress.fal, null);
});

test("direct: one person changes, or everyone; anything else keeps today's path", async () => {
  const { directWhoClear } = await import("../src/studio-swap-fal.js");
  const two = { people: [{ id: 1 }, { id: 2 }] };
  assert.equal(directWhoClear({}, {}), true, "not looked at yet"); assert.equal(directWhoClear({}, { people: [{ id: 1 }] }), true, "one person");
  assert.equal(directWhoClear({}, two), false, "two people"); assert.equal(directWhoClear({ targets: [{ id: 2 }] }, two), false, "even picked: the other one's shots would change too");
  assert.equal(directWhoClear({}, { trendjack: "couchdog" }), true, "a one-person Trendjack"); assert.equal(directWhoClear({}, { trendjack: "closer" }), false, "two people: today's path");
  assert.equal(directWhoClear({}, { trendjack: "elf" }), true, "everyone changes"); assert.equal(directWhoClear({ cast: [{}, {}] }, {}), false, "a cast");
  assert.equal(directWhoClear({ clone: { refs: [{ asset_id: "x" }] } }, {}), false, "a Remake's references");
});

test("billing (Dec 17 2026): the quote, the reservation and the charge agree; no extra second; the direct window is billed whole", async () => {
  const { quote } = await import("../src/studio.js");
  const costs = studioCosts(ENV, PLANS), per = costs.recast_light_second;
  const q12 = quote("swap", { model: "light", character: "noah" }, { kind: "video", probe: { duration: 12 } } as any, costs);
  assert.equal(q12.options.seconds, 12); assert.equal(q12.credits, 12 * per, "a 12.000 s clip is quoted 12 s (was 13)");
  const w = world({ status: "completed", video: { url: "https://cdn.example/hf.mp4" } }), job: any = { ...lightJob(), credits_reserved: q12.credits }, sb = fakeSb(job, { seconds: 12 });
  assert.equal(await runRecastJob(sb, { ...deps(w.fetchFn, DIRECT, 12), probeSeconds: async () => 11.889 } as any, job), "done");
  const charged = sb.calls.find((c: any) => c.name === "studio_complete").args.p_credits_charged;
  assert.equal(charged, 12 * per, "charged what was quoted and reserved, though the render came back 11.889 s");
  const w30 = world({ status: "completed", video: { url: "https://cdn.example/hf.mp4" } }), j30: any = { ...lightJob({ seconds: 30 }), credits_reserved: 560 }, sb30 = fakeSb(j30, { seconds: 30 });
  assert.equal(await runRecastJob(sb30, { ...deps(w30.fetchFn, DIRECT, 30), sceneCuts: async () => [] } as any, j30), "done");
  assert.equal(sb30.calls.find((c: any) => c.name === "studio_complete").args.p_credits_charged, 30 * per, "a 30 s direct job is charged 30 s (the old window would have charged 15), the rest of the reservation returned");
});

test("the renderer's 4n+1 frames at 24 fps: the hold always covers the clip, by at most a few frames", async () => {
  const { renderPadSeconds } = await import("../src/studio-swap-fal.js");
  for (const s of [5, 5.04, 6, 7.3, 11.95, 12, 12.064, 15.04, 17.8, 20.66, 29.88, 29.9, 30, 44.9, 45]) {
    const pad = renderPadSeconds(s), need = Math.ceil(s * 24 - 1e-6), inFrames = Math.floor((s + pad) * 24 + 1e-6);
    const out = inFrames - ((inFrames - 1) % 4); // the renderer keeps the largest 4n+1 frames it can (measured: 288 -> 285, 718 -> 717)
    assert.ok(out >= need, `${s} s: ${out} frames back for ${need} needed`); assert.ok(pad > 0 && pad <= 5 / 24 + 1e-9, `${s} s: hold ${pad} s`);
  }
  assert.equal(renderPadSeconds(12), 0.083); assert.equal(renderPadSeconds(29.9), 0.183);
});

test("a second-renderer render that still comes back short holds its last frame (no stretch, no drift), then the person's sound", async () => {
  const w = world({ status: "completed", video: { url: "https://cdn.example/hf.mp4" } }), job: any = lightJob(), sb = fakeSb(job, { seconds: 12 });
  const calls: string[] = [];
  const d: any = { ...deps(w.fetchFn, DIRECT, 12), probeTracks: async () => ({ v_start: 0, v_seconds: 11.875, v_frames: 285, a_seconds: 11.875 }),
    fit: async (_s: string, t: string) => { calls.push("fit"); await (await import("node:fs/promises")).writeFile(t, "fit"); },
    pad: async (_s: string, t: string, secs: number) => { calls.push(`pad:${secs}`); await (await import("node:fs/promises")).writeFile(t, "padded"); },
    mux: async (_r: string, s: string, t: string) => { calls.push(`mux:${s.endsWith("original.mp4")}`); await (await import("node:fs/promises")).writeFile(t, "muxed"); } };
  assert.equal(await runRecastJob(sb, d, job), "done");
  assert.ok(calls.includes("pad:12"), `held to 12 s: ${calls}`); assert.ok(!calls.includes("fit"), "never stretched"); assert.ok(calls.includes("mux:true"), "the original sound goes under it");
});

test("the hold: never past 45 s, by default only when it adds no billed second; 'always' holds every time; billing ignores it", async () => {
  const { renderPad } = await import("../src/studio-swap-fal.js");
  const ALWAYS = { STUDIO_SWAP_FAL_PAD: "always" };
  assert.equal(renderPad(12, {}), 0, "12.000 s: the hold would reach 12.083 s (13 billed): not by default");
  assert.equal(renderPad(12, ALWAYS), 0.083);
  assert.equal(renderPad(12.3, {}), 0.117, "12.3 s: 12.417 s stays inside the 13th second: held");
  for (const s of [5, 12, 29.9, 44.8, 44.9, 44.95, 45]) for (const env of [{}, ALWAYS]) assert.ok(Math.min(s, 44.96) + renderPad(s, env) <= 44.96 + 1e-9, `${s} s: never past 44.96 s sent`);
  assert.equal(renderPad(45, ALWAYS), 0, "exactly 45 s: no room, the render's last frame is held instead");
  assert.equal(renderPad(44.9, ALWAYS), 0.06, "44.9 s: held up to 44.96 s");
  // billing never sees the hold: the person pays the picked 12 s, whatever was sent
  const costs = studioCosts(ENV, PLANS), per = costs.recast_light_second;
  const w = world({ status: "completed", video: { url: "https://cdn.example/hf.mp4" } }), job: any = { ...lightJob(), credits_reserved: 12 * per }, sb = fakeSb(job, { seconds: 12 });
  assert.equal(await runRecastJob(sb, deps(w.fetchFn, { ...DIRECT, ...ALWAYS }, 12), job), "done");
  assert.equal(job.progress.render_pad, 0.083, "held"); assert.equal(sb.calls.find((c: any) => c.name === "studio_complete").args.p_credits_charged, 12 * per, "still charged 12 s");
});

test("the stretch sent is the stretch billed: a 12.03 s file goes as 12.00 s (billed 12); 12.06 s goes whole (billed 13)", async () => {
  for (const [len, sent] of [[12.03, 12], [12.06, 12.06], [29.9, 29.9]] as const) {
    const w = world({ status: "completed", video: { url: "https://cdn.example/hf.mp4" } }), job: any = { ...lightJob({ seconds: Math.ceil(len) }), credits_reserved: 800 }, sb = fakeSb(job, { seconds: len });
    let win = 0; const d: any = { ...deps(w.fetchFn, DIRECT, len), sceneCuts: async () => [], prescale: async (_s: string, t: string, m: number) => { win = m; await (await import("node:fs/promises")).writeFile(t, "scaled"); } };
    assert.equal(await runRecastJob(sb, d, job), "done");
    assert.equal(win, sent, `${len} s sent as ${sent} s`); assert.equal(job.progress.direct_window, sent);
  }
});

test("an exactly 45 s clip goes direct: sent as 44.96 s (under the maximum), cut back to the full 45 s, charged 45 s", async () => {
  const costs = studioCosts(ENV, PLANS), per = costs.recast_light_second;
  const w = world({ status: "completed", video: { url: "https://cdn.example/hf.mp4" } }), job: any = { ...lightJob({ seconds: 45 }), credits_reserved: 900 }, sb = fakeSb(job, { seconds: 45 });
  let sentMax = 0, cutTo = 0;
  const d: any = { ...deps(w.fetchFn, DIRECT, 45), sceneCuts: async () => [], probeTracks: async () => ({ v_start: 0, v_seconds: 44.875, v_frames: 1077, a_seconds: 44.875 }),
    prescale: async (_s: string, t: string, m: number) => { sentMax = m; await (await import("node:fs/promises")).writeFile(t, "scaled"); },
    pad: async (_s: string, t: string, secs: number) => { cutTo = secs; await (await import("node:fs/promises")).writeFile(t, "held"); } };
  assert.equal(await runRecastJob(sb, d, job), "done");
  assert.equal(sentMax, 44.96); assert.equal(cutTo, 45, "the short render is held to the full 45 s"); assert.equal(job.progress.direct_window, 45);
  assert.equal(sb.calls.find((c: any) => c.name === "studio_complete").args.p_credits_charged, 45 * per);
});

test("routing V2: each job keeps why it went where it went, and a provider's refusal category", async () => {
  const run = async (w: any, job: any, env: any, secs = 12) => { const sb = fakeSb(job, { seconds: secs }); await runRecastJob(sb, deps(w.fetchFn, env, secs), job); return job.progress; };
  assert.equal((await run(world(HF_DONE), lightJob(), DIRECT)).route_reason, "not_human");
  assert.equal((await run(world(HF_DONE, true), lightJob(), DIRECT)).route_reason, "realistic_human");
  assert.equal((await run(world(HF_DONE), lightJob(), ENV)).route_reason, "switch_off");
  assert.equal((await run(world(HF_DONE), lightJob({ character: "santa", character_asset_id: null }), DIRECT)).route_reason, "library");
  const full: any = await run(world({ status: "nsfw", error: "The generated result was blocked by content safety checks." }), swapJob(), DIRECT, 20);
  assert.equal(full.route_reason, "refusal_fallback:not_human", "Full went to Higgsfield (premium), its refusal to the cheaper renderer");
  assert.deepEqual([full.rejection.provider, full.rejection.category], ["higgsfield", "content_safety"]);
  assert.match(full.rejection.message, /content safety/);
  const down: any = await run(world(HF_DONE, false, false, true), lightJob(), DIRECT);
  assert.deepEqual([down.rejection.provider, down.rejection.category], ["fal", "failed"]);
});

test("eligibility (V2): a job with several pictures goes to the cheaper renderer only when every one of them passes", async () => {
  const PHOTO2 = "ffffffff-ffff-4fff-8fff-ffffffffffff";
  const approval = { asset_id: PHOTO, object_key: `${ANN}/${PHOTO}.jpg`, sha256: "abc", bytes: 1000, revoked_at: null };
  const human = { fetch: world(HF_DONE, true).fetchFn, env: ENV, log: () => undefined }, cartoon = { fetch: world(HF_DONE, false).fetchFn, env: ENV, log: () => undefined };
  const sb = () => { const s = fakeSb({}, { approvals: [approval] }); s.tables.studio_assets.push({ id: PHOTO2, user_id: ANN, kind: "image", status: "ready", object_key: `${ANN}/${PHOTO2}.jpg`, sha256: "def", bytes: 2000 }); return s; };
  const el = (o: any, d: any) => pictureEligibility(sb(), d, { user_id: ANN, options: o }).then((r) => [r.eligible, r.reason, r.refs.map((x) => x.verdict).join(",")]);
  const clone = { clone: { refs: [{ asset_id: PHOTO }, { asset_id: PHOTO2 }] } };
  assert.deepEqual(await el(clone, human), [false, "realistic_human", "approved,realistic_human"], "an approved person plus an unapproved real person: Higgsfield");
  assert.deepEqual(await el(clone, cartoon), [true, "approved+not_human", "approved,not_human"]);
  const cast = { cast: [{ character: "santa" }, { character_asset_id: PHOTO2 }] };
  assert.deepEqual(await el(cast, human), [false, "realistic_human", "library,realistic_human"], "a library character plus a real person: Higgsfield");
  assert.deepEqual(await el({ cast: [{ character: "santa" }, { character_asset_id: "not-a-uuid" }] }, cartoon), [false, "missing", "library,missing"]);
  assert.deepEqual(await el({ clone: { refs: [{ asset_id: PHOTO }, { asset_id: "" }] } }, cartoon), [false, "missing", "missing"], "one bad reference is enough");
  assert.deepEqual(await el({ character: null, character_asset_id: null }, cartoon), [false, "no_character", ""], "no character at all is never eligible");
});

test("eligibility (V2): decided again right before sending; an approval revoked after the job started is never sent", async () => {
  const w = world(HF_DONE, true);
  // the job was decided direct (approved) earlier, then the server restarted and the approval was revoked meanwhile
  const job: any = { ...lightJob(), progress: { direct_window: 12, route_reason: "approved" } };
  const sb = fakeSb(job, { seconds: 12, approvals: [{ asset_id: PHOTO, object_key: `${ANN}/${PHOTO}.jpg`, sha256: "abc", bytes: 1000, revoked_at: "2026-12-17T12:00:00Z" }] });
  assert.equal(await runRecastJob(sb, deps(w.fetchFn, DIRECT, 12), job), "requeued", "nothing charged; tried again on the usual path");
  assert.equal(falSubmits(w), 0, "never sent to the cheaper renderer");
  assert.equal(job.progress.second_renderer.refused, "realistic_human", "recorded under the picture's reason, not as a renderer failure");
  assert.equal(job.progress.route_reason, "realistic_human"); assert.equal(job.progress.direct_window, null);
  const again = { ...job, attempts: 2 };
  assert.equal(await runRecastJob(fakeSb(again, { seconds: 12 }), deps(w.fetchFn, DIRECT, 12), again), "done");
  assert.equal(falSubmits(w), 0); assert.equal(hfSubmits(w), 1, "rendered on Higgsfield");
  // an expired one, the same
  const w2 = world(HF_DONE, true), job2: any = { ...lightJob(), progress: { direct_window: 12, route_reason: "approved" } };
  const sb2 = fakeSb(job2, { seconds: 12, approvals: [{ asset_id: PHOTO, object_key: `${ANN}/${PHOTO}.jpg`, sha256: "abc", bytes: 1000, revoked_at: null, expires_at: "2026-01-01T00:00:00Z" }] });
  assert.equal(await runRecastJob(sb2, deps(w2.fetchFn, DIRECT, 12), job2), "requeued"); assert.equal(falSubmits(w2), 0);
  // still approved: sent as decided
  const w3 = world(HF_DONE, true), job3: any = { ...lightJob(), progress: { direct_window: 12, route_reason: "approved" } };
  const sb3 = fakeSb(job3, { seconds: 12, approvals: [{ asset_id: PHOTO, object_key: `${ANN}/${PHOTO}.jpg`, sha256: "abc", bytes: 1000, revoked_at: null }] });
  assert.equal(await runRecastJob(sb3, deps(w3.fetchFn, DIRECT, 12), job3), "done"); assert.equal(falSubmits(w3), 1); assert.equal(hfSubmits(w3), 0);
});

test("early preview: the 480p render, fitted and under the person's sound, stored before the upscale; the final is the download; off by default", async () => {
  const { writeFile: wf } = await import("node:fs/promises");
  const w = world(HF_DONE), job: any = lightJob(), sb = fakeSb(job, { seconds: 12 });
  const muxes: any[] = [];
  const d = { ...deps(w.fetchFn, { ...DIRECT, STUDIO_EARLY_PREVIEW: "on" }, 12), mux: async (r: string, _s: string, t: string, secs?: number) => { muxes.push([r.split("/").pop(), secs]); await wf(t, "muxed"); } };
  assert.equal(await runRecastJob(sb, d, job), "done");
  assert.ok(sb.uploads.some((u: any) => /\/preview\.mp4$/.test(u.key)), "the preview is stored");
  assert.deepEqual(muxes, [["preview-fit.mp4", 12], ["final-fit.mp4", 12]], "the preview and the final: the same length, the same sound");
  const renews = sb.calls.filter((c: any) => c.name === "studio_renew").map((c: any) => c.args.p_progress);
  const iPreview = renews.findIndex((p: any) => p.preview_key), iUpscale = renews.findIndex((p: any) => p.fal_up);
  assert.ok(iPreview >= 0 && iPreview < iUpscale, "watchable before the upscale is even sent");
  assert.match(renews[iPreview].note, /ready to watch; enhancing to 1080p/);
  assert.ok(renews.slice(0, iPreview).every((p: any) => !p.preview_key), "no preview before the render is in");
  assert.equal(outputsOf(sb).key.split("/").pop(), "1.mp4", "the download is the final file, never the preview");
  const stages = lastProgress(sb).stages;
  for (const s of ["prepared", "render_submitted", "render_done", "preview", "upscale_submitted", "upscale_done", "finished"]) assert.ok(stages[s], s);
  const order = ["prepared", "render_submitted", "render_done", "preview", "upscale_submitted", "upscale_done", "finished"].map((s) => Date.parse(stages[s]));
  assert.ok(order.every((t, i) => i === 0 || t >= order[i - 1]), "stages in order");
  // a list of accounts: only theirs (the owner first)
  const { earlyPreviewOn } = await import("../src/studio-recast.js");
  assert.equal(earlyPreviewOn({ STUDIO_EARLY_PREVIEW: `x, ${ANN}` }, ANN), true); assert.equal(earlyPreviewOn({ STUDIO_EARLY_PREVIEW: "x" }, ANN), false); assert.equal(earlyPreviewOn({}, ANN), false);
  const w3 = world(HF_DONE), job3 = lightJob(), sb3 = fakeSb(job3, { seconds: 12 });
  assert.equal(await runRecastJob(sb3, deps(w3.fetchFn, { ...DIRECT, STUDIO_EARLY_PREVIEW: "someone-else" }, 12), job3), "done");
  assert.ok(!sb3.uploads.some((u: any) => /preview\.mp4$/.test(u.key)), "not on the list: no preview");
  // off by default: no preview, the stage times are kept anyway
  const w2 = world(HF_DONE), job2 = lightJob(), sb2 = fakeSb(job2, { seconds: 12 });
  assert.equal(await runRecastJob(sb2, deps(w2.fetchFn, DIRECT, 12), job2), "done");
  assert.ok(!sb2.uploads.some((u: any) => /preview\.mp4$/.test(u.key))); assert.ok(lastProgress(sb2).stages.finished && !lastProgress(sb2).stages.preview);
});
