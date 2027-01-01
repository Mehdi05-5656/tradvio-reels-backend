import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { apiDb, ANN, OWNER, USERS } from "./helpers/api-db.js";
import { registerApi } from "../src/api/router.js";
import { bridgeTick } from "../src/api/bridge.js";
import { deliverDue } from "../src/api/dispatcher.js";
import { allowed, API_INTERNAL_HEADER, apiPass, verifyApiInternal, viaApi } from "../src/api/internal.js";
import { usdPerCredit } from "../src/api/pricing.js";
import { clearAdminCacheForTests } from "../src/studio-admin-auth.js";

const RATE = 0.0175, USD = 1_000_000;
const BOB = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";   // a second customer, to check one account never reads another's
const usd = (credits: number) => Math.ceil(credits * RATE * 100 - 1e-9) * 10_000;   // dollars, rounded up to the cent
const OWN_CHARACTER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const STORY_CREDITS: Record<string, number> = { 10: 250, 12: 290, 15: 339 }, STORY_REAL: Record<string, number> = { 10: 262, 12: 302, 15: 351 };
const SHOP = { draft: { 10: 60, 12: 70, 15: 85 }, standard: { 10: 150, 12: 175, 15: 210 } } as Record<string, Record<string, number>>;
const CLOSER = { draft: { 10: 90, 12: 105, 15: 125 }, standard: { 10: 220, 12: 255, 15: 300 } } as Record<string, Record<string, number>>;

/** The Studio's own routes, played by the test: what each answers and every call it got. It also checks, as auth.ts
 *  does, that each call carries a valid pass for that account, method and path. */
