import test from "node:test";
import assert from "node:assert/strict";
import { PLANS, planById, subscriptionSnapshot, applyStripeEvent } from "../src/studio.js";
import { creditValueFloor, netPerCredit } from "../src/studio-pricing.js";
import { topupsClearFloor } from "../src/studio-topup.js";
import { BUSINESS_PRODUCT_ID, BUSINESS_TIERS, businessAboveFloor, businessCatalog, businessChangeQuote, businessChargeCents, businessCreditsForCharge, businessGate, businessMonthlyUsd, businessOfSubscription, businessPlan, businessPriceData, businessSeats, businessParallel, businessUpdateCredits, ensureBusinessProduct, invoiceChargesBusiness, isBusinessTier } from "../src/studio-business.js";

const ANN = "11111111-1111-4111-8111-111111111111";
const bizSub = (credits: number, interval: "month" | "year" = "month", extra: any = {}) => ({ id: "sub_b", customer: "cus_b", status: "active", metadata: { user_id: ANN, plan_id: "business", credits: String(credits) },
  items: { data: [{ id: "si_b", quantity: 1, current_period_start: 1764547200, current_period_end: 1767225600, price: { id: "price_inline", product: BUSINESS_PRODUCT_ID, unit_amount: businessChargeCents(credits, interval), recurring: { interval } } }] }, ...extra });

test("Business sizes: one rate, prices follow the credits, seats and runs grow with the size", () => {
  assert.equal(businessMonthlyUsd(10_000, "month"), 250); assert.equal(businessMonthlyUsd(10_000, "year"), 200);
  assert.equal(businessMonthlyUsd(40_000, "month"), 1000); assert.equal(businessMonthlyUsd(1_000_000, "month"), 25_000);
  assert.equal(businessChargeCents(10_000, "month"), 25_000); assert.equal(businessChargeCents(10_000, "year"), 240_000);
  assert.deepEqual(BUSINESS_TIERS.map(businessSeats), [3, 5, 10, 15, 25, 37, 60, 60, 60]);
  assert.deepEqual(BUSINESS_TIERS.map(businessParallel), [6, 8, 10, 12, 16, 16, 16, 16, 16]);
  assert.ok(isBusinessTier(20_000)); assert.ok(!isBusinessTier(15_000)); assert.ok(!isBusinessTier("20000"));
  const c = businessCatalog(); assert.equal(c.tiers.length, 9); assert.deepEqual(c.tiers[2], { credits: 40_000, monthly_usd: 1000, annual_usd_per_month: 800, seats: 10, parallel: 10 });
});

test("no Business size sells a credit under the floor every tool price is built on, and the individual plans do not move", () => {
  const floor = creditValueFloor(PLANS);
  assert.ok(businessAboveFloor(PLANS));
  for (const t of BUSINESS_TIERS) { assert.ok(netPerCredit(businessChargeCents(t, "month") / 100, t) > floor); assert.ok(netPerCredit(businessChargeCents(t, "year") / 100, t * 12) > floor); }
  assert.deepEqual(PLANS.map((p) => p.id), ["starter", "creator", "studio"]); // Business is not among them: the floor is theirs alone
  assert.ok(topupsClearFloor(PLANS)); // the Business top-up rate with its bonuses included
});

test("the plan by id: Business takes its size from the account's monthly credits", () => {
  assert.equal(planById("business", 60_000)?.credits, 60_000); assert.equal(planById("business", 60_000)?.parallel, 12);
  assert.equal(planById("business")?.credits, 10_000); assert.equal(planById("business", 12_345)?.credits, 10_000);
  assert.equal(planById("studio")?.credits, 10_000); assert.equal(planById("nope"), null);
  assert.equal(businessPlan(20_000).hd_clips, true);
});

test("a subscription is Business by its product and its size by what it charges, never by its metadata", () => {
  const s = subscriptionSnapshot(bizSub(40_000));
  assert.deepEqual([s.plan?.id, s.plan?.credits, s.plan?.parallel, s.interval, s.user_id], ["business", 40_000, 10, "month", ANN]);
  assert.equal(subscriptionSnapshot(bizSub(40_000, "year")).interval, "year");
  // metadata claiming more than the price pays for is ignored
  const lied = bizSub(10_000); lied.metadata.credits = "1000000";
  assert.equal(subscriptionSnapshot(lied).plan?.credits, 10_000);
  // an amount under the smallest size is no plan at all
  const under = bizSub(10_000); under.items.data[0].price.unit_amount = 100;
  assert.equal(subscriptionSnapshot(under).plan, null);
  assert.equal(businessCreditsForCharge(25_000, "month"), 10_000); assert.equal(businessCreditsForCharge(24_000, "month"), 0); assert.equal(businessCreditsForCharge(99_999, "month"), 20_000);
  assert.equal(businessOfSubscription({ items: { data: [{ price: { id: "price_cm", product: "prod_x" } }] } }), null);
});

