import test from "node:test";
import assert from "node:assert/strict";
import { daysToSquare, falGap, reconcileFalDay, startFalReconcile, sumUsage } from "../src/fal-reconcile.js";
import { rndReason, threadName } from "../src/studio-rnd.js";

function fakeSb(rows: any[]) {
  const inserted: any[] = [];
  const sb: any = { from: () => {
    const f: Array<(r: any) => boolean> = []; let ins: any = null, lo = 0, hi = 1e9;
    const run = () => { if (ins) { inserted.push(ins); rows.push(ins); return [ins]; } return rows.filter((r) => f.every((t) => t(r))).slice(lo, hi + 1); };
    const q: any = { select: () => q, order: () => q, limit: (n: number) => { hi = n - 1; return q; }, range: (a: number, b: number) => { lo = a; hi = b; return q; },
      eq: (k: string, v: any) => { f.push((r) => r[k] === v); return q; }, gte: (k: string, v: any) => { f.push((r) => r[k] >= v); return q; }, lt: (k: string, v: any) => { f.push((r) => r[k] < v); return q; },
      insert: (r: any) => { ins = r; return q; }, then: (ok: any, bad: any) => Promise.resolve({ data: run(), error: null }).then(ok, bad) };
    return q; } };
  return { sb, inserted };
}
const ENV = { FAL_BILLING_KEY: "k_test" };
function falServer(pages: any[]) {
  const asked: string[] = [];
  const f: any = async (url: string, init: any) => { asked.push(url); assert.equal(init.headers.Authorization, "Key k_test"); const p = pages[asked.length - 1]; return { ok: true, status: 200, json: async () => p }; };
  return { f, asked };
}
const line = (endpoint_id: string, cost_total: number) => ({ endpoint_id, unit: "image", quantity: 1, unit_price: cost_total, cost_total, cost: cost_total, currency: "USD" });

test("fal's lines add up; the gap is never negative; a non-USD line is refused", () => {
  const s = sumUsage([line("a", 1.5), line("b", 0.25), line("a", 0.5)]);
  assert.equal(s.usd, 2.25); assert.deepEqual(s.top[0], { endpoint: "a", usd: 2 });
  assert.equal(falGap(2.25, 3), 0); assert.equal(falGap(65.8426, 13.4971), 52.3455);
  assert.throws(() => sumUsage([{ ...line("a", 1), currency: "EUR" }]));
});

test("one UTC day: fal's summary (all pages) minus what our code booked, written once as an R&D row", async () => {
  const rows: any[] = [
    { provider: "fal", usd: 13.4971, spent_at: "2026-12-16T10:00:00Z", ref: null },
    { provider: "fal", usd: 1, spent_at: "2026-12-17T01:00:00Z", ref: null }, // the next day: not counted
    { provider: "anthropic", usd: 9, spent_at: "2026-12-16T10:00:00Z", ref: null },
  ];
  const { sb, inserted } = fakeSb(rows);
  const { f, asked } = falServer([{ summary: [line("kling/v4/video-to-video/edit", 20.09)], has_more: true, next_cursor: "Mg==" }, { summary: [line("openrouter/router", 45.7526)], has_more: false, next_cursor: null }]);
  const r: any = await reconcileFalDay(sb, "2026-12-16", { env: ENV, fetch: f, log: () => {} });
  assert.equal(r.billed_usd, 65.8426); assert.equal(r.booked_usd, 13.4971); assert.equal(r.gap_usd, 52.3455);
  assert.match(asked[0], /start=2026-12-16&end=2026-12-17&timezone=UTC&timeframe=day&expand=summary/);
  assert.match(asked[1], /cursor=Mg%3D%3D/);
  assert.equal(inserted.length, 1);
  const row = inserted[0];
  assert.equal(row.ref, "fal-gap:2026-12-16"); assert.equal(row.writer, "rnd-fal"); assert.equal(row.usd, 52.3455); assert.equal(row.spent_at, "2026-12-16T12:00:00.000Z");
  // it counts as R&D on the page, under "fal (lab test)"
  assert.equal(rndReason(row, new Set(), new Set()), "booked"); assert.equal(threadName(row.writer, row.source), "fal (lab test)");
  // the second time: nothing is asked or written; its own row is not counted as booked
  const again: any = await reconcileFalDay(sb, "2026-12-16", { env: ENV, fetch: f, log: () => {} });
  assert.equal(again.skipped, "already squared"); assert.equal(inserted.length, 1); assert.equal(asked.length, 2);
});

test("off without the key; days to square are the last 14 finished UTC days", async () => {
  assert.equal(startFalReconcile(() => ({}) as any, { env: {} }), null);
  const { sb } = fakeSb([]);
  assert.equal(((await reconcileFalDay(sb, "2026-12-16", { env: {} })) as any).skipped, "no FAL_BILLING_KEY");
  const d = daysToSquare(Date.parse("2026-12-18T05:00:00Z")); // 5 h into Dec 18 UTC: Dec 17 not settled yet
  assert.equal(d.length, 14); assert.equal(d[d.length - 1], "2026-12-16"); assert.equal(d[0], "2026-12-03");
  assert.equal(daysToSquare(Date.parse("2026-12-18T07:00:00Z")).at(-1), "2026-12-17");
});
