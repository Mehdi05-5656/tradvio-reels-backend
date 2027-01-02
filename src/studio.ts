// Clone8 Studio: the self-serve, paid, credit-based product beside the managed service.
//
// Plans are sold through Stripe Checkout; Stripe's webhooks are the only thing that changes a plan or
// grants credits (studio_apply_subscription, studio_grant). Tools cost credits that are reserved when a
// job is created and settled by the worker that runs it. Every route here is for the signed-in person
// themselves; nothing is operator-only except what the access gate already enforces elsewhere.
import { measureVideo } from "./studio-length.js";
import { FILE_WORDS, lookAtLink, type FileLook } from "./studio-file-check.js";
import { labEnabled, labSpent, labTotalCap, LAB_CALL_CAP_USD } from "./studio-lab.js";
import { readAllResult } from "./read-all.js";
import { hdAllowed } from "./studio-quality.js";
import { registerBusy } from "./studio-busy.js";
import { grantForYear } from "./studio-credits.js";
import type { Express, Request, Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { registerPlanChange, ensurePortalConfig, isNoSuchPrice, upgradeCredits } from "./studio-plan-change.js";
import { startSellableWatch, noteCheckoutRefused } from "./stripe-sellable-watch.js";
import { iapEnabled, registerApple } from "./studio-apple.js";
import { registerMobile } from "./studio-mobile.js";
import { registerDevices } from "./studio-push.js";
import { creditsForCost, SEEDANCE_MARGIN, MAX_SOCIAL_EXTRA, SOCIAL_ACCOUNTS, SOCIAL_SEAT_USD, planFeatureLines, studioCosts, unitEconomics, packById, PACKS, type StudioCosts } from "./studio-pricing.js";
import { MAX_SECONDS as GENJUTSU_MAX, planLongPath } from "./studio-longpath.js";
import { applyApiMoneyBack, applyApiTopUp, isMoneyBackEvent } from "./api/billing.js";
import { AUTO_MAX_USD, AUTO_MIN_USD, TOPUP_MAX_USD, TOPUP_MIN_USD, chargeAutoTopUp, cleanUsd, maybeAutoTopUp, savedCard, startAutoTopUpLoop, topupCredits, topupInfo, topupRate, type StripeTopUp } from "./studio-topup.js";
import { isAdmin } from "./auth.js";
import { communityEnabled } from "./studio-community.js";
import { checkUpload, checkJobRate, hasPlanAccess } from "./studio-limits.js";
import { STUDIO_TRENDS, trendById, trendClipUrl, trendPosterUrl } from "./studio-trends.js";
import { trendjackOpen } from "./studio-trendjack.js";
import { instrumentsEnabled, presetFromCredits, publicInstrument, quoteInstrument, InstrumentError, type InstrumentQuote } from "./studio-instruments.js";
import { imageStudioOn } from "./studio-image.js";
import { registerMediaLink } from "./studio-media-link.js";
import { registerSkills } from "./studio-skills.js";
import { registerConnectorsMe } from "./studio-mcp-social.js";
import { presetById, presetChoices, presetRequest, presetsOffered, publicPreset, PresetError } from "./studio-presets.js";
import { lookQuoteRequest, ProductError } from "./studio-products.js";
import { hookQuoteRequest, HookError } from "./studio-hooks.js";
import { quoteAd, AdError } from "./studio-ads.js";
import { quoteDrama } from "./studio-drama-run.js";
import { quoteDramaJoin, quoteDramaScene } from "./studio-drama-studio.js";
import { ClipHookError, quoteClipHook } from "./studio-clip-hook.js";
import { DramaError } from "./studio-drama.js";
import { characterQuoteRequest, shopPrice, shopQuoteRequest, shopStudioEnabled, shopStudioOpen, ShopStudioError } from "./studio-tiktok-shop.js";
import { productAdsEnabled, storiesOffered, storyExtraCredits } from "./studio-product-ads.js";
import { LookError } from "./studio-product-looks.js";
import { randomUUID } from "node:crypto";
import { receiptFromEvent, sendReceipt } from "./studio-receipts.js";
import { phCapture } from "./posthog.js";
import { checkUnsubscribeToken } from "./studio-mail.js";
import { finishedRecord, managedFit, partialRecord, signupInsights } from "./studio-onboarding.js";
import { recordEvent, recordHomePick, recordPageViews } from "./studio-events.js";
import { noteAnimeOrder } from "./anime-watch.js";
import { registerBlindSpots, cancelContext } from "./blind-spots.js";
import { onTeam, registerTeam, syncTeam, teamSummary, teamsOn } from "./studio-team.js";
import { BUSINESS_ID, businessCatalog, businessGate, businessMetadata, businessOfSubscription, businessPlan, businessPriceData, businessUpdateCredits, ensureBusinessProduct, invoiceChargesBusiness, isBusinessTier, registerBusiness } from "./studio-business.js";
import { isStudioAdmin } from "./studio-admin-auth.js";
import { noteCountry } from "./studio-geo.js";
import { captionsEnabled, quoteCaptions, registerCaptions } from "./studio-caption-video.js";
import { KageError, kageEnabled, quoteKage, registerKage } from "./studio-kage.js";
import { KageMotionError, kageMotionEnabled, kageMotionMaterialOn, quoteKageMotion } from "./studio-kage-motion.js";
import { KAGE_MAX_VARIANTS, KAGE_PRESET_CATEGORIES, KAGE_PRESETS } from "./studio-kage-presets.js";
import { MCP_PATH, mcpEnabled, mcpOpen } from "./studio-mcp.js";
import { StoryError, storiesEnabled, storyExplainerOpen, storyPremiumOpen, storyStylesOpen, quoteStory } from "./studio-stories.js";
import { byoBusy } from "./studio-byo.js";
import { LongformError, longformEnabled, longformOpen, quoteLongform } from "./studio-longform.js";
import { MotivationError, motivationEnabled, motivationOpen, quoteMotivation } from "./studio-motivation.js";
import { quoteStunts, registerStunts, stuntsEnabled, stuntsOpen } from "./studio-stunts.js";
import { quoteVisualHook, registerVisualHooks, visualHooksEnabled, visualHooksOpen } from "./studio-visual-hooks.js";
import { quoteSplit, registerSplit } from "./studio-splitscreen-job.js";
import { splitscreenEnabled, splitscreenOpen } from "./studio-splitscreen.js";
import { quoteUgc, registerUgc, ugcEnabled, ugcOpen } from "./studio-ugc.js";
import { isSkillMember, registerUgcSkills, skillsSharedWith, skillUgcView } from "./studio-ugc-skills.js";
import { quoteReshoot, registerReshoot, reshootEnabled, reshootOpen } from "./studio-reshoot.js";
import { blueprintsV2Enabled, blueprintsV2Open, quoteBlueprints, registerBlueprints, writePlan } from "./studio-blueprints-routes.js";
import { cleanTraits, influencerName, influencerPrompt } from "./studio-influencer.js";
import { ClipsError, clipsEnabled, clipsQueue, clipsCapacity, clipsTiming, etaFor, isLongSource, quoteClips, LONG_SOURCE } from "./studio-clips.js";
import { isStreamLink } from "./live-sources.js";
import { liveClipsOpen, quoteStreamClips } from "./studio-live-clips.js"; // Live Clips: a past Twitch/Kick broadcast as a Clips job
import { importEnabled, quoteImport, registerLibrary } from "./studio-library.js";
import { registerTrending } from "./studio-trending.js"; // "Trending on Clone8": features by people using them, 14 days
import Stripe from "stripe";
import { answerHold, cancelJob, HOLD_CHOICES, HOLD_REFUSALS, type HoldChoice } from "./studio-anime-hold.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------------------------------------------
// Catalog. Prices live in Stripe; the ids come from the environment so test and live keys can differ.
// ---------------------------------------------------------------------------------------------------
export type PlanId = "starter" | "creator" | "studio" | "business";
export type Interval = "month" | "year";
export type Plan = { id: PlanId; name: string; tagline: string; monthly_usd: number; annual_usd_per_month: number; credits: number; parallel: number; features: string[]; popular?: boolean; /** 1080p HD clips from links (studio-quality.ts) */ hd_clips: boolean };

export const PLANS: Plan[] = [
  { id: "starter", name: "Starter", tagline: "For one creator with a library to put to work", monthly_usd: 29, annual_usd_per_month: 24, credits: 1000, parallel: 1,
    features: ["Every tool: Blueprint, Swap, Recast, Styles, Trends, Characters", "Every model in Instruments: video, pictures, voice and sound", "The assistant: say what you want, it plans and runs it", "Post and schedule to 1 social account", "Auto-replies: keyword comments answered by DM, 3 on at once", "Performance dashboard with an AI overview", "Downloads in 1080×1920, no watermark", "Clips from YouTube and streams cut in 720p", "1 job at a time", "Top-ups at 4¢ a credit"], hd_clips: false },
  { id: "creator", name: "Creator", tagline: "For creators and small teams posting daily", monthly_usd: 79, annual_usd_per_month: 66, credits: 3500, parallel: 2, popular: true,
    features: ["Everything in Starter", "1080p HD clips from YouTube and streams: sharper faces and text", "Post and schedule to 3 social accounts", "10 auto-replies on at once", "2 jobs at a time, in the priority queue", "Top-ups at 3.5¢ a credit"], hd_clips: true },
  { id: "studio", name: "Studio", tagline: "For brands and agencies running many accounts", monthly_usd: 199, annual_usd_per_month: 166, credits: 10000, parallel: 4,
    features: ["Everything in Creator", "Post and schedule to 5 social accounts", "25 auto-replies on at once", "4 jobs at a time, in the priority queue", "Top-ups at 3¢ a credit, our lowest rate", "A path to managed distribution"], hd_clips: true },
];

// What a tool costs, in credits: derived in studio-pricing.ts from Higgsfield's rates, our plan prices and the
// margin target, so a price can never drift from a cost. COSTS is the value under the process environment.
/** What each side receives when a referred person pays their first invoice. */
export const REFERRAL_CREDITS = 500;
export const costsFor = (env: Record<string, string | undefined> = process.env): StudioCosts => studioCosts(env, PLANS);
export const COSTS: StudioCosts = costsFor();
/** Plans with the price-dependent feature lines filled in from the live costs. */
export function plansWithFeatures(costs: StudioCosts): Plan[] {
  return PLANS.map((p) => ({ ...p, features: [...planFeatureLines(p, costs), ...p.features] }));
}

/** A plan by its id. Business (studio-business.ts) is one plan sold in sizes: pass the account's monthly credits to get
 *  its size; without them, its smallest. It is not in PLANS, so the individual plans and the credit floor do not move. */
export function planById(id: string | null | undefined, credits?: number | null): Plan | null {
  if (id === BUSINESS_ID) return businessPlan(Number(credits) || undefined) as Plan;
  return PLANS.find((p) => p.id === id) ?? null;
}

export function priceIdFor(plan: PlanId, interval: Interval, env: Record<string, string | undefined> = process.env): string | null {
  return env[`STRIPE_PRICE_${plan.toUpperCase()}_${interval.toUpperCase()}`] || null;
}
export function packPriceIdFor(packId: string, env: Record<string, string | undefined> = process.env): string | null {
  return env[`STRIPE_PRICE_${packId.toUpperCase()}`] || null;
}
/** The Stripe price of one extra social account, matching the plan's billing interval. */
export function seatPriceId(interval: Interval, env: Record<string, string | undefined> = process.env): string | null {
  return env[`STRIPE_PRICE_SOCIAL_ACCOUNT_${interval.toUpperCase()}`] || null;
}
/** Extra social accounts on a subscription: the quantity of its "extra social account" item. */
export function seatsOf(sub: any, env: Record<string, string | undefined> = process.env): number {
  const ids = new Set([seatPriceId("month", env), seatPriceId("year", env)].filter(Boolean));
  return ((sub?.items?.data ?? []) as any[]).filter((it) => ids.has(it?.price?.id ?? it?.plan?.id)).reduce((n, it) => n + (Number(it.quantity) || 0), 0);
}
export function planForPrice(priceId: string | null | undefined, env: Record<string, string | undefined> = process.env): { plan: Plan; interval: Interval } | null {
  if (!priceId) return null;
  for (const plan of PLANS) for (const interval of ["month", "year"] as Interval[]) if (priceIdFor(plan.id, interval, env) === priceId) return { plan, interval };
  return null;
}
export function stripeConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return !!env.STRIPE_SECRET_KEY && PLANS.every((p) => priceIdFor(p.id, "month", env));
}
// Which tools accept jobs. A tool opens when its worker is deployed (and, for Recast, when the Higgsfield
// platform key exists); until then the page is visible but Generate is disabled, so no credits can be
// reserved for work nothing would run.
/** Connector runs only (a token issued to an OAuth app): which app (its client id, named by auth.oauth_clients) and which
 *  connector v2 tool started it, for the admin's counts (docs/api/INTEGRATIONS_PLAN.md §9). Nothing for website runs. */
export function connectorStamp(req: { auth?: unknown; header(name: string): string | undefined }): { via_client?: string; mcp_feature?: string } {
  const client = (req.auth as any)?.client_id;
  if (typeof client !== "string" || !client) return {};
  const feature = String(req.header("x-clone8-feature") ?? "").trim();
  return { via_client: client.slice(0, 80), ...(/^clone8_[a-z0-9_]{2,60}$/.test(feature) ? { mcp_feature: feature } : {}) };
}

/** Clone8 Academy (docs/clipping-academy/START_HERE.md §A8): which academies are offered and in what order, from
 *  STUDIO_ACADEMY_LIST (comma separated ids). The app shows only the ones it has written; an unknown id is ignored there. */
export const ACADEMY_DEFAULT_LIST = ["clipping", "tiktok-shop", "ai-shorts", "faceless", "films", "cartoon", "motivation"];
export function academyList(env: Record<string, string | undefined> = process.env): string[] {
  const raw = String(env.STUDIO_ACADEMY_LIST ?? "").split(",").map((x) => x.trim().toLowerCase()).filter((x) => /^[a-z0-9-]{1,40}$/.test(x));
  return raw.length ? [...new Set(raw)] : ACADEMY_DEFAULT_LIST;
}

export function toolsEnabled(env: Record<string, string | undefined> = process.env) {
  const recast = !!env.HIGGSFIELD_API_KEY && env.STUDIO_RECAST_ENABLED !== "false";
  // The full Genjutsu model stays closed until a paid run has measured what Higgsfield bills for it.
  // The Genjutsu suite (swap, restyle, trend) rides on the same key and runner; each can be closed on its own.
  return { blueprint: env.STUDIO_BLUEPRINT_ENABLED === "true", blueprint_plus: env.STUDIO_BLUEPRINT_PLUS_ENABLED === "true", recast, recast_full: recast && env.STUDIO_RECAST_FULL_ENABLED === "true",
    swap: recast && env.STUDIO_SWAP_ENABLED !== "false", restyle: recast && env.STUDIO_RESTYLE_ENABLED !== "false", trend: recast && env.STUDIO_TREND_ENABLED !== "false" && STUDIO_TRENDS.length > 0,
    character: recast && env.STUDIO_CHARACTER_ENABLED !== "false",
    // Trendjack: real viral videos as templates, made as an ordinary Swap (studio-trendjack.ts); shown to everyone once open
    trendjack: recast && env.STUDIO_SWAP_ENABLED !== "false" && trendjackOpen(env),
    // Instruments: every other platform model through one generic tool; opened by flag, narrowed by allow/hidden lists.
    instrument: instrumentsEnabled(env).length > 0,
    // The assistant: a Claude key and not switched off.
    assistant: !!env.ANTHROPIC_API_KEY && env.STUDIO_ASSISTANT_ENABLED !== "false",
    // Clips from long videos (Claude to choose; ScrapeCreators for YouTube, ElevenLabs for uploads) and bulk link imports.
    clips: clipsEnabled(env), import: importEnabled(env),
    // Captions burned into a video or a whole Clips run (ElevenLabs for the words, libass for the render).
    captions: captionsEnabled(env),
    // Kage: a remix of a reference video with the person's hero in it (Claude plans, the platform renders every shot at once).
    kage: kageEnabled(env),
    // Kage Motion: a narrated motion-graphics film from a brief (Claude writes it as code; the kage-motion worker renders it).
    kage_motion: kageMotionEnabled(env),
    // Stories: a funny 3D "If you…" film from a topic (Claude writes the scene; the kage-motion worker renders it).
    story: storiesEnabled(env) && kageMotionEnabled(env),
    // Films (long form): a 2-10 minute narrated motion-graphics film from a story prompt (the clone8-longform worker).
    longform: longformEnabled(env) && longformOpen(env),
    // Stories without a character (the no-character film): open to everyone only when its own switch says so.
    story_explainer: storiesEnabled(env) && kageMotionEnabled(env) && storyExplainerOpen(env),
    // Community: the shared library of generative films (its own switch).
    community: communityEnabled(env),
    // Motivation: a narrated motivational film from a topic (the kage-motion worker); open to everyone only when its own switch says so.
    motivation: motivationEnabled(env) && kageMotionEnabled(env) && motivationOpen(env),
    // Stunts: impossible endings on a person's own clip (Wan on the platform API); open to everyone only when its own switch says so.
    stunts: stuntsOpen(env),
    // Hooks: a moment of the person's own clip with an impossible effect (hands become feet); open to everyone only when its own switch says so.
    visual_hook: visualHooksOpen(env),
    // Stories built from scratch (the premium way of making a no-character story): open to everyone only when its own switch says so.
    story_premium: storiesEnabled(env) && kageMotionEnabled(env) && storyExplainerOpen(env) && storyPremiumOpen(env),
    // Story styles (Block Town): open to everyone only when its own switch says so.
    story_styles: storiesEnabled(env) && kageMotionEnabled(env) && storyStylesOpen(env),
    // Split screen: the person's clip over a gameplay loop; open to everyone only when its own switch says so.
    splitscreen: splitscreenOpen(env),
    // Reshoot: a one-camera take re-filmed as a multi-camera edit; open to everyone only when its own switch says so.
    reshoot: reshootOpen(env),
    // Blueprint versions: openings x looks of a person's own video (the Blueprint worker); open to everyone only when its own switch says so.
    blueprint_versions: blueprintsV2Open(env),
    // Live Clips: past Twitch/Kick broadcasts into clips (the owner sees it when switched on; everyone when open).
    live_clips: liveClipsOpen(env),
    // the editor (editor thread): the owner opens it while STUDIO_EDITOR_ENABLED is on; everyone with a plan once STUDIO_EDITOR_OPEN
    editor: /^(1|true|yes|on)$/i.test(String(env.STUDIO_EDITOR_ENABLED ?? "")) && /^(1|true|yes|on)$/i.test(String(env.STUDIO_EDITOR_OPEN ?? "")),
    // Editing Studios (docs/editing-studios/PLAN.md): the owner's Edit buttons open it while switched on; everyone's once open
    editing_studios_on: /^(1|true|yes|on)$/i.test(String(env.STUDIO_EDITING_STUDIOS_ENABLED ?? "")),
    editing_studios: /^(1|true|yes|on)$/i.test(String(env.STUDIO_EDITING_STUDIOS_ENABLED ?? "")) && /^(1|true|yes|on)$/i.test(String(env.STUDIO_EDITING_STUDIOS_OPEN ?? "")),
    // TikTok Shop Content Studio (docs/tiktok-shop/PLAN.md): the owner sees it while switched on; everyone once open
    tiktok_shop_on: shopStudioEnabled(env),
    tiktok_shop: shopStudioOpen(env),
    // Create image (src/studio-image.ts): on for everyone once its model (Seedream 5.5) is offered to everyone; admins see
    // it while the model is admins-only (the app shows a gated tool to admins)
    image: imageStudioOn(env, false),
    // Clone (copy a video with your own people, outfits, products, places): admins see it always; everyone once STUDIO_CLONE_OPEN
    clone: /^(1|true|yes|on)$/i.test(String(env.STUDIO_CLONE_OPEN ?? "")),
    // Cliffhanger (studio-drama-run.ts): on for everyone once STUDIO_DRAMA_ENABLED and STUDIO_DRAMA_OPEN; admins see it while only enabled
    drama: /^true$/i.test(String(env.STUDIO_DRAMA_ENABLED ?? "")) && /^true$/i.test(String(env.STUDIO_DRAMA_OPEN ?? "")),
    // Clip hooks (studio-clip-hook.ts): admins use them while only _ENABLED; everyone once _OPEN too
    clip_hooks_on: /^(1|true|yes|on)$/i.test(String(env.STUDIO_CLIP_HOOKS_ENABLED ?? "")),
    clip_hooks: /^(1|true|yes|on)$/i.test(String(env.STUDIO_CLIP_HOOKS_ENABLED ?? "")) && /^(1|true|yes|on)$/i.test(String(env.STUDIO_CLIP_HOOKS_OPEN ?? "")),
    // UGC Skills (studio-ugc.ts): admins use it while only STUDIO_UGC_ENABLED; everyone once STUDIO_UGC_OPEN too
    ugc_on: ugcEnabled(env),
    ugc_video: ugcOpen(env),
    // Shorts Studio (studio-shorts-run.ts): admins use it while only STUDIO_SHORTS_ENABLED; everyone once STUDIO_SHORTS_OPEN too
    shorts_on: /^(1|true|yes|on)$/i.test(String(env.STUDIO_SHORTS_ENABLED ?? "")),
    shorts: /^(1|true|yes|on)$/i.test(String(env.STUDIO_SHORTS_ENABLED ?? "")) && /^(1|true|yes|on)$/i.test(String(env.STUDIO_SHORTS_OPEN ?? "")),
    // Product Ads (studio-product-ads-page.ts): story ads on their own page; admins while only _ENABLED, everyone once _OPEN
    product_ads_on: productAdsEnabled(env) && shopStudioEnabled(env),
    product_ads: env.STUDIO_PRODUCT_ADS_OPEN === "true" && shopStudioEnabled(env),
    // Cartoon Channel Studio (studio-cartoon.ts): admins use it while only STUDIO_CARTOON_ENABLED; everyone once STUDIO_CARTOON_OPEN too
    cartoon_on: /^(1|true|yes|on)$/i.test(String(env.STUDIO_CARTOON_ENABLED ?? "")) && /^(1|true|yes|on)$/i.test(String(env.STUDIO_SHORTS_ENABLED ?? "")),
    cartoon: /^(1|true|yes|on)$/i.test(String(env.STUDIO_CARTOON_ENABLED ?? "")) && /^(1|true|yes|on)$/i.test(String(env.STUDIO_SHORTS_ENABLED ?? "")) && /^(1|true|yes|on|open)$/i.test(String(env.STUDIO_CARTOON_OPEN ?? "")) ,
    // Anime Studio (studio-anime*.ts, docs/anime/BUILD.md): admins use it while only STUDIO_ANIME_ENABLED; everyone once STUDIO_ANIME_OPEN too
    anime_on: /^(1|true|yes|on)$/i.test(String(env.STUDIO_ANIME_ENABLED ?? "")),
    anime: /^(1|true|yes|on)$/i.test(String(env.STUDIO_ANIME_ENABLED ?? "")) && /^(1|true|yes|on|open)$/i.test(String(env.STUDIO_ANIME_OPEN ?? "")),
    /** Copy an animation (Dec 21 2026; studio-anime-copy.ts): open to everyone with STUDIO_ANIME_COPY=open */
    anime_copy: /^(1|true|yes|on)$/i.test(String(env.STUDIO_ANIME_ENABLED ?? "")) && /^(1|true|yes|on|open)$/i.test(String(env.STUDIO_ANIME_COPY ?? "")),
    /** Toonshift (Dec 23 2026; studio-toonshift.ts): admins while STUDIO_TOONSHIFT is unset, everyone with STUDIO_TOONSHIFT=open */
    toonshift: /^(1|true|yes|on)$/i.test(String(env.STUDIO_ANIME_ENABLED ?? "")) && /^(1|true|yes|on|open|all)$/i.test(String(env.STUDIO_TOONSHIFT ?? "").trim()),
    // Brand Studio (studio-adstudio*.ts, docs/ad-studio/BUILD.md): admins use it while only STUDIO_ADSTUDIO_ENABLED; everyone once STUDIO_ADSTUDIO_OPEN too
    brand_on: /^(1|true|yes|on)$/i.test(String(env.STUDIO_ADSTUDIO_ENABLED ?? "")),
    brand: /^(1|true|yes|on)$/i.test(String(env.STUDIO_ADSTUDIO_ENABLED ?? "")) && /^(1|true|yes|on|open)$/i.test(String(env.STUDIO_ADSTUDIO_OPEN ?? "")),
    // the Integrations page (app #studio/integrations; docs/api/INTEGRATIONS_PLAN.md section 5): everyone once
    // STUDIO_INTEGRATIONS_OPEN, and only while the connector's feature tools are open too, since the page promises them
    integrations: /^(1|true|yes|on)$/i.test(String(env.STUDIO_INTEGRATIONS_OPEN ?? "")) && /^(1|true|yes|on)$/i.test(String(env.STUDIO_MCP_V2 ?? "")) && /^(1|true|yes|on)$/i.test(String(env.STUDIO_MCP_V2_OPEN ?? "")),
    // The Clone8 API console (app #api; docs/api/STATUS.md): Clone8's own account while only STUDIO_API_ENABLED; everyone once _OPEN too
    api_on: env.STUDIO_API_ENABLED === "true",
    api: env.STUDIO_API_ENABLED === "true" && env.STUDIO_API_OPEN === "true",
    // whether the API Terms are in force (STUDIO_API_TERMS_VERSION is set): the console shows and asks for them only then
    api_terms: env.STUDIO_API_ENABLED === "true" && /^[\w.-]{1,40}$/.test(env.STUDIO_API_TERMS_VERSION ?? ""),
    // Clone8 Academy (docs/clipping-academy/START_HERE.md): admins see it while only STUDIO_ACADEMY_ENABLED; everyone, signed out
    // too, once _OPEN as well. Text and links only: nothing is charged, nothing is sent to an outside platform.
    academy_on: /^(1|true|yes|on)$/i.test(String(env.STUDIO_ACADEMY_ENABLED ?? "")),
    academy: /^(1|true|yes|on)$/i.test(String(env.STUDIO_ACADEMY_ENABLED ?? "")) && /^(1|true|yes|on)$/i.test(String(env.STUDIO_ACADEMY_OPEN ?? "")) };
}

