// Connector v2, group "ads" (docs/api/INTEGRATIONS_PLAN.md §2.2). See mcp-v2/common.ts for the rules every tool follows.
//
// Four features, each mirroring its page in the app (tradvio-reels-v2 src/pages/studio/*):
//   TikTok Shop Studio (TikTokShop.tsx)   clone8_shop_products, clone8_shop_find, clone8_shop_plan  (free)
//                                         clone8_make_shop_videos (tool "instrument", options.shop; one job a video)
//   Product Ads (ProductAds.tsx)          clone8_product_ad_plan (free), clone8_make_product_ad (options.shop, format "story")
//   Remake (Clone.tsx)                    clone8_remake_videos (free), clone8_make_remake (recast / trend / swap / instrument)
//   Versions (blueprints/BlueprintsV2.tsx) clone8_versions_read (free), clone8_make_versions (tool "blueprint_versions")
// The chat brings the choices the page asks for (a product, a format, a script from the plan, pictures, openings, looks);
// the tool turns them into the page's own request bodies and nothing else. Scripts come back from the free plan steps
// and go to the make tools unchanged, as the page keeps them between its plan and its make keys.
import type { StudioCall } from "../studio-mcp.js";
import { APP_URL, ASSET, CONFIRM, err, isUuid, MAKE, ok, priceOrStart, READ, refusal, topUp, type Ctx, type FeatureTool, type JobRequest, type Result } from "./common.js";
/** A free step that may also save something (a product added from a link): not read-only, never destructive. */
const SAVES = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

const SLOW = { timeoutMs: 180_000 };
const done = (s: number) => s === 200 || s === 201;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const httpsLink = (v: unknown) => { const s = str(v, 1000); return /^https:\/\/[^\s]+$/i.test(s) ? s : null; };
const uuids = (v: unknown, max: number) => (Array.isArray(v) ? v.map(String) : []).slice(0, max + 1);
const SECONDS = [10, 12, 15];

/** Several jobs priced together, then started one after another (the page's make loop: TikTokShop.tsx make()). The same
 *  wording and checks as priceOrStart; a run the Studio refuses for credits stops the rest, as the page's loop does. */
async function priceOrStartMany(call: StudioCall, reqs: JobRequest[], confirm: unknown, ctx: Ctx, o: { page: string; feature: string; what: string }): Promise<Result> {
  const [quotes, me] = await Promise.all([Promise.all(reqs.map((r) => call("POST", "/api/studio/quote", r, SLOW))), call("GET", "/api/studio/me")]);
  const bad = quotes.find((q) => q.status !== 200); if (bad) return refusal(bad, ctx);
  const each = quotes.map((q) => Number(q.json.credits ?? q.json.quote?.credits) || 0);
  const credits = each.reduce((a, b) => a + b, 0);
  const summary = `${reqs.length} ${o.what}${reqs.length === 1 ? "" : "s"} (${String(quotes[0].json.summary ?? quotes[0].json.quote?.summary ?? o.what)})`;
  const balance = me.status === 200 ? Number(me.json.balance) : null;
  if (me.status === 200 && !me.json.active && !me.json.owner_pass) return ok(`${summary}: ${credits} credits. Making needs a Clone8 plan first. ${topUp(ctx)}. Nothing has been spent.`, { credits, each, balance, summary, started: false, needs_plan: true });
  if (confirm !== true) {
    const short = balance != null && balance < credits;
    return ok(`${summary}: ${credits} credits${balance != null ? ` (balance ${balance}${short ? `, not enough. ${topUp(ctx)}` : ""})` : ""}. Nothing has been spent: ask the person, then call again with confirm: true.`, { credits, each, balance, summary, started: false });
  }
  const jobs: string[] = [], failed: string[] = [];
  for (const r of reqs) {
    const j = await call("POST", "/api/studio/jobs", r, { ...SLOW, headers: { "x-clone8-feature": o.feature } });
    if (j.status === 201) { jobs.push(String(j.json.job?.id)); continue; }
    if (!jobs.length && !failed.length && reqs.length === 1) return refusal(j, ctx);
    failed.push(String(j.json?.detail ?? j.json?.error ?? `http_${j.status}`));
    if (j.status === 402 || j.json?.error === "insufficient_credits" || j.json?.error === "subscription_required") break;
  }
  if (!jobs.length) return err(`Nothing was started: ${failed[0] ?? "Clone8 refused it"}.`, { started: false, failed });
  return ok(`Started ${jobs.length} of ${reqs.length}: jobs ${jobs.join(", ")}.${failed.length ? ` Not started: ${failed.join("; ")}.` : ""} Follow them with clone8_job; they also appear in ${APP_URL}/#studio/${o.page}.`, { started: true, job_ids: jobs, failed, credits: each.slice(0, jobs.length).reduce((a, b) => a + b, 0) });
}

