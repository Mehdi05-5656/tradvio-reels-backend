import test from "node:test";
import assert from "node:assert/strict";
import { ADS_TOOLS } from "../src/mcp-v2/ads.js";
import { V2_TOOLS } from "../src/studio-mcp-v2.js";
import type { Ctx } from "../src/mcp-v2/common.js";

// A fake Studio: answers by "METHOD /path", records every call (body and headers) in order.
type Call = { method: string; path: string; body?: any; headers?: Record<string, string> };
const fakeStudio = (answers: Record<string, { status: number; json: any }>) => {
  const calls: Call[] = [];
  const call = async (method: "GET" | "POST", path: string, body?: unknown, o?: { headers?: Record<string, string> }) => {
    calls.push({ method, path, body, headers: o?.headers });
    return answers[`${method} ${path.split("?")[0]}`] ?? { status: 404, json: { error: "nope" } };
  };
  return { call, calls };
};
const ctx: Ctx = { client: "claude" };
const tool = (name: string) => { const t = ADS_TOOLS.find((x) => x.def.name === name); assert.ok(t, name); return t!; };
const text = (r: any) => r.content.map((c: any) => c.text).join("\n") as string;
const paths = (calls: Call[]) => calls.map((c) => `${c.method} ${c.path}`);
const jobs = (calls: Call[]) => calls.filter((c) => c.path === "/api/studio/jobs");

const PRODUCT = "11111111-1111-4111-8111-111111111111", SOURCE = "22222222-2222-4222-8222-222222222222", OWN = "33333333-3333-4333-8333-333333333333";
const CASTED = "44444444-4444-4444-8444-444444444444", PIC = "55555555-5555-4555-8555-555555555555", VIDEO = "66666666-6666-4666-8666-666666666666";
const ME = { status: 200, json: { balance: 900, active: true } };
const QUOTE = (credits: number, summary = "A thing") => ({ status: 200, json: { credits, summary, options: {} } });
const JOB = { status: 201, json: { job: { id: "job-1" } } };
const SHOP_CONFIG = { status: 200, json: {
  formats: [
    { id: "remake", title: "Remake a winner", needs_source: true, uses_cast: false, default_seconds: 15 },
    { id: "pov", title: "Hold & show", needs_source: false, uses_cast: false, hands: true, default_seconds: 12 },
    { id: "presenter", title: "Presenter", needs_source: false, uses_cast: true, default_seconds: 12 },
    { id: "story", title: "Caught on camera", needs_source: false, uses_cast: false, default_seconds: 15 },
  ],
  qualities: [{ id: "standard", title: "Standard", line: "720p.", credits: { 10: 100, 12: 120, 15: 150 }, closer: { 10: 130, 12: 150, 15: 180 } }],
  seconds: [10, 12, 15], cast: [{ id: "ethan", name: "Ethan", gender: "man", age: 28, line: "calm" }] } };
const VARIANT = { title: "Desk fix", hook: "My desk was a mess", line: "This fixed it", person: "a woman", setting: "an office", beats: [{ at: 0, shot: "close" }], caption: "Tidy", sound: "taps", who: null };