// ---------------------------------------------------------------------------------------------------
// Quotes: the credits a job will reserve, computed from validated options before anything is queued.
// ---------------------------------------------------------------------------------------------------
export type Quote = { tool: "blueprint" | "blueprint_plus" | "recast" | "swap" | "restyle" | "trend" | "character" | "instrument" | "clips" | "import" | "captions" | "kage" | "kage_motion" | "longform" | "stunts" | "splitscreen" | "reshoot" | "blueprint_versions" | "ugc_video" | "visual_hook"; credits: number; options: Record<string, any>; summary: string };
const UUID_OPT = (v: unknown) => UUID_RE.test(String(v ?? ""));
/** Clone (Dec 4 2026, after Everygen's Clone): the video to copy plus up to 8 of the person's own pictures, each a person,
 *  an outfit, a product or a place, and their words for the new scene. Replaces the character choice when present. */
export const CLONE_ROLES = ["person", "outfit", "product", "place", "other"] as const;
export type CloneRef = { asset_id: string; role: (typeof CLONE_ROLES)[number]; note: string | null };
export function cloneChoice(o: any): { clone: { refs: CloneRef[]; scene: string } } | null {
  const c = o?.clone;
  if (!c || typeof c !== "object") return null;
  const raw = Array.isArray(c.refs) ? c.refs : [];
  const scene = typeof c.scene === "string" ? c.scene.replace(/\s+/g, " ").trim().slice(0, 600) : "";
  if (raw.length > 8) throw new StudioError("clone_too_many", "Up to 8 pictures");
  const refs: CloneRef[] = raw.map((r: any) => {
    if (!UUID_OPT(r?.asset_id)) throw new StudioError("clone_ref_invalid", "Pick pictures from your library");
    const role = (CLONE_ROLES as readonly string[]).includes(r?.role) ? r.role : "other";
    const note = typeof r?.note === "string" ? r.note.replace(/\s+/g, " ").trim().slice(0, 80) || null : null;
    return { asset_id: String(r.asset_id), role, note };
  });
  if (!refs.length) throw new StudioError("clone_refs_required", "Add at least one picture: a person, an outfit, a product or a place");
  return { clone: { refs, scene } };
}
const characterChoice = (o: any) => {
  const cloned = cloneChoice(o);
  if (cloned) return cloned;
  const cast = castChoice(o);
  if (cast) return cast;
  if (!UUID_OPT(o.character_asset_id) && !/^[a-z0-9_-]{2,40}$/.test(String(o.character ?? ""))) throw new StudioError("character_required", "Pick a character or upload a photo");
  return { character: o.character ?? null, character_asset_id: o.character_asset_id ?? null };
};
export type CastMember = { character: string | null; character_asset_id: string | null; label: string | null };
/** Which people change when the clip has several (Swap, Recast, Trends): plain labels, carried into the renderer's
 *  prompt ("replace only this person"). None means everyone. Ignored when there is a cast (a character each). */
export function targetsOf(o: any): string[] {
  if (Array.isArray(o?.cast) && o.cast.length > 1) return [];
  return Array.isArray(o?.targets) ? o.targets.map((t: unknown) => String(t).replace(/\s+/g, " ").trim().slice(0, 60)).filter(Boolean).slice(0, 6) : [];
}
/** A character per person, left to right (2 to 8). One member collapses to the plain single choice; none means no cast. */
export function castChoice(o: any): { character: string | null; character_asset_id: string | null; cast?: CastMember[] } | null {
  if (!Array.isArray(o?.cast) || !o.cast.length) return null;
  if (o.cast.length > 8) throw new StudioError("cast_too_large", "Up to 8 people can be cast");
  const cast: CastMember[] = o.cast.map((m: any, i: number) => {
    const asset = UUID_OPT(m?.character_asset_id) ? String(m.character_asset_id) : null;
    const preset = !asset && /^[a-z0-9_-]{2,40}$/.test(String(m?.character ?? "")) ? String(m.character) : null;
    if (!asset && !preset) throw new StudioError("character_required", `Pick who plays person ${i + 1}`);
    const label = typeof m?.label === "string" ? m.label.replace(/\s+/g, " ").trim().slice(0, 60) || null : null;
    return { character: preset, character_asset_id: asset, label };
  });
  if (cast.length === 1) return { character: cast[0].character, character_asset_id: cast[0].character_asset_id };
  return { character: cast[0].character, character_asset_id: cast[0].character_asset_id, cast };
}

/** A job named the way a person thinks of it: "Swap · 44 s", "Blueprint · 3 copies", "Seedance 2.5 · 31 s". */
export function jobLabel(j: { tool: string; options?: any }): string {
  const o = j.options ?? {};
  if (j.tool === "post_captions") return `Captions written · ${(o.videos ?? []).length} video${(o.videos ?? []).length === 1 ? "" : "s"}`;
  const names: Record<string, string> = { blueprint: "Blueprint", blueprint_plus: "Blueprint+", recast: "Recast", swap: "Swap", restyle: "Style", trend: "Trend", character: "Character", instrument: "Instrument" };
  if (j.tool === "blueprint" || j.tool === "blueprint_plus") return `${names[j.tool]} · ${o.copies ?? "?"} ${o.copies === 1 ? "copy" : "copies"}`;
  if (j.tool === "instrument") { const ep = String(o.endpoint ?? ""); const fam = ep.startsWith("audio/") ? ep.slice(6).replace(/-/g, " ") : ep.split("/").slice(0, 2).pop()?.replace(/-/g, " ") ?? "model"; return `${fam.charAt(0).toUpperCase()}${fam.slice(1)}${o.units && o.output === "video" ? ` · ${Math.round(o.units)} s` : ""}`; }
  if (j.tool === "character") return o.style_name ? `Character · ${o.style_name}` : "Character";
  if (j.tool === "clips") return `Clips · ${String(o.source?.title ?? "a long video").slice(0, 60)}`;
  if (j.tool === "import") return "Import";
  if (j.tool === "kage") return `Kage · ${String(o.concept ?? "a remix").slice(0, 60)}`;
  if (j.tool === "kage_motion" && o.motivation) return `Motivation · ${String(o.motivation.topic ?? o.brief ?? "a video").slice(0, 60)}`;
  if (j.tool === "kage_motion" && o.story) return `Story · ${String(o.story.topic ?? o.brief ?? "a story").slice(0, 60)}`;
  if (j.tool === "kage_motion") return `Kage Motion · ${String(o.brief ?? "a film").slice(0, 60)}`;
  if (j.tool === "longform") return `Film · ${String(o.longform?.prompt ?? "a story").slice(0, 60)}`;
  if (j.tool === "reshoot") { const n = Array.isArray(o.shots) ? o.shots.filter((x: any) => !x?.keep).length : 1; return `Reshoot · ${n} ${n === 1 ? "shot" : "shots"} · ${String(o.name ?? "a video").replace(/\.[a-z0-9]{2,4}$/i, "").slice(0, 50)}`; }
  if (j.tool === "blueprint_versions") { const n = Number(o.versions) || 1; return `Blueprint · ${n} ${n === 1 ? "version" : "versions"} · ${String(o.name ?? "a video").replace(/\.[a-z0-9]{2,4}$/i, "").slice(0, 50)}`; }
  if (j.tool === "ugc_video") return `UGC video · ${String(o.name ?? "a video").replace(/\.[a-z0-9]{2,4}$/i, "").slice(0, 50)}`;
  if (j.tool === "splitscreen") return `Split screen · ${String(o.name ?? "a video").replace(/\.[a-z0-9]{2,4}$/i, "").slice(0, 50)}`;
  if (j.tool === "visual_hook") return `Hook · ${String(o.hook_title ?? "a moment").slice(0, 40)} · ${String(o.name ?? "a video").replace(/\.[a-z0-9]{2,4}$/i, "").slice(0, 50)}`;
  if (j.tool === "stunts") { const n = Array.isArray(o.gags) ? o.gags.length : 1; return `Stunts · ${n} ${n === 1 ? "stunt" : "stunts"} · ${String(o.name ?? "a video").replace(/\.[a-z0-9]{2,4}$/i, "").slice(0, 50)}`; }
  if (j.tool === "captions") { const n = Array.isArray(o.items) ? o.items.length : 1; return n === 1 ? `Captions · ${String(o.items?.[0]?.name ?? "a video").replace(/\.[a-z0-9]{2,4}$/i, "").slice(0, 60)}` : `Captions · ${n} videos`; }
  const secs = Number(o.seconds);
  return `${names[j.tool] ?? j.tool}${o.style_name ? ` · ${o.style_name}` : o.trend_name ? ` · ${o.trend_name}` : ""}${secs > 0 ? ` · ${secs} s` : ""}`;
}
/** Credits for a Light swap, recast or brought trend: the per-second price, or (when the clip is longer than one Light
 *  request or has camera changes) what its long-path plan costs at the Light tools' margin, whichever is higher. The
 *  plan needs the clip's cuts (found in the background after an upload); without them the per-second price stands. */
export function lightCredits(seconds: number, asset: { probe?: any } | null, costs: StudioCosts, env: Record<string, string | undefined> = process.env, window: number = seconds): number {
  // `seconds` are the whole seconds billed (the per-second floor); the plan is made over the real stretch (`window`, e.g.
  // 12.1 s), as the job plans it: planned over 13 s, a 12.1 s clip's last shot came out a whole second longer than the job
  // ever sends (test 6, Dec 17 2026: quoted 280, the same plan over 12.1 s is 265).
  const base = seconds * costs.recast_light_second;
  const span = Math.min(seconds, window > 0 ? window : seconds);
  const cuts: number[] | null = Array.isArray(asset?.probe?.cuts) ? asset!.probe.cuts.filter((c: number) => c >= 0.5 && c < span - 0.5) : null;
  if (!costs.credit_floor || costs.light_margin == null || (span <= GENJUTSU_MAX.light && !cuts?.length)) return base;
  const plan = planLongPath(span, cuts ?? [], env);
  return Math.max(base, creditsForCost(plan.list_usd, costs.credit_floor, costs.light_margin));
}
/** Credits for the high-capacity route (Seedance, rendered in pieces): what its plan costs at list, at the margin of the
 *  expensive models, never under the Light per-second price. Offered with its price when Light is busy or refuses a clip. */