// ---------------------------------------------------------------------------------------------------
// TikTok Shop Studio
// ---------------------------------------------------------------------------------------------------
const SHOP = "tiktok_shop";
type ShopFmt = { id: string; title: string; detail?: string; needs_source?: boolean; uses_cast?: boolean; hands?: boolean; default_seconds?: number };
const product = (p: any) => ({ asset_id: p.asset_id, name: p.name, category: p.facts?.category ?? null, photos: (p.photos ?? []).map((x: any) => x.id), chosen: p.chosen ?? [], winners: (p.videos ?? []).length });
/** The format as the config gives it (TikTokShop.tsx: fmt), or "custom" (the page's own-idea box). */
async function shopFormat(call: StudioCall, id: unknown, ctx: Ctx): Promise<ShopFmt | Result> {
  const c = await call("GET", "/api/studio/tiktok-shop/config"); if (c.status !== 200) return refusal(c, ctx);
  if (id === "custom") return { id: "custom", title: "Your own idea", default_seconds: 12 };
  const f = (c.json.formats ?? []).find((x: ShopFmt) => x.id === id);
  return f ?? err(`Unknown format. One of: ${(c.json.formats ?? []).map((x: ShopFmt) => x.id).join(", ")}, or custom (clone8_shop_products lists them).`);
}
const isResult = (x: unknown): x is Result => !!x && typeof x === "object" && Array.isArray((x as any).content);

const shopProducts: FeatureTool = {
  group: "ads", open: SHOP,
  def: { name: "clone8_shop_products", title: "TikTok Shop: products and formats",
    description: "TikTok Shop Studio makes shoppable product videos. Lists the person's saved products, the video formats, qualities with credits per length, and the presenters (cast and their own characters). Give `link` (a TikTok Shop product link) to add a product first. Free to call; needs a Clone8 plan to add a product.",
    inputSchema: { type: "object", properties: { link: { type: "string", description: "a TikTok Shop product link, to add it as a product" } } }, annotations: SAVES },
  async run(a, call, ctx) {
    if (a.link != null) {
      const url = httpsLink(a.link); if (!url) return err("`link` must be a full https TikTok Shop product link.");
      const r = await call("POST", "/api/studio/tiktok-shop/products", { url }, SLOW); if (!done(r.status)) return refusal(r, ctx); // TikTokShop: api.shopImport
      const p = product(r.json.product ?? {});
      return ok(`Added ${p.name}: product ${p.asset_id}, ${p.photos.length} photo(s), ${p.winners} of its own videos kept. Next: clone8_shop_find for selling videos, or clone8_shop_plan.`, { product: p });
    }
    const [c, p, ch] = await Promise.all([call("GET", "/api/studio/tiktok-shop/config"), call("GET", "/api/studio/tiktok-shop/products"), call("GET", "/api/studio/tiktok-shop/characters")]);
    if (c.status !== 200) return refusal(c, ctx);
    const formats = (c.json.formats ?? []).map((f: any) => ({ id: f.id, title: f.title, detail: f.detail, needs_source: !!f.needs_source, uses_cast: !!f.uses_cast, hands: !!f.hands, default_seconds: f.default_seconds }));
    const qualities = (c.json.qualities ?? []).map((q: any) => ({ id: q.id, title: q.title, line: q.line, credits: q.credits, credits_remaking_a_winner: q.closer }));
    const cast = (c.json.cast ?? []).map((x: any) => ({ id: x.id, name: x.name, gender: x.gender, age: x.age, line: x.line }));
    const characters = ch.status === 200 ? (ch.json.characters ?? []).map((x: any) => ({ id: x.id, name: x.name })) : [];
    const products = p.status === 200 ? (p.json.products ?? []).map(product) : [];
    return ok([
      `Products: ${products.length ? products.map((x: any) => `${x.name} (${x.asset_id})`).join("; ") : "none yet: pass a TikTok Shop link as `link`"}.`,
      `Formats: ${formats.map((f: any) => `${f.id} = ${f.title}${f.needs_source ? " (needs a selling video)" : ""}${f.uses_cast ? " (needs a presenter)" : ""}${f.hands ? " (hands only)" : ""}`).join("; ")}; custom = the person's own idea.`,
      `Lengths: ${(c.json.seconds ?? SECONDS).join(", ")} s. Qualities: ${qualities.map((q: any) => `${q.id} (${q.title}: ${Object.entries(q.credits ?? {}).map(([s, n]) => `${s} s ${n}`).join(", ")} credits)`).join("; ")}.`,
      `Presenters (people): ${cast.map((x: any) => `${x.id} (${x.name}, ${x.gender}, ${x.age})`).join("; ")}${characters.length ? `; own characters: ${characters.map((x: any) => `${x.id} (${x.name})`).join("; ")}` : ""}.`,
    ].join("\n"), { products, formats, qualities, seconds: c.json.seconds ?? SECONDS, cast, characters });
  },
};

