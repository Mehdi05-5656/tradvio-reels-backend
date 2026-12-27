// Clone8 API prices (docs/api/PLAN.md 7). Dollars, kept as whole micro-dollars (1 USD = 1,000,000).
//
// The owner's rule, the same as the Studio's: a price is what the run costs us, divided so that the margin holds
// after the card fee on the top-up that paid for it. 50 % by default; 20 % where 30 seconds at 50 % would cost the
// customer $10 or more. Supplier discounts are never passed on: costs here are list prices.
//
// EVERY COST BELOW IS PROVISIONAL. They come from a rough reading of the cost ledger (docs/api/MARKET.md 5.2) and
// from Higgsfield's public price list, which has not been confirmed on our account. Real prices wait on each run's
// full cost being recorded against it. The rule and its tests do not change when the costs do.

export const MICROS = 1_000_000;
export const usdToMicros = (usd: number) => Math.round(usd * MICROS);
export const microsToUsd = (micros: number) => Math.round(Number(micros)) / MICROS;
/** "3.84", "0.0375": a dollar amount as text, with as many decimals as it needs (2 to 6). */
export function usdText(micros: number): string {
  const s = microsToUsd(micros).toFixed(6).replace(/0+$/, "");
  const [whole, frac = ""] = s.split(".");
  return `${whole}.${frac.padEnd(2, "0")}`;
}

export const MARGIN_STANDARD = 0.5, MARGIN_PREMIUM = 0.2, PREMIUM_30S_USD = 10;
export const TOPUP_MIN_USD = 5, TOPUP_MAX_USD = 5000;   // $5 at least, as Higgsfield's API balance (owner, Dec 27 2026: "the same way Higgsfield operates")
const STRIPE_PCT = 0.029, STRIPE_FIXED_USD = 0.3;
/** The share of a top-up the card fee takes at its worst, which is the smallest top-up ($5: 8.9 %). */
export const worstFeeShare = (minUsd = TOPUP_MIN_USD) => STRIPE_PCT + STRIPE_FIXED_USD / minUsd;
/** The price that leaves `margin` of what we keep after the card fee. */
export function priceForCost(costUsd: number, margin: number, feeShare = worstFeeShare()): number {
  if (!(costUsd >= 0) || !(margin >= 0 && margin < 1) || !(feeShare >= 0 && feeShare < 1)) throw new Error("bad_price_inputs");
  return costUsd / ((1 - margin) * (1 - feeShare));
}
/** What we keep of a price, as a share of what reaches us after the card fee. */
export const marginAt = (priceUsd: number, costUsd: number, feeShare = worstFeeShare()) => (priceUsd * (1 - feeShare) - costUsd) / (priceUsd * (1 - feeShare));
/** The margin tier for something sold by the second: premium when 30 seconds at the standard margin reach $10. */
export const marginForSecond = (costPerSecondUsd: number) => (priceForCost(costPerSecondUsd * 30, MARGIN_STANDARD) >= PREMIUM_30S_USD ? MARGIN_PREMIUM : MARGIN_STANDARD);

export type Catalogue = "create" | "generate";
export type Basis = "measured" | "estimated" | "unconfirmed";
/** One priced line of an endpoint: what is counted, what it costs us, and how sure that cost is. */
export type Line = { unit: string; label: string; cost_usd: number; basis: Basis; margin?: number };
export type Endpoint = { id: string; catalogue: Catalogue; title: string; summary: string; scope: "create" | "generate"; lines: Record<string, Line> };

