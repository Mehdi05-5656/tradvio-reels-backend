// TikTok Shop Studio: product research (owner, Dec 1 2026: "it should have an engine that does research on the product
// ... and uses it throughout when relevant: for making the scripts, the winner product, the generation, knowing how to
// apply / use the product, to then display the product properly in the ad ... we seriously need this to work").
//
// Why: the product reader only looked at the photo. The owner's BASED Bodyworks hair clay (its own link says
// "hair-clay-by-based-bodyworks-high-hold-low-shine-matte-finish-2-5oz") was read as "BASED white round tub", kind
// Other, "the contents are not stated"; the winners search then ran on those words and found bathtubs, paint and
// buckets. Now Claude identifies the product from everything we have (the link's own words, the listing's title and
// text, the label, the photo) and checks it with a web search, then writes what the studio needs to sell it: what it is,
// exactly how it is used (the steps a video shows), where and by whom, its selling points, and the phrases buyers search
// on TikTok (and what is NOT it). Made once per product (our cost, ~$0.03-0.05), kept on the product.
import type { ProductCategory, ProductFacts } from "./studio-product-looks.js";
import { PRODUCT_CATEGORIES } from "./studio-product-looks.js";
import { claudeJson } from "./studio-clips.js";

type Env = Record<string, string | undefined>;
type Deps = { env?: Env; log?: (line: string) => void; fetch?: typeof fetch; claude?: (body: any) => Promise<any> };

export const RESEARCH_VERSION = 1;
export type ProductResearch = {
  v: number; at: string;
  /** the product's real name, brand first ("Based Bodyworks Hair Clay") */
  name: string; brand: string | null; category: ProductCategory;
  /** what it is and does, one or two plain sentences */
  what: string;
  /** where and how it is used, one short phrase (also the facts' `use`) */
  use: string;
  /** how it is used, step by step, as a video would show it (3-5 short steps) */
  steps: string[];
  /** who buys it */
  buyer: string;
  /** what makes people buy it (3-5, plain and true; no health claims) */
  points: string[];
  /** short phrases buyers type on TikTok to find videos of this kind of product, most specific first */
  search: string[];
  /** words for things it is often confused with (keeps unrelated videos out of the winners) */
  not: string[];
  /** high = the name and kind are certain (the link or a search confirmed them) */
  confidence: "high" | "medium" | "low";
};

const clean = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** The words in a TikTok Shop link's own path: ".../pdp/hair-clay-by-based-bodyworks-high-hold-.../1730..." ->
 *  "hair clay by based bodyworks high hold ...". Null when the link carries no words (".../pdp/1729965353009058102"). */
export function linkWords(url: string | null | undefined): string | null {
  try {
    const u = new URL(String(url ?? ""));
    const parts = u.pathname.split("/").filter(Boolean);
    const slug = parts.find((p) => /[a-z]-[a-z]/i.test(p) && !/^\d+$/.test(p) && p !== "pdp" && p !== "shop" && p !== "us" && p !== "view");
    if (!slug) return null;
    const w = decodeURIComponent(slug).replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
    return w.length >= 6 ? w.slice(0, 200) : null;
  } catch { return null; }
}

const SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["name", "brand", "category", "what", "use", "steps", "buyer", "points", "search", "not", "confidence"],
  properties: {
    name: { type: "string", description: "the product's real name, brand first, as a shopper would say it, at most 8 words (e.g. 'Based Bodyworks Hair Clay'); never a description of the packaging" },
    brand: { type: "string", description: "the brand, or empty when unknown" },
    category: { type: "string", enum: [...PRODUCT_CATEGORIES] },
    what: { type: "string", description: "what it is and does, 1-2 plain sentences, at most 40 words" },
    use: { type: "string", description: "where and how it is really used, one short phrase, at most 15 words (e.g. 'worked through towel-dried hair at a bathroom mirror')" },
    steps: { type: "array", description: "how it is used, as a video would show it: 3-5 short concrete steps, each at most 14 words", items: { type: "string" } },
    buyer: { type: "string", description: "who buys it, at most 12 words" },
    points: { type: "array", description: "3-5 true selling points a video can show, each at most 10 words; no health or medical claims", items: { type: "string" } },
    search: { type: "array", description: "4-6 short phrases (2-4 words) TikTok buyers type to find videos of THIS kind of product, most specific first (e.g. 'based hair clay', 'matte hair clay', 'hair clay men', 'how to use hair clay')", items: { type: "string" } },
    not: { type: "array", description: "2-6 single words for unrelated things a search on its name or packaging might bring up (e.g. a hair clay in a white tub: 'bathtub', 'paint', 'bucket')", items: { type: "string" } },
    confidence: { type: "string", enum: ["high", "medium", "low"] },
  },
};
const SYSTEM = `You research one TikTok Shop product so videos can be made that sell it. Identify exactly what it is, then describe how it is really used.
- Use every clue: the words in the shop link, the listing title and text, the label, the photo. The packaging is not the product: a white tub with a brand name is whatever is inside it.
- Always run a web search for the brand and product to confirm what it is and how it is used (one or two searches are enough). If nothing confirms it, say so with confidence "low" and describe only what the clues support.
- Be concrete about use: the real place, the real motion, the real result (a hair clay: scoop a fingertip, rub between palms, work through dry hair, style; a stain spray: spray on the stain, wait, wipe, clean).
- Never invent ingredients, sizes or claims; no health or medical claims.`;

