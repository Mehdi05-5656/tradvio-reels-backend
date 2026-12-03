// Clone8 Business (owner, Dec 3 2026): one plan for teams, sized by its monthly credits. The reference is OpenArt's
// Business plan (read Dec 3 2026: one plan, a credit slider from 50K to 1.5M a month at a single rate per credit, seats
// included up to 60, a shared pool, admin controls; Enterprise by contact). The three individual plans do not change.
//
// How it is priced: a single rate per credit (BUSINESS_RATE_USD), so every size is the same deal and the price can never
// drift from the credits. The rate sits above the Studio plan's on purpose: a business buys the team features with it.
// Every size clears the credit floor every tool's price is built on (businessAboveFloor; the test enforces it), so no
// run on a Business plan can earn less than the same run on an individual plan.
//
// How it is billed: there are no Stripe prices to set up. One Stripe product (BUSINESS_PRODUCT_ID) is made the first time
// it is needed, and each subscription carries its own price for the size chosen (price_data). A subscription is read as
// Business by that product; its size is read from the amount charged, never from anything a browser sends.
//
// Switch: STUDIO_BUSINESS = "open" (everyone), "owner" (admin accounts only), anything else = off.
import type { Express, Request, Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { creditValueFloor, netPerCredit, type PlanLike } from "./studio-pricing.js";

type Env = Record<string, string | undefined>;
export type BizInterval = "month" | "year";

export const BUSINESS_ID = "business";
export const BUSINESS_PRODUCT_ID = "clone8_business";
/** USD per credit per month. Monthly 2.5¢; yearly 2¢ (20 % less, charged for twelve months at once). */
export const BUSINESS_RATE_USD = { month: 0.025, year_per_month: 0.02 } as const;
/** The sizes sold: credits a month. Anything larger is a conversation (Enterprise). */
export const BUSINESS_TIERS = [10_000, 20_000, 40_000, 60_000, 100_000, 150_000, 250_000, 500_000, 1_000_000] as const;
export const BUSINESS_MAX_SEATS = 60;
/** Social accounts the plan posts to (extras at the usual price). One posting profile either way, so no added cost. */
export const BUSINESS_SOCIAL_ACCOUNTS = 10;
export const BUSINESS_AUTOREPLIES = 50;
/** Top-ups on a Business plan cost what its monthly credits cost. */
export const BUSINESS_TOPUP_RATE_USD = BUSINESS_RATE_USD.month;

export type BusinessGate = "open" | "owner" | "off";
export function businessGate(env: Env = process.env): BusinessGate {
  const v = String(env.STUDIO_BUSINESS ?? "").toLowerCase();
  return v === "open" ? "open" : v === "owner" ? "owner" : "off";
}

export const isBusinessTier = (n: unknown): n is number => typeof n === "number" && (BUSINESS_TIERS as readonly number[]).includes(n);
/** People a plan of this size seats: three to start, one more for every 4,000 credits, at most sixty. */
export const businessSeats = (credits: number) => Math.min(BUSINESS_MAX_SEATS, Math.max(3, Math.floor(credits / 4000)));
/** Runs at once (per person): six to start, sixteen from 100K (the most an account can hold). */
export const businessParallel = (credits: number) => (credits >= 100_000 ? 16 : credits >= 60_000 ? 12 : credits >= 40_000 ? 10 : credits >= 20_000 ? 8 : 6);

/** What one month costs, in dollars, as shown on the page (a yearly plan shows its monthly figure). */
export const businessMonthlyUsd = (credits: number, interval: BizInterval) => Math.round(credits * (interval === "year" ? BUSINESS_RATE_USD.year_per_month : BUSINESS_RATE_USD.month) * 100) / 100;
/** What Stripe charges each period, in cents: a month, or twelve months at the yearly rate. */
export const businessChargeCents = (credits: number, interval: BizInterval) => Math.round(businessMonthlyUsd(credits, interval) * 100) * (interval === "year" ? 12 : 1);
/** Cents one credit-month costs on each interval: what turns a prorated amount back into credits. */
const centsPerCredit = (interval: BizInterval) => (interval === "year" ? BUSINESS_RATE_USD.year_per_month : BUSINESS_RATE_USD.month) * 100;
/** The size a charge pays for: the largest size whose price is covered by it (an underpaid size is never granted). */
export function businessCreditsForCharge(cents: number, interval: BizInterval): number {
  let best = 0;
  for (const t of BUSINESS_TIERS) if (businessChargeCents(t, interval) <= Math.round(cents)) best = t;
  return best;
}

export type BusinessPlan = { id: "business"; name: string; tagline: string; monthly_usd: number; annual_usd_per_month: number; credits: number; parallel: number; features: string[]; hd_clips: boolean; seats: number };
const n0 = (n: number) => n.toLocaleString("en-US");
/** The plan at one size, in the shape of the individual plans so the same code can read it. */
export function businessPlan(credits: number = BUSINESS_TIERS[0]): BusinessPlan {
  const c = isBusinessTier(credits) ? credits : BUSINESS_TIERS[0];
  return {
    id: BUSINESS_ID, name: "Business", tagline: "For teams, brands and agencies creating together",
    monthly_usd: businessMonthlyUsd(c, "month"), annual_usd_per_month: businessMonthlyUsd(c, "year"), credits: c, parallel: businessParallel(c), hd_clips: true, seats: businessSeats(c),
    features: [`${n0(c)} credits a month`, "Everything in Studio: every tool and every model", `${businessParallel(c)} jobs at a time, first in the queue`, `Post and schedule to ${BUSINESS_SOCIAL_ACCOUNTS} social accounts`, `${BUSINESS_AUTOREPLIES} auto-replies on at once`, "1080p HD clips", `Top-ups at ${(BUSINESS_TOPUP_RATE_USD * 100).toFixed(1)}¢ a credit`],
  };
}

/** Every size, on both intervals, earns at least the least any individual plan's credit earns (the floor all tool
 *  prices are built on). A yearly charge is one payment for twelve months of credits. */
export function businessAboveFloor(plans: PlanLike[]): boolean {
  const floor = creditValueFloor(plans);
  return BUSINESS_TIERS.every((t) => netPerCredit(businessChargeCents(t, "month") / 100, t) >= floor && netPerCredit(businessChargeCents(t, "year") / 100, t * 12) >= floor);
}

/** What the plans page shows. */
export function businessCatalog() {
  return {
    id: BUSINESS_ID, name: "Business", rate_usd: BUSINESS_RATE_USD, max_seats: BUSINESS_MAX_SEATS, social_accounts: BUSINESS_SOCIAL_ACCOUNTS, autoreplies: BUSINESS_AUTOREPLIES, topup_rate_usd: BUSINESS_TOPUP_RATE_USD,
    tiers: BUSINESS_TIERS.map((t) => ({ credits: t, monthly_usd: businessMonthlyUsd(t, "month"), annual_usd_per_month: businessMonthlyUsd(t, "year"), seats: businessSeats(t), parallel: businessParallel(t) })),
  };
}

// ---------------------------------------------------------------------------------------------------
// Reading Stripe
// ---------------------------------------------------------------------------------------------------
const productOf = (price: any): string | null => { const p = price?.product; return typeof p === "string" ? p : p?.id ?? null; };
/** The Business item of a subscription, with the size its amount pays for. Null when it has none. */
export function businessOfSubscription(sub: any): { item: any; credits: number; interval: BizInterval } | null {
  const items: any[] = sub?.items?.data ?? [];
  const item = items.find((it) => productOf(it?.price) === BUSINESS_PRODUCT_ID);
  if (!item) return null;
  const interval: BizInterval = item?.price?.recurring?.interval === "year" ? "year" : "month";
  return { item, credits: businessCreditsForCharge(Number(item?.price?.unit_amount ?? 0) * (Number(item?.quantity) || 1), interval), interval };
}

const lineProduct = (l: any): string | null => { const d = l?.pricing?.price_details; if (typeof d?.product === "string") return d.product; return productOf(l?.price) ?? (typeof l?.plan?.product === "string" ? l.plan.product : null); };
/** Whether an invoice charges for the Business plan itself (not only for extra social accounts). */
export const invoiceChargesBusiness = (inv: any): boolean => ((inv?.lines?.data ?? []) as any[]).some((l) => lineProduct(l) === BUSINESS_PRODUCT_ID && Number(l?.amount ?? 0) > 0);
const SECONDS: Record<BizInterval, number> = { month: 30.44 * 86400, year: 365.25 * 86400 };
/** Credits a mid-period change buys: the money follows the credits both ways. A Business line is worth its amount at
 *  the plan's rate (a credit-back line takes credits off); a line of an individual plan left behind takes off that
 *  plan's unused share, as an upgrade between individual plans does. Never below zero. */
export function businessUpdateCredits(inv: any, interval: BizInterval, individual: (line: any) => { credits: number; interval: BizInterval } | null): number {
  let credits = 0;
  for (const l of ((inv?.lines?.data ?? []) as any[])) {
    const amount = Number(l?.amount ?? 0); if (!amount) continue;
    if (lineProduct(l) === BUSINESS_PRODUCT_ID) { credits += amount / centsPerCredit(interval); continue; }
    const m = individual(l); if (!m) continue;
    const s = Number(l?.period?.start), e = Number(l?.period?.end), share = s > 0 && e > s ? Math.min(1, (e - s) / SECONDS[m.interval]) : 1;
    credits += Math.sign(amount) * m.credits * (m.interval === "year" ? 12 : 1) * share;
  }
  return Math.max(0, Math.round(credits));
}

type StripeBiz = {
  products?: { retrieve: (id: string) => Promise<any>; create: (p: any) => Promise<any> };
  subscriptions: { retrieve: (id: string) => Promise<any>; update?: (id: string, p: any, o?: any) => Promise<any> };
};
let productReady = false;
/** The one Stripe product every Business subscription is priced on, made the first time it is needed. */
export async function ensureBusinessProduct(stripe: StripeBiz, log: (s: string) => void = console.log): Promise<string> {
  if (productReady || !stripe.products) return BUSINESS_PRODUCT_ID;
  try { await stripe.products.retrieve(BUSINESS_PRODUCT_ID); }
  catch (e: any) {
    if (e?.code !== "resource_missing" && e?.statusCode !== 404) throw e;
    try { await stripe.products.create({ id: BUSINESS_PRODUCT_ID, name: "Clone8 Business", description: "Clone8 for teams: a shared pool of credits, seats for the team, every tool and model.", metadata: { clone8: "business-v1" } }); log(`[business] made the Stripe product ${BUSINESS_PRODUCT_ID}`); }
    catch (e2: any) { if (e2?.code !== "resource_already_exists") throw e2; }
  }
  productReady = true;
  return BUSINESS_PRODUCT_ID;
}
/** The price of one size, as Stripe takes it inline. */
export const businessPriceData = (credits: number, interval: BizInterval, product = BUSINESS_PRODUCT_ID) => ({ currency: "usd", product, unit_amount: businessChargeCents(credits, interval), recurring: { interval } });
export const businessMetadata = (userId: string, credits: number, interval: BizInterval) => ({ user_id: userId, plan_id: BUSINESS_ID, credits: String(credits), interval });

// ---------------------------------------------------------------------------------------------------
// Changing size on a running subscription
// ---------------------------------------------------------------------------------------------------
type Deps = { sbFn: () => SupabaseClient; stripe: () => StripeBiz; env: Env; requireUser: (req: Request, res: Response) => string | null; fail: (res: Response, e: any) => void; log: (s: string) => void;
  /** whether this request may use Business while it is owner-only */
  isAdmin: (req: Request) => Promise<boolean>;
  /** an individual plan's subscription item, read by its Stripe price */
  individualOf: (priceId: string | null | undefined) => { plan: { id: string; credits: number; monthly_usd: number; annual_usd_per_month: number }; interval: BizInterval } | null };

/** What moving to `credits` costs now, worked out from the subscription's own dates (Stripe's invoice is the bill; this is
 *  the figure shown before the person confirms). A larger size is charged for the time left; a smaller one starts at renewal. */
export function businessChangeQuote(cur: { monthly_usd: number; interval: BizInterval; period_start: string | null; period_end: string | null }, credits: number, interval: BizInterval, now = Date.now()) {
  const s = Date.parse(cur.period_start ?? ""), e = Date.parse(cur.period_end ?? "");
  const share = Number.isFinite(s) && Number.isFinite(e) && e > s ? Math.min(1, Math.max(0, (e - now) / (e - s))) : 1;
  const months = (i: BizInterval) => (i === "year" ? 12 : 1);
  const next = businessChargeCents(credits, interval) / 100, was = cur.monthly_usd * months(cur.interval);
  // an interval change starts a new period: the whole new price, less what is left of the old one
  const due = interval === cur.interval ? (next - was) * share : next - was * share;
  return { upgrade: next > was || (interval === "year" && cur.interval === "month"), due_now_usd: Math.max(0, Math.round(due * 100) / 100), share_left: Math.round(share * 1000) / 1000, next_charge_usd: next };
}

export function registerBusiness(app: Express, d: Deps): void {
  const allowed = async (req: Request) => { const g = businessGate(d.env); return g === "open" || (g === "owner" && (await d.isAdmin(req))); };
  const ask = (req: Request) => { const credits = Number(req.body?.credits ?? req.query?.credits), interval: BizInterval = (req.body?.interval ?? req.query?.interval) === "year" ? "year" : "month"; return { credits, interval }; };
  const load = async (u: string) => {
    const c = await d.sbFn().from("studio_customers").select("plan_id,billing_interval,status,period_start,period_end,credits_per_period,stripe_customer_id,stripe_subscription_id").eq("user_id", u).maybeSingle();
    if (c.error) throw c.error;
    return c.data as any;
  };
  /** The running subscription and what it is on now (a Business size, or an individual plan). */
  const current = async (u: string) => {
    const c = await load(u);
    if (!c?.stripe_subscription_id || !["active", "trialing", "past_due"].includes(String(c.status))) return null;
    const sub = await d.stripe().subscriptions.retrieve(c.stripe_subscription_id);
    const biz = businessOfSubscription(sub);
    if (biz) return { c, sub, item: biz.item, interval: biz.interval, monthly_usd: businessMonthlyUsd(biz.credits, biz.interval), credits: biz.credits, business: true };
    const items: any[] = sub?.items?.data ?? [];
    for (const it of items) { const m = d.individualOf(it?.price?.id ?? it?.plan?.id); if (m) return { c, sub, item: it, interval: m.interval, monthly_usd: m.interval === "year" ? m.plan.annual_usd_per_month : m.plan.monthly_usd, credits: m.plan.credits, business: false }; }
    return null;
  };

  // What a change would cost, before anything is charged.
  app.get("/api/studio/business/quote", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    const u = d.requireUser(req, res); if (!u) return;
    try {
      if (!(await allowed(req))) return res.status(404).json({ error: "not_found" });
      const { credits, interval } = ask(req);
      if (!isBusinessTier(credits)) return res.status(400).json({ error: "unknown_size", detail: "Pick one of the sizes offered" });
      const cur = await current(u);
      if (!cur) return res.json({ subscribed: false, charge_usd: businessChargeCents(credits, interval) / 100 });
      if (cur.business && cur.credits === credits && cur.interval === interval) return res.status(409).json({ error: "same_plan", detail: "That is your plan already" });
      res.json({ subscribed: true, from: { business: cur.business, credits: cur.credits, interval: cur.interval }, ...businessChangeQuote({ monthly_usd: cur.monthly_usd, interval: cur.interval, period_start: cur.c.period_start, period_end: cur.c.period_end }, credits, interval) });
    } catch (e) { d.fail(res, e); }
  });

  // Move a running subscription to a Business size: from an individual plan, or from another size. A larger size (or
  // monthly to yearly) is charged now for the time left and its credits arrive with the payment (invoice.paid); a
  // smaller one changes the price of the next renewal and nothing else. The card on file is charged; a refused card
  // changes nothing.
  app.post("/api/studio/business/change", async (req, res) => {
    const u = d.requireUser(req, res); if (!u) return;
    try {
      if (!(await allowed(req))) return res.status(404).json({ error: "not_found" });
      const { credits, interval } = ask(req);
      if (!isBusinessTier(credits)) return res.status(400).json({ error: "unknown_size", detail: "Pick one of the sizes offered" });
      const cur = await current(u);
      if (!cur) return res.status(409).json({ error: "no_subscription", detail: "Start the plan from the plans page" });
      if (cur.business && cur.credits === credits && cur.interval === interval) return res.status(409).json({ error: "same_plan", detail: "That is your plan already" });
      if (cur.interval === "year" && interval === "month") return res.status(409).json({ error: "yearly_to_monthly", detail: "A yearly plan changes to monthly at its renewal. Write to support@clone8.io and we will set it up." });
      const st = d.stripe();
      if (!st.subscriptions.update) return res.status(503).json({ error: "billing_unavailable" });
      const q = businessChangeQuote({ monthly_usd: cur.monthly_usd, interval: cur.interval, period_start: cur.c.period_start, period_end: cur.c.period_end }, credits, interval);
      // the amount the person confirmed on the page must be the amount about to be charged (within a dollar a day of drift)
      const seen = Number(req.body?.confirm_usd);
      if (q.upgrade && !(Number.isFinite(seen) && Math.abs(seen - q.due_now_usd) <= Math.max(5, q.due_now_usd * 0.02))) return res.status(409).json({ error: "confirm_amount", detail: "The amount changed. Check it and confirm again.", ...q });
      const product = await ensureBusinessProduct(st, d.log);
      // extra social accounts stay on the subscription; an interval change needs them on the new interval too, which
      // the social-accounts route sets, so that case is refused here rather than half done
      const others = ((cur.sub?.items?.data ?? []) as any[]).filter((it) => it.id !== cur.item.id);
      if (interval !== cur.interval && others.length) return res.status(409).json({ error: "extras_first", detail: "Remove the extra social accounts first, change the plan, then add them back." });
      await st.subscriptions.update(cur.sub.id, {
        items: [{ id: cur.item.id, price_data: businessPriceData(credits, interval, product), quantity: 1 }],
        metadata: { ...(cur.sub.metadata ?? {}), ...businessMetadata(u, credits, interval) },
        ...(q.upgrade ? { proration_behavior: "always_invoice", payment_behavior: "error_if_incomplete" } : { proration_behavior: "none" }),
      }, { idempotencyKey: `business-change-${cur.sub.id}-${credits}-${interval}-${Math.floor(Date.now() / 60_000)}` });
      d.log(`[business] change ${JSON.stringify({ user: u, from: cur.business ? cur.credits : cur.c.plan_id, to: credits, interval, upgrade: q.upgrade })}`);
      res.json({ changed: true, upgrade: q.upgrade, charged_usd: q.upgrade ? q.due_now_usd : 0, credits, interval });
    } catch (e: any) {
      if (e?.type === "StripeCardError" || e?.code === "card_declined" || e?.code === "subscription_payment_intent_requires_action") return res.status(402).json({ error: "card_declined", detail: "Your card was not charged and nothing changed. Update the card in Billing and try again." });
      d.fail(res, e);
    }
  });
}
