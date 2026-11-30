// The 50 % margin floor (owner, Nov 29 2026): every paid run measured from the cost ledger; the server time a run holds
// in the cutter booked against it; Clips' margin read from the ledger, its alert at the floor.
import { test } from "node:test";
import assert from "node:assert/strict";
import { featureOf, floorMail, marginFloor, underFloor } from "../src/margin-watch.ts";
import { bookCutterTime, cutGate, resetCutGate } from "../src/studio-capacity.ts";
import { bufferedCostsForTests, initCosts, resetCostsForTests, withCostRun } from "../src/studio-costs.ts";
import { backendUsdPerSecond } from "../src/cost-overheads.ts";
import { clipsRuns, ledgerByJob, minMargin } from "../src/clips-watch.ts";

const J = "11111111-2222-3333-4444-555555555555", U = "99999999-2222-3333-4444-555555555555";

test("margin floor: 50 % unless set; features named as the owner names them", () => {
  assert.equal(marginFloor({}), 0.5); assert.equal(marginFloor({ STUDIO_MARGIN_FLOOR: "0.6" }), 0.6); assert.equal(marginFloor({ STUDIO_MARGIN_FLOOR: "7" }), 0.5);
  assert.equal(featureOf({ tool: "kage_motion", options: { story: { style: "blocky", engine: "premium" } } }), "In This Town");
  assert.equal(featureOf({ tool: "kage_motion", options: { story: { byo: true, style: "blocky" } } }), "Signature in your own Claude");
  assert.equal(featureOf({ tool: "kage_motion", options: { story: { topic: "x" } } }), "Build Stories");
  assert.equal(featureOf({ tool: "splitscreen" }), "splitscreen");
  assert.equal(minMargin({}), 0.5, "the Clips alert is at the floor too (30 % before)");
});

test("runs under the floor: priced from their own ledger rows at the cheapest credit, worst first; runs without rows are not judged", () => {
  const credit = 0.016;
  const jobs = [
    { id: "a", tool: "kage_motion", options: { story: { style: "blocky" } }, credits_charged: 420 }, // $6.72 revenue
    { id: "b", tool: "post_captions", credits_charged: 10 },                                           // $0.16
    { id: "c", tool: "splitscreen", credits_charged: 100 },                                            // $1.60
    { id: "d", tool: "stunts", credits_charged: 50 },                                                  // no rows
  ];
  const costs = [{ job_id: "a", provider: "anthropic", usd: 3.1 }, { job_id: "a", provider: "aws", usd: 1.05 }, { job_id: "b", provider: "anthropic", usd: 0.1 }, { job_id: "c", provider: "render", usd: 0.2 }];
  const u = underFloor(jobs, costs, 0.5, credit);
  assert.deepEqual(u.map((x) => [x.job, x.feature, x.margin]), [["b", "post_captions", 0.38], ["a", "In This Town", 0.38]], "worst first (37.5 % before 38.2 %)");
  assert.deepEqual(u.find((x) => x.job === "a")!.by, { anthropic: 3.1, aws: 1.05 });
  const m = floorMail(u, 0.5); assert.match(m.subject, /^2 runs under the 50 % margin floor \(.*In This Town/); assert.match(m.text, /In This Town · run a · 420 credits = \$6\.72 · cost \$4\.15 · margin 38 % · anthropic \$3\.10, aws \$1\.05/);
});

test("the cutter books the seconds a run holds it against that run; outside a run, or when the caller books its own, nothing", async () => {
  resetCostsForTests(); initCosts((() => ({})) as any); resetCutGate();
  await withCostRun({ job_id: J, user_id: U, tool: "clips" }, () => cutGate({}).run(async () => { await new Promise((r) => setTimeout(r, 60)); }));
  const rows = bufferedCostsForTests(); assert.equal(rows.length, 1);
  assert.equal(rows[0].job_id, J); assert.equal(rows[0].source, "clips_cutter"); assert.equal(rows[0].provider, "render");
  assert.ok(rows[0].usd > 0 && rows[0].usd < 0.0001, `${rows[0].usd}`); assert.ok(Math.abs(rows[0].usd - (rows[0].units as any).seconds * backendUsdPerSecond()) < 1e-5);
  await cutGate({}).run(async () => undefined); // no run: not booked
  await withCostRun({ job_id: J, user_id: U, tool: "captions" }, () => cutGate({}).run(async () => { await new Promise((r) => setTimeout(r, 20)); }, undefined, { book: false }));
  assert.equal(bufferedCostsForTests().length, 1);
  bookCutterTime(2000, 2); assert.equal(bufferedCostsForTests().length, 1, "outside a run");
  resetCostsForTests();
});

test("Clips' margin from the ledger when the run has rows (proxy, Claude, transcription, server time); the estimate otherwise", () => {
  const job = (id: string) => ({ id, user_id: U, status: "done", error_code: null, credits_charged: 100, options: { seconds: 600 }, created_at: "2026-11-29T10:00:00Z", started_at: "2026-11-29T10:00:00Z", finished_at: "2026-11-29T10:10:00Z" });
  const ledger = ledgerByJob([{ job_id: "r1", provider: "youtube_proxy", usd: 0.3 }, { job_id: "r1", provider: "anthropic", usd: 0.2 }, { job_id: "r1", provider: "elevenlabs_scribe", usd: 0.04 }, { job_id: "r1", provider: "render", usd: 0.01 }]);
  const [a, b] = clipsRuns([job("r1"), job("r2")], [], Date.parse("2026-11-29T11:00:00Z"), undefined as any, ledger);
  assert.equal(a.cost.ledger, true); assert.equal(a.cost.total, 0.55); assert.equal(a.cost.server, 0.01);
  assert.ok(!b.cost.ledger, "no rows: the estimate");
});