const shopFind: FeatureTool = {
  group: "ads", open: SHOP,
  def: { name: "clone8_shop_find", title: "TikTok Shop: find selling videos",
    description: "Finds TikTok Shop videos selling products like this one right now (most viewed first), to remake. Then pass the chosen video's link as `video_link` to bring it in: that returns the `source` id the remake format needs. Free to call; needs a Clone8 plan.",
    inputSchema: { type: "object", properties: {
      product: { type: "string", description: "the product's asset_id from clone8_shop_products" },
      query: { type: "string", maxLength: 80, description: "words to search, when the person gives some; left out = the product's own" },
      days: { type: "number", enum: [7, 30, 90], description: "posted in the last 7 (default), 30 or 90 days" },
      video_link: { type: "string", description: "a TikTok video link (from this list or the person's own) to use as the reference" },
    } }, annotations: READ },
  async run(a, call, ctx) {
    if (a.video_link != null) {
      const url = httpsLink(a.video_link); if (!url) return err("`video_link` must be a full https TikTok video link.");
      const r = await call("POST", "/api/studio/tiktok-shop/source", { url }, SLOW); if (!done(r.status)) return refusal(r, ctx); // TikTokShop.tsx:1436 api.shopSource(w.url)
      const s = r.json.source ?? {};
      return ok(`Reference ready: source ${s.id}${s.seconds ? ` (${Math.round(s.seconds)} s)` : ""}. Use it as \`source\` with format remake in clone8_shop_plan and clone8_make_shop_videos.`, { source: { id: s.id, seconds: s.seconds ?? null, from: s.from ?? url } });
    }
    if (!isUuid(a.product)) return err("`product` must be a product's asset_id from clone8_shop_products.");
    const days = [7, 30, 90].includes(Number(a.days)) ? Number(a.days) : 7;
    const query = str(a.query, 80);
    // TikTokShop.tsx:1417 api.shopFind({ product, query, days, typed }). The page's first search sends the product's own
    // words untyped; an empty query untyped makes the server pick the same words (studio-tiktok-shop.ts /find).
    const r = await call("POST", "/api/studio/tiktok-shop/find", { product: a.product, query, days, typed: !!query }, SLOW); if (r.status !== 200) return refusal(r, ctx);
    const videos = (r.json.videos ?? []).map((v: any) => ({ url: v.url, author: v.author, title: str(v.title, 120) || null, views: v.views, seconds: v.seconds, posted_at: v.posted_at, sold: v.sold ?? null }));
    if (!videos.length) return ok(`No selling videos found in the last ${r.json.days ?? days} days. Try other words or 90 days.`, { query: r.json.query, days: r.json.days, videos });
    return ok(`${videos.length} selling videos (last ${r.json.days} days${r.json.widened ? ", widened to find enough" : ""}):\n${videos.slice(0, 15).map((v: any, i: number) => `${i + 1}. ${v.views ?? "?"} views, ${v.seconds ?? "?"} s, @${v.author ?? "?"}: ${v.title ?? ""} ${v.url}`).join("\n")}\nTo remake one, call again with its link as video_link.`, { query: r.json.query, days: r.json.days, widened: !!r.json.widened, videos });
  },
};

const shopPlan: FeatureTool = {
  group: "ads", open: SHOP,
  def: { name: "clone8_shop_plan", title: "TikTok Shop: write the scripts",
    description: "Writes the scripts for a batch of TikTok Shop videos (one per video): hook, words, person, setting, shots. Show them to the person, then pass the ones they keep to clone8_make_shop_videos unchanged. Free to call; needs a Clone8 plan.",
    inputSchema: { type: "object", properties: {
      product: { type: "string", description: "the product's asset_id" },
      format: { type: "string", description: "a format id from clone8_shop_products, or custom (then `brief` is required)" },
      seconds: { type: "number", enum: SECONDS, description: "length; left out = the format's own" },
      count: { type: "number", minimum: 1, maximum: 6, description: "how many videos (default 1)" },
      source: { type: "string", description: "the selling video's source id from clone8_shop_find (format remake)" },
      people: { type: "array", items: { type: "string" }, maxItems: 6, description: "presenter ids (cast or own characters), taking turns across the videos; empty = a new face" },
      speech: { type: "boolean", description: "the person speaks (default: yes, except hands-only formats)" },
      notes: { type: "string", maxLength: 400, description: "anything the person wants in it" },
      brief: { type: "string", maxLength: 1500, description: "format custom: the person's own idea in their words" },
    }, required: ["product", "format"] }, annotations: READ },
  async run(a, call, ctx) {
    if (!isUuid(a.product)) return err("`product` must be a product's asset_id from clone8_shop_products.");
    if (a.source != null && !isUuid(a.source)) return err("`source` must be the id clone8_shop_find returned.");
    const f = await shopFormat(call, a.format, ctx); if (isResult(f)) return f;
    const seconds = SECONDS.includes(Number(a.seconds)) ? Number(a.seconds) : f.default_seconds ?? 15;
    const people = (Array.isArray(a.people) ? a.people.map(String) : []).slice(0, 6);
    const speech = typeof a.speech === "boolean" ? a.speech : !f.hands && f.id !== "story"; // TikTokShop.tsx chooseFormat
    let body: Record<string, unknown>;
    if (f.id === "custom") {
      const brief = str(a.brief, 1500); if (brief.length < 8) return err("Format custom needs `brief`: what the person wants the video to show.");
      body = { product: a.product, format: "custom", seconds, count: 1, people: people.slice(0, 1), speech, brief }; // TikTokShop.tsx:185 makeOwn
    } else {
      if (f.needs_source && !a.source) return err("This format remakes a selling video: find one with clone8_shop_find and pass its `source`.");
      if (f.uses_cast && !people.length) return err("This format needs a presenter: pass `people` (ids from clone8_shop_products).");
      const count = Math.max(1, Math.min(6, Math.round(Number(a.count) || 1)));
      // TikTokShop.tsx:104 writePlan; a story's voice and keyword are the page's defaults (chapters, no keyword)
      body = { product: a.product, format: f.id, seconds, count, source: a.source ?? null, people: f.hands ? [] : people, notes: str(a.notes, 400) || null, speech, ...(f.id === "story" ? { voice: "chapters", keyword: null } : {}) };
    }
    const r = await call("POST", "/api/studio/tiktok-shop/plan", body, SLOW); if (r.status !== 200) return refusal(r, ctx);
    const variants = r.json.variants ?? [];
    if (!variants.length) return err("The plan came back empty. Try again or say it another way.");
    return ok(`${variants.length} script(s) for ${f.title}, ${r.json.seconds ?? seconds} s${r.json.read ? `. Read of the reference: ${str(r.json.read, 300)}` : ""}:\n${variants.map((v: any, i: number) => `${i + 1}. ${v.title}: hook "${v.hook}"${v.line ? `, says "${v.line}"` : ""}; ${v.person}, ${v.setting}${v.who ? ` (presenter ${v.who})` : ""}`).join("\n")}\nPass the kept ones as \`variants\` to clone8_make_shop_videos, unchanged.`,
      { format: r.json.format ?? f.id, seconds: r.json.seconds ?? seconds, read: r.json.read ?? null, variants });
  },
};

