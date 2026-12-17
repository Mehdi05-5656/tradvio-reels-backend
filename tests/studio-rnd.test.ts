import test from "node:test";
import assert from "node:assert/strict";
import { billDays, buildRnd, cleanBill, periodOf, ptDay, rndReason, vendorKey, type RndBill, type RndRow } from "../src/studio-rnd.js";

const ME = "11111111-1111-4111-8111-111111111111", CUST = "22222222-2222-4222-8222-222222222222", RERUN = "33333333-3333-4333-8333-333333333333";
const internal = new Set([ME]), reruns = new Set([RERUN]);
const row = (o: Partial<RndRow>): RndRow => ({ spent_at: "2026-12-10T20:00:00Z", provider: "fal", usd: 1, writer: "backend", source: "x", ...o });

test("what counts as R&D: our accounts, hand bookings, test re-runs; never a customer's run or a running cost", () => {
  assert.equal(rndReason(row({ user_id: ME }), internal, reruns), "our_account");
  assert.equal(rndReason(row({ writer: "ad-studio-thread" }), internal, reruns), "booked");
  assert.equal(rndReason(row({ writer: "manual" }), internal, reruns), "booked");
  assert.equal(rndReason(row({ source: "r&d test", user_id: CUST }), internal, reruns), "booked");
  assert.equal(rndReason(row({ job_id: RERUN, user_id: CUST }), internal, reruns), "test_rerun");
  assert.equal(rndReason(row({ user_id: CUST }), internal, reruns), null);
  assert.equal(rndReason(row({ writer: "cost-overheads", provider: "render" }), internal, reruns), null);
  assert.equal(vendorKey("elevenlabs_scribe"), "elevenlabs");
});

test("periods: Monday weeks, fixed two-week blocks, calendar months (Pacific days)", () => {
  assert.deepEqual(periodOf("2026-12-17", "week"), { start: "2026-12-14", end: "2026-12-21" });
  assert.deepEqual(periodOf("2026-12-14", "week"), { start: "2026-12-14", end: "2026-12-21" });
  assert.deepEqual(periodOf("2026-12-17", "2week"), { start: "2026-12-07", end: "2026-12-21" });
  assert.deepEqual(periodOf("2026-12-06", "2week"), { start: "2026-11-23", end: "2026-12-07" });
  assert.deepEqual(periodOf("2026-12-17", "month"), { start: "2026-12-01", end: "2027-01-01" });
  assert.equal(ptDay("2026-12-17T05:00:00Z"), "2026-12-16"); // 9 PM Pacific the day before
});

test("a monthly bill counts its full price once per billing period; a one-off on its day", () => {
  const m: RndBill = { id: "b", vendor: "higgsfield", label: "plan", usd: 31, cadence: "monthly", starts_on: "2026-12-01", ends_on: null, note: null };
  const dec = billDays(m, "2026-12-01", "2027-01-01"); assert.equal(dec.size, 31); assert.ok(Math.abs([...dec.values()].reduce((a, v) => a + v, 0) - 31) < 1e-9);
  const half = billDays({ ...m, ends_on: "2026-12-15" }, "2026-12-01", "2027-01-01"); assert.equal(half.size, 15);
  // the owner's Higgsfield plan: Black Friday month Nov 28 - Dec 27 at $444.40, then $860 from Dec 28
  const bf = billDays({ ...m, usd: 444.4, starts_on: "2026-11-28", ends_on: "2026-12-27" }, "2026-11-01", "2027-03-01");
  assert.equal(bf.size, 30); assert.ok(Math.abs([...bf.values()].reduce((a, v) => a + v, 0) - 444.4) < 1e-9);
  const reg = billDays({ ...m, usd: 860, starts_on: "2026-12-28" }, "2026-11-01", "2027-02-28");
  assert.ok(Math.abs([...reg.entries()].filter(([d]) => d < "2027-01-28").reduce((a, [, v]) => a + v, 0) - 860) < 1e-9);
  assert.equal(billDays({ ...m, starts_on: "2027-01-31" }, "2027-02-01", "2027-03-01").get("2027-02-27")! > 0, true); // Jan 31 -> Feb 28
  const once = billDays({ ...m, cadence: "once", starts_on: "2026-12-05", usd: 50 }, "2026-12-01", "2027-01-01"); assert.deepEqual([...once.entries()], [["2026-12-05", 50]]);
});