/** Identify the product and how it is used (Claude with a web search; our cost). */
export async function researchProduct(deps: Deps, input: { url?: string | null; title?: string | null; text?: string | null; facts: ProductFacts; photo?: { bytes: Buffer; mediaType: string } | null }, userId: string): Promise<ProductResearch> {
  const env = deps.env ?? process.env;
  const f = input.facts;
  const words = linkWords(input.url);
  const content: any[] = [];
  if (input.photo) content.push({ type: "text", text: "The product photo:" }, { type: "image", source: { type: "base64", media_type: input.photo.mediaType, data: input.photo.bytes.toString("base64") } });
  content.push({ type: "text", text: [
    words ? `Words in the shop link: ${words}` : null,
    input.title ? `Listing title: ${clean(input.title, 300)}` : null,
    input.text ? `Listing text: ${clean(input.text, 1500)}` : null,
    f.label_text ? `Words on the label: ${f.label_text}` : null,
    `What a quick look at the photo said (may be wrong): ${f.name}. ${f.line ?? ""}`.trim(),
  ].filter(Boolean).join("\n") });
  const call = deps.claude ?? ((body: any) => claudeJson({ env, log: deps.log, fetch: deps.fetch } as any, body, "tiktok_shop_research", userId));
  const out = await call({
    model: env.STUDIO_TIKTOK_SHOP_RESEARCH_MODEL || env.STUDIO_TIKTOK_SHOP_MODEL || "claude-sonnet-5-5", max_tokens: 8000, system: SYSTEM,
    tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 3 }],
    output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
    messages: [{ role: "user", content }],
  });
  return cleanResearch(out, f);
}

const list = (v: unknown, n: number, max: number) => [...new Set((Array.isArray(v) ? v : []).map((x) => clean(x, max)).filter(Boolean))].slice(0, n);
/** Only what we expect, each within its size; falls back to the photo reading where the answer is empty. */
export function cleanResearch(raw: any, f: ProductFacts): ProductResearch {
  const o = raw && typeof raw === "object" ? raw : {};
  const category = (PRODUCT_CATEGORIES as readonly string[]).includes(o.category) ? (o.category as ProductCategory) : f.category;
  return {
    v: RESEARCH_VERSION, at: new Date().toISOString(),
    name: clean(o.name, 60) || f.name, brand: clean(o.brand, 40) || null, category,
    what: clean(o.what, 280) || f.line || "", use: clean(o.use, 140) || f.use || "",
    steps: list(o.steps, 5, 120), buyer: clean(o.buyer, 100), points: list(o.points, 5, 90),
    search: list(o.search, 6, 40).map((s) => s.toLowerCase()), not: list(o.not, 6, 24).map((s) => s.toLowerCase()),
    confidence: o.confidence === "high" || o.confidence === "medium" ? o.confidence : "low",
  };
}

/** The product's facts with the research folded in (when it is at least fairly sure). */
export function factsWithResearch(f: ProductFacts, r: ProductResearch | null | undefined): ProductFacts {
  if (!r || r.confidence === "low") return f;
  return { ...f, name: r.name || f.name, category: r.category ?? f.category, line: r.what || f.line, use: r.use || f.use };
}

/** What the planner and the video are told about the product beyond its facts (short; the prompt has a hard limit). */
export function researchBrief(r: ProductResearch | null | undefined): string | null {
  if (!r) return null;
  return [
    r.steps.length ? `How it is used, step by step: ${r.steps.join(" ")}` : null,
    r.points.length ? `What sells it: ${r.points.join("; ")}.` : null,
    r.buyer ? `Who buys it: ${r.buyer}.` : null,
  ].filter(Boolean).join("\n") || null;
}