test("the ads tools: unique names across v2, group ads, a feature switch each, a short plain description, the right annotations", () => {
  const names = V2_TOOLS.map((t) => t.def.name);
  assert.equal(new Set(names).size, names.length);
  assert.deepEqual(ADS_TOOLS.map((t) => t.def.name), ["clone8_shop_products", "clone8_shop_find", "clone8_shop_plan", "clone8_make_shop_videos", "clone8_product_ad_plan", "clone8_make_product_ad", "clone8_remake_videos", "clone8_make_remake", "clone8_versions_read", "clone8_make_versions"]);
  for (const t of ADS_TOOLS) {
    assert.equal(t.group, "ads");
    assert.ok(["tiktok_shop", "product_ads", "clone", "blueprint_versions"].includes(String(t.open)), t.def.name);
    assert.ok(t.def.title && t.def.description.length > 60 && t.def.description.length < 520, t.def.name);
    const make = t.def.name.startsWith("clone8_make_");
    // the two free steps that can save a product from a link are not read-only (ChatGPT's review checks the hint)
    const saves = t.def.name === "clone8_shop_products" || t.def.name === "clone8_product_ad_plan";
    assert.equal((t.def.annotations as any).readOnlyHint, !make && !saves, t.def.name);
    assert.equal((t.def.annotations as any).destructiveHint, false, t.def.name);
    assert.match(t.def.description, make ? /confirm/ : /Free to call/, t.def.name);
    // no AI suppliers, hosts or model names in what the chat reads
    assert.doesNotMatch(JSON.stringify(t.def), /kling|seedance|seedream|bytedance|claude|anthropic|higgsfield|elevenlabs|scrapecreators|whisper|gemini|wan\b/i, t.def.name);
  }
});

// ---- TikTok Shop ------------------------------------------------------------------------------------------------------