// Our cost per unit. Provisional (see the note at the top of this file).
export const ENDPOINTS: Endpoint[] = [
  {
    // priced by the Studio's own quote for the video, turned into dollars (src/api/products.ts): no cost lines here
    id: "product_video", catalogue: "create", scope: "create", title: "Product videos", summary: "A finished vertical ad for a product: a story ad from a template or an example, or a presenter video. See GET /v1/product-videos/options.",
    lines: {},
  },
  {
    id: "captions", catalogue: "create", scope: "create", title: "Captions", summary: "Word-timed animated captions burned into a video.",
    lines: { minute: { unit: "minute", label: "per minute of video", cost_usd: 0.02, basis: "estimated" } },
  },
  {
    id: "clips", catalogue: "create", scope: "create", title: "Clips", summary: "A long video cut into the moments worth posting, from a file or a direct link.",
    lines: {
      source_minute: { unit: "source_minute", label: "per minute of source video", cost_usd: 0.01, basis: "estimated" },
      clip: { unit: "clip", label: "per clip made", cost_usd: 0.02, basis: "estimated" },
    },
  },
  {
    id: "swap", catalogue: "generate", scope: "generate", title: "Swap", summary: "Replace a person or object in a clip with a reference image.",
    lines: { second: { unit: "second", label: "per second of the clip", cost_usd: 0.2942, basis: "unconfirmed" } },
  },
  {
    id: "restyle", catalogue: "generate", scope: "generate", title: "Restyle", summary: "Redraw a clip in a named look, keeping its motion.",
    lines: { second: { unit: "second", label: "per second of the clip", cost_usd: 0.3446, basis: "unconfirmed" } },
  },
  {
    id: "character", catalogue: "generate", scope: "generate", title: "Character", summary: "A consistent character image from a description.",
    lines: { image: { unit: "image", label: "per image", cost_usd: 0.094, basis: "unconfirmed" } },
  },
];
/** Dollars one Studio credit costs through the API: what a credit is worth to us on the cheapest plan (the value every
 *  Studio price is built on, so the app's margin holds), raised for the card fee on the smallest top-up. One rate turns
 *  any price the Studio quotes in credits into dollars at the same margin. */
export const usdPerCredit = (creditFloorUsd: number, feeShare = worstFeeShare()) => {
  if (!(creditFloorUsd > 0)) throw new Error("bad_credit_floor");
  return creditFloorUsd / (1 - feeShare);
};

export const endpointById = (id: string) => ENDPOINTS.find((e) => e.id === id) ?? null;

/** The margin a line is sold at: its own if set, the per-second tier for per-second lines, else the standard one. */
export const lineMargin = (l: Line) => l.margin ?? (l.unit === "second" ? marginForSecond(l.cost_usd) : MARGIN_STANDARD);
/** A line's price in micro-dollars per unit, rounded up so the margin is never missed by a rounding. */
export const linePriceMicros = (l: Line) => Math.ceil(priceForCost(l.cost_usd, lineMargin(l)) * MICROS);

export type QuoteLine = { unit: string; label: string; quantity: number; unit_price_usd: string; amount_usd: string; amount_micros: number };
export type Quote = { endpoint: string; amount_micros: number; amount_usd: string; lines: QuoteLine[]; provisional: boolean };
/** The price of a run from how much of each unit it uses. Unknown units are refused, not ignored. */
export function quoteUnits(endpoint: Endpoint, units: Record<string, number>): Quote {
  const lines: QuoteLine[] = [];
  for (const [unit, quantity] of Object.entries(units)) {
    const l = endpoint.lines[unit];
    if (!l) throw new Error(`unknown_unit:${unit}`);
    if (!(quantity >= 0) || !Number.isFinite(quantity)) throw new Error(`bad_quantity:${unit}`);
    const each = linePriceMicros(l), amount = Math.ceil(each * quantity);
    lines.push({ unit, label: l.label, quantity, unit_price_usd: usdText(each), amount_usd: usdText(amount), amount_micros: amount });
  }
  const amount = lines.reduce((s, x) => s + x.amount_micros, 0);
  return { endpoint: endpoint.id, amount_micros: amount, amount_usd: usdText(amount), lines, provisional: Object.values(endpoint.lines).some((l) => l.basis !== "measured") };
}

/** The public price list of one endpoint. Our costs and margins are never part of it. */
export const publicPrices = (e: Endpoint) => Object.values(e.lines).map((l) => ({ unit: l.unit, label: l.label, price_usd: usdText(linePriceMicros(l)) }));
