// Product Ads' own page (owner, Dec 10 2026: "we need the feature for itself now ... its own feature page, with a bunch
// of different templates"). The engine is the story engine (studio-product-ads.ts) and a made ad is the same job TikTok
// Shop Studio makes (options.shop, format "story"), so the price, the two takes, the room picture, the labels and the
// captions are one code path. This file is only what the page needs that TikTok Shop's routes do not give it:
//   GET  /api/studio/product-ads/config   the templates, the lengths and the prices
//   POST /api/studio/product-ads/plan     stories for a product, in a template or copying an ad (or neither), with the
//                                         seller's own pictures (free, like every plan)
// Products come from the Products routes (any store's link, or a photo): /api/studio/products.
// Switches: STUDIO_PRODUCT_ADS_ENABLED (admins) and STUDIO_PRODUCT_ADS_OPEN (everyone with a plan).
import type { Express, Request, Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isStudioAdmin } from "./studio-admin-auth.js";
import { viaApi } from "./api/internal.js";
import { loadImage, normalFacts } from "./studio-products.js";
import { researchBrief } from "./studio-product-research.js";
import type { PlanLike } from "./studio-pricing.js";
import { planStories, storiesOffered, storyExtraCredits, STORY_PICTURES, templateById, templatesOffered } from "./studio-product-ads.js";
import { qualityById, readSource, resolvePeople, shopPrice, SHOP_SECONDS, SHOP_LIMITS, shopStudioEnabled } from "./studio-tiktok-shop.js";

type Env = Record<string, string | undefined>;
type Deps = { env?: Env; log?: (line: string) => void; fetch?: typeof fetch; claude?: (body: any) => Promise<any> };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const clean = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
/** The quality a story is made in: Standard (Seedance 2.0 at 720p), the one the two takes and the room picture were
 *  proven on (live stories 5 and 6). Best (Seedance 2.5) is not offered until a story has been made on it. */
const QUALITIES = ["standard"] as const;

/** What the page is told: the templates this viewer is offered and what each length costs, per sound choice. */
export function productAdsConfig(plans: PlanLike[], env: Env, admin: boolean) {
  const price = (q: (typeof QUALITIES)[number], s: number, real: boolean) => shopPrice(plans, qualityById(q), s as any, false, env).credits + storyExtraCredits(plans, s, real);
  return {
    templates: templatesOffered(admin), seconds: SHOP_SECONDS, default_seconds: 15,
    qualities: QUALITIES.map((q) => { const x = qualityById(q); return { id: x.id, title: x.title, line: x.line,
      credits: Object.fromEntries(SHOP_SECONDS.map((s) => [s, price(q, s, false)])), credits_real: Object.fromEntries(SHOP_SECONDS.map((s) => [s, price(q, s, true)])) }; }),
    limits: { notes: 400, keyword: 12, variants: SHOP_LIMITS.variants, pictures: STORY_PICTURES, reference_seconds: SHOP_LIMITS.source_seconds }, admin_only: env.STUDIO_PRODUCT_ADS_OPEN !== "true",
  };
}

export function registerProductAds(app: Express, sbFn: () => SupabaseClient, plans: PlanLike[], deps: Deps = {}): void {
  const env = deps.env ?? process.env, log = deps.log ?? ((l: string) => console.log(l));
  const d: Deps = { ...deps, env, log };
  const gate = async (req: Request, res: Response): Promise<{ u: string; admin: boolean } | null> => {
    const u = req.auth && "user_id" in req.auth ? req.auth.user_id : null;
    if (!u) { res.status(401).json({ error: "unauthorized" }); return null; }
    const admin = await isStudioAdmin(req, sbFn(), env);
    // a made ad is a TikTok Shop story job, so that engine must be on too
    if (!shopStudioEnabled(env) || !storiesOffered(env, admin)) { res.status(404).json({ error: "not_found" }); return null; }
    return { u, admin };
  };
  const fail = (res: Response, e: any) => {
    const code = e?.code ?? null;
    if (code && typeof e?.status === "number") return res.status(e.status).json({ error: code, detail: e.message });
    log(`[product-ads] error ${String(e?.message ?? e).slice(0, 300)}`);
    return res.status(500).json({ error: "server_error" });
  };
  const bad = (code: string, detail: string, status = 400) => Object.assign(new Error(detail), { code, status });

  app.get("/api/studio/product-ads/config", async (req, res) => {
    const g = await gate(req, res); if (!g) return;
    res.setHeader("Cache-Control", "private, no-store");
    try { res.json(productAdsConfig(plans, env, g.admin)); } catch (e) { fail(res, e); }
  });

  // the plan spends our money before any credit is: a Clone8 plan first, like TikTok Shop's (admins are never stopped)
  app.post("/api/studio/product-ads/plan", async (req, res) => {
    const g = await gate(req, res); if (!g) return;
    try {
      const sb = sbFn(), b = req.body ?? {};
      if (!g.admin && !viaApi(req)) { // (the Clone8 API pays from the account's own dollar balance, src/api)
        const c = await sb.from("studio_customers").select("status").eq("user_id", g.u).maybeSingle();
        if (c.error || !c.data || !["active", "trialing"].includes(String(c.data.status))) return res.status(409).json({ error: "subscription_required", detail: "Product Ads comes with a Clone8 plan. Pick a plan to start." });
      }
      // a template is optional (owner, Dec 11 2026: none chosen by default; the person picks one, copies an ad, or neither)
      const template = b.template ? templateById(b.template) : null;
      if (b.template && (!template || (!template.film && !g.admin))) throw bad("ads_template_unknown", "Pick a template");
      if (!UUID_RE.test(String(b.product ?? ""))) throw bad("ads_product_required", "Add your product first");
      const img = await loadImage(sb, g.u, String(b.product));
      if (!img.row.probe?.product) throw bad("ads_product_not_found", "That product is not in your library", 404);
      const facts = normalFacts(img.row.probe.product);
      const seconds = (SHOP_SECONDS as number[]).includes(Number(b.seconds)) ? Number(b.seconds) : 15;
      const people = await resolvePeople(sb, g.u, [...new Set<string>((Array.isArray(b.people) ? b.people : []).map((x: unknown) => String(x)))].slice(0, SHOP_LIMITS.variants));
      const firstPerson = b.voice === "first_person" || (b.voice == null && template?.voice === "first_person");
      // an ad to copy (a video in their library, read for its frames and words; never sent to the video engine)
      const reference = UUID_RE.test(String(b.reference ?? "")) ? await readSource(sb, d as any, g.u, String(b.reference)) : null;
      // their own pictures (pet, place, person): the planner sees them, the takes are filmed with them
      const pictureIds = [...new Set<string>((Array.isArray(b.pictures) ? b.pictures : []).map((x: unknown) => String(x)).filter((x: string) => UUID_RE.test(x)))].slice(0, STORY_PICTURES);
      const pictures = await Promise.all(pictureIds.map(async (id) => { const p = await loadImage(sb, g.u, id); return { bytes: p.bytes, mediaType: p.mediaType }; }));
      const out = await planStories(d, { facts, seconds, count: Math.max(1, Math.min(3, Number(b.count) || 1)), notes: clean(b.notes, 400) || null, research: researchBrief(img.row.probe?.shop_kit?.research),
        firstPerson, keyword: clean(b.keyword, 12) || null, people, template, reference, pictures, photo: { bytes: img.bytes, mediaType: img.mediaType } }, g.u);
      res.json({ template: template?.id ?? null, reference: reference ? String(b.reference) : null, pictures: pictureIds, seconds, variants: out.variants });
    } catch (e) { fail(res, e); }
  });
}