function fakeStudio() {
  const calls: Array<{ method: string; path: string; body: any; user: string | null }> = [];
  const products: any[] = [];
  let failImport = false, planFails = 0;
  const reply = (status: number, json: any) => ({ status, ok: status < 400, json: async () => json, headers: new Headers() });
  const f: any = async (url: string, init: any) => {
    const path = new URL(url).pathname, method = String(init.method), body = init.body ? JSON.parse(init.body) : null;
    const user = verifyApiInternal({ header: (n: string) => init.headers[n.toLowerCase()], method, originalUrl: path, socket: { remoteAddress: "127.0.0.1" } } as any);
    calls.push({ method, path, body, user });
    if (!user) return reply(401, { error: "unauthorized" });
    const mine = products.filter((p) => p._user === user);
    const product = (name: string, extra: any = {}) => { const p = { asset_id: randomUUID(), name, facts: { name, category: "pets", line: "A wand toy cats chase", use: "play", colour: "pink", price: "$12", ...extra }, url: "https://signed.test/p.jpg", created_at: "2026-12-27T00:00:00Z", _user: user }; products.push(p); return p; };
    if (method === "GET" && path === "/api/studio/product-ads/config") return reply(200, { templates: [
      { id: "home_cam", name: "Caught on camera", line: "The home camera catches the mess.", best_for: ["Pets", "Home"], direction: "SECRET DIRECTION TEXT", film: true },
      { id: "unfilmed", name: "Not filmed yet", line: "x", best_for: [], direction: "SECRET", film: false },
    ], seconds: [10, 12, 15], qualities: [{ id: "standard", title: "Standard", credits: STORY_CREDITS, credits_real: STORY_REAL }] });
    if (method === "GET" && path === "/api/studio/tiktok-shop/config") return reply(200, { formats: [
      { id: "remake", title: "Remake a winner", detail: "Pick a video that's selling.", needs_source: true, uses_cast: false, default_seconds: 15 },
      { id: "pov", title: "Hold & show", detail: "Hands pick up your product.", hands: true, default_seconds: 12 },
      { id: "ugc", title: "Creator review", detail: "A presenter talks about it.", uses_cast: true, default_seconds: 15 },
      { id: "story", title: "Story", detail: "internal" },
    ], qualities: Object.keys(SHOP).map((id) => ({ id, title: id, line: `${id} quality`, credits: SHOP[id], closer: CLOSER[id] })), seconds: [10, 12, 15],
      cast: [{ id: "maya", name: "Maya", line: "Skincare, calm and honest.", gender: "woman", age: "20s", niches: ["beauty"], image: "https://demo.test/maya.jpg", clip: null }] });
    if (method === "GET" && path === "/api/studio/tiktok-shop/characters") return reply(200, { characters: [{ id: OWN_CHARACTER, name: "Our mascot", image: "https://signed.test/mascot.jpg" }] });
    if (method === "GET" && path === "/api/studio/products") return reply(200, { products: mine });
    if (method === "POST" && path === "/api/studio/products/import") {
      if (failImport || /blocked/.test(body.url)) return reply(422, { error: "product_link_unreadable", detail: "That page didn't let us read it. Save a photo of the product and upload it instead." });
      return reply(201, { product: product("Cat wand", { source_url: body.url }) });
    }
    if (method === "POST" && path === "/api/studio/products") return reply(201, { product: product("From a picture", { _asset: body.asset_id }) });
    if (method === "POST" && path === "/api/studio/product-ads/plan" && planFails > 0) { planFails--; return reply(500, { error: "server_error" }); }
    if (method === "POST" && path === "/api/studio/product-ads/plan") return reply(200, { template: body.template ?? null, seconds: body.seconds, variants: [{ title: "The 3 AM zoomies", hook: "It was 3 AM.", story: { shots: [{ caption: "3 AM. Living room." }, { caption: "Fixed." }] }, _notes: body.notes, _reference: body.reference ?? null }] });
    if (method === "POST" && path === "/api/studio/tiktok-shop/plan") return reply(200, { format: body.format, seconds: body.seconds, variants: [{ title: "Honest review", hook: "I didn't expect this", line: "It works.", person: "a woman", setting: "a bathroom", who: body.people?.[0] ?? null, _brief: body.brief ?? null }] });
    if (method === "POST" && /^\/api\/studio\/tiktok-shop\/cast\/maya$/.test(path)) return reply(201, { asset_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", cast: "maya" });
    if (method === "POST" && path === "/api/studio/tiktok-shop/source") return reply(201, { source: { id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", seconds: 21 } });
    if (method === "POST" && /\/tiktok-shop\/reference\/[0-9a-f-]{36}\/prepare$/.test(path)) return reply(200, { faces: 1, covered: false });
    if (method === "POST" && path === "/api/studio/quote") {
      const s = body.options.shop;
      const credits = s.format === "story" ? (s.variant?.story?.sound === "real" ? STORY_REAL : STORY_CREDITS)[s.seconds] : (s.closer ? CLOSER : SHOP)[s.quality][s.seconds];
      return reply(200, { tool: "instrument", credits, summary: "a video", options: { shop: { ...s, engine_prompt: "INTERNAL PROMPT" }, endpoint: "internal/model" } });
    }
    if (method === "POST" && path === "/api/studio/assets/upload-url") return reply(200, { asset_id: "ffffffff-ffff-4fff-8fff-ffffffffffff", key: `${user}/f.jpg`, token: "tok en", path: `${user}/f.jpg`, bucket: "studio-uploads" });
    if (method === "POST" && /\/assets\/[0-9a-f-]{36}\/complete$/.test(path)) return reply(200, { asset: { id: path.split("/")[4], kind: "image", name: "can.jpg" } });
    return reply(404, { error: "not_found" });
  };
  return { fetch: f, calls, products, failImports: (v: boolean) => { failImport = v; }, failPlans: (n: number) => { planFails = n; } };
}

async function serve(t: any, env: Record<string, string> = {}) {
  clearAdminCacheForTests();
  const x = await apiDb(t), studio = fakeStudio(), logs: string[] = [], stored: Array<{ user: string; bytes: number; name: string }> = [];
  const app = express();
  app.use(express.json());
  app.use("/api", (req: any, _res, next) => { const u = req.header("x-test-user"); req.auth = u ? { user_id: u, email: USERS[u]?.email } : null; next(); });
  const safeUrl = async (url: string) => { const u = new URL(url); if (u.protocol !== "https:" || /^(localhost|10\.|127\.)/.test(u.hostname)) throw new Error("link_unsafe"); return u; };
  registerApi(app, () => x.sb, {
    env: { STUDIO_API_ENABLED: "true", STUDIO_API_OPEN: "true", STUDIO_API_LIVE_ENDPOINTS: "product_video", SUPABASE_URL: "https://db.test/", ...env },
    safeUrl, ownerEmail: async (_sb, id) => USERS[id]?.email ?? null, log: (l) => logs.push(l),
    loopback: "http://studio.test", studioFetch: studio.fetch, usdPerCredit: async () => RATE,
    fetch: (async (url: string) => /notapicture/.test(url) ? { ok: true, headers: new Headers({ "content-type": "text/html" }), arrayBuffer: async () => new ArrayBuffer(10) } : { ok: true, headers: new Headers({ "content-type": "image/jpeg" }), arrayBuffer: async () => new ArrayBuffer(2048) }) as any,
    storeImage: async (_sb, user, bytes, name) => { stored.push({ user, bytes: bytes.length, name }); return "abababab-abab-4bab-8bab-abababababab"; },
    importVideo: async () => ({ asset_id: "12121212-1212-4212-8212-121212121212" }),
  });
  const server = createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(() => r(null))));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, o: { key?: string; as?: string; body?: unknown; headers?: Record<string, string> } = {}) => {
    const r = await fetch(base + path, { method, headers: { ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.key ? { authorization: `Bearer ${o.key}` } : {}), ...(o.as ? { "x-test-user": o.as } : {}), ...(o.headers ?? {}) }, body: o.body !== undefined ? JSON.stringify(o.body) : undefined });
    return { status: r.status, headers: r.headers, json: (await r.json().catch(() => null)) as any };
  };
  const account = async (user: string, fund = 50) => {
    await call("GET", "/api/studio/dev/workspace", { as: user });
    const mk = async (mode: string) => (await call("POST", "/api/studio/dev/keys", { as: user, body: { name: mode, mode } })).json.secret as string;
    const ws = (await x.db.query<any>("SELECT id FROM api_workspaces WHERE owner_user_id=$1", [user])).rows[0].id as string;
    if (fund) await x.rpc("api_grant", { p_workspace: ws, p_micros: fund * USD, p_reason: "topup", p_ref: `pi_${user}`, p_note: null });
    return { live: await mk("live"), test: await mk("test"), ws };
  };
  const tick = () => bridgeTick(x.sb, { log: (l) => logs.push(l), worker: "test" });
  const studioJob = async (apiJob: string) => { const id = (await x.db.query<any>("SELECT studio_job_id FROM api_jobs WHERE id=$1", [apiJob])).rows[0].studio_job_id; return id ? (await x.db.query<any>("SELECT to_jsonb(s.*) r FROM studio_jobs s WHERE id=$1", [id])).rows[0].r : null; };
  return { ...x, studio, call, account, tick, studioJob, logs, stored };
}

test("the API's pass works only for the account, the method and the path it names, from this server itself", () => {
  const u = ANN, path = "/api/studio/products/import";
  const req = (o: { pass?: string; method?: string; url?: string; ip?: string; extra?: Record<string, string> } = {}) => ({ header: (n: string) => ({ [API_INTERNAL_HEADER]: o.pass ?? apiPass(u, "POST", path), ...(o.extra ?? {}) } as any)[n.toLowerCase()], method: o.method ?? "POST", originalUrl: o.url ?? path, socket: { remoteAddress: o.ip ?? "127.0.0.1" } }) as any;
  assert.equal(verifyApiInternal(req()), u);
  assert.equal(verifyApiInternal(req({ url: `${path}?x=1` })), u, "a query string does not matter");
  assert.equal(verifyApiInternal(req({ ip: "203.0.113.9" })), null, "never from the internet");
  assert.equal(verifyApiInternal(req({ method: "GET" })), null);
  assert.equal(verifyApiInternal(req({ url: "/api/studio/products" })), null, "a pass for one path is not a pass for another");
  assert.equal(verifyApiInternal(req({ extra: { authorization: "Bearer x" } })), null, "a pass rides alone");
  const [, exp, mac] = apiPass(u, "POST", path).split(".");
  assert.equal(verifyApiInternal(req({ pass: `${OWNER}.${exp}.${mac}` })), null, "another account's id with this signature fails");
  assert.equal(verifyApiInternal(req({ pass: apiPass(u, "POST", path, Date.now() - 120_000) })), null, "an old pass fails");
  // the list is short: no job creation, no billing, no account, no admin, no posting
  for (const [m, p] of [["POST", "/api/studio/jobs"], ["POST", "/api/studio/checkout"], ["GET", "/api/studio/me"], ["GET", "/api/studio/admin/costs"], ["POST", "/api/studio/social/posts"], ["POST", "/api/studio/topup"]] as const) {
    assert.equal(allowed(m, p), false, `${m} ${p} is not an API route`);
    assert.throws(() => apiPass(u, m as any, p));
  }
  assert.equal(viaApi({ auth: { user_id: u, via: "api" } } as any), true);
  assert.equal(viaApi({ auth: { user_id: u, via: "text" } } as any), false);
  assert.equal(viaApi({ auth: { user_id: u } } as any), false);
  assert.equal(viaApi({ auth: null } as any), false);
});

test("one rate turns the app's credit prices into dollars at the same margin", () => {
  const floor = 0.0161, rate = usdPerCredit(floor);
  assert.ok(Math.abs(rate * (1 - (0.029 + 0.3 / 5)) - floor) < 1e-12, "after the card fee on a $5 top-up, a credit still earns its floor value");
  assert.throws(() => usdPerCredit(0));
});

test("options show the templates, formats, presenters and dollar prices, and nothing about how an ad is made", async (t) => {
  const s = await serve(t); const { test: key } = await s.account(ANN);
  const r = await s.call("GET", "/v1/product-videos/options", { key });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.templates.map((x: any) => [x.id, x.kind]), [["home_cam", "story"], ["remake", "presenter"], ["pov", "presenter"], ["ugc", "presenter"], ["custom", "presenter"]], "unfilmed templates and the internal story format are left out");
  assert.match(r.json.templates[0].example_video_url, /^https:\/\/.+\/product-ads\/home_cam\.mp4$/);
  assert.deepEqual([r.json.templates[1].needs_example, r.json.templates[2].takes_character, r.json.templates[3].needs_character], [true, false, true]);
  assert.deepEqual(r.json.characters.map((c: any) => [c.id, c.kind, c.name]), [["maya", "presenter", "Maya"], [OWN_CHARACTER, "own", "Our mascot"]]);
  assert.equal(Number(r.json.prices_usd.story.music["15"]), usd(339) / USD);
  assert.equal(Number(r.json.prices_usd.story.real["15"]), usd(351) / USD);
  assert.equal(Number(r.json.prices_usd.presenter.standard.remaking_an_example["15"]), usd(300) / USD);
  assert.ok(!/direction|SECRET|credits|higgsfield|seedance|kling/i.test(JSON.stringify(r.json)), "no recipe text, no credit numbers, no vendor");
  assert.deepEqual((await s.call("GET", "/v1/characters", { key })).json.characters.length, 2);
  assert.ok(s.studio.calls.every((c) => c.user === ANN), "every Studio call was made as this account, with a valid pass");
});

