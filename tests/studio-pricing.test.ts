import test from "node:test";
import assert from "node:assert/strict";
import { netPerCredit, creditValueFloor, creditsForCost, higgsfieldDiscount, studioCosts, planFeatureLines, unitEconomics, packsClearFloor, PACKS, HIGGSFIELD_RATES, MARGIN_TARGET, PREMIUM_MARGIN, marginForSecond, bestGrossPerCredit, creditsPerSecond, SOCIAL_ACCOUNTS, SOCIAL_SEAT_USD } from "../src/studio-pricing.js";
import { PLANS, COSTS, quote } from "../src/studio.js";

test("a credit's worth: Stripe's cut comes off first, the floor is the cheapest plan", () => {
  assert.ok(Math.abs(netPerCredit(79, 3500) - 0.02183) < 0.0001);
  assert.ok(Math.abs(creditValueFloor(PLANS) - 0.01612) < 0.0001, "Studio annual sets the floor");
});

test("prices are derived from cost, at 50% or (for expensive models) 20%, never typed in", () => {
  const floor = creditValueFloor(PLANS);
  assert.equal(creditsForCost(0.681, floor), 85, "full Recast at 720p list, at the standard margin");
  assert.equal(creditsForCost(0.681, floor, PREMIUM_MARGIN), 53, "and at the premium margin");
  const c = studioCosts({}, PLANS);
  assert.deepEqual({ ...c, credit_floor: undefined }, { blueprint_copy: 12, blueprint_plus_copy: 24, recast_second: 53, recast_light_second: 16, character_image: 12, credit_floor: undefined, light_margin: PREMIUM_MARGIN });
  assert.deepEqual(COSTS, studioCosts(process.env, PLANS), "the exported constant is the same derivation under the process environment");
  for (const [tool, credits, cost] of [["recast_second", c.recast_second, HIGGSFIELD_RATES.full["720p"]], ["recast_light_second", c.recast_light_second, HIGGSFIELD_RATES.light["720p"]]] as const) {
    const margin = (credits * floor - cost) / (credits * floor);
    assert.ok(margin >= PREMIUM_MARGIN, `${tool} keeps ${Math.round(margin * 100)}% at the floor`);
  }
});

test("the premium tier: 30 s that would cost a person $10 or more at 50% (on the cheapest credits) is sold at 20%", () => {
  const thirtyAt50 = (usd: number) => creditsForCost(usd * 30, creditValueFloor(PLANS), MARGIN_TARGET) * bestGrossPerCredit(PLANS);
  assert.equal(marginForSecond(0.463, PLANS), PREMIUM_MARGIN, `Seedance 2.5: $${thirtyAt50(0.463).toFixed(2)} for 30 s at 50%`);
  assert.equal(marginForSecond(0.20, PLANS), PREMIUM_MARGIN, `Genjutsu Light: $${thirtyAt50(0.2).toFixed(2)}`);
  assert.equal(marginForSecond(0.681, PLANS), PREMIUM_MARGIN, "Genjutsu full");
  assert.equal(marginForSecond(0.084, PLANS), MARGIN_TARGET, `Kling 3.0: $${thirtyAt50(0.084).toFixed(2)}`);
  assert.equal(marginForSecond(0.13, PLANS), MARGIN_TARGET, "MiniMax H3");
  assert.ok(thirtyAt50(0.163) >= 10 && marginForSecond(0.163, PLANS) === PREMIUM_MARGIN && marginForSecond(0.15, PLANS) === MARGIN_TARGET, "the line sits near $0.16 a second");
  assert.equal(creditsPerSecond(0.463, PLANS), 36);
});

