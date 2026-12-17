import test from "node:test";
import assert from "node:assert/strict";
import { routingReport, rendererOf } from "../src/studio-routing-report.js";
import { screenCharacterPrompt } from "../src/studio-likeness.js";

const row = (o: any) => ({ tool: "swap", status: "done", error_code: null, credits_reserved: 208, credits_charged: 192, started_at: "2026-12-17T10:00:00Z", finished_at: "2026-12-17T10:06:00Z", cost_measured: 0, cost_estimated: 1.5264, ...o });

test("routing report: renderer, reason, success, render time, measured vs estimated cost, refunds, margin, rejections, fallbacks", () => {
  const r = routingReport([
    row({ progress: { renderer: "second", route_reason: "not_human" } }),
    row({ progress: { renderer: "second", route_reason: "approved" }, cost_measured: 1.5, cost_estimated: 0 }),
    row({ status: "failed", credits_charged: 0, progress: { route_reason: "realistic_human", rejection: { provider: "higgsfield", category: "content_safety" } }, cost_estimated: 0 }),
    row({ progress: { route_reason: "full_premium" }, credits_reserved: 636, credits_charged: 636, cost_estimated: 7.0 }),
    row({ progress: { engine: "seedance", pieces: [{}], route_reason: "length" } }),
    row({ progress: { renderer: "second", route_reason: "refusal_fallback:not_human", second_renderer: {} } }),
    row({ progress: { route_reason: "realistic_human", second_renderer: { refused: "failed: renderer_busy" } } }),
  ], 0.016089);
  const cheap = r.by_renderer.find((g) => g.key === "cheaper")!;
  assert.deepEqual([cheap.jobs, cheap.done, cheap.success_rate, cheap.avg_render_s, cheap.cost_measured_usd, cheap.cost_estimated_usd, cheap.credits_charged, cheap.credits_refunded], [3, 3, 1, 360, 1.5, 3.0528, 576, 48]);
  assert.equal(cheap.revenue_low_usd, 9.27); assert.ok(cheap.gross_margin_low! > 0.5 && cheap.gross_margin_low! < 0.55, `margin ${cheap.gross_margin_low}`);
  const hf = r.by_renderer.find((g) => g.key === "higgsfield")!;
  assert.deepEqual([hf.jobs, hf.done, hf.failed, hf.credits_refunded], [3, 2, 1, 208 + 16]);
  assert.ok(r.by_reason.some((g) => g.key === "higgsfield_long | length"));
  assert.deepEqual(r.rejections, { "higgsfield:content_safety": 1 });
  assert.deepEqual(r.fallbacks, { direct_failed_then_usual_path: 1, refusal_then_cheaper: 1 });
  assert.equal(rendererOf({ renderer: "second" }), "cheaper"); assert.equal(rendererOf({}), "higgsfield");
  assert.ok(!JSON.stringify(r).includes("user"), "no user field anywhere");
});

test("the prompt screen (E3): a made-up person passes, a named real person fails, no answer keeps nothing", async () => {
  const reply = (obj: any, status = 200) => async () => ({ ok: status === 200, status, json: async () => ({ model: "claude-haiku-5-5", usage: {}, content: [{ type: "text", text: JSON.stringify(obj) }] }), text: async () => "err" });
  const env = { ANTHROPIC_API_KEY: "a" };
  assert.deepEqual(await screenCharacterPrompt({ env, fetch: reply({ real_person: false, reason: "a made-up chef" }) as any, log: () => undefined }, "a cheerful chef in a white jacket"), { verdict: "pass", reason: "a made-up chef" });
  assert.deepEqual(await screenCharacterPrompt({ env, fetch: reply({ real_person: true, reason: "names a real person" }) as any, log: () => undefined }, "Taylor Swift on stage"), { verdict: "fail", reason: "names a real person" });
  assert.equal(await screenCharacterPrompt({ env, fetch: reply({}, 500) as any, log: () => undefined }, "a chef"), null);
  assert.equal(await screenCharacterPrompt({ env: {}, fetch: reply({ real_person: false, reason: "" }) as any, log: () => undefined }, "a chef"), null, "no key: nothing kept");
});