const makeShop: FeatureTool = {
  group: "ads", open: SHOP,
  def: { name: "clone8_make_shop_videos", title: "Make TikTok Shop videos",
    description: "Makes one shoppable video per script from clone8_shop_plan. Without confirm it returns the total price only; with confirm: true it starts them and spends the credits. Follow them with clone8_job.",
    inputSchema: { type: "object", properties: {
      product: { type: "string", description: "the product's asset_id" },
      format: { type: "string", description: "the same format the scripts were written for" },
      variants: { type: "array", minItems: 1, maxItems: 6, items: { type: "object" }, description: "the scripts to make, exactly as clone8_shop_plan returned them" },
      seconds: { type: "number", enum: SECONDS, description: "the same length the scripts were written for" },
      quality: { type: "string", enum: ["draft", "standard", "best"], description: "default standard" },
      source: { type: "string", description: "the selling video's source id (format remake)" },
      closer: { type: "boolean", description: "remake: send the selling video along as a guide, for a closer copy (default true; costs more)" },
      people: { type: "array", items: { type: "string" }, maxItems: 6, description: "the presenters given to clone8_shop_plan" },
      text: { type: "boolean", description: "the hook as words on screen (default false)" },
      label: { type: "boolean", description: "an 'AI-generated' note on the video (default false)" },
      sound: { type: "string", enum: ["music", "real"], description: "format story only: music only (default) or music with the scene's own sounds" },
      confirm: CONFIRM,
    }, required: ["product", "format", "variants"] }, annotations: MAKE },
  async run(a, call, ctx) {
    if (!isUuid(a.product)) return err("`product` must be a product's asset_id.");
    if (a.source != null && !isUuid(a.source)) return err("`source` must be the id clone8_shop_find returned.");
    const vs = Array.isArray(a.variants) ? a.variants.filter((v: unknown) => v && typeof v === "object" && !Array.isArray(v)) : [];
    if (!vs.length || vs.length > 6) return err("`variants`: 1 to 6 scripts from clone8_shop_plan.");
    const f = await shopFormat(call, a.format, ctx); if (isResult(f)) return f;
    const seconds = SECONDS.includes(Number(a.seconds)) ? Number(a.seconds) : f.default_seconds ?? 15;
    const quality = ["draft", "standard", "best"].includes(a.quality) ? a.quality : "standard";
    const people = (Array.isArray(a.people) ? a.people.map(String) : []).slice(0, 6);
    const custom = f.id === "custom";
    const source = custom ? null : a.source ?? null, closer = custom ? false : a.closer !== false;
    const sound = a.sound === "real" ? "real" : "music";
    // each video's person: a Cast member is copied into the library once (TikTokShop.tsx make() assetFor); an own
    // character is already a library picture
    const assets = new Map<string, string>();
    const reqs: JobRequest[] = [];
    for (const v of vs) {
      const key: string | null = custom ? v.who ?? people[0] ?? null : f.hands ? null : v.who ?? (people.length === 1 ? people[0] : null);
      let cast: string | null = null;
      if (key) {
        if (!assets.has(key)) {
          if (isUuid(key)) assets.set(key, key);
          else { const c = await call("POST", `/api/studio/tiktok-shop/cast/${encodeURIComponent(key)}`, {}); if (!done(c.status)) return refusal(c, ctx); assets.set(key, String(c.json.asset_id)); }
        }
        cast = assets.get(key)!;
      }
      const variant = v.story ? { ...v, story: { ...v.story, sound } } : v; // the Sound setting rides on the story
      // TikTokShop.tsx:127 (and :191 for custom) api.createJob({ tool: 'instrument', asset_id: null, options: { shop: {...} } })
      reqs.push({ tool: "instrument", asset_id: null, options: { shop: { product: a.product, format: f.id, quality, seconds, variant, source, closer, cast, text: a.text === true, label: a.label === true } } });
    }
    return priceOrStartMany(call, reqs, a.confirm, ctx, { page: "shop", feature: "clone8_make_shop_videos", what: "TikTok Shop video" });
  },
};