test("paying for Business grants its credits: a month's on a monthly plan, twelve months' on a yearly one", async () => {
  const calls: any[] = [];
  const sb: any = { rpc: async (name: string, args: any) => { calls.push({ name, args }); return { data: name.startsWith("studio_grant") ? { granted: true } : {}, error: null }; },
    from: () => { const q: any = { select: () => q, eq: () => q, update: () => q, upsert: () => q, maybeSingle: () => q, then: (r: any) => r({ data: { user_id: ANN }, error: null }) }; return q; } };
  const stripe = (sub: any): any => ({ subscriptions: { retrieve: async () => sub } });
  const inv = (id: string, reason: string, lines: any[] = []) => ({ type: "invoice.paid", data: { object: { id, customer: "cus_b", billing_reason: reason, lines: { data: lines }, parent: { subscription_details: { subscription: "sub_b" } } } } });
  assert.match(await applyStripeEvent(sb, stripe(bizSub(20_000)), inv("in_b1", "subscription_create")), /granted 20000/);
  const apply = calls.find((c) => c.name === "studio_apply_subscription");
  assert.deepEqual([apply.args.p_plan, apply.args.p_credits_per_period, apply.args.p_parallel, apply.args.p_interval], ["business", 20_000, 8, "month"]);
  assert.match(await applyStripeEvent(sb, stripe(bizSub(20_000, "year")), inv("in_b2", "subscription_create")), /granted 240000/);
  // a larger size half-way through the month: 20K → 60K charges 40K credits for half a month = $500, and grants 20,000
  const line = (amount: number) => ({ amount, pricing: { price_details: { price: "price_inline", product: BUSINESS_PRODUCT_ID } } });
  assert.match(await applyStripeEvent(sb, stripe(bizSub(60_000)), inv("in_b3", "subscription_update", [line(-25_000), line(75_000)])), /granted 20000/);
  // an invoice for extra social accounts alone grants nothing
  assert.match(await applyStripeEvent(sb, stripe(bizSub(60_000)), inv("in_b4", "subscription_update", [{ amount: 1900, pricing: { price_details: { price: "price_seat_m", product: "prod_seat" } } }])), /extra social accounts only/);
});

test("credits of a change follow the money: within Business, from an individual plan, and to yearly", () => {
  const biz = (amount: number) => ({ amount, pricing: { price_details: { product: BUSINESS_PRODUCT_ID } } });
  assert.equal(businessUpdateCredits({ lines: { data: [biz(-25_000), biz(75_000)] } }, "month", () => null), 20_000);
  // Studio monthly (10,000 credits) left half-way for Business 40K: half a month of 40K (20,000) less half of Studio's (5,000)
  const now = 1_764_547_200, half = Math.round(30.44 * 86400 / 2);
  const studio = { amount: -9950, period: { start: now, end: now + half }, price: { id: "price_sm" } };
  assert.equal(businessUpdateCredits({ lines: { data: [studio, biz(50_000)] } }, "month", (l) => (l.price?.id === "price_sm" ? { credits: 10_000, interval: "month" } : null)), 15_000);
  // monthly 10K to yearly 10K at the very start: a year of credits (120,000) less the month given back (10,000)
  assert.equal(businessUpdateCredits({ lines: { data: [biz(-25_000), biz(240_000)] } }, "year", () => null), 120_000 - 12_500);
  assert.equal(businessUpdateCredits({ lines: { data: [biz(-25_000)] } }, "month", () => null), 0);
  assert.ok(invoiceChargesBusiness({ lines: { data: [biz(100)] } })); assert.ok(!invoiceChargesBusiness({ lines: { data: [biz(-100)] } }));
});

test("the figure shown before a change: larger sizes charge the time left, smaller ones wait for the renewal", () => {
  const start = "2026-12-01T00:00:00Z", end = "2026-12-31T00:00:00Z", mid = Date.parse("2026-12-16T00:00:00Z");
  const up = businessChangeQuote({ monthly_usd: 500, interval: "month", period_start: start, period_end: end }, 60_000, "month", mid);
  assert.deepEqual([up.upgrade, up.due_now_usd, up.share_left, up.next_charge_usd], [true, 500, 0.5, 1500]);
  const down = businessChangeQuote({ monthly_usd: 1500, interval: "month", period_start: start, period_end: end }, 20_000, "month", mid);
  assert.deepEqual([down.upgrade, down.due_now_usd], [false, 0]);
  const yearly = businessChangeQuote({ monthly_usd: 250, interval: "month", period_start: start, period_end: end }, 10_000, "year", mid);
  assert.deepEqual([yearly.upgrade, yearly.due_now_usd], [true, 2400 - 125]);
});

test("the Stripe side sets itself up: one product made once, each size its own inline price", async () => {
  const made: any[] = [];
  const stripe: any = { subscriptions: { retrieve: async () => ({}) }, products: { retrieve: async () => { throw Object.assign(new Error("No such product"), { code: "resource_missing" }); }, create: async (p: any) => { made.push(p); return p; } } };
  assert.equal(await ensureBusinessProduct(stripe, () => {}), BUSINESS_PRODUCT_ID);
  assert.equal(await ensureBusinessProduct(stripe, () => {}), BUSINESS_PRODUCT_ID);
  assert.equal(made.length, 1); assert.equal(made[0].id, BUSINESS_PRODUCT_ID);
  assert.deepEqual(businessPriceData(20_000, "year"), { currency: "usd", product: BUSINESS_PRODUCT_ID, unit_amount: 480_000, recurring: { interval: "year" } });
});

test("the switch: off unless set, owner-only or open", () => {
  assert.equal(businessGate({}), "off"); assert.equal(businessGate({ STUDIO_BUSINESS: "owner" }), "owner"); assert.equal(businessGate({ STUDIO_BUSINESS: "OPEN" }), "open"); assert.equal(businessGate({ STUDIO_BUSINESS: "true" }), "off");
});