test("a product comes in from its page, from a picture link or from an uploaded picture; it needs an account with funds", async (t) => {
  const s = await serve(t); const { live: key } = await s.account(ANN);
  const byLink = await s.call("POST", "/v1/products", { key, body: { url: "https://shop.example.com/cat-wand" } });
  assert.deepEqual([byLink.status, byLink.json.product.name, byLink.json.product.source_url, byLink.json.product.price], [201, "Cat wand", "https://shop.example.com/cat-wand", "$12"]);
  const byPicture = await s.call("POST", "/v1/products", { key, body: { image_url: "https://cdn.example.com/can.jpg" } });
  assert.equal(byPicture.status, 201);
  assert.deepEqual(s.stored, [{ user: ANN, bytes: 2048, name: "Product" }], "the picture was fetched and kept in this account");
  assert.deepEqual(s.studio.calls.at(-1), { method: "POST", path: "/api/studio/products", body: { asset_id: "abababab-abab-4bab-8bab-abababababab" }, user: ANN });
  assert.equal((await s.call("POST", "/v1/products", { key, body: { file_id: "ffffffff-ffff-4fff-8fff-ffffffffffff" } })).status, 201);
  assert.equal((await s.call("GET", "/v1/products", { key })).json.products.length, 3);
  // refusals carry the Studio's own reason
  const blocked = await s.call("POST", "/v1/products", { key, body: { url: "https://blocked.example.com/x" } });
  assert.deepEqual([blocked.status, blocked.json.error.code], [422, "product_link_unreadable"]);
  assert.match(blocked.json.error.message, /upload it instead/);
  for (const body of [{}, { url: "http://shop.example.com/x" }, { url: "https://a.example/x", image_url: "https://a.example/y.jpg" }, { image_url: "https://localhost/x.jpg" }, { image_url: "https://cdn.example.com/notapicture" }, { file_id: "nope" }])
    assert.equal((await s.call("POST", "/v1/products", { key, body })).status, 422, JSON.stringify(body));
});