// ---------------------------------------------------------------------------------------------------
// Product Ads (story ads)
// ---------------------------------------------------------------------------------------------------
const ADS = "product_ads";
const productAdPlan: FeatureTool = {
  group: "ads", open: ADS,
  def: { name: "clone8_product_ad_plan", title: "Product ad: write the story",
    description: "A short 'caught on camera' story ad for a product: the problem caught on a home camera, then the product fixes it. With no product it lists the person's products, the templates and the price per length. With `product` (or `link`, a product page to add first) it writes the story to show the person, then pass it to clone8_make_product_ad. Free to call; needs a Clone8 plan.",
    inputSchema: { type: "object", properties: {
      product: { type: "string", description: "a product's asset_id from this list" },
      link: { type: "string", description: "a product page link (any store) to add as a product first" },
      template: { type: "string", description: "a template id from the list; left out = none" },
      reference: { ...ASSET, description: "an ad in the person's library to copy the story of (a video asset id)" },
      pictures: { type: "array", items: { type: "string" }, maxItems: 3, description: "up to 3 of the person's own pictures (pet, place, person) to film with (image asset ids)" },
      seconds: { type: "number", enum: SECONDS, description: "default 15" },
      notes: { type: "string", maxLength: 400, description: "anything the person wants in it" },
    } }, annotations: SAVES },
  async run(a, call, ctx) {
    let id: string | null = a.product != null ? String(a.product) : null;
    if (id != null && !isUuid(id)) return err("`product` must be a product's asset_id.");
    if (a.reference != null && !isUuid(a.reference)) return err("`reference` must be a video's asset id from clone8_library.");
    const pictures = uuids(a.pictures, 3);
    if (pictures.length > 3 || pictures.some((p) => !isUuid(p))) return err("`pictures`: up to 3 image asset ids from clone8_library.");
    let added: any = null;
    if (!id && a.link != null) {
      const url = httpsLink(a.link); if (!url) return err("`link` must be a full https product page link.");
      const r = await call("POST", "/api/studio/products/import", { url }, SLOW); if (!done(r.status)) return refusal(r, ctx); // ProductAds.tsx:453 api.importProduct
      added = r.json.product ?? {}; id = String(added.asset_id ?? "");
      if (!isUuid(id)) return err("That product could not be added.");
    }
    if (!id) {
      const [c, p] = await Promise.all([call("GET", "/api/studio/product-ads/config"), call("GET", "/api/studio/products")]);
      if (c.status !== 200) return refusal(c, ctx);
      const templates = (c.json.templates ?? []).filter((t: any) => !t.held).map((t: any) => ({ id: t.id, name: t.name, line: t.line, best_for: t.best_for }));
      const prices = (c.json.qualities ?? [])[0] ?? {};
      const products = p.status === 200 ? (p.json.products ?? []).map((x: any) => ({ asset_id: x.asset_id, name: x.name, category: x.facts?.category ?? null })) : [];
      return ok([
        `Products: ${products.length ? products.map((x: any) => `${x.name} (${x.asset_id})`).join("; ") : "none yet: pass a product page as `link`"}.`,
        `Templates (optional): ${templates.map((t: any) => `${t.id} = ${t.name}: ${t.line}`).join("; ")}.`,
        `Credits by length: ${Object.entries(prices.credits ?? {}).map(([s, n]) => `${s} s ${n}`).join(", ")} (with the scene's own sounds: ${Object.entries(prices.credits_real ?? {}).map(([s, n]) => `${s} s ${n}`).join(", ")}).`,
      ].join("\n"), { products, templates, seconds: c.json.seconds ?? SECONDS, credits: prices.credits ?? {}, credits_real: prices.credits_real ?? {} });
    }
    const seconds = SECONDS.includes(Number(a.seconds)) ? Number(a.seconds) : 15;
    const template = str(a.template, 40) || null;
    // ProductAds.tsx:81 body(): product, template | reference, pictures, seconds, notes
    const body = { product: id, ...(template ? { template } : {}), ...(a.reference ? { reference: String(a.reference) } : {}), pictures, seconds, notes: str(a.notes, 400) || null };
    const r = await call("POST", "/api/studio/product-ads/plan", body, SLOW); if (r.status !== 200) return refusal(r, ctx);
    const plan = (r.json.variants ?? [])[0];
    if (!plan) return err("The plan came back empty. Try again.");
    const shots = Array.isArray(plan.story?.shots) ? plan.story.shots.map((s: any) => s.caption ?? "").filter(Boolean) : [];
    return ok(`${added ? `Added ${added.name} (product ${id}). ` : ""}Story "${plan.title}", ${r.json.seconds ?? seconds} s: ${plan.hook ?? ""}${shots.length ? `\nCaptions: ${shots.join(" / ")}` : ""}\nShow it to the person; to make it, pass it as \`plan\` to clone8_make_product_ad, unchanged, with the same product, template, pictures and seconds.`,
      { product: id, template: r.json.template ?? null, reference: r.json.reference ?? null, pictures: r.json.pictures ?? pictures, seconds: r.json.seconds ?? seconds, plan });
  },
};