test("provider text kept for the report: no links (signed or not), emails, keys, tokens, ids, file names or long numbers", async () => {
  const { scrubText } = await import("../src/scrub-text.js");
  const raw = "Failed to download https://gzv.supabase.co/storage/v1/object/sign/studio-uploads/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/x.jpg?token=eyJhbGciOiJIUzI1NiJ9.eyJ1cmwiOiJ4In0.abcDEF123 for jane.doe@mail.com (Authorization: Bearer sk-live-0123456789abcdefghijklmnop), file hotblonde.jpg, call +1 (415) 555-0199, user eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee, key fal_9f8e7d6c5b4a39281706f5e4d3c2b1a0";
  const out = scrubText(raw, 400)!;
  for (const bad of ["https://", "supabase.co", "token=", "eyJ", "jane.doe", "@mail.com", "sk-live", "hotblonde", "415", "555-0199", "eeeeeeee", "aaaaaaaa", "fal_9f8e"]) assert.ok(!out.includes(bad), `${bad} removed: ${out}`);
  assert.match(out, /^Failed to download \[link\] for \[email\]/);
  assert.equal(scrubText("This request could not be completed because of content safety restrictions."), "This request could not be completed because of content safety restrictions.", "plain words are kept");
  assert.equal(scrubText(""), null); assert.equal(scrubText(null), null);
  assert.ok(scrubText("x".repeat(500))!.length <= 160);
});

test("dashboard: picked people (shots rendered vs preserved, parts never sent, cost avoided, answers, failures), speed by stage, quality", async () => {
  const { pickedReport, speedReport, qualityReport } = await import("../src/studio-routing-report.js");
  const t = (s: number) => new Date(Date.UTC(2026, 11, 17, 21, 55, 0) + s * 1000).toISOString();
  // test 6 on the fix: two parts, Paris kept, no anchor
  const t6: any = { id: "84c837ce-1271-4c32-8aff-2989cc3f9ff4", tool: "swap", status: "done", error_code: null, credits_reserved: 280, credits_charged: 208, created_at: t(0), started_at: t(5), finished_at: t(380), cost_measured: 0.0052, cost_estimated: 1.19,
    progress: { engine: "seedance", route_reason: "people", pieces: [{ start: 0, end: 6.1 }, { start: 6.1, end: 12.1, keep: true }],
      presence: { v: 2, passes: 1, shots: [{ shot: 1, start: 0, end: 6.1, present: "yes" }, { shot: 2, start: 6.1, end: 12.1, present: "no" }], keep: [1], restore: [], verify: [] },
      stages: { prepared: t(14), render_submitted: t(15), render_done: t(360), assembled: t(372), finished: t(378) } } };
  // a one-part long shot with one doubtful shot put back after the render
  const doubt: any = { id: "j2", tool: "swap", status: "done", credits_reserved: 300, credits_charged: 300, created_at: t(0), started_at: t(1), finished_at: t(600), cost_measured: 0, cost_estimated: 3,
    progress: { engine: "seedance", pieces: [{ start: 0, end: 20 }], presence: { v: 2, passes: 2, shots: [{ start: 0, end: 9, present: "yes" }, { start: 9, end: 20, present: "unsure" }], keep: [], restore: [], verify: [[9, 20]] }, presence_verified: { restore: [[9, 20]] } } };
  const lost: any = { id: "j3", tool: "swap", status: "failed", error_code: "target_not_found", credits_reserved: 200, credits_charged: 0, progress: {} };
  const cheap: any = { id: "j4", tool: "swap", status: "done", credits_reserved: 192, credits_charged: 192, created_at: t(0), started_at: t(2), finished_at: t(400),
    progress: { renderer: "second", route_reason: "not_human", preview_key: "k", quality: { verdict: "ok" }, stages: { prepared: t(12), render_submitted: t(13), render_running: t(40), render_done: t(250), preview: t(262), upscale_submitted: t(263), upscale_done: t(390), finished: t(398) } } };
  const p = pickedReport([t6, doubt, lost, cheap], 0.17);
  assert.equal(p.jobs_checked, 2); assert.equal(p.shots, 4); assert.equal(p.shots_preserved, 2, "Paris kept + the doubtful shot put back"); assert.equal(p.shots_rendered, 2);
  assert.equal(p.parts_never_sent, 1); assert.equal(p.est_cost_avoided_usd, 1.7, "6 billed s of the kept part + the 4 s anchor not needed, at $0.17");
  assert.deepEqual(p.answers, { yes: 2, no: 1, unsure: 1 }); assert.equal(p.second_look_jobs, 1); assert.equal(p.checked_after_render, 1); assert.equal(p.put_back_after_render, 1); assert.equal(p.not_found, 1);
  const s = speedReport([t6, cheap]);
  const cheaper = s.find((x) => x.renderer === "cheaper")!.median_s, long = s.find((x) => x.renderer === "higgsfield_long")!.median_s;
  assert.deepEqual(cheaper, { queue: 2, prepare: 10, provider_queue: 27, render: 210, upscale: 127, finish: 8, first_watchable: 262, final: 398 });
  assert.equal(long.render, 345); assert.equal(long.finish, 6, "assembled -> finished"); assert.equal(long.first_watchable, 378, "no preview: the final is the first watchable");
  const q = qualityReport([t6, doubt, lost, cheap]);
  assert.equal(q.done, 3); assert.equal(q.confirmed_ok, 1); assert.equal(q.not_reviewed, 2); assert.equal(q.recent[0].kept_shots, 1);
});

