// Connector v2 (src/studio-mcp-v2.ts, src/mcp-v2/common.ts, src/mcp-v2/make.ts; docs/api/INTEGRATIONS_PLAN.md):
// with every switch off the connector is exactly as it was; the switches open the feature tools to testers, then to
// everyone, only for features the Studio has open; the raw-model switch hides those tools; ChatGPT never gets a
// checkout link; spend tools never spend without confirm: true; uploads go through the website's own upload routes.
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import { MCP_PATH, MCP_TOOLS, registerMcp, type StudioCall } from "../src/studio-mcp.ts";
import { MODEL_TOOLS } from "../src/studio-mcp-models.js";
import { SKILL_TOOLS } from "../src/studio-mcp-skills.js";
import { SOCIAL_TOOLS } from "../src/studio-mcp-social.js";
import { chatgptSafe, clientOf, groupsOf, listV2, modelToolsShown, V2_TOOLS } from "../src/studio-mcp-v2.ts";
import { priceOrStart, refusal } from "../src/mcp-v2/common.ts";
import { MAKE_TOOLS } from "../src/mcp-v2/make.ts";
import { connectorStamp, toolsEnabled } from "../src/studio.ts";

const ON = { STUDIO_MCP_ENABLED: "true", STUDIO_MCP_OPEN: "true", SUPABASE_URL: "https://proj.supabase.co" };
const TODAY = [...MCP_TOOLS, ...MODEL_TOOLS, ...SKILL_TOOLS, ...SOCIAL_TOOLS].map((t) => t.name);

/** The Studio as the connector sees it over loopback: plans with only Clips and Captions open. */
const studioFetch = (seen: { url: string; headers: any; body: any }[] = []) => (async (url: any, init: any) => {
  seen.push({ url: String(url), headers: init?.headers ?? {}, body: init?.body ? JSON.parse(init.body) : undefined });
  const u = String(url);
  if (u.endsWith("/api/studio/plans")) return new Response(JSON.stringify({ tools: { clips: true, captions: true, shorts: false } }), { status: 200 });
  if (u.endsWith("/api/studio/me")) return new Response(JSON.stringify({ active: true, balance: 10, usage_30d: { jobs: 0 } }), { status: 200 });
  if (u.endsWith("/api/studio/quote")) return new Response(JSON.stringify({ error: "insufficient_credits", needed: 90, balance: 10 }), { status: 402 });
  return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
}) as typeof fetch;

async function serve(env: Record<string, string>, fetchFn: typeof fetch) {
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { const u = req.header("x-test-user"); (req as any).auth = u ? { user_id: u, email: "tester@example.com" } : null; next(); });
  registerMcp(app, () => ({}) as any, { env, fetchFn });
  const srv = app.listen(0); const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  return { base, close: () => srv.close() };
}
const rpc = async (base: string, body: unknown, query = "") => (await fetch(`${base}${MCP_PATH}${query}`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "x-test-user": "u1", authorization: "Bearer t" }, body: JSON.stringify(body) })).json();
const names = async (base: string, query = "") => (await rpc(base, { jsonrpc: "2.0", id: 1, method: "tools/list" }, query)).result.tools.map((t: any) => t.name);

test("v2: with its switches off the connector lists exactly today's tools, and the raw-model tools by default", async () => {
  const s = await serve(ON, studioFetch());
  try { assert.deepEqual(await names(s.base), TODAY); assert.deepEqual(await names(s.base, "?tools=make&client=chatgpt"), TODAY, "URL options change nothing while v2 is off"); }
  finally { s.close(); }
  assert.equal(modelToolsShown(false, {}), true); assert.equal(modelToolsShown(false, { STUDIO_MCP_MODEL_TOOLS: "all" }), true);
  assert.equal(modelToolsShown(false, { STUDIO_MCP_MODEL_TOOLS: "Admins" }), false); assert.equal(modelToolsShown(true, { STUDIO_MCP_MODEL_TOOLS: "admins" }), true);
});