export function highCapacityCredits(seconds: number, asset: { probe?: any } | null, costs: StudioCosts, env: Record<string, string | undefined> = process.env, window: number = seconds): number {
  const span = Math.min(seconds, window > 0 ? window : seconds); // planned over the real stretch, like lightCredits
  const cuts: number[] = Array.isArray(asset?.probe?.cuts) ? asset!.probe.cuts.filter((c: number) => c >= 0.5 && c < span - 0.5) : [];
  const plan = planLongPath(span, cuts, env, true);
  // the route is Seedance from the start, so it is sold at Seedance's margin (the 50 % floor, Nov 30 2026), not Light's tier
  return Math.max(seconds * costs.recast_light_second, costs.credit_floor ? creditsForCost(plan.list_usd, costs.credit_floor, SEEDANCE_MARGIN) : 0);
}
export function quote(tool: string, options: any, asset: { kind: string; probe?: any; bytes?: number | null } | null, costs: StudioCosts = COSTS): Quote {
  const o = options && typeof options === "object" && !Array.isArray(options) ? options : {};
  if (asset && asset.kind === "video" && isLongSource(asset)) {
    const min = Math.round(Number(asset.probe?.duration) / 60);
    throw new StudioError("long_source", `This video is ${min > 0 ? `${min} minutes` : "very large"}. Make clips from it first, then use a clip.`);
  }
  if (tool === "blueprint" || tool === "blueprint_plus") {
    if (!asset || asset.kind !== "video") throw new StudioError("asset_required", "Pick a video first");
    const copies = Math.floor(Number(o.copies));
    if (!(copies >= 1 && copies <= 50)) throw new StudioError("invalid_copies", "Between 1 and 50 copies");
    const per = tool === "blueprint" ? costs.blueprint_copy : costs.blueprint_plus_copy;
    return { tool, credits: copies * per, options: { copies }, summary: `${copies} ${copies === 1 ? "copy" : "copies"} × ${per}` };
  }
  if (tool === "recast") {
    if (!asset || asset.kind !== "video") throw new StudioError("asset_required", "Pick a video first");
    const duration = Number(asset.probe?.duration);
    if (!(duration > 0)) throw new StudioError("asset_not_inspected", "The video is still being checked");
    const model = o.model === "light" ? "light" : "full";
    // Higgsfield's limits: the full model trims a source to 30 s, Light uses the first 15 s. They bill the input's container
    // duration rounded up, and a re-encoded 4.00 s file reads a hair over 4, so a tenth of a second is added before rounding.
    const cap = windowSeconds(o, WINDOW[model]);
    const seconds = billableSeconds(duration, cap);
    const who = characterChoice(o);
    const per = model === "light" ? costs.recast_light_second : costs.recast_second;
    const high = model === "light" && o.engine === "seedance";
    const span = Math.min(duration, cap); // the real stretch the job renders (the plan is made over it, not the billed whole seconds)
    const credits = model === "light" ? (high ? highCapacityCredits(seconds, asset, costs, process.env, span) : lightCredits(seconds, asset, costs, process.env, span)) : seconds * per;
    return { tool, credits, options: { model, seconds, ...(cap < WINDOW[model] ? { max_seconds: cap } : {}), ...who, ...(targetsOf(o).length ? { targets: targetsOf(o) } : {}), ...(high ? { engine: "seedance" } : {}) }, summary: credits === seconds * per ? `${seconds} s × ${per}` : `${seconds} s, ${credits}${high ? " (high capacity)" : ""}` };
  }
  if (tool === "swap") {
    // Object swap: the person or thing in the video replaced by the reference image, scene and motion kept. Same rates as
    // Recast; Light takes up to 2 minutes (rendered in pieces at the camera changes), Full renders one shot of up to 30 s.
    if (!asset || asset.kind !== "video") throw new StudioError("asset_required", "Pick a video first");
    const duration = Number(asset.probe?.duration);
    if (!(duration > 0)) throw new StudioError("asset_not_inspected", "The video is still being checked");
    const model = o.model === "light" ? "light" : "full";
    const cap = windowSeconds(o, WINDOW[model]);
    const seconds = billableSeconds(duration, cap);
    const who = characterChoice(o);
    const prompt = typeof o.prompt === "string" ? o.prompt.trim().slice(0, 600) : "";
    const targets = targetsOf(o);
    const per = model === "light" ? costs.recast_light_second : costs.recast_second;
    const high = model === "light" && o.engine === "seedance";
    const span = Math.min(duration, cap); // the real stretch the job renders (the plan is made over it, not the billed whole seconds)
    const credits = model === "light" ? (high ? highCapacityCredits(seconds, asset, costs, process.env, span) : lightCredits(seconds, asset, costs, process.env, span)) : seconds * per;
    return { tool, credits, options: { model, seconds, ...(cap < WINDOW[model] ? { max_seconds: cap } : {}), ...who, prompt, ...(targets.length ? { targets } : {}), ...(high ? { engine: "seedance" } : {}) }, summary: credits === seconds * per ? `${seconds} s × ${per}` : `${seconds} s, ${credits}${high ? " (high capacity)" : ""}` };
  }
  if (tool === "restyle") {
    // Restyle: every frame redrawn in a Higgsfield style; motion, camera and audio stay. Full model only, up to 30 s.
    if (!asset || asset.kind !== "video") throw new StudioError("asset_required", "Pick a video first");
    const duration = Number(asset.probe?.duration);
    if (!(duration > 0)) throw new StudioError("asset_not_inspected", "The video is still being checked");
    if (!UUID_OPT(o.style_id)) throw new StudioError("style_required", "Pick a style");
    const cap = windowSeconds(o, 30);
    const seconds = billableSeconds(duration, cap);
    const prompt = typeof o.prompt === "string" ? o.prompt.trim().slice(0, 600) : "";
    const style_name = typeof o.style_name === "string" ? o.style_name.slice(0, 80) : null;
    return { tool, credits: seconds * costs.recast_second, options: { model: "full", seconds, ...(cap < 30 ? { max_seconds: cap } : {}), style_id: o.style_id, style_name, prompt, character_asset_id: UUID_OPT(o.character_asset_id) ? o.character_asset_id : null }, summary: `${seconds} s × ${costs.recast_second}` };
  }
  if (tool === "trend") {
    // Trend: a driving clip performed by the person's character(s): one of our catalog clips, or any trend they bring as
    // a video (a TikTok or Instagram link fetched into the library, or an upload). The clip's length sets the price.
    const model = o.model === "light" ? "light" : "full";
    const per = model === "light" ? costs.recast_light_second : costs.recast_second;
    if (asset && asset.kind === "video") {
      const duration = Number(asset.probe?.duration);
      if (!(duration > 0)) throw new StudioError("asset_not_inspected", "The video is still being checked");
      const cap = windowSeconds(o, WINDOW[model]);
      const seconds = billableSeconds(duration, cap);
      const who = characterChoice(o);
      const trend_name = typeof o.trend_name === "string" && o.trend_name.trim() ? o.trend_name.trim().slice(0, 80) : "Your trend";
      const credits = model === "light" ? lightCredits(seconds, asset, costs, process.env, Math.min(duration, cap)) : seconds * per;
      return { tool, credits, options: { model, seconds, ...(cap < WINDOW[model] ? { max_seconds: cap } : {}), trend_id: null, trend_name, ...who, ...(targetsOf(o).length ? { targets: targetsOf(o) } : {}) }, summary: credits === seconds * per ? `${seconds} s × ${per}` : `${seconds} s, ${credits}` };
    }
    const trend = trendById(o.trend_id);
    if (!trend) throw new StudioError("trend_required", "Pick a trend");
    const seconds = billableSeconds(trend.seconds, model === "light" ? 15 : 30);
    const who = characterChoice(o);
    return { tool, credits: seconds * per, options: { model, seconds, trend_id: trend.id, trend_name: trend.name, ...who, ...(targetsOf(o).length ? { targets: targetsOf(o) } : {}) }, summary: `${seconds} s × ${per}` };
  }
  if (tool === "character") {
    // Character: a reusable character image from a prompt (human or animal), saved to the library for Recast, Swap and Trend.
    // Soul draws one portrait or a set of four; four options let the person pick a face before anything else runs.
    const count = Number(o.count) === 4 ? 4 : 1;
    // An AI influencer is the same job built from traits: the prompt is composed here, never taken from the client.
    if (o.traits && typeof o.traits === "object") {
      const traits = cleanTraits(o.traits);
      // the person's own photo (the job's asset) carries the identity; the image-edit model draws one portrait from it
      const photo = asset && asset.kind === "image" ? String((asset as any).id ?? "") : "";
      if (!Object.keys(traits).length && !photo) throw new StudioError("traits_required", "Pick at least one trait");
      const n = photo ? 1 : count;
      const built = influencerPrompt(traits, typeof o.prompt === "string" ? o.prompt : "", !!photo);
      return { tool, credits: n * costs.character_image, options: { mode: built.mode, prompt: built.prompt, count: n, kind: "influencer", traits, name: influencerName(traits), ...(photo ? { photo_asset_id: photo } : {}) }, summary: `${n} ${n === 1 ? "image" : "images"} × ${costs.character_image}` };
    }
    const prompt = typeof o.prompt === "string" ? o.prompt.trim().slice(0, 600) : "";
    if (prompt.length < 3) throw new StudioError("prompt_required", "Describe the character");
    const mode = o.mode === "animal" ? "animal" : "human";
    return { tool, credits: count * costs.character_image, options: { mode, prompt, count }, summary: `${count} ${count === 1 ? "image" : "images"} × ${costs.character_image}` };
  }
  throw new StudioError("unknown_tool", "Unknown tool");
}

/** The seconds a person is charged for a clip of `duration`: what they picked, rounded up to whole seconds, never more
 *  than the model's cap. A container reads a few hundredths over its real length (12.000 s of picture in a 12.02 s file),
 *  so 0.05 s is forgiven before rounding: 12.00 and 12.04 are 12 s, 12.06 is 13 s. Until Dec 17 2026 this added 0.1 s
 *  ("bill like Higgsfield", Oct 28, 5c812bd), which charged a whole extra second for every clip of whole seconds (a 12.000 s
 *  clip cost 13 s): what a provider bills us is our cost, kept apart (holdSpend, recordCost), never the person's price. */
/** How much of a clip a model takes: Full (Genjutsu) one request of up to 30 s; Light up to 2 minutes, rendered in
 *  pieces of at most 30 s at the camera changes when the clip is long or cuts between shots. */
export const WINDOW = { full: 30, light: 120 } as const;
/** The stretch of the clip to use: the model's cap, or a shorter opening the person asked for (max_seconds, at least 4). */
export function windowSeconds(o: any, cap: number): number {
  const asked = Number(o?.max_seconds);
  return Number.isFinite(asked) && asked >= 4 ? Math.min(cap, Math.floor(asked)) : cap;
}
export function billableSeconds(duration: number, cap: number): number {
  if (!(duration > 0)) return 1;
  return Math.max(1, Math.ceil(Math.min(duration, cap) - 0.05));
}

export class StudioError extends Error { constructor(public code: string, message: string, public status = 400) { super(message); } }

// ---------------------------------------------------------------------------------------------------
// Stripe shapes. API 2026-09-30 moved the billing period onto subscription items and the subscription
// reference of an invoice under invoice.parent; older shapes are still read for safety.
// ---------------------------------------------------------------------------------------------------
const iso = (unix: any) => (Number.isFinite(Number(unix)) && Number(unix) > 0 ? new Date(Number(unix) * 1000).toISOString() : null);

/**
 * Whether the subscription will not renew. Stripe's billing portal (API 2026) records a cancel as `cancel_at` = the
 * period end and leaves `cancel_at_period_end` false, so both are read. A `cancel_at` later than this period's end
 * (a custom date) is not counted: the plan still renews once before it.
 */
export function endsThisPeriod(sub: any, item: any = sub?.items?.data?.[0]): boolean {
  if (sub?.cancel_at_period_end) return true;
  const cancelAt = Number(sub?.cancel_at), end = Number(item?.current_period_end ?? sub?.current_period_end);
  if (!Number.isFinite(cancelAt) || cancelAt <= 0) return false;
  return !(Number.isFinite(end) && end > 0) || cancelAt <= end + 3600;
}

/**
 * What a customer.subscription.* event changed about cancelling, for studio_events (kind "feature", also sent to PostHog): "plan_cancel" when a
 * cancel was scheduled, "plan_cancel_undone" when it was taken back, "plan_cancel_reason" when the portal's reason arrived (Stripe
 * sends it in a second update right after the cancel), "plan_ended" when the subscription is over. Null when none of these.
 */
export function cancelChange(event: any): { name: string; props: Record<string, any> } | null {
  const obj = event?.data?.object ?? {}, prev = event?.data?.previous_attributes ?? {};
  const d = obj?.cancellation_details ?? {};
  const why = { feedback: d.feedback ?? null, comment: typeof d.comment === "string" ? d.comment.slice(0, 500) : null };
  if (event?.type === "customer.subscription.deleted") return { name: "plan_ended", props: { ...why, reason: d.reason ?? null } };
  if (event?.type !== "customer.subscription.updated") return null;
  const ends = endsThisPeriod(obj);
  if ("cancel_at" in prev || "cancel_at_period_end" in prev) {
    const before = endsThisPeriod({ ...obj, ...prev, items: obj.items });
    if (ends && !before) return { name: "plan_cancel", props: { ...why, ends_at: iso(obj.cancel_at) } };
    if (!ends && before) return { name: "plan_cancel_undone", props: {} };
  }
  const prevDetails = prev?.cancellation_details;
  if (prevDetails && (why.feedback || why.comment) && (prevDetails.feedback !== why.feedback || prevDetails.comment !== why.comment)) return { name: "plan_cancel_reason", props: why };
  return null;
}

export function subscriptionSnapshot(sub: any) {
  // the plan's item (a subscription may also carry an "extra social account" item)
  const items: any[] = sub?.items?.data ?? [];
  const item = items.find((it) => planForPrice(it?.price?.id ?? it?.plan?.id)) ?? items[0] ?? null;
  const priceId: string | null = item?.price?.id ?? item?.plan?.id ?? null;
  // a Business subscription is read by its product, its size by the amount it charges (studio-business.ts)
  const biz = businessOfSubscription(sub);
  const match = biz ? (biz.credits > 0 ? { plan: businessPlan(biz.credits) as Plan, interval: biz.interval as Interval } : null) : planForPrice(priceId);
  return {
    id: String(sub?.id ?? ""),
    customer: typeof sub?.customer === "string" ? sub.customer : sub?.customer?.id ?? null,
    status: String(sub?.status ?? "none"),
    price_id: priceId,
    plan: match?.plan ?? null,
    interval: match?.interval ?? ((item?.price?.recurring?.interval === "year" ? "year" : "month") as Interval),
    period_start: iso((biz?.item ?? item)?.current_period_start ?? sub?.current_period_start),
    period_end: iso((biz?.item ?? item)?.current_period_end ?? sub?.current_period_end),
    cancel_at_period_end: endsThisPeriod(sub, biz?.item ?? item),
    user_id: (sub?.metadata?.user_id as string | undefined) ?? null,
    social_extra: seatsOf(sub),
  };
}
/** Whether an invoice charges for a plan (a line priced at a plan's Stripe price with a positive amount). */
export function invoiceChargesPlan(inv: any, env: Record<string, string | undefined> = process.env): boolean {
  return ((inv?.lines?.data ?? []) as any[]).some((l) => {
    const price = l?.pricing?.price_details?.price ?? l?.price?.id ?? l?.plan?.id ?? null;
    return !!planForPrice(typeof price === "string" ? price : price?.id, env) && Number(l?.amount ?? 0) > 0;
  });
}
export function invoiceSubscriptionId(inv: any): string | null {
  const p = inv?.parent?.subscription_details?.subscription ?? inv?.subscription ?? null;
  return typeof p === "string" ? p : p?.id ?? null;
}

const STATUS_OK = new Set(["none", "incomplete", "trialing", "active", "past_due", "canceled", "unpaid", "paused"]);
const toStatus = (s: string) => (STATUS_OK.has(s) ? s : s === "incomplete_expired" ? "canceled" : "none");

type StripeLike = {
  checkout: { sessions: { create: (p: any) => Promise<{ url: string | null; id: string }> } };
  /** optional in tests: without it a checkout falls back to customer_email (Stripe creates the customer on payment) */
  customers?: { create: (p: any, o?: { idempotencyKey?: string }) => Promise<{ id: string }> };
  billingPortal: { sessions: { create: (p: any) => Promise<{ url: string }> } };
  subscriptions: { retrieve: (id: string) => Promise<any>; update?: (id: string, p: any) => Promise<any> };
} & StripeTopUp & {
  webhooks: { constructEvent: (raw: string, sig: string, secret: string) => any };
};

/**
 * The person's Stripe customer, made before any checkout so they are on the books in Stripe (with their email and
 * user id) the moment they go to pay, abandoned or not, and so every checkout, top-up and pack is on the one customer.
 * The id is kept on studio_customers. Creation is idempotent per user (Stripe's idempotency key), so a write that
 * fails between Stripe and the row never leaves a second customer behind. Null when the Stripe client cannot create
 * customers (tests) or the person has no email.
 */
async function ensureStripeCustomer(sb: SupabaseClient, stripe: StripeLike, userId: string, email: string | undefined, log: (s: string) => void): Promise<string | null> {
  const have = await sb.from("studio_customers").select("stripe_customer_id").eq("user_id", userId).maybeSingle();
  if (have.error) throw have.error;
  if (have.data?.stripe_customer_id) return have.data.stripe_customer_id;
  if (!stripe.customers?.create || !email) return null;
  const c = await stripe.customers.create({ email, metadata: { user_id: userId } }, { idempotencyKey: `studio-customer-${userId}` });
  // the row exists from sign-up; written in place (an insert only if it is somehow missing)
  const w = await sb.from("studio_customers").update({ stripe_customer_id: c.id, updated_at: new Date().toISOString() }).eq("user_id", userId).select("user_id");
  if (w.error) throw w.error;
  if (!w.data?.length) { const ins = await sb.from("studio_customers").insert({ user_id: userId, stripe_customer_id: c.id }); if (ins.error) throw ins.error; }
  log(`[studio] customer ${JSON.stringify({ user: userId, customer: c.id })}`);
  return c.id;
}

async function userForCustomer(sb: SupabaseClient, customerId: string | null): Promise<string | null> {
  if (!customerId) return null;
  const r = await sb.from("studio_customers").select("user_id").eq("stripe_customer_id", customerId).maybeSingle();
  if (r.error) throw r.error;
  return r.data?.user_id ?? null;
}

async function applySubscription(sb: SupabaseClient, userId: string, sub: any) {
  const s = subscriptionSnapshot(sub);
  const r = await sb.rpc("studio_apply_subscription", {
    p_user: userId, p_customer: s.customer, p_subscription: s.id || null, p_plan: s.plan?.id ?? null, p_interval: s.plan ? s.interval : null,
    p_status: toStatus(s.status), p_period_start: s.period_start, p_period_end: s.period_end, p_cancel_at_period_end: s.cancel_at_period_end,
    p_credits_per_period: s.plan?.credits ?? 0, p_parallel: s.plan?.parallel ?? 1,
  });
  if (r.error) throw r.error;
  // people seated on this account follow its plan: on while it holds a live Business plan, off when it does not
  try { await syncTeam(sb, userId); } catch (e: any) { console.error(`[team] ALERT could not sync the team of ${userId}: ${String(e?.message ?? e).slice(0, 160)}`); }
  // extra social accounts follow the subscription's item (best effort: the route also writes it, and the next event syncs)
  try {
    const seats = await sb.from("studio_customers").update({ social_extra: Math.min(100, s.social_extra) }).eq("user_id", userId);
    if (seats?.error && !/social_extra/.test(String(seats.error.message ?? ""))) console.error(`[studio] social_extra sync for ${userId}: ${seats.error.message}`);
  } catch (e: any) { console.error(`[studio] social_extra sync for ${userId}: ${String(e?.message ?? e).slice(0, 120)}`); }
  return s;
}