test("the view: history, the current period so far plus its rest, and the forecast from the last 28 days", () => {
  const rows: RndRow[] = [];
  // 28 days before Dec 17 (Nov 19..Dec 16): $2/day on fal by our account, $1/day of a customer (not counted)
  for (let i = 1; i <= 28; i++) { const d = new Date(Date.UTC(2026, 11, 17 - i, 20)).toISOString(); rows.push(row({ spent_at: d, user_id: ME, usd: 2 })); rows.push(row({ spent_at: d, user_id: CUST, usd: 1 })); }
  rows.push(row({ spent_at: "2026-12-17T18:00:00Z", user_id: ME, provider: "higgsfield", usd: 10 })); // today
  rows.push(row({ spent_at: "2026-12-16T18:00:00Z", writer: "tiny-thread", provider: "monid", usd: 0.05 }));
  rows.push(row({ spent_at: "2026-12-01T18:00:00Z", user_id: ME, provider: "elevenlabs_scribe", usd: 0.01 })); // tiny, but a main vendor
  const bills: RndBill[] = [{ id: "b", vendor: "anthropic", label: "Claude Max", usd: 31, cadence: "monthly", starts_on: "2026-12-01", ends_on: null, note: null }];
  const v = buildRnd(rows, bills, { grain: "week", today: "2026-12-17", internal, reruns });
  const cur = v.periods.find((p) => p.kind === "current")!;
  assert.equal(cur.start, "2026-12-14"); assert.equal(cur.elapsed_days, 4);
  // so far: Mon-Wed fal $6 + monid $0.05 (Tue) + Higgsfield $10 today + 4 days of Claude at $1 = $20.05
  assert.equal(cur.total, 20.05);
  // the rest (Fri-Sun, 3 days): fal $2/day + a little monid + Claude $1/day
  assert.ok(Math.abs(cur.forecast - (3 * 2 + 3 * 0.05 / 28 + 3)) < 0.01, String(cur.forecast));
  assert.equal(v.periods.filter((p) => p.kind === "forecast").length, 4);
  const next = v.periods.find((p) => p.kind === "forecast")!; assert.ok(Math.abs(next.forecast - (14 + 7 * 0.05 / 28 + 7)) < 0.01);
  // colours: fal, Higgsfield, Claude named; Monid (well under 3 %) goes to Other
  assert.deepEqual(v.vendors.map((x) => x.key), ["anthropic", "higgsfield", "fal", "elevenlabs", "other"]);
  assert.equal(v.vendors.find((x) => x.key === "fal")!.slot, 3); // the colour follows the vendor, not its rank
  assert.equal(v.first_day, "2026-11-19");
  assert.ok(v.purposes.some((p) => p.what === "Tiny (lab test)"));
  // a customer's dollars never appear
  assert.equal(v.totals.metered_all_time, 56 + 10 + 0.05 + 0.01);
});

test("bills are checked before they are saved", () => {
  assert.deepEqual(cleanBill({ vendor: "Higgsfield", label: " Ultra ", usd: "49.5", cadence: "monthly", starts_on: "2026-12-01" }), { ok: true, bill: { vendor: "higgsfield", label: "Ultra", usd: 49.5, cadence: "monthly", starts_on: "2026-12-01", ends_on: null, note: null } });
  assert.equal((cleanBill({ vendor: "fal", label: "x", usd: 0, cadence: "once", starts_on: "2026-12-01" }) as any).error, "usd_invalid");
  assert.equal((cleanBill({ vendor: "fal", label: "x", usd: 5, cadence: "weekly", starts_on: "2026-12-01" }) as any).error, "cadence_invalid");
  assert.equal((cleanBill({ vendor: "fal", label: "x", usd: 5, cadence: "monthly", starts_on: "2026-12-01", ends_on: "2026-11-01" }) as any).error, "ends_on_invalid");
});