const makeProductAd: FeatureTool = {
  group: "ads", open: ADS,
  def: { name: "clone8_make_product_ad", title: "Make the product ad",
    description: "Films the story ad written by clone8_product_ad_plan. Without confirm it returns the price only; with confirm: true it starts it and spends the credits. Follow it with clone8_job.",
    inputSchema: { type: "object", properties: {
      product: { type: "string", description: "the product's asset_id" },
      plan: { type: "object", description: "the story exactly as clone8_product_ad_plan returned it" },
      template: { type: "string", description: "the template the story was written in, if any" },
      pictures: { type: "array", items: { type: "string" }, maxItems: 3, description: "the same pictures given to the plan" },
      seconds: { type: "number", enum: SECONDS, description: "the same length (default 15)" },
      sound: { type: "string", enum: ["music", "real"], description: "music only (default) or music with the scene's own sounds (costs more)" },
      confirm: CONFIRM,
    }, required: ["product", "plan"] }, annotations: MAKE },
  async run(a, call, ctx) {
    if (!isUuid(a.product)) return err("`product` must be a product's asset_id.");
    const plan = a.plan && typeof a.plan === "object" && !Array.isArray(a.plan) ? a.plan : null;
    if (!plan) return err("`plan`: the story from clone8_product_ad_plan.");
    const pictures = uuids(a.pictures, 3);
    if (pictures.length > 3 || pictures.some((p) => !isUuid(p))) return err("`pictures`: up to 3 image asset ids.");
    const seconds = SECONDS.includes(Number(a.seconds)) ? Number(a.seconds) : 15;
    const sound = a.sound === "real" ? "real" : "music";
    const template = str(a.template, 40) || null;
    // ProductAds.tsx:91 api.createJob({ tool: 'instrument', asset_id: null, options: { shop: { ..., format: 'story', ... } } });
    // the page's one quality is config.qualities[0] = standard (studio-product-ads-page.ts QUALITIES)
    const req: JobRequest = { tool: "instrument", asset_id: null, options: { shop: { product: a.product, format: "story", ...(template ? { template } : {}), quality: "standard", seconds,
      variant: { ...plan, story: plan.story ? { ...plan.story, sound } : plan.story }, pictures, source: null, closer: false, cast: null, text: true, label: false } } };
    return priceOrStart(call, req, a.confirm, ctx, { page: "productads", feature: "clone8_make_product_ad", what: "Product ad" });
  },
};

// ---------------------------------------------------------------------------------------------------
// Remake (was Clone)
// ---------------------------------------------------------------------------------------------------
const REMAKE = "clone";
const ROLES = ["person", "outfit", "product", "place"] as const;
/** Clone.tsx MOTION_CONTROL: the Character mode's engine at each quality (never named to the chat). */
const MOTION_CONTROL: Record<string, string> = { standard: "kling-video/v3/motion-control/std", best: "kling-video/v3/motion-control/pro" };

const remakeVideos: FeatureTool = {
  group: "ads", open: REMAKE,
  def: { name: "clone8_remake_videos", title: "Remake: videos to copy",
    description: "Ready videos the person can remake without uploading one (pass the id as `trend_id` to clone8_make_remake). Free to call.",
    inputSchema: { type: "object", properties: {} }, annotations: READ },
  async run(_a, call, ctx) {
    const r = await call("GET", "/api/studio/trends"); if (r.status !== 200) return refusal(r, ctx);
    const videos = (r.json.trends ?? []).map((t: any) => ({ id: t.id, name: t.name, seconds: t.seconds, people: t.people ?? 1, tags: t.tags ?? [], preview: t.poster_url ?? null }));
    return ok(`${videos.length} videos to copy:\n${videos.map((t: any) => `${t.id}: ${t.name}, ${t.seconds} s, ${t.people} ${t.people === 1 ? "person" : "people"}${t.tags.length ? ` (${t.tags.join(", ")})` : ""}`).join("\n")}`, { videos });
  },
};