/** Apply one Stripe event. Returns a short description for the log. Idempotency is the caller's job. */
export async function applyStripeEvent(sb: SupabaseClient, stripe: StripeLike, event: any): Promise<string> {
  const type = String(event?.type ?? ""), obj = event?.data?.object ?? {};
  // an API top-up refunded to its card, or disputed, leaves the API's dollar balance (src/api/billing.ts); never Studio credits
  if (isMoneyBackEvent(type)) return process.env.STUDIO_API_ENABLED === "true" ? (await applyApiMoneyBack(sb, event)) ?? "ignored" : "ignored";
  if (type === "checkout.session.completed") {
    const userId = (obj.metadata?.user_id as string | undefined) ?? (obj.client_reference_id as string | undefined) ?? null;
    const customer = typeof obj.customer === "string" ? obj.customer : obj.customer?.id ?? null;
    const subId = typeof obj.subscription === "string" ? obj.subscription : obj.subscription?.id ?? null;
    if (!userId || !UUID_RE.test(userId)) return "checkout without user";
    if (customer) {
      const link = await sb.from("studio_customers").upsert({ user_id: userId, stripe_customer_id: customer, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
      if (link.error) throw link.error;
    }
    // money added to the Clone8 API's dollar balance (src/api/billing.ts): its own ledger, never Studio credits
    { const api = await applyApiTopUp(sb, obj); if (api) return api; }
    // A credit pack: one payment, credits on top, never expired by the next renewal. The session id makes the grant unique.
    if (obj.mode === "payment" && obj.metadata?.topup === "1") {
      // a top-up: the credits were worked out by the server when the session was made; the amount paid must match
      const credits = Math.floor(Number(obj.metadata?.credits)), usd = Number(obj.metadata?.usd);
      if (!(credits > 0) || !(usd >= TOPUP_MIN_USD)) return "top-up without credits";
      if (obj.payment_status && obj.payment_status !== "paid") return `top-up checkout ${obj.payment_status}`;
      if (obj.amount_total != null && Number(obj.amount_total) + 1 < Math.round(usd * 100)) return `top-up paid ${obj.amount_total} for $${usd}: not granted`;
      const g = await sb.rpc("studio_grant", { p_user: userId, p_credits: credits, p_ref: String(obj.id), p_expire_previous: false, p_note: `Top-up $${usd}` });
      if (g.error) throw g.error;
      return `top-up → ${g.data?.granted ? "granted" : "already granted"} ${credits}`;
    }
    if (obj.mode === "payment") {
      const pack = packById(obj.metadata?.pack);
      if (!pack) return "payment checkout without a known pack";
      if (obj.payment_status && obj.payment_status !== "paid") return `pack checkout ${obj.payment_status}`;
      const g = await sb.rpc("studio_grant", { p_user: userId, p_credits: pack.credits, p_ref: String(obj.id), p_expire_previous: false, p_note: `${pack.name} pack` });
      if (g.error) throw g.error;
      return `pack → ${g.data?.granted ? "granted" : "already granted"} ${pack.credits}`;
    }
    if (subId) { const sub = await stripe.subscriptions.retrieve(subId); const s = await applySubscription(sb, userId, { ...sub, metadata: { ...(sub.metadata ?? {}), user_id: userId } }); return `checkout → ${s.plan?.id ?? "unknown plan"} ${s.status}`; }
    return "checkout linked customer";
  }
  if (type.startsWith("customer.subscription.")) {
    const s = subscriptionSnapshot(obj);
    const userId = (s.user_id && UUID_RE.test(s.user_id) ? s.user_id : null) ?? (await userForCustomer(sb, s.customer));
    if (!userId) return "subscription for unknown customer";
    await applySubscription(sb, userId, obj);
    const cancel = cancelChange(event);
    // a scheduled cancel also says what the person had at that moment: credits left, last tool, runs in 30 days
    if (cancel) recordEvent({ user_id: userId, kind: "feature", name: cancel.name, props: { ...cancel.props, plan: s.plan?.id ?? null, interval: s.interval, subscription: s.id, started: iso(obj?.start_date), ...(cancel.name === "plan_cancel" ? await cancelContext(sb, userId) : {}) } });
    // A plan that has ended frees its self-serve posting profile (linked network tokens and a provider plan slot).
    let social = "";
    if (["canceled", "incomplete_expired"].includes(String(s.status))) {
      try { const { releaseSocialProfile } = await import("./studio-social.js"); if (await releaseSocialProfile(sb, userId)) social = ", posting profile removed"; }
      catch (e: any) { console.error(`[social] ALERT could not remove the posting profile of ${userId}: ${String(e?.message ?? e).slice(0, 160)}`); }
    }
    return `${type} → ${s.plan?.id ?? "unknown plan"} ${s.status}${social}`;
  }
  if (type === "invoice.paid") {
    const customer = typeof obj.customer === "string" ? obj.customer : obj.customer?.id ?? null;
    const subId = invoiceSubscriptionId(obj);
    if (!subId) return "invoice without subscription";
    // Stripe sends checkout.session.completed, customer.subscription.created and invoice.paid within the same second, and
    // the invoice can land first, before anything has linked the Stripe customer to a person. The subscription carries the
    // user id in its metadata (set at checkout), so resolve through it and write the link here. If that also fails, throw:
    // the event is then stored with its error and Stripe retries it minutes later, instead of a silent "unknown customer".
    const sub = await stripe.subscriptions.retrieve(subId);
    let userId = await userForCustomer(sb, customer);
    if (!userId) {
      const fromSub = typeof sub?.metadata?.user_id === "string" && UUID_RE.test(sub.metadata.user_id) ? sub.metadata.user_id : null;
      if (!fromSub) throw new Error(`invoice ${obj.id} for unknown customer ${customer ?? "?"} and subscription without user_id; left for retry`);
      userId = fromSub;
      if (customer) {
        const link = await sb.from("studio_customers").upsert({ user_id: userId, stripe_customer_id: customer, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
        if (link.error) throw link.error;
      }
    }
    const s = await applySubscription(sb, userId, sub);
    if (!s.plan) return "invoice for unknown plan";
    const reason = String(obj.billing_reason ?? "");
    // An invoice for extra social accounts alone (added mid-period) buys no credits: only an invoice that charges for the
    // plan itself grants them (otherwise adding an account would hand out a month of credits).
    if (reason === "subscription_update" && !invoiceChargesPlan(obj) && !invoiceChargesBusiness(obj)) return `invoice.paid → extra social accounts only (${s.social_extra}), no credits`;
    // A new period replaces what was left; a mid-cycle upgrade adds its credits on top.
    const expire = reason === "subscription_cycle" || reason === "subscription_create" || reason === "";
    // Credits are priced per month. An annual invoice pays for twelve of them, granted at once and lasting until the end
    // of the year paid for (grantForYear; other plan credits last 60 days: migrations/20261122000000_studio_credit_expiry.sql).
    // A mid-period upgrade buys the new plan's credits for the time left, less the old plan's unused share, as Stripe
    // prorates the price; on a yearly plan they last to the same date. Nothing expires at renewal any more.
    // a change to or within Business: its lines are worth their amount at the plan's rate (studio-business.ts)
    const prorated = reason !== "subscription_update" ? null : s.plan.id === BUSINESS_ID
      ? businessUpdateCredits(obj, s.interval, (l) => { const p = l?.pricing?.price_details?.price ?? l?.price?.id ?? l?.plan?.id ?? null; const m = planForPrice(typeof p === "string" ? p : p?.id); return m ? { credits: m.plan.credits, interval: m.interval } : null; })
      : upgradeCredits(obj);
    const credits = prorated ?? s.plan.credits * (s.interval === "year" ? 12 : 1);
    if (credits <= 0) return `invoice.paid → upgrade with no credits to add (${reason})`;
    const note = `${s.plan.name} ${s.interval === "year" ? "annual " : ""}${reason || "invoice"}`;
    const g = s.interval === "year" && s.period_end
      ? await grantForYear(sb, { user: userId, credits, ref: String(obj.id), until: s.period_end, note })
      : await sb.rpc("studio_grant", { p_user: userId, p_credits: credits, p_ref: String(obj.id), p_expire_previous: expire, p_note: note });
    if (g.error) throw g.error;
    // The first paid invoice of a referred person credits both sides, once; the function is a no-op otherwise.
    let referral = "";
    if (reason === "subscription_create" && g.data?.granted) {
      const r = await sb.rpc("studio_referral_reward", { p_user: userId, p_credits: REFERRAL_CREDITS });
      if (r.error) throw r.error;
      if (r.data?.granted) referral = `, referral ${REFERRAL_CREDITS} both ways`;
    }
    return `invoice.paid → ${g.data?.granted ? "granted" : "already granted"} ${credits} (${reason || "invoice"})${referral}`;
  }
  return "ignored";
}

// ---------------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------------
const safeName = (s: any) => String(s ?? "").replace(/[^\w.() -]+/g, "_").slice(0, 120) || "upload";
function kindFor(name: string, type: string): { kind: "video" | "image"; ext: "mp4" | "mov" | "jpg" | "png" } | null {
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  if (type === "video/mp4" || ext === "mp4") return { kind: "video", ext: "mp4" };
  if (type === "video/quicktime" || ext === "mov") return { kind: "video", ext: "mov" };
  if (type === "image/jpeg" || ext === "jpg" || ext === "jpeg") return { kind: "image", ext: "jpg" };
  if (type === "image/png" || ext === "png") return { kind: "image", ext: "png" };
  return null;
}

export type StudioStyle = { id: string; name: string; preview_url: string | null };
/** GET the restyle presets from Higgsfield's platform API. */
export async function fetchStyles(env: Record<string, string | undefined> = process.env, fetchFn: typeof fetch = fetch): Promise<StudioStyle[]> {
  const key = env.HIGGSFIELD_API_KEY; if (!key) return [];
  const auth = key.includes(":") ? `Key ${key.trim()}` : `Bearer ${key.trim()}`;
  const r = await fetchFn("https://api.higgsfield.ai/models/higgsfield/genjutsu/restyle/v1.0/presets", { headers: { authorization: auth, accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`styles ${r.status}`);
  const body: any = await r.json();
  const list: any[] = Array.isArray(body) ? body : Array.isArray(body?.presets) ? body.presets : Array.isArray(body?.items) ? body.items : [];
  return list.filter((p) => UUID_RE.test(String(p?.id ?? ""))).map((p) => ({ id: String(p.id), name: String(p.name ?? "Style").slice(0, 80), preview_url: typeof p.preview_url === "string" ? p.preview_url : null }));
}

export function registerStudio(app: Express, sbFn: () => SupabaseClient, deps: { measure?: typeof measureVideo; look?: typeof lookAtLink; stripe?: StripeLike | null; env?: Record<string, string | undefined>; log?: (s: string) => void; styles?: (env: Record<string, string | undefined>) => Promise<StudioStyle[]> } = {}): void {
  const env = deps.env ?? process.env;
  const costs = studioCosts(env, PLANS);
  const log = deps.log ?? ((s: string) => console.log(s));
  let stripeClient: StripeLike | null | undefined = deps.stripe;
  const stripe = (): StripeLike => {
    if (stripeClient === undefined) stripeClient = env.STRIPE_SECRET_KEY ? (new Stripe(env.STRIPE_SECRET_KEY) as unknown as StripeLike) : null;
    if (!stripeClient) throw new StudioError("billing_unavailable", "Billing is not configured yet", 503);
    return stripeClient;
  };
  const dashboard = () => (env.DASHBOARD_URL || "https://app.clone8.io").replace(/\/+$/, "");
  /** This server's own address, for pages Stripe sends people back to. */
  const apiBase = (req: Request) => (env.PUBLIC_API_URL || `https://${req.get("host") || "tradvio-reels-backend.onrender.com"}`).replace(/\/+$/, "");
  const stripeOrNull = (): StripeLike | null => { try { return stripe(); } catch { return null; } };
  // auto top-up for chat runs and anything else that spends outside the job route (production only)
  if (deps.stripe === undefined && env.STRIPE_SECRET_KEY && env.STUDIO_AUTO_TOPUP !== "off") startAutoTopUpLoop(sbFn, stripeOrNull, log);
  const userId = (req: Request): string | null => (req.auth && "user_id" in req.auth ? req.auth.user_id : null);
  const fail = (res: Response, e: any) => {
    if (e instanceof StudioError || e instanceof InstrumentError || e instanceof PresetError || e instanceof LookError || e instanceof ProductError || e instanceof HookError || e instanceof AdError || e instanceof DramaError || e instanceof ClipHookError || e instanceof ShopStudioError || e instanceof ClipsError || e instanceof KageError || e instanceof KageMotionError || e instanceof StoryError || e instanceof LongformError || e instanceof MotivationError) return res.status(e.status).json({ error: e.code, detail: e.message });
    const msg = String(e?.message ?? e);
    const named = msg.match(/\b(subscription_required|insufficient_credits|too_many_jobs|asset_not_ready|job_not_found|job_not_cancelable|promo_unknown|promo_expired|promo_exhausted|promo_already_used|invalid_credits|member_limit_reached)\b/);
    // the no-plan answer carries words too: build 12 of the iPhone app shows `detail` under the button as it is
    if (named?.[1] === "subscription_required") return res.status(409).json({ error: named[1], detail: "Making videos comes with a Clone8 plan. Pick a plan to start." });
    // at the plan's limit: the app asks /api/studio/busy for what is going; the iPhone app shows `detail` as it is
    if (named?.[1] === "too_many_jobs") return res.status(409).json({ error: named[1], detail: "Your plan's runs are all going. Upgrade for more at once, or wait for one to finish." });
    if (named?.[1] === "member_limit_reached") return res.status(409).json({ error: named[1], detail: "You have reached your monthly limit on this team. Ask your team's admin to raise it." });
    if (named) return res.status(named[1] === "job_not_found" ? 404 : 409).json({ error: named[1] });
    if (/relation .* does not exist|function .* does not exist/i.test(msg)) return res.status(503).json({ error: "studio_unavailable", detail: "The Studio migration has not been applied" });
    if (isNoSuchPrice(e)) { console.error(`[studio] ALERT a STRIPE_PRICE_* setting is not a price in this Stripe account: ${msg.slice(0, 160)}`); return res.status(503).json({ error: "billing_misconfigured", detail: "That plan is not set up in billing yet. We have been alerted." }); }
    console.error("[studio]", msg);
    res.status(500).json({ error: "studio_failed", detail: msg.slice(0, 200) });
  };
  const requireUser = (req: Request, res: Response): string | null => {
    const u = userId(req);
    if (!u) { res.status(401).json({ error: "unauthorized" }); return null; }
    return u;
  };
  registerPlanChange(app, { sbFn, stripe, env, dashboard, requireUser, fail, log });
  registerBusiness(app, { sbFn, stripe: stripe as any, env, requireUser, fail, log, isAdmin: (req) => isStudioAdmin(req, sbFn(), env).catch(() => false), individualOf: (id) => planForPrice(id, env) as any }); // the Business plan: quote and change of size
  registerTeam(app, { sbFn, env, requireUser, fail, log, dashboard, emailOfRequest: (req) => (req.auth && "email" in req.auth ? ((req.auth as any).email ?? null) : null) }); // Business team seats (studio-team.ts)
  registerBlindSpots(app, sbFn, { env, requireUser }); // the site's visit beacon and the "why" answers (blind-spots.ts)
  registerApple(app, { sbFn, env, requireUser, fail, log });
  registerMobile(app, { sbFn, env, stripeOrNull, requireUser, fail, log });
  registerDevices(app, { sbFn, requireUser, fail });
  registerLibrary(app, { sbFn, env, plans: PLANS, requireUser, fail, log, withPosterUrls });
  // a picture or clip from a public link, for the connector (studio-media-link.ts)
  registerMediaLink(app, { sbFn, requireUser, fail, posterKey: (u, id) => assetPosterKey(u, id) });
  registerSkills(app, { sbFn, env, log, requireUser, isOwner: (req, sb) => isStudioAdmin(req, sb, env), ugc: { view: (sb, row, u, admin) => skillUgcView(sb, row, u, { admin, env }), shared: skillsSharedWith, member: isSkillMember } });
  registerConnectorsMe(app, { sbFn, env, requireUser, isOwner: (req, sb) => isStudioAdmin(req, sb, env) });
  registerCaptions(app, { sbFn, env, requireUser, fail, log });
  registerVisualHooks(app, { sbFn, env, plans: PLANS, requireUser, fail, log, isOwner: (req, sb) => isStudioAdmin(req, sb, env) });
  registerStunts(app, { sbFn, env, plans: PLANS, requireUser, fail, log, isOwner: (req, sb) => isStudioAdmin(req, sb, env) });
  registerBusy(app, { sbFn, plans: PLANS, requireUser, fail });
  registerSplit(app, { sbFn, env, requireUser, fail, log, isOwner: (req, sb) => isStudioAdmin(req, sb, env) });
  registerUgc(app, { sbFn, env, requireUser, fail, log, isOwner: (req, sb) => isStudioAdmin(req, sb, env) });
  registerUgcSkills(app, { sbFn, env, requireUser, log, isOwner: (req, sb) => isStudioAdmin(req, sb, env) });
  registerReshoot(app, { sbFn, env, plans: PLANS, requireUser, fail, log, isOwner: (req, sb) => isStudioAdmin(req, sb, env) });
  registerBlueprints(app, { sbFn, env, plans: PLANS, requireUser, fail, log, isOwner: (req, sb) => isStudioAdmin(req, sb, env) });
  registerTrending(app, sbFn, log);
  registerKage(app, { sbFn, env, requireUser, fail, log });
  // every price setting read at start and every hour with its product: a setting that is not a price, or a price or
  // product archived in Stripe (the Creator plan, Dec 7-16 2026), is logged as an ALERT and emailed (stripe-sellable-watch.ts)
  if (deps.stripe === undefined && env === process.env && env.STRIPE_SECRET_KEY) startSellableWatch(stripe, env, log);
  if (deps.stripe === undefined && env === process.env && env.STRIPE_SECRET_KEY) setTimeout(() => {
    void ensurePortalConfig(stripe(), env, log).catch(() => undefined);
  }, 8000).unref?.();

  app.get("/api/studio/plans", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    // the Business plan (studio-business.ts) rides along once it is open; while owner-only, only admin accounts get it
    const gate = businessGate(env), business = gate === "open" || (gate === "owner" && (await isStudioAdmin(req, sbFn(), env).catch(() => false)));
    // per plan, the numbers the comparison shows: social accounts, the top-up rate, what an extra account costs
    const plans = plansWithFeatures(costs).map((p: any) => ({ ...p, social_accounts: SOCIAL_ACCOUNTS[p.id] ?? 1, topup_rate_usd: topupRate(p.id) }));
    const tools = toolsEnabled(env);
    // the academies and their order ride along only while the Academy is switched on (a list in `tools` would read as an open tool)
    res.json({ plans, costs, billing_ready: stripeConfigured(env), tools, ...(tools.academy_on ? { academies: academyList(env) } : {}), packs: PACKS.map((p) => ({ ...p, available: !!packPriceIdFor(p.id, env) })), extra_account_usd: SOCIAL_SEAT_USD, topup_min_usd: TOPUP_MIN_USD, ...(business ? { business: { ...businessCatalog(), teams: teamsOn(env) } } : {}) });
  });

  // The Trends catalog: our driving clips, served by the dashboard host next to the preset portraits.
  // Kage's templates (studio-kage-presets.ts): what the picker shows; previews are films Kage made itself
  app.get("/api/studio/kage-motion/presets", (_req, res) => {
    res.setHeader("Cache-Control", "private, max-age=300");
    res.json({ categories: KAGE_PRESET_CATEGORIES, presets: KAGE_PRESETS, max_variants: KAGE_MAX_VARIANTS, material: kageMotionMaterialOn(env) });
  });

  app.get("/api/studio/trends", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    const base = env.STUDIO_PRESET_BASE ?? env.DASHBOARD_URL ?? "https://app.clone8.io";
    // drafts (a new trend not yet run end to end) only for the owner's admin accounts
    const admin = STUDIO_TRENDS.some((t) => t.draft) ? await isStudioAdmin(req, sbFn(), env).catch(() => false) : false;
    res.json({ trends: STUDIO_TRENDS.filter((t) => !t.draft || admin).map((t) => ({ ...t, video_url: trendClipUrl(base, t.id, env), poster_url: trendPosterUrl(base, t.id) })) });
  });

  // Higgsfield's restyle presets, fetched with our key and cached for an hour. Empty without a key, never an error.
  let stylesCache: { at: number; styles: any[] } | null = null;
  app.get("/api/studio/styles", async (_req, res) => {
    res.setHeader("Cache-Control", "private, max-age=300");
    try {
      if (stylesCache && Date.now() - stylesCache.at < 3600_000) return res.json({ styles: stylesCache.styles });
      const styles = await (deps.styles ?? fetchStyles)(env);
      stylesCache = { at: Date.now(), styles };
      res.json({ styles });
    } catch (e: any) { log(`[studio] styles ${String(e?.message ?? e).slice(0, 200)}`); res.json({ styles: stylesCache?.styles ?? [] }); }
  });

  // The operator console's Studio tab: who pays, what they run, what failed, what was refunded. Admin only.
  app.get("/api/ops/studio/overview", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    if (!isAdmin(req)) return res.status(403).json({ error: "forbidden" });
    try { res.json(await studioOverview(sbFn(), env)); } catch (e) { fail(res, e); }
  });

  // The owner's sheet: what each unit earns, costs and yields on every plan. Admin only; nothing a customer needs.
  app.get("/api/studio/economics", (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    if (!isAdmin(req)) return res.status(403).json({ error: "forbidden" });
    res.json(unitEconomics(env, PLANS));
  });

  app.get("/api/studio/me", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    const u = requireUser(req, res); if (!u) return;
    try {
      const sb = sbFn();
      const since = new Date(Date.now() - 30 * 86400000).toISOString();
      const BASE = "plan_id,billing_interval,status,period_start,period_end,cancel_at_period_end,credits_per_period,parallel_jobs,onboarding,stripe_customer_id,stripe_subscription_id";
      const [cust0, bal, jobs, ledger, expiry] = await Promise.all([
        sb.from("studio_customers").select(`${BASE},referral_code,referred_by,email_opt_out,auto_topup_enabled,auto_topup_below,auto_topup_usd,auto_topup_last_at,auto_topup_error,owner_pass${iapEnabled(env) ? ",billing_source" : ""}`).eq("user_id", u).maybeSingle(),
        sb.rpc("studio_balance", { p_user: u }),
        sb.from("studio_jobs").select("id,tool,status,credits_reserved,credits_charged,created_at").eq("user_id", u).gte("created_at", since).order("created_at", { ascending: false }).limit(200),
        sb.from("studio_credit_ledger").select("delta,reason,job_id,ref,note,created_at").eq("user_id", u).order("created_at", { ascending: false }).limit(50),
        // when credits expire (migrations/20261122000000_studio_credit_expiry.sql): the next batch, what never expires, the
        // next month of a yearly plan to come; absent (an error) before that migration, and the page shows nothing
        sb.rpc("studio_credit_summary", { p_user: u }).then((r: any) => r, () => ({ data: null, error: true })),
      ]);
      // Before the referrals migration those three columns do not exist: read the row without them, referral stays empty.
      const cust = cust0.error && /referral_code|referred_by|email_opt_out|auto_topup|owner_pass|billing_source/.test(String(cust0.error.message ?? "")) ? await sb.from("studio_customers").select(BASE).eq("user_id", u).maybeSingle() : cust0;
      for (const r of [cust, bal, jobs, ledger]) if (r.error) throw r.error;
      const c: any = cust.data ?? null;
      // where they are, for the admin panel (kept only when it is new or has changed; never waits)
      if (c) void noteCountry(sb, u, req);
      const plan = planById(c?.plan_id, c?.credits_per_period);
      const spent = ((jobs.data ?? []) as any[]).reduce((n, j) => n + (j.credits_charged ?? (j.status === "queued" || j.status === "running" ? j.credits_reserved : 0)), 0);
      // name each credit movement by its job ("Swap · 44 s") instead of "Reserved for a job"
      const jobIds = [...new Set(((ledger.data ?? []) as any[]).map((l) => l.job_id).filter(Boolean))] as string[];
      const named = jobIds.length ? await sb.from("studio_jobs").select("id,tool,status,options,created_at").eq("user_id", u).in("id", jobIds) : { data: [] as any[] };
      const labels = new Map(((named.data ?? []) as any[]).map((j) => [j.id, { label: jobLabel(j), status: j.status }]));
      const ledgerOut = ((ledger.data ?? []) as any[]).map((l) => (l.job_id && labels.has(l.job_id) ? { ...l, job_label: labels.get(l.job_id)!.label, job_status: labels.get(l.job_id)!.status } : l));
      const admin = await isStudioAdmin(req, sb, env);
      // seated on a Business team: the credits they spend are the team's pool (studio-team.ts); absent otherwise
      const team = await teamSummary(sb, u, env);
      res.json({
        subscription: c ? { plan, interval: c.billing_interval, status: c.status, period_start: c.period_start, period_end: c.period_end, cancel_at_period_end: c.cancel_at_period_end, credits_per_period: c.credits_per_period, parallel_jobs: c.parallel_jobs, has_billing: !!c.stripe_customer_id, has_subscription: !!c.stripe_subscription_id && ["active", "trialing", "past_due"].includes(c.status), billing_source: (c as any).billing_source ?? (c.stripe_subscription_id ? "stripe" : null) } : null,
        active: hasPlanAccess(c),
        ...(c?.owner_pass ? { owner_pass: true } : {}),
        balance: team && team.role !== "owner" ? team.pool : Number(bal.data ?? 0),
        ...(team ? { team } : {}),
        ...(expiry && !expiry.error && expiry.data ? { credit_expiry: expiry.data } : {}),
        onboarding: c?.onboarding ?? {},
        usage_30d: { jobs: (jobs.data ?? []).length, credits: spent },
        ledger: ledgerOut,
        costs,
        topup: c ? topupInfo(c, spent) : null,
        referral: await referralInfo(sb, u, (await applySignupReferral(sb, u, c)) ? { ...c, referred_by: true } : c),
        email_opt_out: !!c?.email_opt_out,
        // where "it's ready" emails go (the page says so when a long run starts)
        email: req.auth && "email" in req.auth ? (req.auth as any).email ?? null : null,
        // the owner's account sees the admin button; the key is absent for everyone else
        ...(admin ? { admin: true } : {}),
        // the Clone8 connector for Claude / ChatGPT (studio-mcp.ts): its address, once it is open (the owner sees it before)
        ...(mcpEnabled(env) && (mcpOpen(env) || admin) ? { connector: { url: `${env.STUDIO_MCP_PUBLIC_URL || "https://mcp.clone8.io"}${MCP_PATH}` } } : {}),
      });
    } catch (e) { fail(res, e); }
  });

  // Pages people open, sent by the dashboard in small batches, for the admin panel's usage counts.
  app.post("/api/studio/events", (req, res) => {
    const u = requireUser(req, res); if (!u) return;
    let kept = 0;
    try { kept = recordPageViews(u, req.body?.events); } catch { /* never fails the page */ }
    res.status(202).json({ kept });
  });

  // a tap on the home (which slot, which tool, named at sign-up or not): measures the homes built from the answers
  app.post("/api/studio/home-pick", (req, res) => {
    const u = requireUser(req, res); if (!u) return;
    let kept = false;
    try { kept = recordHomePick(u, req.body); } catch { /* never fails the page */ }
    res.status(202).json({ kept });
  });

  app.post("/api/studio/onboarding", async (req, res) => {
    const u = requireUser(req, res); if (!u) return;
    const raw = req.body?.answers;
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || JSON.stringify(raw).length > 8000) return res.status(400).json({ error: "invalid_answers" });
    // only known questions with known answers are kept (src/studio-onboarding.ts); anything else is dropped quietly
    try {
      const sb = sbFn();
      const cur = await sb.from("studio_customers").select("onboarding").eq("user_id", u).maybeSingle();
      if (cur.error) throw cur.error;
      const existing = (cur.data?.onboarding ?? null) as Record<string, any> | null;
      // a save part-way through (each screen as it is answered): kept so we can see where people stop; it never marks
      // the questions as done and never touches answers that are already finished
      if (req.body?.partial === true) {
        const rec = partialRecord(existing, raw, req.body?.step);
        if (!rec) return res.json({ onboarding: existing ?? {}, saved: false });
        const r = await sb.from("studio_customers").upsert({ user_id: u, onboarding: rec, updated_at: new Date().toISOString() }, { onConflict: "user_id" }).select("onboarding").single();
        if (r.error) throw r.error;
        return res.json({ onboarding: r.data.onboarding, saved: true });
      }
      const r = await sb.from("studio_customers").upsert({ user_id: u, onboarding: finishedRecord(existing, raw), updated_at: new Date().toISOString() }, { onConflict: "user_id" }).select("onboarding").single();
      if (r.error) throw r.error;
      res.json({ onboarding: r.data.onboarding });
    } catch (e) { fail(res, e); }
  });

  /** A Studio page to land back on after checkout: #studio/<page>, with an instrument's id at most. Anything else: none. */
  const returnTo = (h: unknown): string | null => (typeof h === "string" && /^#studio\/[a-z-]{1,30}(\?id=[\w.%/-]{1,160})?$/.test(h) ? h : null);

  app.post("/api/studio/checkout", async (req, res) => {
    const u = requireUser(req, res); if (!u) return;
    // seated on a team: billing is the team owner's (anything bought here would land on credits they cannot see)
    if (await onTeam(sbFn(), u, env)) return res.status(409).json({ error: "team_member", detail: "You are on a team: its owner handles the plan and the credits. Leave the team first to buy your own." });
    const interval: Interval = req.body?.interval === "year" ? "year" : "month";
    // Business is one plan sold in sizes (studio-business.ts): the size asked for must be one offered, and the plan open
    const business = req.body?.plan === BUSINESS_ID, size = Number(req.body?.credits);
    if (business && !(businessGate(env) === "open" || (businessGate(env) === "owner" && (await isStudioAdmin(req, sbFn(), env).catch(() => false))))) return res.status(400).json({ error: "unknown_plan" });
    if (business && !isBusinessTier(size)) return res.status(400).json({ error: "unknown_size", detail: "Pick one of the sizes offered" });
    const plan = business ? (businessPlan(size) as Plan) : planById(req.body?.plan);
    if (!plan) return res.status(400).json({ error: "unknown_plan" });
    const fromApp = req.body?.return_to === "app";
    const price = business ? null : priceIdFor(plan.id, interval, env);
    if (!business && !price) return res.status(503).json({ error: "billing_unavailable", detail: "That plan is not configured in Stripe yet" });
    try {
      const sb = sbFn();
      const cust: { data: any; error: any } = await sb.from("studio_customers").select(iapEnabled(env) ? "stripe_customer_id,stripe_subscription_id,status,billing_source" : "stripe_customer_id,stripe_subscription_id,status").eq("user_id", u).maybeSingle();
      if (cust.error) throw cust.error;
      // a plan billed through Apple (the iPhone app) is changed there; the website never sells a second one on top
      if ((cust.data as any)?.billing_source === "apple" && ["active", "trialing", "past_due"].includes(String(cust.data?.status))) return res.status(409).json({ error: "billed_by_apple", detail: "Your plan is billed through Apple. Change it in the iPhone app or your Apple settings." });
      // a real subscription changes plan in place (POST /api/studio/billing/change); a second one is never started
      if ((cust.data?.status === "active" || cust.data?.status === "trialing") && cust.data?.stripe_subscription_id) return res.status(409).json({ error: "already_subscribed", detail: "Change plans from the plan page" });
      const email = req.auth && "email" in req.auth ? req.auth.email : undefined;
      // the person is a Stripe customer from the moment they go to pay (abandoned checkouts included)
      const customer = await ensureStripeCustomer(sb, stripe(), u, email, log);
      const session = await stripe().checkout.sessions.create({
        mode: "subscription",
        // Business carries its own price for the size chosen, on the one Business product (made on first use)
        line_items: [business ? { price_data: businessPriceData(size, interval, await ensureBusinessProduct(stripe() as any, log)), quantity: 1 } : { price, quantity: 1 }],
        // Subscription mode always creates a customer; customer_creation is only valid in payment mode.
        ...(customer ? { customer } : { customer_email: email }),
        client_reference_id: u,
        metadata: business ? businessMetadata(u, size, interval) : { user_id: u, plan_id: plan.id, interval },
        subscription_data: { metadata: business ? businessMetadata(u, size, interval) : { user_id: u, plan_id: plan.id } },
        // no promotion codes on Business: a code could take a credit under the floor every price is built on
        allow_promotion_codes: !business,
        // back to the page they left to pick a plan (their setup is kept there), else their account
        // from the iPhone app: back into the app afterwards; otherwise back to the page they left to pick a plan
        success_url: fromApp ? `${apiBase(req)}/api/studio/app-return?checkout=success` : `${dashboard()}/${returnTo(req.body?.return_hash) ?? "#studio/account"}${returnTo(req.body?.return_hash)?.includes("?") ? "&" : "?"}checkout=success`,
        cancel_url: fromApp ? `${apiBase(req)}/api/studio/app-return?checkout=canceled` : `${dashboard()}/#studio/pricing?checkout=canceled`,
      });
      log(`[studio] checkout ${JSON.stringify({ user: u, plan: plan.id, interval, ...(business ? { credits: size } : {}), session: session.id })}`);
      recordEvent({ user_id: u, kind: "checkout", name: "plan", props: { plan: plan.id, interval, ...(business ? { credits: size } : {}) } });
      res.json({ url: session.url });
    } catch (e) {
      // a refused checkout is recorded too (it was invisible: the "plan" event is written only on success)
      recordEvent({ user_id: u, kind: "checkout", name: "checkout_failed", props: { plan: plan.id, interval, error: String((e as any)?.message ?? e).slice(0, 200) } });
      noteCheckoutRefused(e, `the ${plan.name} plan (${interval}ly)`, env, log);
      fail(res, e);
    }
  });

  // Extra social accounts: the same plan, made larger. The "extra social account" item on the person's subscription is
  // set to the number asked for; Stripe charges the prorated difference now (and refunds it as credit when lowered).
  app.post("/api/studio/billing/social-accounts", async (req, res) => {
    const u = requireUser(req, res); if (!u) return;
    const extra = Math.floor(Number(req.body?.extra));
    if (!(extra >= 0 && extra <= MAX_SOCIAL_EXTRA)) return res.status(400).json({ error: "invalid_extra", detail: `Between 0 and ${MAX_SOCIAL_EXTRA} extra accounts` });
    try {
      const sb = sbFn();
      const cust = await sb.from("studio_customers").select("status,stripe_subscription_id,billing_interval,plan_id").eq("user_id", u).maybeSingle();
      if (cust.error) throw cust.error;
      if (!cust.data || !["active", "trialing"].includes(cust.data.status) || !cust.data.stripe_subscription_id) return res.status(409).json({ error: "subscription_required", detail: "Extra accounts are added to a plan; pick a plan first" });
      const interval: Interval = cust.data.billing_interval === "year" ? "year" : "month";
      const price = seatPriceId(interval, env);
      if (!price) return res.status(503).json({ error: "billing_unavailable", detail: "Extra accounts are not on sale yet" });
      const st = stripe();
      if (!st.subscriptions.update) return res.status(503).json({ error: "billing_unavailable", detail: "Billing is not configured yet" });
      const sub = await st.subscriptions.retrieve(cust.data.stripe_subscription_id);
      const item = ((sub?.items?.data ?? []) as any[]).find((it) => (it?.price?.id ?? it?.plan?.id) === price);
      const items = item ? [extra > 0 ? { id: item.id, quantity: extra } : { id: item.id, deleted: true }] : extra > 0 ? [{ price, quantity: extra }] : [];
      if (items.length) {
        // the difference is invoiced now; a card that fails leaves the subscription as it was
        const updated = await st.subscriptions.update(sub.id, { items, proration_behavior: "always_invoice", payment_behavior: "error_if_incomplete" });
        const seats = await sb.from("studio_customers").update({ social_extra: seatsOf(updated, env), updated_at: new Date().toISOString() }).eq("user_id", u);
        if (seats.error) throw seats.error;
      }
      log(`[studio] social accounts ${JSON.stringify({ user: u, extra, interval })}`);
      res.json({ extra, price_usd_month: interval === "year" ? SOCIAL_SEAT_USD.year_per_month : SOCIAL_SEAT_USD.month, interval });
    } catch (e: any) {
      if (e?.type === "StripeCardError" || e?.code === "card_declined" || /payment/i.test(String(e?.message ?? ""))) return res.status(402).json({ error: "payment_failed", detail: "The card on file was declined; update it in Billing and try again" });
      fail(res, e);
    }
  });

  // Top up any amount from $5: a one-off payment for credits on top of the plan. The card is saved (setup_future_usage)
  // so auto top-up can charge it later. The webhook grants the credits worked out here, at the plan's top-up rate.
  app.post("/api/studio/topup", async (req, res) => {
    const u = requireUser(req, res); if (!u) return;
    // seated on a team: billing is the team owner's (anything bought here would land on credits they cannot see)
    if (await onTeam(sbFn(), u, env)) return res.status(409).json({ error: "team_member", detail: "You are on a team: its owner handles the plan and the credits. Leave the team first to buy your own." });
    const usd = cleanUsd(req.body?.usd, TOPUP_MIN_USD, TOPUP_MAX_USD);
    if (usd == null) return res.status(400).json({ error: "invalid_amount", detail: `A top-up is between $${TOPUP_MIN_USD} and $${TOPUP_MAX_USD}, in whole dollars` });
    try {
      const sb = sbFn();
      const cust = await sb.from("studio_customers").select("stripe_customer_id,status,plan_id").eq("user_id", u).maybeSingle();
      if (cust.error) throw cust.error;
      if (!cust.data || !["active", "trialing"].includes(cust.data.status)) return res.status(409).json({ error: "subscription_required", detail: "Credits are spent with a plan; pick a plan first" });
      const credits = topupCredits(usd, cust.data.plan_id);
      const email = req.auth && "email" in req.auth ? (req.auth as any).email : undefined;
      const customer = await ensureStripeCustomer(sb, stripe(), u, email, log);
      const back = typeof req.body?.return_hash === "string" && /^#studio\/[a-z-]+$/.test(req.body.return_hash) ? req.body.return_hash : "#studio/account";
      const session = await stripe().checkout.sessions.create({
        mode: "payment",
        line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: usd * 100, product_data: { name: `Clone8 credits: ${new Intl.NumberFormat("en-US").format(credits)}`, description: "Added on top of your plan; they carry over at renewal." } } }],
        ...(customer ? { customer } : { customer_email: email, customer_creation: "always" }),
        payment_intent_data: { setup_future_usage: "off_session", metadata: { user_id: u, topup: "1" } },
        client_reference_id: u,
        metadata: { user_id: u, topup: "1", usd: String(usd), credits: String(credits) },
        success_url: `${dashboard()}/${back}?topup=success`,
        cancel_url: `${dashboard()}/${back}?topup=canceled`,
      });
      log(`[studio] top-up checkout ${JSON.stringify({ user: u, usd, credits, session: session.id })}`);
      recordEvent({ user_id: u, kind: "checkout", name: "topup", usd, props: { credits } });
      res.json({ url: session.url, credits });
    } catch (e) { fail(res, e); }
  });
  // Auto top-up: on, the line (credits) and the amount. Turning it on needs a saved card (from a top-up or the plan).
  app.post("/api/studio/topup/auto", async (req, res) => {
    const u = requireUser(req, res); if (!u) return;
    const enabled = req.body?.enabled === true;
    const usd = cleanUsd(req.body?.usd, AUTO_MIN_USD, AUTO_MAX_USD), below = Math.floor(Number(req.body?.below));
    if (enabled && (usd == null || !(below >= 0 && below <= 100_000))) return res.status(400).json({ error: "invalid_auto", detail: `Pick a line of 0 to 100,000 credits and an amount of $${AUTO_MIN_USD} to $${AUTO_MAX_USD}` });
    try {
      const sb = sbFn();
      const cust = await sb.from("studio_customers").select("stripe_customer_id,status").eq("user_id", u).maybeSingle();
      if (cust.error) throw cust.error;
      if (enabled) {
        if (!cust.data || !["active", "trialing"].includes(cust.data.status)) return res.status(409).json({ error: "subscription_required", detail: "Auto top-up needs a plan" });
        const card = await savedCard(stripe(), cust.data.stripe_customer_id);
        if (!card) return res.status(409).json({ error: "no_card", detail: "Top up once by hand to save your card, then turn this on" });
      }
      const w = await sb.from("studio_customers").update({ auto_topup_enabled: enabled, ...(enabled ? { auto_topup_below: below, auto_topup_usd: usd, auto_topup_error: null } : {}), updated_at: new Date().toISOString() }).eq("user_id", u);
      if (w.error) throw w.error;
      log(`[studio] auto top-up ${JSON.stringify({ user: u, enabled, below: enabled ? below : undefined, usd: enabled ? usd : undefined })}`);
      res.json({ enabled, below, usd });
      if (enabled) void maybeAutoTopUp(sb, stripeOrNull(), u, log, "turned on").catch(() => undefined);
    } catch (e) { fail(res, e); }
  });

  // One-off credit pack: Stripe Checkout in payment mode; the webhook grants the credits when it is paid.
  app.post("/api/studio/checkout-pack", async (req, res) => {
    const u = requireUser(req, res); if (!u) return;
    // seated on a team: billing is the team owner's (anything bought here would land on credits they cannot see)
    if (await onTeam(sbFn(), u, env)) return res.status(409).json({ error: "team_member", detail: "You are on a team: its owner handles the plan and the credits. Leave the team first to buy your own." });
    const pack = packById(req.body?.pack);
    if (!pack) return res.status(400).json({ error: "unknown_pack" });
    const price = packPriceIdFor(pack.id, env);
    if (!price) return res.status(503).json({ error: "billing_unavailable", detail: "That pack is not configured in Stripe yet" });
    try {
      const sb = sbFn();
      const cust = await sb.from("studio_customers").select("stripe_customer_id,status").eq("user_id", u).maybeSingle();
      if (cust.error) throw cust.error;
      // Credits are spendable only with an active plan; a pack bought without one would sit unusable.
      if (!cust.data || !["active", "trialing"].includes(cust.data.status)) return res.status(409).json({ error: "subscription_required" });
      const email = req.auth && "email" in req.auth ? (req.auth as any).email : undefined;
      const customer = await ensureStripeCustomer(sb, stripe(), u, email, log);
      const session = await stripe().checkout.sessions.create({
        mode: "payment",
        line_items: [{ price, quantity: 1 }],
        ...(customer ? { customer } : { customer_email: email, customer_creation: "always" }),
        client_reference_id: u,
        metadata: { user_id: u, pack: pack.id, credits: String(pack.credits) },
        success_url: `${dashboard()}/#studio/account?pack=success`,
        cancel_url: `${dashboard()}/#studio/account?pack=canceled`,
        allow_promotion_codes: true,
      });
      log(`[studio] pack checkout ${JSON.stringify({ user: u, pack: pack.id, session: session.id })}`);
      recordEvent({ user_id: u, kind: "checkout", name: "pack", usd: pack.usd, props: { pack: pack.id } });
      res.json({ url: session.url });
    } catch (e) {
      recordEvent({ user_id: u, kind: "checkout", name: "checkout_failed", props: { pack: pack.id, error: String((e as any)?.message ?? e).slice(0, 200) } });
      noteCheckoutRefused(e, `the ${pack.credits}-credit pack`, env, log);
      fail(res, e);
    }
  });

  // A referral code from a friend's link, applied once, before any plan is paid.
  app.post("/api/studio/referral", async (req, res) => {
    const u = requireUser(req, res); if (!u) return;
    const code = String(req.body?.code ?? "").trim().toUpperCase();
    if (!/^[A-Z2-9]{8}$/.test(code)) return res.status(400).json({ error: "invalid_code" });
    try {
      const r = await sbFn().rpc("studio_apply_referral", { p_user: u, p_code: code });
      if (r.error) throw r.error;
      if (r.data?.applied) log(`[studio] referral ${JSON.stringify({ user: u, referrer: r.data.referrer })}`);
      res.json(r.data);
    } catch (e) { fail(res, e); }
  });

  // One-click unsubscribe from the optional notices (results ready, low credits, renewal). The link carries a signed
  // token; GET shows a small confirm page (so a mail scanner that opens links unsubscribes nobody), POST does it. Gmail
  // and Yahoo POST "List-Unsubscribe=One-Click" here straight from their own unsubscribe button. Receipts keep coming.
  const unsubPage = (title: string, body: string, form = "") => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head><body style="margin:0;background:#f5f7f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#0f1720"><div style="max-width:440px;margin:64px auto;padding:28px;background:#fff;border:1px solid #e6eaed;border-radius:14px"><p style="margin:0 0 14px;font-weight:700">Clone8 Studio</p><h1 style="margin:0 0 10px;font-size:20px">${title}</h1><p style="margin:0 0 18px;line-height:1.55;color:#33404a">${body}</p>${form}</div></body></html>`;
  app.get("/api/studio/email/unsubscribe", (req, res) => {
    const u = String(req.query.u ?? ""), t = String(req.query.t ?? "");
    if (!UUID_RE.test(u) || !checkUnsubscribeToken(u, t, env)) return res.status(400).type("html").send(unsubPage("This link is not valid", "Turn emails on or off from the Account page in Clone8 Studio instead."));
    const action = `/api/studio/email/unsubscribe?u=${encodeURIComponent(u)}&t=${encodeURIComponent(t)}`;
    res.type("html").send(unsubPage("Stop Clone8 Studio notices?", "You will no longer get emails when results are ready, when credits run low or before your plan renews. Receipts for payments still arrive.", `<form method="post" action="${action}"><button type="submit" style="padding:11px 18px;border:0;border-radius:10px;background:#0f8f7f;color:#fff;font-size:14px;font-weight:600;cursor:pointer">Stop these emails</button></form>`));
  });
  app.post("/api/studio/email/unsubscribe", async (req, res) => {
    const u = String(req.query.u ?? ""), t = String(req.query.t ?? "");
    if (!UUID_RE.test(u) || !checkUnsubscribeToken(u, t, env)) return res.status(400).type("html").send(unsubPage("This link is not valid", "Turn emails on or off from the Account page in Clone8 Studio instead."));
    try {
      const r = await sbFn().from("studio_customers").update({ email_opt_out: true, updated_at: new Date().toISOString() }).eq("user_id", u);
      if (r.error) throw r.error;
      log(`[mail] unsubscribed ${u}`);
      res.type("html").send(unsubPage("You will not get these emails", `Turned off. You can turn them back on any time from the Account page: ${(env.DASHBOARD_URL || "https://app.clone8.io").replace(/\/+$/, "")}/#studio/account`));
    } catch (e) { fail(res, e); }
  });

  // Email notices on or off.
  app.post("/api/studio/notices", async (req, res) => {
    const u = requireUser(req, res); if (!u) return;
    const optOut = req.body?.email_opt_out === true;
    try {
      const sb = sbFn();
      await sb.rpc("studio_lock_customer", { p_user: u });
      const r = await sb.from("studio_customers").update({ email_opt_out: optOut, updated_at: new Date().toISOString() }).eq("user_id", u);
      if (r.error) throw r.error;
      res.json({ email_opt_out: optOut });
    } catch (e) { fail(res, e); }
  });

  app.post("/api/studio/portal", async (req, res) => {
    const u = requireUser(req, res); if (!u) return;
    try {
      const sb = sbFn();
      const cust = await sb.from("studio_customers").select("stripe_customer_id").eq("user_id", u).maybeSingle();
      if (cust.error) throw cust.error;
      if (!cust.data?.stripe_customer_id) return res.status(409).json({ error: "no_billing_account" });
      const configuration = await ensurePortalConfig(stripe(), env, log);
      const session = await stripe().billingPortal.sessions.create({ customer: cust.data.stripe_customer_id, return_url: `${dashboard()}/#studio/account`, ...(configuration ? { configuration } : {}) });
      res.json({ url: session.url });
    } catch (e) { fail(res, e); }
  });

  // Stripe → us. Signature-verified; the raw body is captured by the express.json verify hook in index.ts.
  app.post("/api/studio/stripe/webhook", async (req, res) => {
    // trimmed: a secret pasted with a trailing space or newline would otherwise fail every signature
    const secret = (env.STRIPE_WEBHOOK_SECRET ?? "").trim();
    if (!secret) return res.status(503).json({ error: "webhook_unconfigured" });
    let event: any;
    try { event = stripe().webhooks.constructEvent(String((req as any).rawBody ?? ""), String(req.header("stripe-signature") ?? ""), secret); }
    catch (e: any) { return res.status(400).json({ error: "bad_signature", detail: String(e?.message ?? e).slice(0, 120) }); }
    try {
      const sb = sbFn();
      const ins = await sb.from("studio_stripe_events").insert({ id: event.id, type: event.type, payload: event }).select("id").maybeSingle();
      if (ins.error) {
        if (!(/duplicate|unique|23505/i.test(ins.error.message ?? "") || (ins.error as any).code === "23505")) throw ins.error;
        // Seen before. Done: a no-op. Failed earlier (no processed_at): this is Stripe's retry, so apply it again; every
        // step is idempotent (grants are unique by reference, the subscription row is overwritten with the same values).
        const seen = await sb.from("studio_stripe_events").select("processed_at").eq("id", event.id).maybeSingle();
        if (seen.error) throw seen.error;
        if (!seen.data || seen.data.processed_at) return res.json({ received: true, duplicate: true });
      }
      let outcome = "";
      try { outcome = await applyStripeEvent(sb, stripe(), event); }
      catch (e: any) {
        await sb.from("studio_stripe_events").update({ error: String(e?.message ?? e).slice(0, 300) }).eq("id", event.id);
        console.error("[studio] webhook", event.type, String(e?.message ?? e));
        return res.status(500).json({ error: "webhook_failed" }); // Stripe retries; the event row keeps the error.
      }
      // Only the delivery that marks the event processed sends its receipt, so two deliveries at once email once.
      const done = await sb.from("studio_stripe_events").update({ processed_at: new Date().toISOString(), error: null }).eq("id", event.id).is("processed_at", null).select("id");
      log(`[studio] webhook ${event.type}: ${outcome}`);
      res.json({ received: true });
      const receipt = receiptFromEvent(event);
      if (receipt && !done.error && (done.data ?? []).length) {
        const o = event.data?.object ?? {};
        const customer = typeof o.customer === "string" ? o.customer : o.customer?.id ?? null;
        const hint = o.metadata?.user_id ?? o.client_reference_id;
        const who = typeof hint === "string" && UUID_RE.test(hint) ? hint : await userForCustomer(sb, customer).catch(() => null);
        void sendReceipt(sb, who, receipt, { env, log });
        phCapture(who, "purchase", { amount_usd: receipt.amount_cents / 100, currency: receipt.currency, items: receipt.items.length, credits: receipt.credits ?? undefined, kind: event.type === "invoice.paid" ? "plan" : "one_off" });
      }
    } catch (e) { if (!res.headersSent) fail(res, e); }
  });

  app.post("/api/studio/promo", async (req, res) => {
    const u = requireUser(req, res); if (!u) return;
    // seated on a team: billing is the team owner's (anything bought here would land on credits they cannot see)
    if (await onTeam(sbFn(), u, env)) return res.status(409).json({ error: "team_member", detail: "You are on a team: its owner handles the plan and the credits. Leave the team first to buy your own." });
    const code = String(req.body?.code ?? "").trim().toUpperCase();
    if (!/^[A-Z0-9]{4,24}$/.test(code)) return res.status(400).json({ error: "invalid_code" });
    try {
      const r = await sbFn().rpc("studio_redeem_promo", { p_user: u, p_code: code });
      if (r.error) throw r.error;
      log(`[studio] promo ${JSON.stringify({ user: u, code })}`);
      res.json(r.data);
    } catch (e) { fail(res, e); }
  });

  // Uploads: the browser PUTs straight to storage with a signed URL, then confirms.
  app.post("/api/studio/assets/upload-url", async (req, res) => {
    const u = requireUser(req, res); if (!u) return;
    const name = safeName(req.body?.name), size = Number(req.body?.size ?? 0), k = kindFor(name, String(req.body?.type ?? ""));
    if (!k) return res.status(400).json({ error: "invalid_file", detail: "MP4, MOV, JPG or PNG" });
    // a long video for Clips may be up to 4 GB; pictures stay at 512 MB
    const maxBytes = k.kind === "video" ? 4294967296 : 536870912;
    if (!(size > 0 && size <= maxBytes)) return res.status(400).json({ error: "file_too_large", detail: k.kind === "video" ? "at most 4 GB" : "at most 512 MB" });
    try {
      const sb = sbFn();
      let collectionId: string | null = null;
      if (req.body?.collection_id) {
        const c = await sb.from("studio_collections").select("id").eq("id", String(req.body.collection_id)).eq("user_id", u).maybeSingle();
        if (c.error) throw c.error;
        if (!c.data) throw new StudioError("collection_not_found", "No such collection", 404);
        collectionId = c.data.id;
      }
      // The same file again (same name, size and kind, ready): hand back the copy already kept. People drop the same photo
      // into chat after chat; each copy used to become another "character". An upload into a named collection (the
      // Library's import puts each file in its folder) uploads again, unless the caller asks to reuse: the Post page puts
      // a video already kept onto its board wherever it is kept, instead of storing it twice (owner, Nov 28 2026). The
      // copy kept stays where it is.
      if (!collectionId || req.body?.reuse === true) {
        const same = await sb.from("studio_assets").select("id,kind,name,bytes,status,probe,created_at,collection_id").eq("user_id", u).eq("kind", k.kind).eq("name", name).eq("bytes", size).eq("status", "ready").order("created_at", { ascending: false }).limit(1);
        // a video kept without its length is not handed back: sent again, it is measured
        if (!same.error && same.data?.length && (k.kind !== "video" || Number(same.data[0].probe?.duration) > 0)) return res.json({ asset_id: same.data[0].id, existing: (await withPosterUrls(sb, same.data))[0] });
      }
      // Per-plan library limits (studio-limits.ts): files kept and bytes stored. Credits do not bound uploads, these do.
      const limit = await checkUpload(sb, u, size);
      if (limit) throw new StudioError(limit.code, limit.message, limit.status);
      const id = randomUUID(), key = `${u}/${id}.${k.ext}`;
      const row = await sb.from("studio_assets").insert({ id, user_id: u, kind: k.kind, name, object_key: key, bytes: size, status: "uploading", ...(collectionId ? { collection_id: collectionId } : {}) }).select("id").single();
      if (row.error) throw row.error;
      const signed = await sb.storage.from("studio-uploads").createSignedUploadUrl(key);
      if (signed.error || !signed.data) throw signed.error ?? new Error("signing_failed");
      res.json({ asset_id: id, key, token: signed.data.token, path: signed.data.path, bucket: "studio-uploads" });
    } catch (e) { fail(res, e); }
  });

  // The browser may also upload a poster frame for the thumbnail grids: one signed PUT into studio-outputs.
  app.post("/api/studio/assets/:id/poster-url", async (req, res) => {
    const u = requireUser(req, res); if (!u) return;
    if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: "asset_not_found" });
    try {
      const sb = sbFn();
      const a = await sb.from("studio_assets").select("id").eq("id", req.params.id).eq("user_id", u).neq("status", "deleted").maybeSingle();
      if (a.error) throw a.error;
      if (!a.data) return res.status(404).json({ error: "asset_not_found" });
      const key = assetPosterKey(u, a.data.id);
      const signed = await sb.storage.from("studio-outputs").createSignedUploadUrl(key, { upsert: true });
      if (signed.error || !signed.data) throw signed.error ?? new Error("signing_failed");
      res.json({ key, token: signed.data.token, path: signed.data.path, bucket: "studio-outputs" });
    } catch (e) { fail(res, e); }
  });

  app.post("/api/studio/assets/:id/complete", async (req, res) => {
    const u = requireUser(req, res); if (!u) return;
    if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: "asset_not_found" });
    try {
      const sb = sbFn();
      const a = await sb.from("studio_assets").select("id,kind,object_key,bytes,status,probe").eq("id", req.params.id).eq("user_id", u).maybeSingle();
      if (a.error) throw a.error;
      if (!a.data) return res.status(404).json({ error: "asset_not_found" });
      const dir = a.data.object_key.split("/")[0], file = a.data.object_key.split("/")[1];
      const listed = await sb.storage.from("studio-uploads").list(dir, { search: file, limit: 5 });
      if (listed.error) throw listed.error;
      const obj = (listed.data ?? []).find((o: any) => o.name === file);
      if (!obj) return res.status(409).json({ error: "upload_missing" });
      const bytes = Number(obj.metadata?.size ?? a.data.bytes) || a.data.bytes;
      // a file that is certainly no video, or only part of one, is turned away here with the reason (studio-file-check.ts)
      let look: FileLook | null = null;
      if (a.data.kind === "video" && a.data.status === "uploading") {
        const s = await sb.storage.from("studio-uploads").createSignedUrl(a.data.object_key, 300);
        look = s.data?.signedUrl ? await (deps.look ?? lookAtLink)(s.data.signedUrl, bytes) : null;
        if (look?.problem) {
          log(`[upload] turned away: ${look.problem}${look.missing ? ` (${look.missing} of ${bytes + look.missing} bytes missing)` : ""}`);
          const gone = await sb.from("studio_assets").update({ status: "deleted", bytes, updated_at: new Date().toISOString() }).eq("id", a.data.id);
          if (gone.error) throw gone.error;
          const rm = await sb.storage.from("studio-uploads").remove([a.data.object_key]);
          if (rm.error) log(`[upload] the file turned away is still stored: ${rm.error.message}`);
          throw new StudioError(look.problem, FILE_WORDS[look.problem], 422);
        }
      }
      // What the browser measured (duration, size) and whether it stored a poster. A worker's ffprobe later
      // replaces the numbers; the poster is kept unless the worker writes its own.
      const probe: Record<string, any> = { ...(a.data.probe ?? {}), ...clientProbe(req.body?.probe) };
      // the browser could not measure it: read it here, or every tool says "still being checked" for good (studio-length.ts)
      if (a.data.kind === "video" && !(Number(probe.duration) > 0)) {
        const s = await sb.storage.from("studio-uploads").createSignedUrl(a.data.object_key, 300);
        if (s.data?.signedUrl) { const m = await (deps.measure ?? measureVideo)(s.data.signedUrl, log, look?.kind === "webm" ? "matroska" : "mov", bytes); Object.assign(probe, m); if (m.duration) log(`[upload] length read here: ${m.duration} s`); }
      }
      // a long video is for Clips only: flagged so every other tool and picker treats it as a source to cut, not to use
      if (bytes > LONG_SOURCE.bytes || Number(probe.duration) > LONG_SOURCE.seconds) probe.long_source = true;
      if (req.body?.poster === true) {
        const posters = await sb.storage.from("studio-outputs").list(`${u}/assets`, { search: `${a.data.id}.jpg`, limit: 5 });
        if (!posters.error && (posters.data ?? []).some((o: any) => o.name === `${a.data.id}.jpg`)) probe.poster_key = assetPosterKey(u, a.data.id);
      }
      const r = await sb.from("studio_assets").update({ status: "ready", bytes, probe, updated_at: new Date().toISOString() }).eq("id", a.data.id).select("id,kind,name,bytes,status,probe,created_at,collection_id").single();
      if (r.error) throw r.error;
      // camera changes, in the background: they price a long swap from its real plan
      if (r.data.kind === "video" && !probe.long_source) void import("./studio-recast.js").then((m) => m.detectCuts(sb, u, r.data.id, { log: (l) => console.log(l) })).catch(() => undefined);
      res.json({ asset: (await withPosterUrls(sb, [r.data]))[0] });
    } catch (e) { fail(res, e); }
  });

  app.get("/api/studio/assets", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    const u = requireUser(req, res); if (!u) return;
    try {
      const sb = sbFn();
      // Filters (all optional): ?collection=<id>|none, ?q= words in the name, a clip's title, hook or transcript,
      // ?kind=video|image, ?limit=1..200, ?before=<created_at> for the next page.
      const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 200));
      let q = sb.from("studio_assets").select("id,kind,name,bytes,status,probe,created_at,collection_id").eq("user_id", u).neq("status", "deleted").order("created_at", { ascending: false }).limit(limit + 1);
      const col = String(req.query.collection ?? "");
      if (col === "none") q = q.is("collection_id", null);
      else if (UUID_RE.test(col)) q = q.eq("collection_id", col);
      const kind = String(req.query.kind ?? "");
      if (kind === "video" || kind === "image") q = q.eq("kind", kind);
      const before = String(req.query.before ?? "");
      if (before && !Number.isNaN(Date.parse(before))) q = q.lt("created_at", before);
      const words = String(req.query.q ?? "").replace(/[%_,()\\*]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
      if (words) q = q.or(["name", "probe->>title", "probe->>hook", "probe->>transcript"].map((f) => `${f}.ilike.*${words}*`).join(","));
      const r = await q;
      if (r.error) throw r.error;
      const rows = (r.data ?? []) as any[];
      const more = rows.length > limit;
      const page = more ? rows.slice(0, limit) : rows;
      res.json({ assets: await withPosterUrls(sb, page), next_before: more ? page[page.length - 1].created_at : null });
    } catch (e) { fail(res, e); }
  });

  app.get("/api/studio/assets/:id/url", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    const u = requireUser(req, res); if (!u) return;
    if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: "asset_not_found" });
    try {
      const sb = sbFn();
      const a = await sb.from("studio_assets").select("object_key,status").eq("id", req.params.id).eq("user_id", u).maybeSingle();
      if (a.error) throw a.error;
      if (!a.data || a.data.status === "deleted") return res.status(404).json({ error: "asset_not_found" });
      const s = await sb.storage.from("studio-uploads").createSignedUrl(a.data.object_key, 900);
      if (s.error || !s.data) throw s.error ?? new Error("signing_failed");
      // a link asked for to save the file (the app sends ?for=download): what happened to a clip (editor thread, studio_clip_outcomes)
      if (req.query.for === "download") recordEvent({ user_id: u, kind: "feature", name: "clip_download", props: { asset_id: req.params.id } });
      res.json({ url: s.data.signedUrl, expires_in: 900 });
    } catch (e) { fail(res, e); }
  });

  app.delete("/api/studio/assets/:id", async (req, res) => {
    const u = requireUser(req, res); if (!u) return;
    if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: "asset_not_found" });
    try {
      const sb = sbFn();
      const a = await sb.from("studio_assets").select("id,object_key").eq("id", req.params.id).eq("user_id", u).neq("status", "deleted").maybeSingle();
      if (a.error) throw a.error;
      if (!a.data) return res.status(404).json({ error: "asset_not_found" });
      const busy = await sb.from("studio_jobs").select("id", { count: "exact", head: true }).eq("asset_id", a.data.id).in("status", ["queued", "running"]);
      if (busy.error) throw busy.error;
      if ((busy.count ?? 0) > 0) return res.status(409).json({ error: "asset_in_use" });
      const kept = await import("./edit-more.js").then((em) => em.keptForEdits(sb, u, [a.data.object_key]));
      const rm = kept.has(a.data.object_key) ? { error: null } : await sb.storage.from("studio-uploads").remove([a.data.object_key]);
      if (rm.error) throw rm.error;
      const r = await sb.from("studio_assets").update({ status: "deleted", updated_at: new Date().toISOString() }).eq("id", a.data.id);
      if (r.error) throw r.error;
      res.json({ deleted: a.data.id });
    } catch (e) { fail(res, e); }
  });

  // Instruments: the catalog the dashboard draws forms from. Public like /plans; nothing in it is per person.
  // ?preview=1 from an admin also lists the models added but not yet run once (owner, Nov 25 2026); that answer is per person
  app.get("/api/studio/instruments", async (req, res) => {
    try {
      const preview = req.query.preview === "1" && (await isStudioAdmin(req, sbFn(), env).catch(() => false));
      res.setHeader("Cache-Control", preview ? "private, no-store" : "public, max-age=300");
      res.json({ instruments: instrumentsEnabled(env, { preview }).map((m) => publicInstrument(m, env, PLANS)) });
    } catch (e) { fail(res, e); }
  });
  // Presets (the home's Trending tab, src/studio-presets.ts): the recipe never leaves the server. Admins (?preview=1)
  // also see presets that have no example yet, so the examples can be made.
  app.get("/api/studio/presets", async (req, res) => {
    try {
      const admin = req.query.preview === "1" && (await isStudioAdmin(req, sbFn(), env).catch(() => false));
      const models = new Map(instrumentsEnabled(env, { preview: admin }).map((m) => [m.id, m]));
      res.setHeader("Cache-Control", admin ? "private, no-store" : "public, max-age=300");
      res.json({ presets: presetsOffered(new Set(models.keys()), { admin, open: env.STUDIO_INSTRUMENTS_PREVIEW_OPEN === "true" }).map((p) => publicPreset(p, models.get(p.endpoint) ?? null, presetFromCredits(p, PLANS, env, { preview: admin }))) });
    } catch (e) { fail(res, e); }
  });
  /** The person's assets as signed URLs for an instrument quote or estimate (10 minutes is plenty for an estimate). */
  const resolveAssets = (sb: SupabaseClient, u: string) => async (ids: string[]) => {
    const r = await sb.from("studio_assets").select("id,kind,status,object_key,probe,bytes").eq("user_id", u).in("id", ids);
    if (r.error) throw r.error;
    const out = new Map<string, { url: string; kind: string; seconds: number | null }>();
    for (const a of (r.data ?? []) as any[]) {
      if (a.status !== "ready") continue;
      if (a.kind === "video" && isLongSource(a)) throw new StudioError("long_source", "That video is long: make clips from it first, then use a clip.");
      const s = await sb.storage.from("studio-uploads").createSignedUrl(a.object_key, 600);
      if (s.error || !s.data) continue;
      out.set(a.id, { url: s.data.signedUrl, kind: a.kind, seconds: Number(a.probe?.duration) > 0 ? Number(a.probe.duration) : null });
    }
    return out;
  };
  const quoteFor = async (sb: SupabaseClient, u: string, body: any, o: { owner?: boolean } = {}): Promise<Quote> => {
    if (String(body?.tool ?? "") === "instrument") {
      // a preset: its recipe fills the request; the job keeps the preset's id and only what the person chose
      // a full ad (studio-ads.ts): the pieces already made, cut together on our side; only its music is priced
      if (body?.options?.ad != null) return (await quoteAd(sb, u, body.options.ad, PLANS, { admin: !!o.owner })) as any;
      // a Cliffhanger episode (studio-drama-run.ts): priced from its length and cast, admins only until STUDIO_DRAMA_OPEN
      if (body?.options?.drama != null) return (await quoteDrama(sb, u, body.options.drama, PLANS, { admin: !!o.owner, env })) as any;
      if (body?.options?.drama_scene != null) return (await quoteDramaScene(sb, u, body.options.drama_scene, PLANS, { admin: !!o.owner, env })) as any;
      if (body?.options?.drama_join != null) return (await quoteDramaJoin(sb, u, body.options.drama_join, { admin: !!o.owner, env })) as any;
      if (body?.options?.clip_hook != null) return (await quoteClipHook(sb, u, body.options.clip_hook, PLANS, { admin: !!o.owner, env })) as any; // clip hooks (studio-clip-hook.ts)
      if (body?.options?.clip_hook_pack != null) return (await (await import("./studio-clip-hook-run.js")).quoteClipHookPack(sb, u, body.options.clip_hook_pack, PLANS, { admin: !!o.owner, env })) as any; // hooks on chosen clips, the Viral Hook page (studio-clip-hook-run.ts)
      if (body?.options?.cartoon_cast != null) return (await (await import("./studio-cartoon.js")).quoteCast(sb, u, body.options.cartoon_cast, PLANS, { admin: !!o.owner, env, deps: { log } })) as any; // a drawn cast member (studio-cartoon.ts); admins only until STUDIO_CARTOON_OPEN
      if (body?.options?.anime_set != null) return (await (await import("./studio-anime-art.js")).quoteAnimeSet(sb, u, body.options.anime_set, PLANS, { admin: !!o.owner, env })) as any; // an Anime Studio place rendered from its 3D set (studio-anime-art.ts; Kage Motion worker)
      if (body?.options?.anime_take != null) return (await (await import("./studio-anime-take.js")).quoteAnimeTake(sb, u, body.options.anime_take, PLANS, { admin: !!o.owner, env })) as any; // an Anime Studio take on Kling 4.5: draft, pickup, 1080p or upscale (studio-anime-take.ts)
      if (body?.options?.anime_episode != null) return (await (await import("./studio-anime-order.js")).quoteAnimeEpisode(sb, u, body.options.anime_episode, PLANS, { admin: !!o.owner, env, deps: { log } })) as any; // an Anime Studio film, made whole on the Kage Motion worker (studio-anime-order.ts)
      if (body?.options?.anime_paint != null) return (await (await import("./studio-anime-art.js")).quoteAnimePaint(sb, u, body.options.anime_paint, PLANS, { admin: !!o.owner, env })) as any; // an Anime Studio painting: a view, a keyframe or a manga page (studio-anime-art.ts)
      if (body?.options?.anime_place != null) return (await (await import("./studio-show-place.js")).quoteAnimePlace(sb, u, body.options.anime_place, PLANS, { admin: !!o.owner, env, deps: { log } })) as any; // a place of an Anime Studio show, three settings to pick from (studio-show-place.ts)
      if (body?.options?.anime_make != null) return (await (await import("./studio-show-make.js")).quoteAnimeMake(sb, u, body.options.anime_make, PLANS, { admin: !!o.owner, env, deps: { log } })) as any; // the characters and places of an Anime Studio project, all in one run (studio-show-make.ts)
      if (body?.options?.brand_film != null) return (await (await import("./studio-adstudio-routes.js")).quoteBrandFilm(sb, u, body.options.brand_film, PLANS, { admin: !!o.owner, env })) as any; // a Brand Studio film, made whole on the Kage Motion worker
      if (body?.options?.shorts != null) return (await (await import("./studio-shorts-run.js")).quoteShorts(sb, u, body.options.shorts, PLANS, { admin: !!o.owner, env, deps: { log } })) as any; // a Short (studio-shorts-run.ts): screened, then priced; admins only until STUDIO_SHORTS_OPEN
      // a product look (studio-product-looks.ts) or a hook (studio-hooks.ts): the same path, the recipe joins at run time
      // a TikTok Shop video (studio-tiktok-shop.ts): the plan's variant becomes our prompt on the server
      if (body?.options?.shop != null) {
        if (!shopStudioEnabled(env) || (!shopStudioOpen(env) && !o.owner)) throw new StudioError("tool_unknown", "That tool is not offered", 404);
        if (body.options.shop?.format === "story" && !storiesOffered(env, !!o.owner)) throw new StudioError("tool_unknown", "That tool is not offered", 404); // studio-product-ads.ts
        const l = await shopQuoteRequest(sb, u, body.options, { env, log });
        const q: InstrumentQuote = await quoteInstrument({ env, log }, PLANS, l.req, resolveAssets(sb, u), { preview: true });
        if (l.run.format === "story") q.credits += storyExtraCredits(PLANS, l.run.seconds, (l.run.variant as any).story?.sound === "real"); // the story's music, Claude, and a sound bed when it keeps its own sound
        // a two-take story: the quote priced the whole length; each take is booked for its own seconds (studio-instruments.ts)
        const problem = (l.keep.shop as any).problem;
        if (problem) {
          const f = problem.seconds / l.run.seconds, r4 = (n: number) => Math.round(n * 10000) / 10000;
          for (const k of ["cost_usd", "usd"] as const) { const v = Number((q.options as any)[k]); if (Number.isFinite(v) && v > 0) { problem[k] = r4(v * f); (q.options as any)[k] = r4(v - problem[k]); } }
          (q.options as any).units = l.run.seconds - problem.seconds;
        }
        const { params: _full, ...rest } = q.options;
        q.options = { ...rest, ...l.keep } as any;
        // a video made without the reference after a refusal costs the person what one without it costs (never more)
        if ((l.keep.shop as any).fallback_params) (q.options as any).shop.fallback_credits = Math.min(q.credits, shopPrice(PLANS, l.quality, l.run.seconds, false, env).credits);
        q.summary = `${l.format.title} · ${l.facts.name} · ${l.run.seconds} s · ${l.quality.title}`;
        return q;
      }
      // a TikTok Shop character picture (studio-tiktok-shop.ts): one 9:16 portrait from the described look, kept later
      if (body?.options?.character != null) {
        if (!shopStudioEnabled(env) || (!shopStudioOpen(env) && !o.owner)) throw new StudioError("tool_unknown", "That tool is not offered", 404);
        const l = characterQuoteRequest(body.options);
        const q: InstrumentQuote = await quoteInstrument({ env, log }, PLANS, l.req, resolveAssets(sb, u), { preview: true });
        q.options = { ...q.options, ...l.keep } as any;
        q.summary = `Character · ${l.character.name}`;
        return q;
      }
      if (body?.options?.look != null || body?.options?.hook != null || body?.options?.hook_still != null) {
        const l = body.options.look != null ? await lookQuoteRequest(sb, u, body.options, { admin: !!o.owner }) : await hookQuoteRequest(sb, u, body.options, { admin: !!o.owner });
        const q: InstrumentQuote = await quoteInstrument({ env, log }, PLANS, l.req, resolveAssets(sb, u), { preview: o.owner });
        const { params: _full, ...rest } = q.options;
        q.options = { ...rest, ...l.keep } as any;
        q.summary = `${l.keep.look_title} · ${l.facts.name}${q.summary ? ` · ${q.summary.split(" · ").pop()}` : ""}`;
        return q;
      }
      const preset = body?.options?.preset != null ? presetById(body.options.preset) : null;
      if (body?.options?.preset != null && (!preset || (!o.owner && (!preset.example || env.STUDIO_INSTRUMENTS_PREVIEW_OPEN !== "true")))) throw new PresetError("preset_unknown", "That preset is not offered", 404);
      if (!preset) return await quoteInstrument({ env, log }, PLANS, body?.options, resolveAssets(sb, u), { preview: o.owner });
      const req = presetRequest(preset, body.options);
      const q: InstrumentQuote = await quoteInstrument({ env, log }, PLANS, req, resolveAssets(sb, u), { preview: o.owner });
      const { params: _full, ...rest } = q.options;
      q.options = { ...rest, params: presetChoices(preset, body.options.params), preset: preset.id, preset_title: preset.title };
      return q;
    }
    if (String(body?.tool ?? "") === "captions") return quoteCaptions(sb, u, env, body?.options);
    if (String(body?.tool ?? "") === "stunts") return quoteStunts(env, PLANS, await loadAsset(sb, u, body?.asset_id), body?.options, { owner: o.owner });
    if (String(body?.tool ?? "") === "visual_hook") return quoteVisualHook(sb, { env, log }, u, PLANS, await loadAsset(sb, u, body?.asset_id), body?.options, { owner: o.owner });
    if (String(body?.tool ?? "") === "ugc_video") return quoteUgc(sb, { env, log }, u, body?.options, { owner: o.owner });
    if (String(body?.tool ?? "") === "splitscreen") return quoteSplit(env, await loadAsset(sb, u, body?.asset_id), body?.options, { owner: o.owner });
    if (String(body?.tool ?? "") === "reshoot") return quoteReshoot(env, PLANS, await loadAsset(sb, u, body?.asset_id), body?.options, { owner: o.owner });
    if (String(body?.tool ?? "") === "blueprint_versions") return quoteBlueprints(env, PLANS, await loadAsset(sb, u, body?.asset_id), body?.options, { owner: o.owner });
    // a trend still being tested is the owner's to run (studio-trends.ts: draft)
    if (String(body?.tool ?? "") === "trend" && trendById(body?.options?.trend_id)?.draft && !o.owner) throw new StudioError("trend_required", "Pick a trend");
    const asset = await loadAsset(sb, u, body?.asset_id);
    if (String(body?.tool ?? "") === "clips" && !asset && isStreamLink(body?.options?.url)) return quoteStreamClips({ env, log, userId: u }, PLANS, body?.options, { owner: o.owner }); // Live Clips
    if (String(body?.tool ?? "") === "clips") {
      const q = await quoteClips({ env, log, userId: u, admin: !!o.owner }, PLANS, asset, body?.options);
      // AI hooks chosen with the run (studio-clip-hook-run.ts): carried on the quote, the run's own price unchanged
      if (body?.options?.hooks != null) await (await import("./studio-clip-hook-run.js")).attachRunHooks(q, body.options.hooks, PLANS, { env, admin: !!o.owner, user: u }).catch(() => undefined);
      // how long it would take if started now, counting the runs already waiting (the page says "ready in about...")
      try {
        const [queue, timing] = await Promise.all([clipsQueue(sb), clipsTiming(sb)]);
        const e = etaFor({ user_id: u, options: q.options, status: "queued" }, queue, timing, clipsCapacity(env));
        q.options.eta_seconds = e.seconds; q.options.ahead = e.ahead;
      } catch { /* no estimate rather than no quote */ }
      return q;
    }
    if (String(body?.tool ?? "") === "import") return quoteImport(env, PLANS, body?.options);
    if (String(body?.tool ?? "") === "kage") return quoteKage(sb, u, env, PLANS, body?.options, asset);
    if (String(body?.tool ?? "") === "kage_motion") return quoteKageMotion(sb, u, env, PLANS, body?.options);
    if (String(body?.tool ?? "") === "longform") return quoteLongform(env, PLANS, body?.options, { owner: o.owner });
    if (String(body?.tool ?? "") === "story") { if (!kageMotionEnabled(env)) throw new StoryError("story_off", "Stories are not switched on yet", 403); return quoteStory(env, PLANS, body?.options, { owner: o.owner }); }
    if (String(body?.tool ?? "") === "motivation") { if (!kageMotionEnabled(env)) throw new MotivationError("motivation_off", "Motivation videos are not switched on yet", 403); return quoteMotivation(env, PLANS, body?.options, { owner: o.owner }); }
    return quote(String(body?.tool ?? ""), body?.options, asset, costs);
  };

  // Jobs
  app.post("/api/studio/quote", async (req, res) => {
    const u = requireUser(req, res); if (!u) return;
    try {
      const sb = sbFn();
      res.json(await quoteFor(sb, u, req.body, { owner: await isStudioAdmin(req, sb, env) }));
    } catch (e) { fail(res, e); noteAnimeOrder(sbFn, u, req.body, res.statusCode, e, "price"); }
  });

  app.post("/api/studio/jobs", async (req, res) => {
    const u = requireUser(req, res); if (!u) return;
    try {
      const sb = sbFn();
      const owner = await isStudioAdmin(req, sb, env);
      const q = await quoteFor(sb, u, req.body, { owner });
      // the swap lab's anchor choice (src/studio-lab.ts): kept only on an admin's own Swap/Recast; the run checks again
      const labAnchor = String(req.body?.options?.lab_anchor ?? "");
      if (owner && labEnabled(env) && (q.tool === "swap" || q.tool === "recast") && ["off", "longest", "short"].includes(labAnchor)) {
        // the round's budget is enforced here too: a lab render must still fit under the cap at its worst case
        const spent = await labSpent(sb), cap = labTotalCap(env);
        if (spent + LAB_CALL_CAP_USD > cap + 1e-9) throw new StudioError("over_lab_cap", `Lab budget: $${spent.toFixed(2)} of $${cap.toFixed(2)} spent`, 402);
        (q.options as any).lab_anchor = labAnchor;
      }
      const asset = q.tool === "instrument" || q.tool === "captions" ? null : await loadAsset(sb, u, req.body?.asset_id);
      const tools = toolsEnabled(env);
      // Films before they open: the owner's own test films go through on the switch alone
      if (!(tools as any)[q.tool] && !(q.tool === "longform" && longformEnabled(env) && owner) && !(q.tool === "stunts" && stuntsEnabled(env) && owner) && !(q.tool === "visual_hook" && visualHooksEnabled(env) && owner) && !(q.tool === "splitscreen" && splitscreenEnabled(env) && owner) && !(q.tool === "ugc_video" && ugcEnabled(env) && owner) && !(q.tool === "reshoot" && reshootEnabled(env) && owner) && !(q.tool === "blueprint_versions" && blueprintsV2Enabled(env) && owner)) throw new StudioError("tool_not_open", "This tool is not taking jobs yet", 503);
      if ((q.tool === "recast" || q.tool === "swap" || q.tool === "trend") && q.options.model === "full" && !tools.recast_full) throw new StudioError("model_not_open", "The full model is not taking jobs yet", 503);
      // 1080p HD clips: Creator and up (the page locks it for Starter; this is the rule itself)
      if (q.tool === "clips" && q.options?.quality === "1080") {
        const c = await sb.from("studio_customers").select("plan_id,owner_pass").eq("user_id", u).maybeSingle();
        if (!hdAllowed(c.data, owner)) throw new StudioError("quality_needs_plan", "1080p HD clips come with Creator and up. Pick 720p, or change your plan.", 402);
      }
      // clipping a stream while it is still on is open to every plan (owner, Nov 21 2026: "it should be available to all
      // users"); it was Creator and up from Nov 21 13:04 to 16:5x PT
      // Per-plan rate limit on job creation; the database function bounds how many run at once, this bounds how many start an hour.
      const limit = await checkJobRate(sb, u);
      if (limit) throw new StudioError(limit.code, limit.message, limit.status);
      // films written in a chat hold a worker slot while the chat works: only a few at once (src/studio-byo.ts)
      if (q.options?.story?.byo === true && (await byoBusy(sb, env))) throw new StudioError("byo_busy", "Clone8 is making as many films written in chats as it can at once. Try again in a few minutes; nothing was charged.", 429);
      // Clips and imports land in a collection that exists from the start, so the run can be watched as it fills.
      let collectionId: string | null = null, madeCollection = false;
      if (q.tool === "clips" || q.tool === "import") {
        const existing = q.tool === "import" ? q.options.collection_id : null;
        if (existing) {
          const c = await sb.from("studio_collections").select("id").eq("id", existing).eq("user_id", u).maybeSingle();
          if (c.error) throw c.error;
          if (!c.data) throw new StudioError("collection_not_found", "No such collection", 404);
          collectionId = c.data.id;
        } else {
          const s = q.options.source ?? {};
          const name = q.tool === "clips" ? String(s.title ?? "Clips").slice(0, 100) || "Clips" : String(q.options.name ?? `Import ${new Date().toISOString().slice(0, 10)}`).slice(0, 100);
          const acct = q.tool === "import" ? q.options.account : null;
          const source = q.tool === "clips" ? { ...s, format: q.options.format, length: q.options.length } : acct ? { platform: "profile", network: acct.platform, handle: acct.handle, url: acct.url } : { platform: req.body?.options?.platform === "sheet" ? "sheet" : "links" };
          const c = await sb.from("studio_collections").insert({ user_id: u, name, kind: q.tool === "clips" ? "clips" : "import", status: "processing", source }).select("id").single();
          if (c.error) throw c.error;
          collectionId = c.data.id; madeCollection = true;
        }
        q.options.collection_id = collectionId;
      }
      // Blueprint versions: every version's edit plan is written first; the job carries its key (studio-blueprints-routes.ts)
      if (q.tool === "blueprint_versions" && asset) q.options.plan_key = await writePlan(sb, { env, log }, u, asset, q.options as any);
      const create = () => sb.rpc("studio_create_job", { p_user: u, p_tool: q.tool, p_asset: asset?.id ?? null, p_options: { ...q.options, via: (req.auth as any)?.via === "text" ? "text" : (req.auth as any)?.client_id ? "connector" : "tool", ...connectorStamp(req) }, p_credits: q.credits });
      const dropCollection = async () => { if (madeCollection && collectionId) await sb.from("studio_collections").delete().eq("id", collectionId).eq("user_id", u); };
      let r = await create();
      // short of credits with auto top-up on: top up, then start the job (once)
      if (r.error && /insufficient_credits/.test(String(r.error.message ?? r.error))) {
        const st = stripeOrNull();
        const auto = st ? await chargeAutoTopUp(sb, st, u, log, `job ${q.tool} needs ${q.credits}`) : { ok: false };
        if (auto.ok) r = await create();
        if (r.error && /insufficient_credits/.test(String(r.error.message ?? r.error))) {
          await dropCollection();
          const bal = await sb.rpc("studio_balance", { p_user: u });
          return res.status(402).json({ error: "insufficient_credits", detail: "Not enough credits for this", needed: q.credits, balance: Number(bal.data ?? 0) });
        }
      }
      if (r.error) { await dropCollection(); throw r.error; }
      if (collectionId) await sb.from("studio_collections").update({ job_id: r.data.id, status: "processing", note: null, updated_at: new Date().toISOString() }).eq("id", collectionId);
      log(`[studio] job ${JSON.stringify({ user: u, tool: q.tool, credits: q.credits, job: r.data?.id })}`);
      phCapture(u, "job_started", { tool: q.tool, credits: q.credits });
      res.status(201).json({ job: r.data, quote: q, ...(collectionId ? { collection_id: collectionId } : {}) });
      void maybeAutoTopUp(sb, stripeOrNull(), u, log, "after a job").catch(() => undefined);
    } catch (e) { fail(res, e); noteAnimeOrder(sbFn, u, req.body, res.statusCode, e, "start"); }
  });

  app.get("/api/studio/jobs", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    const u = requireUser(req, res); if (!u) return;
    try {
      const sb = sbFn();
      const r = await sb.from("studio_jobs").select("id,tool,status,asset_id,options,credits_reserved,credits_charged,progress,outputs,error_code,created_at,started_at,finished_at").eq("user_id", u).is("hidden_at", null).order("created_at", { ascending: false }).limit(100);
      if (r.error) throw r.error;
      const jobs = await withAssetNames(sb, u, (r.data ?? []).map(publicJob));
      // Posters for the grids: the first few of each finished job in one signing call. Videos are signed per job.
      const keys = jobs.flatMap((j) => (j.status === "done" ? j.outputs.slice(0, LIST_POSTERS).map((o: any) => o.poster_key).filter(Boolean) : []));
      if (keys.length) {
        const signed = await sb.storage.from("studio-outputs").createSignedUrls(keys, 900);
        if (signed.error) throw signed.error;
        const urls = new Map((signed.data ?? []).map((x: any) => [x.path, x.signedUrl]));
        for (const j of jobs) if (j.status === "done") j.outputs = j.outputs.map((o: any, i: number) => (i < LIST_POSTERS && o.poster_key ? { ...o, poster_url: urls.get(o.poster_key) ?? null } : o));
      }
      await withProgressPosters(sb, jobs);
      res.json({ jobs });
    } catch (e) { fail(res, e); }
  });

  app.get("/api/studio/jobs/:id", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    const u = requireUser(req, res); if (!u) return;
    if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: "job_not_found" });
    try {
      const sb = sbFn();
      const r = await sb.from("studio_jobs").select("id,tool,status,asset_id,options,credits_reserved,credits_charged,progress,outputs,error_code,created_at,started_at,finished_at").eq("id", req.params.id).eq("user_id", u).maybeSingle();
      if (r.error) throw r.error;
      if (!r.data) return res.status(404).json({ error: "job_not_found" });
      const job = (await withAssetNames(sb, u, [publicJob(r.data)]))[0];
      if (job.status === "done" && Array.isArray(job.outputs) && job.outputs.length) {
        const posters = job.outputs.map((o: any) => o.poster_key).filter(Boolean);
        const signed = posters.length ? await sb.storage.from("studio-outputs").createSignedUrls(posters, 900) : { data: [], error: null };
        if (signed.error) throw signed.error;
        const urls = new Map((signed.data ?? []).map((s: any) => [s.path, s.signedUrl]));
        // Each video is signed on its own so the browser saves it under a readable name.
        const base = downloadBase(job.asset_name, job.tool, job);
        const videos = await Promise.all(job.outputs.map((o: any, i: number) => sb.storage.from("studio-outputs").createSignedUrl(o.key, 900, { download: `${base}-${String(o.index ?? i + 1).padStart(2, "0")}.${String(o.key).split(".").pop() || "mp4"}` })));
        job.outputs = job.outputs.map((o: any, i: number) => ({ ...o, url: videos[i].data?.signedUrl ?? null, poster_url: o.poster_key ? urls.get(o.poster_key) ?? null : null }));
      }
      await withProgressPosters(sb, [job]);
      res.json({ job });
    } catch (e) { fail(res, e); }
  });

  // Remove a finished job from the feed (done, failed or canceled; a live job is canceled instead). The files are not
  // deleted here: the output bucket keeps them under its own retention, and the ledger row stays.
  app.post("/api/studio/jobs/:id/hide", async (req, res) => {
    const u = requireUser(req, res); if (!u) return;
    if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: "job_not_found" });
    try {
      const r = await sbFn().from("studio_jobs").update({ hidden_at: new Date().toISOString() }).eq("id", req.params.id).eq("user_id", u).in("status", ["done", "failed", "canceled"]).select("id").maybeSingle();
      if (r.error) throw r.error;
      if (!r.data) return res.status(409).json({ error: "job_not_finished" });
      res.json({ hidden: r.data.id });
    } catch (e) { fail(res, e); }
  });

  app.post("/api/studio/jobs/:id/cancel", async (req, res) => {
    const u = requireUser(req, res); if (!u) return;
    if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: "job_not_found" });
    try {
      const r = await cancelJob(sbFn(), u, req.params.id);
      if (r.error) throw r.error;
      res.json({ job: publicJob(r.data) });
    } catch (e) { fail(res, e); }
  });

  // a film waiting for its person (a famous character the engine refuses): who to use instead, or stop (studio-anime-hold.ts)
  app.post("/api/studio/jobs/:id/choice", async (req, res) => {
    const u = requireUser(req, res); if (!u) return;
    if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: "job_not_found" });
    const choice = String(req.body?.choice ?? "") as HoldChoice, n = Number(req.body?.n);
    if (!HOLD_CHOICES.includes(choice) || !Number.isInteger(n)) return res.status(400).json({ error: "hold_choice_unknown", detail: HOLD_REFUSALS.hold_choice_unknown.detail });
    try { res.json({ job: publicJob(await answerHold(sbFn(), u, req.params.id, n, choice)) }); }
    catch (e: any) {
      const code = String(e?.message ?? e).match(/\b(hold_[a-z_]+|insufficient_credits|member_limit_reached)\b/)?.[0], known = code ? HOLD_REFUSALS[code] : null;
      if (known) return res.status(known.status).json({ error: code, detail: known.detail });
      fail(res, e);
    }
  });
}