test("v2: STUDIO_MCP_MODEL_TOOLS=admins hides clone8_models/model/generate from customers and refuses a call to them", async () => {
  const seen: any[] = [];
  const s = await serve({ ...ON, STUDIO_MCP_MODEL_TOOLS: "admins" }, studioFetch(seen));
  try {
    const list = await names(s.base);
    for (const n of ["clone8_models", "clone8_model", "clone8_generate"]) assert.ok(!list.includes(n), n);
    for (const n of ["clone8_presets", "clone8_run_preset", "clone8_library", "clone8_add_media"]) assert.ok(list.includes(n), `${n} stays`);
    const r = await rpc(s.base, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "clone8_generate", arguments: { model: "x", confirm: true } } });
    assert.equal(r.result.isError, true); assert.match(r.result.content[0].text, /No tool called clone8_generate/);
    assert.equal(seen.filter((c) => c.url.endsWith("/api/studio/quote") || c.url.endsWith("/api/studio/jobs")).length, 0, "nothing reached the Studio");
  } finally { s.close(); }
});

test("v2: testers first, then everyone; only features the Studio has open; ?tools= narrows the groups", async () => {
  const testers = await serve({ ...ON, STUDIO_MCP_V2: "true", STUDIO_MCP_TESTERS: "tester@example.com" }, studioFetch());
  const nobody = await serve({ ...ON, STUDIO_MCP_V2: "true" }, studioFetch());
  const open = await serve({ ...ON, STUDIO_MCP_V2: "true", STUDIO_MCP_V2_OPEN: "true" }, studioFetch());
  try {
    assert.deepEqual(await names(nobody.base), TODAY, "switched on but not open: a customer who is not a tester sees no change");
    for (const base of [testers.base, open.base]) {
      const list = await names(base);
      assert.deepEqual(list.slice(0, TODAY.length), TODAY, "the old tools first, unchanged");
      const added = list.slice(TODAY.length);
      for (const t of V2_TOOLS) assert.equal(added.includes(t.def.name), t.open === null || t.open === "clips" || t.open === "captions", `${t.def.name} (open: ${t.open})`);
      assert.deepEqual((await names(base, "?tools=make")).slice(TODAY.length), MAKE_TOOLS.map((t) => t.def.name));
    }
  } finally { testers.close(); nobody.close(); open.close(); }
  assert.deepEqual([...groupsOf("clips, ADS,bogus")], ["clips", "ads"]); assert.equal(groupsOf("").size, 6); assert.equal(groupsOf("bogus").size, 6);
  assert.equal(clientOf("chatgpt"), "chatgpt"); assert.equal(clientOf(undefined), "claude"); assert.equal(clientOf("cursor"), "other");
  // admins see every feature before it opens (the Studio's own routes then decide), without reading the open map
  const calls: string[] = [];
  const admin = await listV2(async (_m, p) => { calls.push(p); return { status: 200, json: { tools: {} } }; }, { admin: true, groups: groupsOf("") });
  assert.equal(admin.length, V2_TOOLS.length); assert.deepEqual(calls, []);
});

test("v2: every tool is well formed for both directories (title, three hints, short name, no supplier named)", () => {
  const seen = new Set<string>();
  for (const t of V2_TOOLS) {
    const d = t.def; assert.ok(!seen.has(d.name), `duplicate ${d.name}`); seen.add(d.name);
    assert.match(d.name, /^clone8_[a-z0-9_]+$/); assert.ok(d.name.length <= 64); assert.ok(d.title.length > 2, d.name);
    for (const h of ["readOnlyHint", "destructiveHint", "openWorldHint"]) assert.equal(typeof (d.annotations as any)[h], "boolean", `${d.name} ${h}`);
    assert.doesNotMatch(`${d.title} ${d.description} ${JSON.stringify(d.inputSchema)}`, /higgsfield|\bfal\b|seedance|kling|seedream|wan 3|minimax|elevenlabs|replicate|runway|zernio/i, d.name);
    assert.ok(!TODAY.includes(d.name), `${d.name} must not shadow a live tool`);
  }
});