test("an account with no funds cannot bring in a product or have a script written", async (t) => {
  const s = await serve(t); const { live: key } = await s.account(ANN, 0);
  const before = s.studio.calls.length;
  for (const [path, body] of [["/v1/products", { url: "https://shop.example.com/x" }], ["/v1/product-videos/plan", { product: { url: "https://shop.example.com/x" } }]] as const) {
    const r = await s.call("POST", path, { key, body });
    assert.deepEqual([r.status, r.json.error.code], [402, "funds_required"]);
  }
  assert.equal(s.studio.calls.length, before, "the Studio was not asked for anything");
  assert.equal((await s.call("GET", "/v1/product-videos/options", { key })).status, 200, "looking at what there is stays free");
});

test("the script can be read first: a story from a template, a presenter video from a description", async (t) => {
  const s = await serve(t); const { live: key } = await s.account(ANN);
  const story = await s.call("POST", "/v1/product-videos/plan", { key, body: { product: { url: "https://shop.example.com/cat-wand" }, template: "home_cam", description: "Make it funny, the cat is the villain" } });
  assert.equal(story.status, 200);
  assert.deepEqual([story.json.kind, story.json.template, story.json.script.title, Number(story.json.price_usd)], ["story", "home_cam", "The 3 AM zoomies", usd(339) / USD]);
  assert.equal(story.json.script._notes, "Make it funny, the cat is the villain", "the description reached the script writer");
  const pid = story.json.product.id;
  const own = await s.call("POST", "/v1/product-videos/plan", { key, body: { product: pid, character: "maya", description: "She unboxes it at her desk and shows the clasp" } });
  assert.deepEqual([own.status, own.json.kind, own.json.template, own.json.script.who, own.json.script._brief], [200, "presenter", "custom", "maya", "She unboxes it at her desk and shows the clasp"]);
  const copy = await s.call("POST", "/v1/product-videos/plan", { key, body: { product: pid, example: { video_url: "https://cdn.example.com/their-ad.mp4" } } });
  assert.deepEqual([copy.status, copy.json.kind, copy.json.script._reference], [200, "story", "12121212-1212-4212-8212-121212121212"], "with no template, an example ad is copied as a story");
  const bad = async (body: any, code = "invalid_input") => { const r = await s.call("POST", "/v1/product-videos/plan", { key, body: { product: pid, ...body } }); assert.deepEqual([r.status, r.json.error.code], [422, code], JSON.stringify(body)); };
  await bad({ template: "nope" }, "unknown_template");
  await bad({ template: "home_cam", character: "maya" });            // story ads have no presenter
  await bad({ template: "custom" });                                   // an own idea needs the idea
  await bad({ template: "remake" });                                   // a remake needs the example
  await bad({ template: "ugc" });                                      // a presenter format needs the presenter
  await bad({ template: "pov", character: "maya" });                   // hands only
  await bad({ template: "ugc", character: "nobody" }, "unknown_character");
  await bad({ template: "ugc", character: "maya", pictures: ["ffffffff-ffff-4fff-8fff-ffffffffffff"] });
  await bad({ seconds: 20 });
  await bad({ colour: "red" });
});