/** Everything the operator console shows about the Studio: customers with their plan and balance, revenue run-rate,
 *  the last 30 days of jobs, failures by reason, refunds and pack sales. Emails come from auth when the client has it. */
export async function studioOverview(sb: SupabaseClient, env: Record<string, string | undefined> = process.env, now = new Date()) {
  const since = new Date(now.getTime() - 30 * 86400000).toISOString();
  const [customers, jobs, ledger] = await Promise.all([
    sb.from("studio_customers").select("user_id,plan_id,billing_interval,status,period_end,cancel_at_period_end,credits_per_period,onboarding,created_at,updated_at").order("created_at", { ascending: false }).limit(500),
    readAllResult<any>((a, b) => sb.from("studio_jobs").select("id,user_id,tool,status,credits_reserved,credits_charged,error_code,options,progress,attempts,created_at,started_at,finished_at").gte("created_at", since).order("created_at", { ascending: false }).order("id").range(a, b), 20_000), // 30 days held 1,255 jobs on Dec 11 2026
    readAllResult<any>((a, b) => sb.from("studio_credit_ledger").select("user_id,delta,reason,ref,note,created_at").gte("created_at", since).order("id").range(a, b), 50_000), // 1,544 rows in 30 days
  ]);
  for (const r of [customers, jobs, ledger]) if (r.error) throw r.error;
  const rows = (customers.data ?? []) as any[];
  const emails = new Map<string, string>();
  const admin = (sb as any).auth?.admin;
  if (admin?.listUsers) {
    try { const u = await admin.listUsers({ page: 1, perPage: 1000 }); for (const x of (u.data?.users ?? []) as any[]) emails.set(x.id, x.email ?? ""); } catch { /* emails stay blank */ }
  }
  const balances = await Promise.all(rows.map(async (c) => { const b = await sb.rpc("studio_balance", { p_user: c.user_id }); return [c.user_id, Number(b.data ?? 0)] as const; }));
  const balance = new Map(balances);
  const jobList = (jobs.data ?? []) as any[];
  const byUser = new Map<string, { jobs: number; credits: number; last: string | null }>();
  for (const j of jobList) { const r = byUser.get(j.user_id) ?? { jobs: 0, credits: 0, last: null }; r.jobs++; r.credits += j.credits_charged ?? 0; r.last = r.last ?? j.created_at; byUser.set(j.user_id, r); }
  const active = rows.filter((c) => c.status === "active" || c.status === "trialing");
  const mrr = active.reduce((n, c) => { const p = planById(c.plan_id); if (!p) return n; return n + (c.billing_interval === "year" ? p.annual_usd_per_month : p.monthly_usd); }, 0);
  const led = (ledger.data ?? []) as any[];
  const packs = led.filter((l) => l.reason === "grant" && /pack$/.test(String(l.note ?? "")));
  const refunds = led.filter((l) => l.reason === "refund");
  const failures = jobList.filter((j) => j.status === "failed");
  const byReason: Record<string, number> = {};
  for (const f of failures) byReason[f.error_code ?? "unknown"] = (byReason[f.error_code ?? "unknown"] ?? 0) + 1;
  const byTool: Record<string, { jobs: number; done: number; failed: number; credits: number; seconds: number }> = {};
  for (const j of jobList) {
    const t = byTool[j.tool] ?? (byTool[j.tool] = { jobs: 0, done: 0, failed: 0, credits: 0, seconds: 0 });
    t.jobs++; if (j.status === "done") t.done++; if (j.status === "failed") t.failed++; t.credits += j.credits_charged ?? 0;
    if (j.started_at && j.finished_at) t.seconds += (Date.parse(j.finished_at) - Date.parse(j.started_at)) / 1000;
  }
  // What failures and retries cost us: refunded credits, and the renderer spend (estimated at our rates when each request
  // was sent) on jobs that were refunded or needed more than one attempt. Higgsfield may not bill every failed render, so
  // the spend is an upper bound; the trend matters more than the cent.
  const spendOf = (j: any) => Number(j.progress?.spend_usd) || 0;
  const wasteBy: Record<string, { jobs: number; credits_refunded: number; spend_usd: number }> = {};
  for (const f of failures) { const w = wasteBy[f.error_code ?? "unknown"] ?? (wasteBy[f.error_code ?? "unknown"] = { jobs: 0, credits_refunded: 0, spend_usd: 0 }); w.jobs++; w.credits_refunded += f.credits_reserved ?? 0; w.spend_usd += spendOf(f); }
  const retried = jobList.filter((j) => j.status === "done" && (j.attempts ?? 1) > 1);
  const offered = failures.filter((j) => j.progress?.offer);
  const waste = {
    refunded_jobs: failures.length,
    credits_refunded: failures.reduce((n, j) => n + (j.credits_reserved ?? 0), 0),
    spend_on_refunded_usd: Math.round(failures.reduce((n, j) => n + spendOf(j), 0) * 100) / 100,
    retried_jobs: retried.length,
    spend_on_retried_usd: Math.round(retried.reduce((n, j) => n + spendOf(j), 0) * 100) / 100,
    high_capacity_offered: offered.length,
    by_code: Object.entries(wasteBy).map(([code, w]) => ({ code, ...w, spend_usd: Math.round(w.spend_usd * 100) / 100 })).sort((a, b) => b.spend_usd - a.spend_usd || b.jobs - a.jobs),
  };
  return {
    generated_at: now.toISOString(), window_days: 30, waste,
    // who is signing up: the answers to the questions after sign-up, counted (latest 500 customers)
    signups: signupInsights(rows.map((c) => ({ onboarding: c.onboarding, status: c.status }))),
    totals: { customers: rows.length, active: active.length, mrr_usd: mrr, jobs_30d: jobList.length, failed_30d: failures.length, credits_charged_30d: jobList.reduce((n, j) => n + (j.credits_charged ?? 0), 0), refunded_30d: refunds.reduce((n, l) => n + l.delta, 0), pack_credits_30d: packs.reduce((n, l) => n + l.delta, 0), pack_sales_30d: packs.length },
    tools: Object.entries(byTool).map(([tool, t]) => ({ tool, ...t, avg_seconds: t.done ? Math.round(t.seconds / t.done) : null })),
    failures: Object.entries(byReason).map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count),
    customers: rows.map((c) => ({ user_id: c.user_id, email: emails.get(c.user_id) ?? null, plan: c.plan_id, interval: c.billing_interval, status: c.status, period_end: c.period_end, cancel_at_period_end: c.cancel_at_period_end, balance: balance.get(c.user_id) ?? 0, intent: c.onboarding?.goal ?? c.onboarding?.intent ?? null, role: c.onboarding?.role ?? null, accounts: c.onboarding?.accounts ?? null, heard: c.onboarding?.heard ?? null, managed_fit: managedFit(c.onboarding), jobs_30d: byUser.get(c.user_id)?.jobs ?? 0, credits_30d: byUser.get(c.user_id)?.credits ?? 0, last_job_at: byUser.get(c.user_id)?.last ?? null, since: c.created_at })),
    recent_failures: failures.slice(0, 20).map((j) => ({ id: j.id, user_id: j.user_id, tool: j.tool, code: j.error_code, created_at: j.created_at })),
    tools_enabled: toolsEnabled(env),
  };
}