const makeRemake: FeatureTool = {
  group: "ads", open: REMAKE,
  def: { name: "clone8_make_remake", title: "Remake a video",
    description: "Remakes a video that works with the person's own people, outfits, products and places (up to 8 pictures). Modes: motion (only the motion stays; default), swap (only what the pictures show changes; their own video), character (one photo performs the video's moves; their own video). Without confirm it returns the price only; with confirm: true it starts it and spends the credits.",
    inputSchema: { type: "object", properties: {
      mode: { type: "string", enum: ["motion", "swap", "character"] },
      asset_id: { ...ASSET, description: "the video to copy, from clone8_library (or use trend_id)" },
      trend_id: { type: "string", description: "a ready video from clone8_remake_videos (mode motion only)" },
      pictures: { type: "array", minItems: 1, maxItems: 8, description: "image asset ids from clone8_library, each with what it is",
        items: { type: "object", properties: { asset_id: { type: "string" }, role: { type: "string", enum: [...ROLES], description: "default: the first is the person, the rest products" } }, required: ["asset_id"] } },
      scene: { type: "string", maxLength: 600, description: "optional: the new scene, or for swap what should change, in the person's words" },
      quality: { type: "string", enum: ["standard", "best"], description: "default standard" },
      confirm: CONFIRM,
    }, required: ["pictures"] }, annotations: MAKE },
  async run(a, call, ctx) {
    const mode = a.mode == null ? "motion" : String(a.mode);
    if (!["motion", "swap", "character"].includes(mode)) return err("`mode`: motion, swap or character.");
    if ((a.asset_id == null) === (a.trend_id == null)) return err("Give the video to copy: `asset_id` (the person's own video) or `trend_id` (from clone8_remake_videos), one of them.");
    if (a.asset_id != null && !isUuid(a.asset_id)) return err("`asset_id` must be a video's asset id from clone8_library.");
    const trend = a.trend_id != null ? str(a.trend_id, 60) : null;
    if (a.trend_id != null && !/^[a-z0-9_-]{2,60}$/i.test(trend ?? "")) return err("`trend_id` must be an id from clone8_remake_videos.");
    if (trend && mode !== "motion") return err(`${mode === "swap" ? "Object swap" : "Character"} needs the person's own video: pass \`asset_id\` instead.`);
    const raw = Array.isArray(a.pictures) ? a.pictures : [];
    if (!raw.length) return err(mode === "character" ? "Add a photo of the character in `pictures`." : "Add at least one picture in `pictures`.");
    if (raw.length > 8) return err("Up to 8 pictures.");
    const refs: Array<{ id: string; role: string }> = [];
    for (const [i, p] of raw.entries()) {
      const id = String(typeof p === "string" ? p : p?.asset_id ?? "");
      if (!isUuid(id)) return err("Each picture needs an image asset_id from clone8_library.");
      if (refs.some((r) => r.id === id)) continue;
      const role = (ROLES as readonly string[]).includes(p?.role) ? p.role : i === 0 ? "person" : "product"; // Clone.tsx addPictures
      refs.push({ id, role });
    }
    const scene = str(a.scene, 600);
    const quality = a.quality === "best" ? "best" : "standard";
    // Clone.tsx:43 cloneRequest()
    let req: JobRequest;
    if (mode === "character") {
      const person = refs.find((r) => r.role === "person") ?? refs[0];
      req = { tool: "instrument", asset_id: null, options: { endpoint: MOTION_CONTROL[quality], params: { ...(scene ? { prompt: scene } : {}), keep_original_sound: "yes" }, inputs: { image_url: person.id, video_url: String(a.asset_id) } } };
    } else {
      const clone = { refs: refs.map((r) => ({ asset_id: r.id, role: r.role })), scene };
      const model = quality === "best" ? "full" : "light";
      req = mode === "swap" ? { tool: "swap", asset_id: String(a.asset_id), options: { model, clone } }
        : trend ? { tool: "trend", asset_id: null, options: { model, trend_id: trend, clone } }
        : { tool: "recast", asset_id: String(a.asset_id), options: { model, clone } };
    }
    return priceOrStart(call, req, a.confirm, ctx, { page: "remake", feature: "clone8_make_remake", what: "Remake", timeoutMs: 120_000 });
  },
};

// ---------------------------------------------------------------------------------------------------
// Versions of one video (Blueprint versions)
// ---------------------------------------------------------------------------------------------------
const VERSIONS = "blueprint_versions";
const PURPOSES = ["clip", "own", "brand"] as const;
/** lib/blueprints.ts cleanTitle: one line, at most 70 characters, stars kept only for one or two accents. */
const cleanTitle = (raw: string, max = 70) => { let t = raw.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trimStart().slice(0, max); if ([...t.matchAll(/\*([^*]+)\*/g)].length > 2) t = t.replace(/\*/g, ""); return t; };