test("a test key gets a sample video at once and is charged nothing", async (t) => {
  const s = await serve(t); const { test: key } = await s.account(ANN, 0);
  const r = await s.call("POST", "/v1/product-videos", { key, body: { product: { url: "https://shop.example.com/cat-wand" }, template: "home_cam" } });
  assert.deepEqual([r.status, r.json.job.status, r.json.job.charged_usd, r.json.job.output.sample, Number(r.json.job.quote_usd)], [201, "done", "0.00", true, usd(339) / USD]);
  assert.match(r.json.job.output.files[0].url, /product-ads\/home_cam\.mp4$/);
  assert.equal(s.studio.calls.filter((c) => c.method === "POST").length, 0, "nothing was read, written or made");
});

test("a live story ad, end to end: held, prepared through the Studio, filmed with zero credits, charged in dollars", async (t) => {
  const s = await serve(t); const { live: key } = await s.account(ANN);
  const made = await s.call("POST", "/v1/product-videos", { key, body: { product: { url: "https://shop.example.com/cat-wand" }, template: "home_cam", description: "the cat is the villain", sound: "real", webhook_url: "https://hooks.example.com/clone8" }, headers: { "idempotency-key": "order-7" } });
  assert.deepEqual([made.status, made.json.job.status, Number(made.json.job.held_usd)], [201, "queued", usd(351) / USD]);
  assert.equal((await s.call("POST", "/v1/product-videos", { key, body: { product: { url: "https://shop.example.com/cat-wand" }, template: "home_cam", description: "the cat is the villain", sound: "real", webhook_url: "https://hooks.example.com/clone8" }, headers: { "idempotency-key": "order-7" } })).json.job.id, made.json.job.id, "the same order twice is one job");
  assert.equal(Number((await s.call("GET", "/v1/me", { key })).json.balance_usd), 50 - usd(351) / USD);

  assert.deepEqual(await s.tick(), { handed: 1, stopped: 0, settled: 0 });
  const order = s.studio.calls.filter((c) => c.method === "POST").map((c) => c.path);
  assert.deepEqual(order, ["/api/studio/products/import", "/api/studio/product-ads/plan", "/api/studio/quote"], "the product was read, the script written and the video priced by the Studio's own routes");
  const sj = await s.studioJob(made.json.job.id);
  assert.deepEqual([sj.tool, sj.user_id, sj.credits_reserved, sj.status, sj.options.via, sj.options.shop.format, sj.options.shop.template, sj.options.shop.variant.story.sound], ["instrument", ANN, 0, "queued", "api", "story", "home_cam", "real"]);
  assert.equal(sj.options.shop.engine_prompt, "INTERNAL PROMPT", "the job carries the options the Studio's quote built, untouched");
  assert.ok(sj.hidden_at && sj.push_notified_at);

  // the Studio's worker films it
  await s.db.query("UPDATE studio_jobs SET status='done', finished_at=now(), outputs=$2 WHERE id=$1", [sj.id, JSON.stringify([{ index: 0, key: `${ANN}/${sj.id}/t/0.mp4`, poster_key: `${ANN}/${sj.id}/t/0.jpg`, kind: "video", bytes: 900000, duration: 15.04, tool: "instrument", endpoint: "internal/model" }])]);
  assert.deepEqual(await s.tick(), { handed: 0, stopped: 0, settled: 1 });
  const got = await s.call("GET", `/v1/jobs/${made.json.job.id}`, { key });
  assert.deepEqual([got.json.job.status, Number(got.json.job.charged_usd), got.json.job.units], ["done", usd(351) / USD, { video: 1 }]);
  const file = got.json.job.output.files[0];
  assert.match(file.url, /^https:\/\/storage\.test\/studio-outputs\/.+\/0\.mp4\?for=86400$/);
  assert.match(file.poster_url, /0\.jpg/);
  assert.deepEqual([file.kind, file.seconds], ["video", 15.04]);
  const everything = JSON.stringify([got.json, (await s.call("GET", "/v1/jobs", { key })).json]);
  assert.ok(!/_key|_bucket|_credits|_product|engine_prompt|internal\/model|studio_job/.test(everything), "nothing internal reaches the caller");
  assert.equal(Number((await s.call("GET", "/v1/me", { key })).json.balance_usd), 50 - usd(351) / USD);
  // and the webhook says so, with the link
  let body: any = null;
  await deliverDue(s.sb, { fetch: (async (_u: string, init: any) => { body = JSON.parse(init.body); return { status: 200 }; }) as any, safeUrl: async () => undefined, log: () => undefined });
  assert.deepEqual([body.type, body.data.job.id], ["job.done", made.json.job.id]);
  assert.match(body.data.job.output.files[0].url, /0\.mp4/);
});