/** Sign-up codes already looked at in this process (one lookup per person, not one per page load). */
const signupRefChecked = new Set<string>();
/** A code saved on the account at sign-up (user metadata "ref"): applied here when the browser that opened the link is
 *  not the one that finished signing up (the confirmation email opened on a phone). Before any payment, once. */
export async function applySignupReferral(sb: SupabaseClient, u: string, c: any): Promise<boolean> {
  if (c?.referred_by || c?.stripe_subscription_id || !["none", "incomplete", undefined, null].includes(c?.status) || signupRefChecked.has(u)) return false;
  signupRefChecked.add(u);
  try {
    const got = await (sb as any).auth?.admin?.getUserById?.(u);
    const code = String(got?.data?.user?.user_metadata?.ref ?? "").trim().toUpperCase();
    if (!/^[A-Z2-9]{8}$/.test(code)) return false;
    const r = await sb.rpc("studio_apply_referral", { p_user: u, p_code: code });
    if (r.error) throw r.error;
    if (r.data?.applied) console.log(`[studio] referral from sign-up ${JSON.stringify({ user: u, referrer: r.data.referrer })}`);
    return !!r.data?.applied;
  } catch (e: any) { console.error(`[studio] sign-up referral for ${u}: ${String(e?.message ?? e).slice(0, 160)}`); return false; }
}

