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