test("a live presenter video: the presenter is brought into the account, a remake follows its example", async (t) => {
  const s = await serve(t); const { live: key } = await s.account(ANN);
  const p = (await s.call("POST", "/v1/products", { key, body: { url: "https://shop.example.com/serum" } })).json.product.id;
  const ugc = await s.call("POST", "/v1/product-videos", { key, body: { product: p, template: "ugc", character: "maya", seconds: 12, quality: "draft", on_screen_text: true } });
  assert.deepEqual([ugc.status, Number(ugc.json.job.held_usd)], [201, usd(70) / USD]);
  const remake = await s.call("POST", "/v1/product-videos", { key, body: { product: p, template: "remake", example: { video_url: "https://www.tiktok.com/@shop/video/123" } } });
  assert.equal(Number(remake.json.job.held_usd), usd(300) / USD, "a remake that follows its example is priced as the app prices it");
  assert.equal((await s.tick()).handed, 2);
  const a = await s.studioJob(ugc.json.job.id), b = await s.studioJob(remake.json.job.id);
  assert.deepEqual([a.options.shop.format, a.options.shop.cast, a.options.shop.quality, a.options.shop.seconds, a.options.shop.text, a.options.shop.variant.who], ["ugc", "dddddddd-dddd-4ddd-8ddd-dddddddddddd", "draft", 12, true, "maya"]);
  assert.deepEqual([b.options.shop.format, b.options.shop.source, b.options.shop.closer, b.options.shop.cast], ["remake", "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", true, null]);
  assert.ok(s.studio.calls.some((c) => c.path === "/api/studio/tiktok-shop/cast/maya") && s.studio.calls.some((c) => c.path === "/api/studio/tiktok-shop/source"));
});

