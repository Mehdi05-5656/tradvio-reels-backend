// Early warning when something we sell can no longer be bought (Dec 16 2026). The Stripe product "Clone8 Creator" was
// archived on Dec 7 18:45 PT; its prices stayed active, so the start-up check ("Stripe prices: all found") passed, but
// Stripe refuses to sell a price whose product is archived. Every Creator checkout failed for 9 days (about 33 people)
// and nobody knew (docs/incidents/2026-12-16-creator-plan-archived.md).
//
// Two ways it now shows within the hour, by email to the owner (ownerAlert: STUDIO_ALERT_EMAIL or support@clone8.io):
// 1. The watch: at start and every hour, every STRIPE_PRICE_* setting is read from Stripe with its product. A setting
//    that is not a price, a price that is archived, or a price whose product is archived is logged as
//    "[studio] ALERT ..." and emailed (at most once every 6 hours while it lasts). Read only.
// 2. A checkout Stripe refuses for that reason (noteCheckoutRefused): emailed at once (at most once an hour).
// Switch: STUDIO_SELLABLE_WATCH=off stops the hourly reads (the start-up read and the checkout alert stay).
import { ownerAlert } from "./vendor-alerts.js";

type Env = Record<string, string | undefined>;
type Log = (l: string) => void;
export type Unsellable = { setting: string; price: string; reason: "not_a_price" | "price_archived" | "product_archived" | "unreadable"; product?: string; name?: string };
const HOUR = 3_600_000;

/** The price settings that cannot be sold right now, and why. Read only; never throws. */
export async function unsellablePrices(stripe: any, env: Env): Promise<Unsellable[]> {
  const names = Object.keys(env).filter((k) => /^STRIPE_PRICE_[A-Z0-9_]+$/.test(k) && env[k]).sort();
  const bad: Unsellable[] = [];
  for (const setting of names) {
    const price = env[setting]!;
    try {
      const p = await stripe.prices.retrieve(price, { expand: ["product"] });
      if (!p) { bad.push({ setting, price, reason: "not_a_price" }); continue; }
      const prod = typeof p.product === "object" && p.product ? p.product : null;
      if (p.active === false) bad.push({ setting, price, reason: "price_archived", product: prod?.id ?? (typeof p.product === "string" ? p.product : undefined), name: prod?.name });
      else if (prod && (prod.active === false || prod.deleted)) bad.push({ setting, price, reason: "product_archived", product: prod.id, name: prod.name });
    } catch (e: any) {
      const missing = /no such price/i.test(String(e?.message ?? e)) || e?.code === "resource_missing";
      bad.push({ setting, price, reason: missing ? "not_a_price" : "unreadable" });
    }
  }
  return bad;
}

const WHY: Record<Unsellable["reason"], string> = {
  not_a_price: "is not a price in this Stripe account",
  price_archived: "is an archived price",
  product_archived: "belongs to an ARCHIVED product (Stripe will not sell it)",
  unreadable: "could not be read from Stripe just now",
};
export const unsellableLine = (b: Unsellable) => `${b.setting} (${b.price}${b.name ? `, "${b.name}"` : ""}${b.product ? ` ${b.product}` : ""}) ${WHY[b.reason]}`;

/** One reading: logs the result; emails the owner when something cannot be sold. A Stripe hiccup alone is only logged. */
export async function checkSellable(stripe: any, env: Env, log: Log, deps: { alert?: typeof ownerAlert } = {}): Promise<Unsellable[]> {
  const bad = await unsellablePrices(stripe, env);
  const real = bad.filter((b) => b.reason !== "unreadable");
  if (!bad.length) { log("[studio] Stripe prices: all found and sellable"); return bad; }
  console.error(`[studio] ALERT Stripe prices that cannot be bought: ${bad.map(unsellableLine).join("; ")}`);
  if (real.length) {
    const text = [
      "These plans or packs cannot be bought right now. Anyone who picks them gets an error instead of Stripe's payment page.",
      "",
      ...real.map((b) => `- ${unsellableLine(b)}`),
      "",
      "To fix an archived product or price: Stripe dashboard (live mode) > Product catalog > the product > Unarchive.",
      "A setting that is not a price: correct the STRIPE_PRICE_* value on the Render web service.",
      "This email repeats every 6 hours while it lasts.",
    ].join("\n");
    await (deps.alert ?? ownerAlert)("stripe_unsellable", `ALERT: ${real.length} Clone8 price${real.length > 1 ? "s" : ""} cannot be bought`, text, 6 * HOUR, { env, log });
  }
  return bad;
}

/** Stripe's refusal of a checkout because what was asked for cannot be sold (archived product or price, missing price). */
export const isUnsellableError = (e: any) => /not available to be purchased|product is not active|price is not active|no such price/i.test(String(e?.message ?? e));

/** Called from a failed checkout: an unsellable refusal emails the owner at once (at most once an hour). Never throws. */
export function noteCheckoutRefused(e: any, what: string, env: Env, log: Log, deps: { alert?: typeof ownerAlert } = {}): void {
  if (!isUnsellableError(e)) return;
  const msg = String(e?.message ?? e).slice(0, 300);
  void (deps.alert ?? ownerAlert)("stripe_checkout_refused", `ALERT: a ${what} checkout was refused by Stripe`,
    `Someone tried to buy ${what} and Stripe refused before the payment page:\n\n${msg}\n\nUntil this is fixed, everyone who picks it gets an error. ` +
    "Usually the product or price was archived in Stripe: Product catalog > the product > Unarchive.\nThis email repeats at most once an hour while it happens.",
    HOUR, { env, log }).catch(() => undefined);
}

/** The start-up reading (after `firstMs`) and one every hour unless STUDIO_SELLABLE_WATCH=off. */
export function startSellableWatch(stripe: () => any, env: Env, log: Log, firstMs = 8000): ReturnType<typeof setInterval> | null {
  const run = () => void checkSellable(stripe(), env, log).catch(() => undefined);
  setTimeout(run, firstMs).unref?.();
  if (String(env.STUDIO_SELLABLE_WATCH ?? "").toLowerCase() === "off") return null;
  const t = setInterval(run, HOUR); t.unref?.();
  return t;
}