/** The person's referral link and what it earned: friends who joined with it, friends who subscribed (both sides got
 *  credits), and the credits earned. The code is minted on first sight; a missing migration yields nulls. */
async function referralInfo(sb: SupabaseClient, u: string, c: any) {
  let code: string | null = c?.referral_code ?? null;
  if (!code) { const r = await sb.rpc("studio_referral_code", { p_user: u }); code = r.error ? null : (r.data as string | null); }
  const [joined, rewards] = await Promise.all([
    sb.from("studio_customers").select("user_id", { count: "exact", head: true }).eq("referred_by", u),
    sb.from("studio_credit_ledger").select("delta").eq("user_id", u).eq("reason", "promo").like("ref", "referral:%").limit(1000),
  ]);
  const rows = ((rewards.data ?? []) as any[]);
  return { code, url: code ? `${(process.env.DASHBOARD_URL || "https://app.clone8.io").replace(/\/+$/, "")}/#signup?ref=${code}` : null, credits_each: REFERRAL_CREDITS, joined: joined.count ?? 0, referred: rows.length, earned: rows.reduce((n, l) => n + (Number(l.delta) || 0), 0), referred_by: !!c?.referred_by };
}

export async function loadAsset(sb: SupabaseClient, u: string, assetId: any) {
  if (assetId == null) return null;
  if (!UUID_RE.test(String(assetId))) throw new StudioError("asset_not_found", "Unknown video", 404);
  const r = await sb.from("studio_assets").select("id,kind,status,probe,bytes,name").eq("id", assetId).eq("user_id", u).maybeSingle();
  if (r.error) throw r.error;
  if (!r.data || r.data.status === "deleted") throw new StudioError("asset_not_found", "Unknown video", 404);
  if (r.data.status !== "ready") throw new StudioError("asset_not_ready", "The upload has not finished", 409);
  return r.data as { id: string; kind: string; status: string; probe: any; bytes: number; name: string };
}