test("what the Studio refuses stops the job at no charge; trouble on our side is tried again without reading the product twice", async (t) => {
  const s = await serve(t); const { live: key } = await s.account(ANN);
  const refused = await s.call("POST", "/v1/product-videos", { key, body: { product: { url: "https://blocked.example.com/x" }, template: "home_cam" } });
  assert.deepEqual(await s.tick(), { handed: 0, stopped: 1, settled: 0 });
  const r = (await s.call("GET", `/v1/jobs/${refused.json.job.id}`, { key })).json.job;
  assert.deepEqual([r.status, r.error.code, r.charged_usd], ["failed", "product_link_unreadable", "0.00"]);
  assert.match(r.error.message, /upload it instead.*Nothing was charged/);
  assert.equal((await s.call("GET", "/v1/me", { key })).json.balance_usd, "50.00");

  // a script that will not come the first time (our side): the product read is kept, and the next try starts from it
  s.studio.failPlans(1);
  const flaky = await s.call("POST", "/v1/product-videos", { key, body: { product: { url: "https://shop.example.com/cat-wand" } } });
  assert.deepEqual(await s.tick(), { handed: 0, stopped: 0, settled: 0 });
  const waiting = (await s.db.query<any>("SELECT status, attempts, request FROM api_jobs WHERE id=$1", [flaky.json.job.id])).rows[0];
  assert.deepEqual([waiting.status, waiting.attempts], ["running", 1]);
  assert.equal((await s.call("GET", `/v1/jobs/${flaky.json.job.id}`, { key })).json.job.error, null, "the caller is not told of a try that will be repeated");
  await s.db.query("UPDATE api_jobs SET lease_until = now() - interval '1 second' WHERE id=$1", [flaky.json.job.id]);
  assert.deepEqual(await s.tick(), { handed: 1, stopped: 0, settled: 0 });
  assert.equal(s.studio.calls.filter((c) => c.path === "/api/studio/products/import" && /cat-wand/.test(c.body?.url ?? "")).length, 1, "the product was read once");
  assert.equal((await s.studioJob(flaky.json.job.id)).options.shop.template, undefined, "no template was chosen, and none was added");
});

test("an upload slot says where to put the bytes; completing it marks the file ready", async (t) => {
  const s = await serve(t); const { live: key } = await s.account(ANN);
  const slot = await s.call("POST", "/v1/files", { key, body: { name: "can.jpg", size: 48213, content_type: "image/jpeg" } });
  assert.equal(slot.status, 201);
  assert.deepEqual([slot.json.file.status, slot.json.upload.method, slot.json.upload.headers["content-type"]], ["uploading", "PUT", "image/jpeg"]);
  assert.equal(slot.json.upload.url, `https://db.test/storage/v1/object/upload/sign/studio-uploads/${ANN}/f.jpg?token=tok%20en`);
  const done = await s.call("POST", `/v1/files/${slot.json.file.id}/complete`, { key, body: {} });
  assert.deepEqual([done.status, done.json.file.status, done.json.file.kind], [200, "ready", "image"]);
  assert.equal((await s.call("POST", "/v1/files", { key, body: { name: "x" } })).status, 422);
  const narrow = (await s.call("POST", "/api/studio/dev/keys", { as: ANN, body: { name: "no files", mode: "live", scopes: ["create"] } })).json.secret;
  assert.equal((await s.call("POST", "/v1/files", { key: narrow, body: { name: "can.jpg", size: 1 } })).json.error.code, "missing_scope");
});