test("dashboard: the owner marks a finished swap 'looks right' / 'defect' (kept on the job) and can watch it; anyone else gets 404", async () => {
  const { registerRoutingReport } = await import("../src/studio-routing-report.js");
  const { clearAdminCacheForTests } = await import("../src/studio-admin-auth.js");
  clearAdminCacheForTests();
  const ADMIN = "11111111-1111-4111-8111-111111111111", JOB = "84c837ce-1271-4c32-8aff-2989cc3f9ff4";
  const jobs: any[] = [{ id: JOB, status: "done", tool: "swap", progress: { route_reason: "people" }, outputs: [{ key: "u/j/l/1.mp4" }, { key: "u/j/l/1.jpg" }] }, { id: "22222222-2222-4222-8222-222222222222", status: "running", tool: "swap", progress: {} }];
  const sb: any = {
    auth: { admin: { getUserById: async (id: string) => ({ data: { user: id === ADMIN ? { email: "boss@clone8.io", email_confirmed_at: "2026-01-01" } : { email: "x@y.z" } } }) } },
    storage: { from: () => ({ createSignedUrl: async (k: string) => ({ data: { signedUrl: `https://signed/${k}` }, error: null }) }) },
    from: () => { const f: any[] = []; let patch: any = null; const run = () => { const hit = jobs.filter((r) => f.every((t) => t(r))); if (patch) hit.forEach((r) => Object.assign(r, patch)); return hit; };
      const q: any = { select: () => q, update: (p: any) => { patch = p; return q; }, eq: (k: string, v: any) => { f.push((r: any) => r[k] === v); return q; }, maybeSingle: async () => ({ data: run()[0] ?? null, error: null }), then: (ok: any, bad: any) => Promise.resolve({ data: run(), error: null }).then(ok, bad) };
      return q; },
  };
  const routes: Record<string, any> = {};
  registerRoutingReport({ get: (p: string, h: any) => { routes[`GET ${p}`] = h; }, post: (p: string, h: any) => { routes[`POST ${p}`] = h; } } as any, () => sb, { env: { STUDIO_ADMIN_EMAILS: "boss@clone8.io" } });
  const call = async (k: string, req: any) => { let code = 200, body: any; const res: any = { setHeader: () => undefined, status: (c: number) => { code = c; return res; }, json: (b: any) => { body = b; return res; } }; await routes[k]({ body: {}, params: {}, query: {}, ...req }, res); return { code, body }; };
  const admin = { auth: { user_id: ADMIN, email: "boss@clone8.io" } };
  assert.equal((await call("POST /api/studio/admin/routing/quality", { auth: { user_id: "33333333-3333-4333-8333-333333333333", email: "x@y.z" }, body: { job_id: JOB, verdict: "ok" } })).code, 404);
  const ok = await call("POST /api/studio/admin/routing/quality", { ...admin, body: { job_id: JOB, verdict: "defect", note: "Paris dancer changed" } });
  assert.equal(ok.code, 200); assert.equal(jobs[0].progress.quality.verdict, "defect"); assert.equal(jobs[0].progress.route_reason, "people", "the rest of the job's progress is kept");
  assert.equal((await call("POST /api/studio/admin/routing/quality", { ...admin, body: { job_id: JOB, verdict: null } })).body.quality, null, "cleared");
  assert.equal((await call("POST /api/studio/admin/routing/quality", { ...admin, body: { job_id: "22222222-2222-4222-8222-222222222222", verdict: "ok" } })).code, 404, "only finished jobs");
  const v = await call("GET /api/studio/admin/routing/job/:id/video", { ...admin, params: { id: JOB } });
  assert.equal(v.body.url, "https://signed/u/j/l/1.mp4", "the video, not the poster");
});