test("shop products: lists the config, products and characters; a link adds the product through the page's import route", async () => {
  const s = fakeStudio({ "GET /api/studio/tiktok-shop/config": SHOP_CONFIG, "GET /api/studio/tiktok-shop/products": { status: 200, json: { products: [{ asset_id: PRODUCT, name: "Desk tray", facts: { category: "home" }, photos: [{ id: PRODUCT }], chosen: [PRODUCT], videos: [{}, {}] }] } },
    "GET /api/studio/tiktok-shop/characters": { status: 200, json: { characters: [{ id: OWN, name: "Mia" }] } },
    "POST /api/studio/tiktok-shop/products": { status: 201, json: { product: { asset_id: PRODUCT, name: "Desk tray", photos: [{ id: PRODUCT }], videos: [] } } } });
  const list = await tool("clone8_shop_products").run({}, s.call, ctx);
  assert.equal(list.isError, undefined);
  assert.match(text(list), /Desk tray \(1111/); assert.match(text(list), /ethan \(Ethan/); assert.match(text(list), /3333.*\(Mia\)/);
  assert.equal((list.structuredContent as any).products[0].winners, 2);
  const added = await tool("clone8_shop_products").run({ link: "https://www.tiktok.com/view/product/1729" }, s.call, ctx);
  assert.equal(added.isError, undefined);
  // TikTokShop.tsx api.shopImport(url) -> POST /api/studio/tiktok-shop/products { url }
  assert.deepEqual(s.calls.at(-1), { method: "POST", path: "/api/studio/tiktok-shop/products", body: { url: "https://www.tiktok.com/view/product/1729" }, headers: undefined });
  assert.equal((await tool("clone8_shop_products").run({ link: "not a link" }, s.call, ctx)).isError, true);
});

test("shop find: winners for a product (the page's find body), and a chosen video's link becomes the remake's source", async () => {
  const s = fakeStudio({ "POST /api/studio/tiktok-shop/find": { status: 200, json: { query: "desk tray", days: 30, widened: true, videos: [{ url: "https://www.tiktok.com/@a/video/1", author: "a", views: 90000, seconds: 14, title: "tidy desk" }] } },
    "POST /api/studio/tiktok-shop/source": { status: 201, json: { source: { id: SOURCE, url: "signed", seconds: 14, from: "https://www.tiktok.com/@a/video/1" } } } });
  const found = await tool("clone8_shop_find").run({ product: PRODUCT }, s.call, ctx);
  assert.match(text(found), /90000 views/);
  // TikTokShop.tsx:1417 api.shopFind({ product, query, days, typed })
  assert.deepEqual(s.calls[0].body, { product: PRODUCT, query: "", days: 7, typed: false });
  await tool("clone8_shop_find").run({ product: PRODUCT, query: "cable tidy", days: 90 }, s.call, ctx);
  assert.deepEqual(s.calls[1].body, { product: PRODUCT, query: "cable tidy", days: 90, typed: true });
  const src = await tool("clone8_shop_find").run({ video_link: "https://www.tiktok.com/@a/video/1" }, s.call, ctx);
  // TikTokShop.tsx:1436 api.shopSource(w.url) -> POST /source { url }
  assert.deepEqual(s.calls[2], { method: "POST", path: "/api/studio/tiktok-shop/source", body: { url: "https://www.tiktok.com/@a/video/1" }, headers: undefined });
  assert.equal((src.structuredContent as any).source.id, SOURCE);
  assert.equal((await tool("clone8_shop_find").run({ product: "nope" }, s.call, ctx)).isError, true);
  assert.equal(s.calls.length, 3);
});

test("shop plan: the page's writePlan body (people dropped for hands-only formats, the format's own length), and custom's own-idea body", async () => {
  const s = fakeStudio({ "GET /api/studio/tiktok-shop/config": SHOP_CONFIG, "POST /api/studio/tiktok-shop/plan": { status: 200, json: { format: "remake", seconds: 15, read: "A desk reveal", variants: [VARIANT] } } });
  const r = await tool("clone8_shop_plan").run({ product: PRODUCT, format: "remake", source: SOURCE, count: 2, people: ["ethan"], notes: " walnut  finish " }, s.call, ctx);
  assert.equal(r.isError, undefined);
  assert.match(text(r), /Desk fix/);
  // TikTokShop.tsx:104 api.shopPlan({ product, format, seconds, count, source, people: fmt.hands ? [] : people, notes, speech })
  assert.deepEqual(s.calls[1].body, { product: PRODUCT, format: "remake", seconds: 15, count: 2, source: SOURCE, people: ["ethan"], notes: "walnut finish", speech: true });
  await tool("clone8_shop_plan").run({ product: PRODUCT, format: "pov", people: ["ethan"] }, s.call, ctx);
  assert.deepEqual(s.calls[3].body, { product: PRODUCT, format: "pov", seconds: 12, count: 1, source: null, people: [], notes: null, speech: false });
  await tool("clone8_shop_plan").run({ product: PRODUCT, format: "custom", seconds: 10, people: ["ethan", OWN], brief: "A cat knocks it off the desk" }, s.call, ctx);
  // TikTokShop.tsx:185 makeOwn: api.shopPlan({ product, format: 'custom', seconds, count: 1, people: people.slice(0, 1), speech, brief })
  assert.deepEqual(s.calls.at(-1)!.body, { product: PRODUCT, format: "custom", seconds: 10, count: 1, people: ["ethan"], speech: true, brief: "A cat knocks it off the desk" });
  // what the page itself refuses before planning
  const before = s.calls.length;
  assert.match(text(await tool("clone8_shop_plan").run({ product: PRODUCT, format: "remake" }, s.call, ctx)), /clone8_shop_find/);
  assert.match(text(await tool("clone8_shop_plan").run({ product: PRODUCT, format: "presenter" }, s.call, ctx)), /presenter/);
  assert.match(text(await tool("clone8_shop_plan").run({ product: PRODUCT, format: "custom" }, s.call, ctx)), /brief/);
  assert.match(text(await tool("clone8_shop_plan").run({ product: PRODUCT, format: "nonsense" }, s.call, ctx)), /Unknown format/);
  assert.equal(s.calls.filter((c) => c.path.endsWith("/plan")).length, 3, `no plan after ${before}`);
});

test("make shop videos: without confirm only the quote (and /me) per video; with confirm the page's createJob body for each, cast copied once", async () => {
  const answers = { "GET /api/studio/tiktok-shop/config": SHOP_CONFIG, "POST /api/studio/tiktok-shop/cast/ethan": { status: 201, json: { asset_id: CASTED, cast: "ethan" } },
    "POST /api/studio/quote": QUOTE(180, "Remake a winner · Desk tray · 15 s · Standard"), "GET /api/studio/me": ME, "POST /api/studio/jobs": JOB };
  const v2 = { ...VARIANT, title: "Second", who: "ethan" };
  const a = { product: PRODUCT, format: "remake", source: SOURCE, people: ["ethan"], variants: [VARIANT, v2] };
  const s = fakeStudio(answers);
  const priced = await tool("clone8_make_shop_videos").run(a, s.call, ctx);
  assert.match(text(priced), /2 TikTok Shop videos .*: 360 credits/);
  assert.match(text(priced), /Nothing has been spent/);
  assert.equal(jobs(s.calls).length, 0);
  assert.deepEqual(paths(s.calls).filter((p) => !p.includes("tiktok-shop")), ["POST /api/studio/quote", "POST /api/studio/quote", "GET /api/studio/me"]);
  assert.equal(s.calls.filter((c) => c.path.includes("/cast/")).length, 1, "the cast picture is copied once for both videos");

  const s2 = fakeStudio(answers);
  const made = await tool("clone8_make_shop_videos").run({ ...a, confirm: true }, s2.call, ctx);
  assert.match(text(made), /Started 2 of 2/);
  // TikTokShop.tsx:127 api.createJob({ tool: 'instrument', asset_id: null, options: { shop: { product, format, quality, seconds, variant, source, closer, cast, text, label } } })
  const expect = (variant: any) => ({ tool: "instrument", asset_id: null, options: { shop: { product: PRODUCT, format: "remake", quality: "standard", seconds: 15, variant, source: SOURCE, closer: true, cast: CASTED, text: false, label: false } } });
  assert.deepEqual(jobs(s2.calls).map((c) => c.body), [expect(VARIANT), expect(v2)]);
  assert.equal(jobs(s2.calls)[0].headers?.["x-clone8-feature"], "clone8_make_shop_videos");
  // the quote is the same body as the job
  assert.deepEqual(s2.calls.filter((c) => c.path === "/api/studio/quote").map((c) => c.body), [expect(VARIANT), expect(v2)]);
});

test("make shop videos: hands-only formats carry no cast; a story's sound rides on its story; custom never sends a source", async () => {
  const s = fakeStudio({ "GET /api/studio/tiktok-shop/config": SHOP_CONFIG, "POST /api/studio/quote": QUOTE(100), "GET /api/studio/me": ME, "POST /api/studio/jobs": JOB });
  await tool("clone8_make_shop_videos").run({ product: PRODUCT, format: "pov", people: [OWN], variants: [VARIANT], quality: "best", text: true, confirm: true }, s.call, ctx);
  assert.deepEqual(jobs(s.calls)[0].body.options.shop, { product: PRODUCT, format: "pov", quality: "best", seconds: 12, variant: VARIANT, source: null, closer: true, cast: null, text: true, label: false });
  const story = { ...VARIANT, story: { voice: "chapters", shots: [], sound: "music" } };
  await tool("clone8_make_shop_videos").run({ product: PRODUCT, format: "story", variants: [story], sound: "real", confirm: true }, s.call, ctx);
  assert.deepEqual(jobs(s.calls)[1].body.options.shop.variant, { ...story, story: { ...story.story, sound: "real" } });
  await tool("clone8_make_shop_videos").run({ product: PRODUCT, format: "custom", source: SOURCE, seconds: 10, people: [OWN], variants: [VARIANT], confirm: true }, s.call, ctx);
  // TikTokShop.tsx:191 makeOwn: source null, closer false, the own character's picture as the cast
  assert.deepEqual(jobs(s.calls)[2].body.options.shop, { product: PRODUCT, format: "custom", quality: "standard", seconds: 10, variant: VARIANT, source: null, closer: false, cast: OWN, text: false, label: false });
});

test("make shop videos: bad input and the Studio's refusals", async () => {
  const s = fakeStudio({ "GET /api/studio/tiktok-shop/config": SHOP_CONFIG, "POST /api/studio/quote": { status: 402, json: { error: "insufficient_credits", needed: 180, balance: 3 } }, "GET /api/studio/me": ME });
  assert.equal((await tool("clone8_make_shop_videos").run({ product: "x", format: "pov", variants: [VARIANT] }, s.call, ctx)).isError, true);
  assert.equal((await tool("clone8_make_shop_videos").run({ product: PRODUCT, format: "pov", variants: [] }, s.call, ctx)).isError, true);
  assert.equal((await tool("clone8_make_shop_videos").run({ product: PRODUCT, format: "pov", variants: Array(7).fill(VARIANT) }, s.call, ctx)).isError, true);
  assert.equal(s.calls.length, 0);
  const r = await tool("clone8_make_shop_videos").run({ product: PRODUCT, format: "pov", variants: [VARIANT], confirm: true }, s.call, ctx);
  assert.equal(r.isError, true); assert.match(text(r), /Not enough credits: this needs 180/);
  assert.equal(jobs(s.calls).length, 0);
});

// ---- Product Ads ------------------------------------------------------------------------------------------------------

const STORY = { ...VARIANT, title: "3 AM", story: { voice: "chapters", place: "hallway", shots: [{ from: 0, to: 2, shot: "x", device: "nightcam", role: "problem", caption: "3 AM. Dark hallway." }], cta: null, shows: "", music: "", animal: null, sound: "music" } };

test("product ad plan: lists products and templates; a link is imported; the plan body is the page's", async () => {
  const s = fakeStudio({ "GET /api/studio/product-ads/config": { status: 200, json: { templates: [{ id: "night_cam", name: "3 AM", line: "Night vision", best_for: [] }, { id: "held", name: "Held", held: true }], seconds: [10, 12, 15], qualities: [{ id: "standard", credits: { 15: 200 }, credits_real: { 15: 230 } }] } },
    "GET /api/studio/products": { status: 200, json: { products: [{ asset_id: PRODUCT, name: "Night light", facts: { category: "home" } }] } },
    "POST /api/studio/products/import": { status: 201, json: { product: { asset_id: PRODUCT, name: "Night light" } } },
    "POST /api/studio/product-ads/plan": { status: 200, json: { template: "night_cam", reference: null, pictures: [PIC], seconds: 12, variants: [STORY] } } });
  const list = await tool("clone8_product_ad_plan").run({}, s.call, ctx);
  assert.match(text(list), /night_cam = 3 AM/); assert.doesNotMatch(text(list), /Held/); assert.match(text(list), /15 s 200/);
  const planned = await tool("clone8_product_ad_plan").run({ link: "https://shop.example.com/p/1", template: "night_cam", pictures: [PIC], seconds: 12, notes: "  for grandma " }, s.call, ctx);
  assert.equal(planned.isError, undefined);
  assert.match(text(planned), /3 AM\. Dark hallway\./);
  assert.deepEqual(paths(s.calls).slice(2), ["POST /api/studio/products/import", "POST /api/studio/product-ads/plan"]);
  assert.deepEqual(s.calls[2].body, { url: "https://shop.example.com/p/1" });
  // ProductAds.tsx:81 body(): { product, template, reference, pictures, seconds, notes } (undefined keys dropped by JSON)
  assert.deepEqual(s.calls[3].body, { product: PRODUCT, template: "night_cam", pictures: [PIC], seconds: 12, notes: "for grandma" });
  assert.deepEqual((planned.structuredContent as any).plan, STORY);
  await tool("clone8_product_ad_plan").run({ product: PRODUCT, reference: VIDEO }, s.call, ctx);
  assert.deepEqual(s.calls.at(-1)!.body, { product: PRODUCT, reference: VIDEO, pictures: [], seconds: 15, notes: null });
  const n = s.calls.length;
  assert.equal((await tool("clone8_product_ad_plan").run({ product: "x" }, s.call, ctx)).isError, true);
  assert.equal((await tool("clone8_product_ad_plan").run({ product: PRODUCT, pictures: [PIC, PIC, PIC, PIC] }, s.call, ctx)).isError, true);
  assert.equal(s.calls.length, n);
});

test("make product ad: price first; with confirm the page's story job body", async () => {
  const answers = { "POST /api/studio/quote": QUOTE(230, "Caught on camera · Night light · 12 s · Standard"), "GET /api/studio/me": ME, "POST /api/studio/jobs": JOB };
  const a = { product: PRODUCT, plan: STORY, template: "night_cam", pictures: [PIC], seconds: 12, sound: "real" };
  const s = fakeStudio(answers);
  const priced = await tool("clone8_make_product_ad").run(a, s.call, ctx);
  assert.match(text(priced), /230 credits/);
  assert.deepEqual(paths(s.calls).sort(), ["GET /api/studio/me", "POST /api/studio/quote"]);
  const s2 = fakeStudio(answers);
  const made = await tool("clone8_make_product_ad").run({ ...a, confirm: true }, s2.call, ctx);
  assert.match(text(made), /Started: .*Job job-1/);
  // ProductAds.tsx:91 api.createJob({ tool: 'instrument', asset_id: null, options: { shop: { product, format: 'story', template, quality, seconds,
  //   variant: { ...plan, story: { ...plan.story, sound } }, pictures, source: null, closer: false, cast: null, text: true, label: false } } })
  assert.deepEqual(jobs(s2.calls)[0].body, { tool: "instrument", asset_id: null, options: { shop: { product: PRODUCT, format: "story", template: "night_cam", quality: "standard", seconds: 12,
    variant: { ...STORY, story: { ...STORY.story, sound: "real" } }, pictures: [PIC], source: null, closer: false, cast: null, text: true, label: false } } });
  assert.equal(jobs(s2.calls)[0].headers?.["x-clone8-feature"], "clone8_make_product_ad");
  assert.equal((await tool("clone8_make_product_ad").run({ product: PRODUCT }, s2.call, ctx)).isError, true);
});

// ---- Remake -----------------------------------------------------------------------------------------------------------

test("remake videos: the ready clips, without their recipes", async () => {
  const s = fakeStudio({ "GET /api/studio/trends": { status: 200, json: { trends: [{ id: "desk-talk", name: "Desk talk", lede: "secret recipe words", seconds: 9, tags: ["Talk"], poster_url: "p" }] } } });
  const r = await tool("clone8_remake_videos").run({}, s.call, ctx);
  assert.match(text(r), /desk-talk: Desk talk, 9 s/);
  assert.doesNotMatch(JSON.stringify(r), /secret recipe/);
});

test("make remake: each mode builds the page's cloneRequest body; price first, confirm starts", async () => {
  const answers = { "POST /api/studio/quote": QUOTE(90, "Recast"), "GET /api/studio/me": ME, "POST /api/studio/jobs": JOB };
  const pictures = [{ asset_id: PIC }, { asset_id: OWN, role: "place" }, { asset_id: CASTED }];
  const s = fakeStudio(answers);
  await tool("clone8_make_remake").run({ asset_id: VIDEO, pictures, scene: "A rooftop  at night" }, s.call, ctx);
  assert.equal(jobs(s.calls).length, 0);
  // Clone.tsx:61 motion on a library video: { tool: 'recast', asset_id, options: { model, clone: { refs, scene } } } (first picture a person, the rest products)
  const clone = { refs: [{ asset_id: PIC, role: "person" }, { asset_id: OWN, role: "place" }, { asset_id: CASTED, role: "product" }], scene: "A rooftop at night" };
  assert.deepEqual(s.calls.find((c) => c.path === "/api/studio/quote")!.body, { tool: "recast", asset_id: VIDEO, options: { model: "light", clone } });
  const s2 = fakeStudio(answers);
  await tool("clone8_make_remake").run({ trend_id: "desk-talk", pictures, scene: "A rooftop at night", quality: "best", confirm: true }, s2.call, ctx);
  // Clone.tsx:60 a ready clip: { tool: 'trend', asset_id: null, options: { model, trend_id, clone } }
  assert.deepEqual(jobs(s2.calls)[0].body, { tool: "trend", asset_id: null, options: { model: "full", trend_id: "desk-talk", clone } });
  await tool("clone8_make_remake").run({ mode: "swap", asset_id: VIDEO, pictures: [{ asset_id: PIC, role: "product" }], confirm: true }, s2.call, ctx);
  // Clone.tsx:57 { tool: 'swap', asset_id, options: { model, clone } }
  assert.deepEqual(jobs(s2.calls)[1].body, { tool: "swap", asset_id: VIDEO, options: { model: "light", clone: { refs: [{ asset_id: PIC, role: "product" }], scene: "" } } });
  await tool("clone8_make_remake").run({ mode: "character", asset_id: VIDEO, pictures: [{ asset_id: OWN, role: "place" }, { asset_id: PIC, role: "person" }], scene: "dancing", confirm: true }, s2.call, ctx);
  // Clone.tsx:51 the person's photo performs the video: an instrument job on the motion engine
  assert.deepEqual(jobs(s2.calls)[2].body, { tool: "instrument", asset_id: null, options: { endpoint: "kling-video/v3/motion-control/std", params: { prompt: "dancing", keep_original_sound: "yes" }, inputs: { image_url: PIC, video_url: VIDEO } } });
  assert.equal(jobs(s2.calls)[2].headers?.["x-clone8-feature"], "clone8_make_remake");
});

test("make remake: what the page refuses is refused before any call", async () => {
  const s = fakeStudio({});
  const run = (a: any) => tool("clone8_make_remake").run(a, s.call, ctx);
  assert.match(text(await run({ pictures: [{ asset_id: PIC }] })), /asset_id.*trend_id/);
  assert.match(text(await run({ asset_id: VIDEO, trend_id: "x1", pictures: [{ asset_id: PIC }] })), /one of them/);
  assert.match(text(await run({ mode: "swap", trend_id: "desk-talk", pictures: [{ asset_id: PIC }] })), /own video/);
  assert.match(text(await run({ mode: "character", trend_id: "desk-talk", pictures: [{ asset_id: PIC }] })), /own video/);
  assert.match(text(await run({ asset_id: VIDEO, pictures: [] })), /at least one picture/);
  assert.equal((await run({ asset_id: VIDEO, pictures: Array(9).fill(0).map(() => ({ asset_id: PIC })) })).isError, true);
  assert.equal((await run({ asset_id: VIDEO, pictures: [{ asset_id: "nope" }] })).isError, true);
  assert.equal((await run({ mode: "dance", asset_id: VIDEO, pictures: [{ asset_id: PIC }] })).isError, true);
  assert.equal(s.calls.length, 0);
});

// ---- Versions ---------------------------------------------------------------------------------------------------------

test("versions read: the page's read body, with the looks and price per version", async () => {
  const s = fakeStudio({ "POST /api/studio/blueprints/read": { status: 200, json: { seconds: 42, hooks: [{ id: "h1", title: "The *one* thing", start: 3, end: 7.5, angle: "question" }], has_captions: true, purpose: "own", suggested_purpose: "own", looks_default: ["clean"] } },
    "GET /api/studio/blueprints/config": { status: 200, json: { per_version: 12, limits: { max_versions: 10 }, looks: [{ id: "clean", name: "Clean", blurb: "Tight" }] } } });
  const r = await tool("clone8_versions_read").run({ asset_id: VIDEO }, s.call, ctx);
  assert.match(text(r), /h1: "The \*one\* thing"/); assert.match(text(r), /own_captions: true/); assert.match(text(r), /12 credits a version/);
  // lib/studio.ts blueprintsRead(asset_id, fresh, purpose) -> { asset_id, ...(fresh), ...(purpose) }
  assert.deepEqual(s.calls.find((c) => c.path.endsWith("/read"))!.body, { asset_id: VIDEO });
  await tool("clone8_versions_read").run({ asset_id: VIDEO, purpose: "brand", more: true }, s.call, ctx);
  assert.deepEqual(s.calls.filter((c) => c.path.endsWith("/read"))[1].body, { asset_id: VIDEO, fresh: true, purpose: "brand" });
  assert.equal((await tool("clone8_versions_read").run({ asset_id: "x" }, s.call, ctx)).isError, true);
});

test("make versions: price first; with confirm the page's bpOptions body", async () => {
  const answers = { "POST /api/studio/quote": QUOTE(24, "1 opening × 2 looks × 12"), "GET /api/studio/me": ME, "POST /api/studio/jobs": JOB };
  const a = { asset_id: VIDEO, openings: [{ id: "h1", title: "The  *one*\nthing ", start: 3, end: 7.5, angle: "question", line: "extra field dropped" }], looks: ["clean", "editorial", "clean"], own_captions: true, purpose: "own", name: "My talk" };
  const s = fakeStudio(answers);
  assert.match(text(await tool("clone8_make_versions").run(a, s.call, ctx)), /24 credits/);
  assert.equal(jobs(s.calls).length, 0);
  const s2 = fakeStudio(answers);
  await tool("clone8_make_versions").run({ ...a, confirm: true }, s2.call, ctx);
  // BlueprintsV2.tsx:62/:279 { tool: 'blueprint_versions', asset_id, options: bpOptions(on, looks, name, hasCaps, purpose) }
  assert.deepEqual(jobs(s2.calls)[0].body, { tool: "blueprint_versions", asset_id: VIDEO, options: { hooks: [{ id: "h1", title: "The *one* thing", start: 3, end: 7.5, angle: "question" }], looks: ["clean", "editorial"], name: "My talk", captions: false, purpose: "own" } });
  assert.equal(jobs(s2.calls)[0].headers?.["x-clone8-feature"], "clone8_make_versions");
  await tool("clone8_make_versions").run({ asset_id: VIDEO, openings: [{ id: "h2", title: "Plain", start: 0, end: 4 }], looks: ["card"], confirm: true }, s2.call, ctx);
  assert.deepEqual(jobs(s2.calls)[1].body.options, { hooks: [{ id: "h2", title: "Plain", start: 0, end: 4 }], looks: ["card"] });
  const n = s2.calls.length;
  assert.equal((await tool("clone8_make_versions").run({ asset_id: VIDEO, openings: [], looks: ["clean"] }, s2.call, ctx)).isError, true);
  assert.equal((await tool("clone8_make_versions").run({ asset_id: VIDEO, openings: [{ id: "h1" }], looks: ["clean"] }, s2.call, ctx)).isError, true);
  assert.equal((await tool("clone8_make_versions").run({ asset_id: VIDEO, openings: a.openings, looks: [] }, s2.call, ctx)).isError, true);
  assert.equal(s2.calls.length, n);
});

test("a planless account is told it needs a plan and nothing starts, even with confirm", async () => {
  const s = fakeStudio({ "POST /api/studio/quote": QUOTE(24), "GET /api/studio/me": { status: 200, json: { balance: 0, active: false } }, "POST /api/studio/jobs": JOB,
    "GET /api/studio/tiktok-shop/config": SHOP_CONFIG });
  assert.match(text(await tool("clone8_make_versions").run({ asset_id: VIDEO, openings: [{ id: "h", title: "T", start: 0, end: 4 }], looks: ["clean"], confirm: true }, s.call, ctx)), /needs a Clone8 plan/);
  assert.match(text(await tool("clone8_make_shop_videos").run({ product: PRODUCT, format: "pov", variants: [VARIANT], confirm: true }, s.call, { client: "chatgpt" })), /needs a Clone8 plan.*their Clone8 account/);
  assert.equal(jobs(s.calls).length, 0);
});