test("product videos stay closed to live keys until switched on, and one account never sees another's products", async (t) => {
  const s = await serve(t, { STUDIO_API_LIVE_ENDPOINTS: "" }); const ann = await s.account(ANN), owner = await s.account(OWNER);
  const r = await s.call("POST", "/v1/product-videos", { key: ann.live, body: { product: { url: "https://shop.example.com/x" }, template: "home_cam" } });
  assert.deepEqual([r.status, r.json.error.code], [503, "endpoint_not_open"]);
  assert.equal((await s.db.query<any>("SELECT count(*)::int n FROM api_jobs")).rows[0].n, 0);
  const p = (await s.call("POST", "/v1/products", { key: ann.live, body: { url: "https://shop.example.com/x" } })).json.product.id;
  assert.equal((await s.call("GET", "/v1/products", { key: owner.live })).json.products.length, 0);
  const theirs = await s.call("POST", "/v1/product-videos/plan", { key: owner.live, body: { product: p, template: "home_cam" } });
  assert.deepEqual([theirs.status, theirs.json.error.code], [404, "product_not_found"]);
});

test("the console reads the same options, the money in and out, and one job with fresh links; never another account's", async (t) => {
  const s = await serve(t); const { live: key } = await s.account(ANN);
  await s.db.query("INSERT INTO auth.users VALUES ($1, $2)", [BOB, "bob@synthetic.invalid"]); await s.account(BOB, 0);
  // the options a key would get, for the person signed in
  const viaKey = (await s.call("GET", "/v1/product-videos/options", { key })).json, viaConsole = await s.call("GET", "/api/studio/dev/product-videos/options", { as: ANN });
  assert.equal(viaConsole.status, 200);
  assert.deepEqual(viaConsole.json, viaKey);
  assert.equal((await s.call("GET", "/api/studio/dev/product-videos/options")).status, 401, "signed out");

  const made = await s.call("POST", "/v1/product-videos", { key, body: { product: { url: "https://shop.example.com/cat-wand" }, template: "home_cam" } });
  await s.tick();
  const sj = await s.studioJob(made.json.job.id);
  await s.db.query("UPDATE studio_jobs SET status='done', finished_at=now(), outputs=$2 WHERE id=$1", [sj.id, JSON.stringify([{ index: 0, key: `${ANN}/${sj.id}/t/0.mp4`, poster_key: `${ANN}/${sj.id}/t/0.jpg`, kind: "video", bytes: 900000, duration: 15.04 }])]);
  await s.tick();

  // money: the top-up in, the hold out; newest first; no payment reference or internal note leaves
  const led = await s.call("GET", "/api/studio/dev/ledger", { as: ANN });
  assert.equal(led.status, 200);
  assert.deepEqual(led.json.entries.map((e: any) => [e.reason, e.direction, Number(e.amount_usd)]), [["hold", "out", usd(339) / USD], ["topup", "in", 50]]);
  assert.equal(led.json.entries[0].job_id, made.json.job.id);
  assert.equal(Number(led.json.balance_usd), 50 - usd(339) / USD);
  assert.ok(!/pi_|"ref"/.test(JSON.stringify(led.json)), "the payment reference stays with us");
  assert.deepEqual((await s.call("GET", "/api/studio/dev/ledger", { as: BOB })).json.entries, [], "another account sees only its own");

  // one job: the list carries no links, the single read signs fresh ones
  const one = await s.call("GET", `/api/studio/dev/jobs/${made.json.job.id}`, { as: ANN });
  assert.deepEqual([one.status, one.json.job.status], [200, "done"]);
  assert.match(one.json.job.output.files[0].url, /^https:\/\/storage\.test\/studio-outputs\/.+\/0\.mp4/);
  assert.ok(!/_key|_bucket|_credits|_product/.test(JSON.stringify(one.json)));
  assert.equal((await s.call("GET", `/api/studio/dev/jobs/${made.json.job.id}`, { as: BOB })).status, 404, "another account's job does not exist for them");
  assert.equal((await s.call("GET", "/api/studio/dev/jobs/not-an-id", { as: ANN })).status, 404);
});