const versionsRead: FeatureTool = {
  group: "ads", open: VERSIONS,
  def: { name: "clone8_versions_read", title: "Versions: read the video",
    description: "Reads one of the person's videos (5 s to 3 min, with speech) and proposes new openings from their own words, plus the looks it can be cut in. The person picks openings and looks; each pair is one version to test. Free to call; needs a Clone8 plan. `more: true` writes more openings.",
    inputSchema: { type: "object", properties: {
      asset_id: ASSET,
      purpose: { type: "string", enum: [...PURPOSES], description: "clip (someone else's moment for their pages), own (their own content, as trial posts) or brand (posts and ads); left out = Clone8 suggests one" },
      more: { type: "boolean", description: "write more openings than the ones already read" },
    }, required: ["asset_id"] }, annotations: READ },
  async run(a, call, ctx) {
    if (!isUuid(a.asset_id)) return err("`asset_id` must be a video's asset id from clone8_library.");
    const purpose = (PURPOSES as readonly string[]).includes(a.purpose) ? a.purpose : null;
    // lib/studio.ts blueprintsRead: { asset_id, fresh?, purpose? } (BlueprintsV2.tsx:220 and :266 writeMore)
    const body = { asset_id: a.asset_id, ...(a.more === true ? { fresh: true } : {}), ...(purpose ? { purpose } : {}) };
    const [r, c] = await Promise.all([call("POST", "/api/studio/blueprints/read", body, SLOW), call("GET", "/api/studio/blueprints/config")]);
    if (r.status !== 200) return refusal(r, ctx);
    const openings = (r.json.hooks ?? []).map((h: any) => ({ id: h.id, title: h.title, start: h.start, end: h.end, ...(h.angle ? { angle: h.angle } : {}), ...(h.line ? { line: h.line } : {}) }));
    const looks = c.status === 200 ? (c.json.looks ?? []).map((l: any) => ({ id: l.id, name: l.name, blurb: l.blurb })) : [];
    const per = c.status === 200 ? c.json.per_version : null, limits = c.status === 200 ? c.json.limits : null;
    return ok([
      `${r.json.seconds} s video${r.json.purpose ? `, for: ${r.json.purpose}` : ""}${r.json.suggested_purpose && !purpose ? ` (suggested: ${r.json.suggested_purpose})` : ""}${r.json.has_captions ? "; it already has its own captions (pass own_captions: true)" : ""}.`,
      `Openings:\n${openings.map((h: any) => `${h.id}: "${h.title}" (${h.start}-${h.end} s${h.angle ? `, ${h.angle}` : ""})${h.line ? ` says "${h.line}"` : ""}`).join("\n") || "none"}`,
      `Looks: ${looks.map((l: any) => `${l.id} = ${l.name}: ${l.blurb}`).join("; ")}${r.json.looks_default?.length ? ` (suggested: ${r.json.looks_default.join(", ")})` : ""}.`,
      per != null ? `${per} credits a version (openings x looks; at most ${limits?.max_versions ?? 10}). Pass the chosen openings unchanged to clone8_make_versions.` : "",
    ].filter(Boolean).join("\n"), { seconds: r.json.seconds, purpose: r.json.purpose ?? null, suggested_purpose: r.json.suggested_purpose ?? null, has_captions: !!r.json.has_captions, openings, looks, looks_default: r.json.looks_default ?? [], per_version: per, limits });
  },
};

const makeVersions: FeatureTool = {
  group: "ads", open: VERSIONS,
  def: { name: "clone8_make_versions", title: "Make versions of a video",
    description: "Cuts the person's video into versions to test: every chosen opening (from clone8_versions_read) in every chosen look. Without confirm it returns the price only; with confirm: true it starts and spends the credits.",
    inputSchema: { type: "object", properties: {
      asset_id: ASSET,
      openings: { type: "array", minItems: 1, maxItems: 10, description: "the chosen openings, as clone8_versions_read returned them",
        items: { type: "object", properties: { id: { type: "string" }, title: { type: "string", maxLength: 70 }, start: { type: "number" }, end: { type: "number" }, angle: { type: "string" } }, required: ["id", "title", "start", "end"] } },
      looks: { type: "array", minItems: 1, maxItems: 5, items: { type: "string" }, description: "look ids from clone8_versions_read" },
      own_captions: { type: "boolean", description: "true when the video already has its own captions (the read says so): none are added" },
      purpose: { type: "string", enum: [...PURPOSES], description: "the purpose the openings were read for" },
      name: { type: "string", maxLength: 120, description: "the video's name, for the set's title (default: its library name)" },
      confirm: CONFIRM,
    }, required: ["asset_id", "openings", "looks"] }, annotations: MAKE },
  async run(a, call, ctx) {
    if (!isUuid(a.asset_id)) return err("`asset_id` must be a video's asset id from clone8_library.");
    const raw = Array.isArray(a.openings) ? a.openings : [];
    if (!raw.length || raw.length > 10) return err("`openings`: 1 to 10, from clone8_versions_read.");
    const hooks: Array<Record<string, unknown>> = [];
    for (const h of raw) {
      const start = Number(h?.start), end = Number(h?.end);
      if (!h || typeof h.id !== "string" || typeof h.title !== "string" || !Number.isFinite(start) || !Number.isFinite(end)) return err("Each opening needs id, title, start and end, as clone8_versions_read returned it.");
      hooks.push({ id: h.id, title: cleanTitle(h.title).trim(), start, end, ...(h.angle ? { angle: String(h.angle) } : {}) });
    }
    const looks = [...new Set((Array.isArray(a.looks) ? a.looks : []).map(String))];
    if (!looks.length || looks.length > 5) return err("`looks`: 1 to 5 look ids from clone8_versions_read.");
    const purpose = (PURPOSES as readonly string[]).includes(a.purpose) ? a.purpose : null;
    const name = str(a.name, 120);
    // BlueprintsV2.tsx:279 onMake(bpOptions(on, looks, asset.name, hasCaps, purpose)) -> :62 create.mutate({ tool: 'blueprint_versions', asset_id, options })
    const options = { hooks, looks, ...(name ? { name } : {}), ...(a.own_captions === true ? { captions: false } : {}), ...(purpose ? { purpose } : {}) };
    return priceOrStart(call, { tool: "blueprint_versions", asset_id: String(a.asset_id), options }, a.confirm, ctx, { page: "blueprint", feature: "clone8_make_versions", what: "Versions" });
  },
};

export const ADS_TOOLS: FeatureTool[] = [shopProducts, shopFind, shopPlan, makeShop, productAdPlan, makeProductAd, remakeVideos, makeRemake, versionsRead, makeVersions];