const LIST_POSTERS = 8;
const assetPosterKey = (u: string, id: string) => `${u}/assets/${id}.jpg`;

/** Numbers the browser measured on its own video element; anything else is ignored. */
function clientProbe(p: any): Record<string, number> {
  const out: Record<string, number> = {};
  if (!p || typeof p !== "object") return out;
  for (const k of ["duration", "width", "height"]) { const v = Number(p[k]); if (Number.isFinite(v) && v > 0 && v < 1e6) out[k] = Math.round(v * 1000) / 1000; }
  return out;
}

/** The file name a saved copy gets: the upload's name without its extension, tidied, plus the tool. */
export function downloadBase(assetName: string | null | undefined, tool: string, job?: { options?: any; outputs?: any[] }): string {
  // a story is named after its title ("Folding-Paper-42-Times-story"), not "clone8-kage"
  const story = job?.options?.style === "story" || !!job?.options?.story || tool === "longform";
  const name = story ? String(job?.outputs?.[0]?.title ?? "") || assetName : assetName;
  const stem = String(name ?? "").replace(/\.[a-z0-9]{2,4}$/i, "").replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  const word = tool === "longform" ? "film" : story ? "story" : ({ recast: "recast", swap: "swap", restyle: "restyle", trend: "trend", character: "character", instrument: "render", kage_motion: "kage", captions: "captions" } as Record<string, string>)[tool] ?? "copy";
  return `${stem || "clone8"}-${word}`;
}

export async function withPosterUrls(sb: SupabaseClient, assets: any[]) {
  const keys = assets.map((a) => a.probe?.poster_key).filter(Boolean);
  if (!keys.length) return assets.map((a) => ({ ...a, poster_url: null }));
  const signed = await sb.storage.from("studio-outputs").createSignedUrls(keys, 900);
  const urls = new Map(((signed.data ?? []) as any[]).map((x) => [x.path, x.signedUrl]));
  return assets.map((a) => ({ ...a, poster_url: a.probe?.poster_key ? urls.get(a.probe.poster_key) ?? null : null }));
}

export async function withAssetNames(sb: SupabaseClient, u: string, jobs: any[]) {
  const ids = [...new Set(jobs.map((j) => j.asset_id).filter(Boolean))];
  if (!ids.length) return jobs.map((j) => ({ ...j, asset_name: null }));
  const r = await sb.from("studio_assets").select("id,name").eq("user_id", u).in("id", ids);
  const names = new Map(((r.data ?? []) as any[]).map((a) => [a.id, a.name]));
  return jobs.map((j) => ({ ...j, asset_name: j.asset_id ? names.get(j.asset_id) ?? null : null }));
}

/** A job's progress as its owner sees it: what we pay the renderer (spend_usd, pending_spend, spend_priced) stays ours. */
/** A job still running may already have its poster (Films renders the thumbnail first): progress.poster_key is signed
 *  into progress.poster_url so the dashboard can show it while the rest is made. Done jobs carry it on the output. */
export async function withProgressPosters(sb: any, jobs: any[]): Promise<void> {
  // a running job's poster, and its early preview (the 480p render with the person's sound, Dec 17 2026: watchable while
  // the 1080p upscale runs; never on a finished job, whose own file is the download)
  const live = jobs.filter((j) => (j.status === "queued" || j.status === "running") && (typeof j.progress?.poster_key === "string" || typeof j.progress?.preview_key === "string"));
  if (!live.length) return;
  const keys = [...new Set(live.flatMap((j) => [j.progress.poster_key, j.progress.preview_key].filter((k: any) => typeof k === "string")))];
  const signed = await sb.storage.from("studio-outputs").createSignedUrls(keys, 900);
  if (signed.error) return; // a poster or preview is a nicety: the job still shows without it
  const urls = new Map((signed.data ?? []).map((x: any) => [x.path, x.signedUrl]));
  for (const j of live) j.progress = { ...j.progress, ...(j.progress.poster_key ? { poster_url: urls.get(j.progress.poster_key) ?? null } : {}), ...(j.progress.preview_key ? { preview_url: urls.get(j.progress.preview_key) ?? null } : {}) };
}
export function customerProgress(p: any): Record<string, any> {
  if (!p || typeof p !== "object") return {};
  const { spend_usd: _spend, pending_spend: _pending, spend_priced: _priced, ...rest } = p;
  return rest;
}
/** A run that makes a project's characters and places (studio-show-make.ts): who and where, and how far each is; what the
 *  painters were told is long, and the page asks for this every few seconds. */
export function pageMake(j: any): any {
  const a = j.options?.anime_make; if (!a) return j; const p = j.progress ?? {}, { shared: _shared, ...rest } = a;
  return { ...j, options: { ...j.options, anime_make: { ...rest, items: (a.items ?? []).map((x: any) => ({ n: x.n, kind: x.kind, note_id: x.note_id, name: x.name, credits: x.credits })) } },
    progress: { ...p, items: Object.fromEntries(Object.entries(p.items ?? {}).map(([n, x]: [string, any]) => [n, { state: x?.state ?? "making", ...(x?.code ? { code: x.code } : {}) }])) } };
}
export function publicJob(raw: any) {
  const j = pageMake(raw);
  return { id: j.id, tool: j.tool, status: j.status, asset_id: j.asset_id, options: j.options ?? {}, credits_reserved: j.credits_reserved, credits_charged: j.credits_charged,
    progress: customerProgress(j.progress), outputs: Array.isArray(j.outputs) ? j.outputs : [], error_code: j.error_code, created_at: j.created_at, started_at: j.started_at, finished_at: j.finished_at };
}