test("a discount we get is our margin: prices stay at list whatever HIGGSFIELD_DISCOUNT says; nonsense values are ignored", () => {
  assert.equal(higgsfieldDiscount({ HIGGSFIELD_DISCOUNT: "0.5" }), 0.5);
  assert.equal(higgsfieldDiscount({ HIGGSFIELD_DISCOUNT: "banana" }), 0);
  assert.equal(higgsfieldDiscount({ HIGGSFIELD_DISCOUNT: "5" }), 0.9);
  for (const d of ["0.15", "0.5"]) assert.deepEqual(studioCosts({ HIGGSFIELD_DISCOUNT: d, HIGGSFIELD_SEEDANCE_DISCOUNT: d }, PLANS), studioCosts({}, PLANS), `a ${d} discount does not lower prices`);
  const e = unitEconomics({ HIGGSFIELD_DISCOUNT: "0.5" }, PLANS);
  const light = e.rows[0].tools.find((t) => t.tool === "recast_light_second")!;
  assert.ok(light.margin > unitEconomics({}, PLANS).rows[0].tools.find((t) => t.tool === "recast_light_second")!.margin, "the sheet shows the discount as extra margin");
  assert.equal(quote("recast", { character: "noah" }, { kind: "video", probe: { duration: 10 } }, studioCosts({ HIGGSFIELD_DISCOUNT: "0.5" }, PLANS)).credits, 10 * 53, "a 10.0 s file is 10 s (no extra second since Dec 17 2026), at list");
});

test("social accounts: 1, 3 and 5 with the plan; an extra one is $19 a month ($17 on annual), 50% over the posting service's $8.99", () => {
  assert.deepEqual(SOCIAL_ACCOUNTS, { starter: 1, creator: 3, studio: 5, business: 10 }); // Business (studio-business.ts): ten, at any size
  for (const [price, cost] of [[SOCIAL_SEAT_USD.month, 8.99], [SOCIAL_SEAT_USD.year_per_month, 7.99]]) assert.ok((price * 0.971 - cost) / (price * 0.971) >= 0.5, `${price} keeps half after Stripe`);
});

test("plan cards state the credits only; copies and seconds are not promised per plan", () => {
  const lines = planFeatureLines(PLANS[1], studioCosts({}, PLANS));
  assert.deepEqual(lines, ["3,500 credits a month"]);
});

test("the economics sheet shows every plan and tool at or above its tier's target", () => {
  const e = unitEconomics({}, PLANS);
  assert.equal(e.rows.length, PLANS.length * 2);
  for (const r of e.rows) for (const t of r.tools) { const target = (t as any).tier_margin ?? MARGIN_TARGET; assert.ok(t.margin >= target - 0.001, `${r.plan} ${r.interval} ${t.tool} ${t.margin} (target ${target})`); }
  assert.equal(e.resolution, "720p");
});

test("credit packs never undercut the plans' per-credit value", () => {
  assert.ok(packsClearFloor(PLANS));
  for (const p of PACKS) assert.ok(netPerCredit(p.usd, p.credits) > creditValueFloor(PLANS), p.id);
  assert.deepEqual(PACKS.map((p) => p.credits), [500, 2000, 6000]);
});

test("a quote is planned over the real stretch, not the billed whole seconds (test 6, Dec 17 2026: 280 -> 265)", async () => {
  const { quote, COSTS, lightCredits } = await import("../src/studio.js");
  const { planLongPath } = await import("../src/studio-longpath.js");
  const asset: any = { kind: "video", probe: { duration: 12.1, cuts: [6.1] } };
  const q = quote("swap", { model: "light", character: "cheetah", targets: ["gray striped tee"] }, asset, COSTS);
  assert.equal(q.options.seconds, 13, "billed whole seconds unchanged"); assert.equal(q.credits, 265, "the plan over 12.1 s: 7 + 6 Light s + a 4 s anchor = $3.40 at list");
  assert.equal(lightCredits(13, asset, COSTS, {}, 13), 280, "the old way: planned over 13 s, the last shot 7 s instead of 6 (+$0.20 = +15)");
  // the reconciliation of test 6 (charged 208): 280 - 15 (rounding) = 265; - 62 (no anchor: one part rendered) = 203;
  // the per-second floor 13 x 16 = 208 is higher, so 208 (+5). 15 + 62 - 5 = 72.
  const plan = planLongPath(12.1, [6.1], {});
  assert.equal(plan.list_usd, 3.4); assert.equal(plan.anchor_usd, 0.8);
  const noAnchor = Math.ceil((plan.list_usd - plan.anchor_usd) / ((1 - COSTS.light_margin!) * COSTS.credit_floor!));
  assert.equal(noAnchor, 203); assert.equal(Math.max(13 * COSTS.recast_light_second, noAnchor), 208);
  // a clip with no cut under 15 s is the plain per-second price either way
  assert.equal(quote("swap", { model: "light", character: "cheetah" }, { kind: "video", probe: { duration: 12.1, cuts: [] } } as any, COSTS).credits, 13 * COSTS.recast_light_second);
});