test("v2: ChatGPT never gets a pricing or checkout link, from new tools or old ones", async () => {
  const chat = { client: "chatgpt" as const }, claude = { client: "claude" as const };
  const short = { status: 402, json: { error: "insufficient_credits", needed: 90, balance: 10 } };
  assert.match(refusal(short, claude).content[0].text, /app\.clone8\.io\/#studio\/pricing/);
  assert.doesNotMatch(refusal(short, chat).content[0].text, /https?:\/\//);
  const old = { content: [{ type: "text", text: "Not enough credits: this needs 90, the balance is 10. More credits: https://app.clone8.io/#studio/pricing" }] };
  assert.equal(chatgptSafe(old).content[0].text, "Not enough credits: this needs 90, the balance is 10. They can top up or pick a plan in their Clone8 account on clone8.io");
  const s = await serve({ ...ON, STUDIO_MCP_V2: "true", STUDIO_MCP_V2_OPEN: "true" }, studioFetch());
  try {
    const r = await rpc(s.base, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "clone8_make_story", arguments: { topic: "How do bees make honey?" } } }, "?client=chatgpt");
    assert.doesNotMatch(JSON.stringify(r.result.content), /#studio\/pricing/);
    assert.match(r.result.content[0].text, /Not enough credits/);
  } finally { s.close(); }
});

test("v2: priceOrStart prices without confirm, starts only with confirm: true, and names the tool for the admin's counts", async () => {
  const calls: { method: string; path: string; body?: any; headers?: any }[] = [];
  const call: StudioCall = async (method, path, body, o) => {
    calls.push({ method, path, body, headers: o?.headers });
    if (path === "/api/studio/me") return { status: 200, json: { active: true, balance: 500 } };
    if (path === "/api/studio/quote") return { status: 200, json: { credits: 90, summary: "8 clips" } };
    if (path === "/api/studio/jobs") return { status: 201, json: { job: { id: "11111111-2222-3333-4444-555555555555" } } };
    return { status: 404, json: {} };
  };
  const req = { tool: "clips", asset_id: null, options: { url: "https://youtu.be/x" } }, ctx = { client: "claude" as const };
  for (const confirm of [undefined, false, "yes", 1]) {
    const r = await priceOrStart(call, req, confirm, ctx, { page: "clips", feature: "clone8_make_clips" });
    assert.equal(r.structuredContent?.started, false); assert.match(r.content[0].text, /8 clips: 90 credits \(balance 500\)\. Nothing has been spent/);
  }
  assert.ok(!calls.some((c) => c.path === "/api/studio/jobs"));
  const r = await priceOrStart(call, req, true, ctx, { page: "clips", feature: "clone8_make_clips" });
  assert.equal(r.structuredContent?.started, true);
  const job = calls.find((c) => c.path === "/api/studio/jobs")!;
  assert.deepEqual(job.body, req, "the same body that was priced"); assert.equal(job.headers["x-clone8-feature"], "clone8_make_clips");
  // no plan: the price and the way to a plan, never a start
  const planless: StudioCall = async (m, p, b, o) => (p === "/api/studio/me" ? { status: 200, json: { active: false, balance: 0 } } : call(m, p, b, o));
  const n = calls.length; const p = await priceOrStart(planless, req, true, ctx, { page: "clips", feature: "clone8_make_clips" });
  assert.equal(p.structuredContent?.needs_plan, true); assert.ok(!calls.slice(n).some((c) => c.path === "/api/studio/jobs"));
});

test("v2: clone8_features lists only open features; uploads go through the website's own upload routes", async () => {
  const tool = (n: string) => MAKE_TOOLS.find((t) => t.def.name === n)!;
  const ctx = { client: "claude" as const };
  const calls: { path: string; body?: any }[] = [];
  const call: StudioCall = async (_m, path, body) => {
    calls.push({ path, body });
    if (path === "/api/studio/plans") return { status: 200, json: { tools: { clips: true, shorts: true, drama: false } } };
    if (path === "/api/studio/assets/upload-url") return { status: 200, json: { asset_id: "11111111-2222-3333-4444-555555555555", path: "u1/11111111-2222-3333-4444-555555555555.mp4", token: "tok/en", bucket: "studio-uploads" } };
    if (path.endsWith("/complete")) return (body as any)?.probe?.duration === 12.5 ? { status: 200, json: { asset: { id: "11111111-2222-3333-4444-555555555555", kind: "video", name: "take 1.mp4" } } } : { status: 409, json: { error: "upload_missing" } };
    return { status: 404, json: {} };
  };
  const f = await tool("clone8_features").run({}, call, ctx);
  assert.match(f.content[0].text, /^Clips: /m); assert.match(f.content[0].text, /^AI Shorts: /m); assert.doesNotMatch(f.content[0].text, /Cliffhanger/);
  const prev = process.env.SUPABASE_URL; process.env.SUPABASE_URL = "https://proj.supabase.co/";
  try {
    assert.equal((await tool("clone8_upload_link").run({ name: "notes.pdf", bytes: 5 }, call, ctx)).isError, true);
    const u = await tool("clone8_upload_link").run({ name: "take 1.mp4", bytes: 12345678, path: "/Users/me/it's here/take 1.mp4" }, call, ctx);
    assert.deepEqual(calls.find((c) => c.path === "/api/studio/assets/upload-url")!.body, { name: "take 1.mp4", size: 12345678, type: "video/mp4" }, "the website uploader's own request");
    assert.equal(u.structuredContent?.upload_url, "https://proj.supabase.co/storage/v1/object/upload/sign/studio-uploads/u1/11111111-2222-3333-4444-555555555555.mp4?token=tok%2Fen");
    assert.match(String(u.structuredContent?.command), /--data-binary @'\/Users\/me\/it'\\''s here\/take 1\.mp4'/, "the path is quoted safely for the shell");
  } finally { process.env.SUPABASE_URL = prev; }
  assert.equal((await tool("clone8_upload_done").run({ asset_id: "11111111-2222-3333-4444-555555555555" }, call, ctx)).structuredContent?.error, "upload_missing");
  const done = await tool("clone8_upload_done").run({ asset_id: "11111111-2222-3333-4444-555555555555", seconds: 12.5 }, call, ctx);
  assert.equal(done.structuredContent?.kind, "video");
});

test("v2: connector jobs carry the OAuth app and the v2 tool; website jobs carry nothing new", () => {
  const req = (auth: any, h: Record<string, string> = {}) => ({ auth, header: (n: string) => h[n.toLowerCase()] });
  assert.deepEqual(connectorStamp(req({ user_id: "u" }, { "x-clone8-feature": "clone8_make_clips" })), {}, "a website run: the header is ignored");
  assert.deepEqual(connectorStamp(req({ user_id: "u", client_id: "c1" }, { "x-clone8-feature": "clone8_make_clips" })), { via_client: "c1", mcp_feature: "clone8_make_clips" });
  assert.deepEqual(connectorStamp(req({ user_id: "u", client_id: "c1" }, { "x-clone8-feature": "drop table" })), { via_client: "c1" });
});

test("v2: the Integrations page opens only with its own switch and the feature tools both open", () => {
  assert.equal(toolsEnabled({}).integrations, false);
  assert.equal(toolsEnabled({ STUDIO_INTEGRATIONS_OPEN: "true" }).integrations, false, "the page promises tools that are not open");
  assert.equal(toolsEnabled({ STUDIO_INTEGRATIONS_OPEN: "true", STUDIO_MCP_V2: "true" }).integrations, false);
  assert.equal(toolsEnabled({ STUDIO_INTEGRATIONS_OPEN: "true", STUDIO_MCP_V2: "true", STUDIO_MCP_V2_OPEN: "true" }).integrations, true);
});
