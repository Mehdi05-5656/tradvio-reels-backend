import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { writeFile } from "node:fs/promises";
import { accountAccess } from "../src/account-access.js";
import { COSTS, PLANS } from "../src/studio.js";
import { buildSystemPrompt, PRESET_CHARACTERS } from "../src/studio-knowledge.js";
import { checkChatRate, CHAT_MAX_TOKENS, CUT_OFF_REPLY, storyStep, chatParams, mergeMessages, pricePlan, runTurn, startRun, advanceRun, importLink, linkPlatform, linkVideoKey, findMediaUrl, registerAssistant, startAssistantLoop, TOOLS, AssistantError, expectedOutput, readAnthropicStream, compactIfNeeded, needsCompaction, hydrateChoices, titleIfNeeded, COMPACT_AFTER, KEEP_RAW, MEMORY_LIMIT, type Conversation, type TurnEvent } from "../src/studio-assistant.js";
import { validateParams } from "../src/studio-instruments.js";
import { rankCharacters, characterIdsOf } from "../src/studio-character-library.js";
import { templateFromPlan, instantiate, createAutomation, runAutomation, registerAutomations, applyAnswers, isEachRun, cleanGiven, settlePeople } from "../src/studio-automations.js";

const ANN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", VID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", CAT = "dddddddd-dddd-4ddd-8ddd-dddddddddddd", CONVO = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ENV: Record<string, string | undefined> = { HIGGSFIELD_API_KEY: "id:secret", STUDIO_INSTRUMENTS_ENABLED: "true", STUDIO_BLUEPRINT_ENABLED: "true", STUDIO_RECAST_FULL_ENABLED: "true", ANTHROPIC_API_KEY: "sk-test", SCRAPECREATORS_API_KEY: "sc-test" };
const STYLES = [{ id: "11111111-1111-4111-8111-111111111111", name: "Anime", preview_url: null }, { id: "22222222-2222-4222-8222-222222222222", name: "Clay", preview_url: null }];
const video = { id: VID, user_id: ANN, kind: "video", name: "podcast.mp4", object_key: `${ANN}/${VID}.mp4`, bytes: 1000, status: "ready", probe: { duration: 12.2 } };
const cat = { id: CAT, user_id: ANN, kind: "image", name: "Orange cat.jpg", object_key: `${ANN}/${CAT}.jpg`, bytes: 100, status: "ready", probe: { character: true, mode: "animal", prompt: "an orange cat" } };

// A small in-memory Supabase stand-in with storage: filters by eq/in/neq/gte, records writes and rpc calls.
function fakeSb(tables: Record<string, any[]>, rpc: (name: string, args: any) => { data: any; error: any } = () => ({ data: null, error: null })) {
  const writes: any[] = [], calls: any[] = [], uploads: any[] = [];
  const sb: any = {
    writes, calls, uploads, tables,
    rpc: async (name: string, args: any) => { calls.push({ name, args }); return rpc(name, args); },
    storage: { from: (bucket: string) => ({
      upload: async (key: string, bytes: any, o: any) => { uploads.push({ bucket, key, bytes: bytes.length, type: o?.contentType }); return { data: { path: key }, error: null }; },
      download: async (key: string) => ({ data: { arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer }, error: null }),
      createSignedUrl: async (k: string, _e: number, o?: any) => ({ data: { signedUrl: `https://signed/${k}${o?.download ? `?download=${encodeURIComponent(o.download)}` : ""}` }, error: null }),
      createSignedUrls: async (ks: string[]) => ({ data: ks.map((k) => ({ path: k, signedUrl: `https://signed/${k}` })), error: null }),
    }) },
    from(table: string) {
      let rows = () => tables[table] ?? [];
      const filters: ((r: any) => boolean)[] = [];
      let single = false, maybe = false, pending: any = null, head = false;
      const q: any = {
        select(_c?: any, o?: any) { if (o?.head) head = true; return q; }, order() { return q; }, limit() { return q; },
        eq(k: string, v: any) { filters.push((r) => r[k] === v); return q; },
        neq(k: string, v: any) { filters.push((r) => r[k] !== v); return q; },
        gte(k: string, v: any) { filters.push((r) => r[k] >= v); return q; },
        // the posting allowance asks for posts going out from a day on: scheduled ones by their time, others by creation
        or(expr: string) { const from = expr.match(/schedule_at\.gte\.([^,]+),/)?.[1]; if (from) filters.push((r) => (r.schedule_at ? r.schedule_at >= from : r.created_at >= from)); return q; },
        in(k: string, v: any[]) { filters.push((r) => v.includes(r[k])); return q; },
        ilike(k: string, pat: string) { const re = new RegExp(`^${pat.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*").replace(/_/g, ".")}$`, "i"); filters.push((r) => re.test(String(r[k] ?? ""))); return q; },
        like(k: string, pat: string) { const [col, field] = k.split("->>"), want = pat.replace(/\\(.)/g, "$1").replace(/^%|%$/g, ""); filters.push((r) => String((field ? r[col]?.[field] : r[col]) ?? "").includes(want)); return q; },
        maybeSingle() { maybe = true; return q; }, single() { single = true; return q; },
        insert(v: any) { pending = { table, op: "insert", v }; rows = () => (Array.isArray(v) ? v : [v]); return q; },
        update(v: any) { pending = { table, op: "update", v }; return q; },
        upsert(v: any) { pending = { table, op: "upsert", v }; return q; },
        delete() { pending = { table, op: "delete" }; return q; },
        then(resolve: any, reject: any) {
          if (pending) {
            writes.push({ ...pending, filters: filters.length });
            if (pending.op === "delete") { const hit = (tables[table] ?? []).filter((r) => filters.every((f) => f(r))); tables[table] = (tables[table] ?? []).filter((r) => !hit.includes(r)); rows = () => []; filters.length = 0; }
            if (pending.op === "insert" && table === "studio_assistant_memory") { if ((tables[table] ?? []).some((r) => r.note.toLowerCase() === pending.v.note.toLowerCase())) return Promise.resolve({ data: null, error: { code: "23505", message: "duplicate key value violates unique constraint" } }).then(resolve, reject); const v = { id: `note-${(tables[table] ?? []).length + 1}`, created_at: "2026-10-29T00:00:00Z", ...pending.v }; (tables[table] ??= []).push(v); rows = () => [v]; }
            else if (pending.op === "insert" && table === "studio_automations") { const v = { id: `a${(tables[table] ?? []).length + 1}aaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa`, runs: 0, last_run_at: null, description: null, created_at: "2026-10-29T00:00:00Z", updated_at: "2026-10-29T00:00:00Z", ...pending.v }; (tables[table] ??= []).push(v); rows = () => [v]; }
            else if (pending.op === "insert" && table === "studio_social_posts") { const v = { id: `post${(tables[table] ?? []).length + 1}-0000-4000-8000-000000000000`, results: [], error: null, provider_post_id: null, created_at: "2026-10-30T00:00:00Z", updated_at: "2026-10-30T00:00:00Z", ...pending.v }; (tables[table] ??= []).push(v); rows = () => [v]; }
            else if (pending.op === "insert") { const v = { id: CONVO, title: "New chat", status: "open", messages: [], plan: null, run: null, summary: null, summary_through: 0, created_at: "2026-10-29T00:00:00Z", updated_at: "2026-10-29T00:00:00Z", ...pending.v }; (tables[table] ??= []).push(v); rows = () => [v]; }
            if (pending.op === "upsert") { const t = (tables[table] ??= []); const hit = t.find((r) => r.user_id === pending.v.user_id); if (hit) Object.assign(hit, pending.v); else t.push({ ...pending.v }); rows = () => [hit ?? pending.v]; }
            if (pending.op === "update") { const hit = (tables[table] ?? []).filter((r) => filters.every((f) => f(r))); for (const r of hit) Object.assign(r, pending.v); rows = () => hit; filters.length = 0; }
          }
          const out = rows().filter((r) => filters.every((f) => f(r)));
          const data = head ? null : single || maybe ? (out[0] ?? null) : out;
          return Promise.resolve({ data, error: single && !out.length ? { message: "no rows" } : null, count: head ? out.length : null }).then(resolve, reject);
        },
      };
      return q;
    },
  };
  return sb;
}
const baseTables = () => ({ studio_assets: [video, cat], studio_customers: [{ user_id: ANN, plan_id: "creator", status: "active", parallel_jobs: 2 }], studio_jobs: [] as any[], studio_conversations: [] as any[], studio_assistant_memory: [] as any[], studio_automations: [] as any[] });
const rpcs = (tables: Record<string, any[]>) => (name: string, args: any) => {
  if (name === "studio_balance") return { data: 5000, error: null };
  if (name === "studio_create_job") { const j = { id: `job-${tables.studio_jobs.length + 1}`, user_id: ANN, tool: args.p_tool, status: "queued", asset_id: args.p_asset, options: args.p_options, credits_reserved: args.p_credits, outputs: [], progress: {}, created_at: "2026-10-29T00:00:00Z" }; tables.studio_jobs.push(j); return { data: j, error: null }; }
  if (name === "studio_cancel") return { data: null, error: null };
  return { data: null, error: null };
};
/** The system prompt as sent: the shared block and the personal block, joined. */
const sysText = (s: any) => (Array.isArray(s) ? s.map((b: any) => b.text).join("\n") : String(s));
const convo = (over: Partial<Conversation> = {}): Conversation => ({ id: CONVO, user_id: ANN, title: "New chat", status: "open", messages: [], plan: null, run: null, created_at: "2026-10-29T00:00:00Z", updated_at: "2026-10-29T00:00:00Z", ...over });
/** A Claude stand-in: answers each call from a script of replies; records what it was asked. */
function fakeClaude(replies: any[], scrape?: (url: string) => any) {
  const asked: any[] = [];
  const fetchFn: any = async (url: string, init: any) => {
    if (url.startsWith("https://api.anthropic.com")) { const body = JSON.parse(init.body); asked.push(body); const r = replies.shift(); if (!r) return new Response(JSON.stringify({ error: "script ran out" }), { status: 500 }); if (body.stream) return new Response(sse(r), { status: 200, headers: { "content-type": "text/event-stream" } }); return new Response(JSON.stringify(r), { status: 200 }); }
    if (url.startsWith("https://api.scrapecreators.com")) return new Response(JSON.stringify(scrape ? scrape(url) : {}), { status: 200 });
    if (url.startsWith("https://cdn.example/")) return new Response(new Uint8Array(2048), { status: 200 });
    if (url.startsWith("https://api.higgsfield.ai/estimate/")) return new Response(JSON.stringify({ usd: 0.4 }), { status: 200 });
    throw new Error(`unexpected fetch ${url}`);
  };
  return { fetchFn, asked };
}
/** A scripted reply as Anthropic's event stream: text in two deltas, tool input as partial JSON. */
function sse(reply: any): string {
  const ev = (event: string, data: any) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  let out = ev("message_start", { message: { id: "msg_1", role: "assistant" } });
  (reply.content ?? []).forEach((b: any, i: number) => {
    if (b.type === "text") { out += ev("content_block_start", { index: i, content_block: { type: "text", text: "" } }); const half = Math.ceil(b.text.length / 2); out += ev("content_block_delta", { index: i, delta: { type: "text_delta", text: b.text.slice(0, half) } }); out += ev("content_block_delta", { index: i, delta: { type: "text_delta", text: b.text.slice(half) } }); }
    else { out += ev("content_block_start", { index: i, content_block: { type: "tool_use", id: b.id, name: b.name, input: {} } }); const j = JSON.stringify(b.input); out += ev("content_block_delta", { index: i, delta: { type: "input_json_delta", partial_json: j.slice(0, 7) } }); out += ev("content_block_delta", { index: i, delta: { type: "input_json_delta", partial_json: j.slice(7) } }); }
    out += ev("content_block_stop", { index: i });
  });
  out += ev("message_delta", { delta: { stop_reason: reply.stop_reason }, usage: { output_tokens: 10 } }) + ev("message_stop", {});
  return out;
}
const textReply = (text: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text }] });
const toolReply = (name: string, input: any, text?: string) => ({ stop_reason: "tool_use", content: [...(text ? [{ type: "text", text }] : []), { type: "tool_use", id: "tu_1", name, input }] });
const deps = (fetchFn: any, over: any = {}) => ({ retryMs: 0, fetch: fetchFn, env: ENV, log: () => {}, styles: async () => STYLES, probeSeconds: async () => 7.5, poster: async (_v: string, target: string) => { await writeFile(target, new Uint8Array([0xff, 0xd8])); }, ...over });
const ctxFor = (sb: any) => ({ sb, u: ANN, env: ENV, assets: new Map([[VID, video], [CAT, cat]]), styles: STYLES, deps: deps(fakeClaude([]).fetchFn), tools: { blueprint: true, recast: true, recast_full: true, swap: true, restyle: true, trend: true, character: true, instrument: true, assistant: true } });

test("the system prompt teaches the tools, prices, library and rules, and never the Blueprint method or keys", () => {
  const p = buildSystemPrompt({ tools: ctxFor(null).tools, costs: COSTS, plans: PLANS, env: ENV, styles: STYLES, today: "2026-10-29",
    user: { plan: "creator", status: "active", balance: 5000, parallel_jobs: 2, assets: [{ id: VID, kind: "video", name: "podcast.mp4", seconds: 12.2 }, { id: CAT, kind: "image", name: "Orange cat.jpg", seconds: null, character: true, prompt: "an orange cat" }], recent_jobs: [] } });
  for (const must of ["Blueprint", "Recast", "Swap", "Styles", "Trends", "Characters", "Instruments", "fetch_link", "propose_plan", "Anime, Clay", "Balance: 5000", "podcast.mp4", "made character: an orange cat", `${COSTS.blueprint_copy} credits a copy`, "z-image/turbo", "Never describe how Blueprint", "celebrity"]) assert.ok(p.includes(must), `missing ${must}`);
  const prose = p.slice(0, p.indexOf("INSTRUMENTS (id"));
  for (const never of ["sk-test", "id:secret", "crop", "speed", "frame rate", "metadata", "Higgsfield", "ScrapeCreators", "margin", "Anthropic", "Claude"]) assert.ok(!prose.toLowerCase().includes(never.toLowerCase()), `leaks ${never}`);
  assert.ok(!p.includes("sk-test") && !p.includes("id:secret"));
  assert.match(p, /never say an id, a vendor or a provider/);
  assert.ok(PRESET_CHARACTERS.every((c) => p.includes(c.name)));
  assert.equal(TOOLS.map((t) => t.name).join(","), "propose_plan,search_library,fetch_link,list_account,import_account_posts,request_video,choose_people,choose_characters,preview_voices,preview_characters,open_tool,offer_post,save_automation,remember");
});

test("plans are priced step by step: concrete sources through the Studio quote, chained steps estimated and flagged", async () => {
  const ctx = ctxFor(fakeSb(baseTables()));
  const plan = await pricePlan(ctx as any, { title: "Cat podcast, ten originals", steps: [
    { tool: "swap", label: "Make the host a cat", source: VID, options: { model: "light", character_asset_id: CAT, prompt: "keep the mic" } },
    { tool: "blueprint", label: "Ten originals", source: "$1", options: { copies: 10 } },
  ] });
  assert.equal(plan.steps.length, 2);
  assert.equal(plan.steps[0].credits, 13 * COSTS.recast_light_second, "12.2 s rounds to 13 billable seconds");
  assert.equal(plan.steps[0].estimate, false);
  assert.deepEqual(plan.steps[0].options.character_asset_id, CAT);
  assert.equal(plan.steps[1].source, "$1");
  assert.equal(plan.steps[1].credits, 10 * COSTS.blueprint_copy);
  assert.equal(plan.steps[1].estimate, true, "a step on a future output is an estimate");
  assert.equal(plan.total_credits, 13 * COSTS.recast_light_second + 10 * COSTS.blueprint_copy);
  assert.equal(plan.estimate, true);
  assert.equal(plan.status, "proposed");
  // a made character from a character step, by reference, then a preset by name
  const p2 = await pricePlan(ctx as any, { title: "New face", steps: [
    { tool: "character", label: "Make a fox", options: { mode: "animal", prompt: "a red fox in a hoodie" } },
    { tool: "recast", label: "Recast as the fox", source: VID, options: { model: "full", character_asset_id: "$1" } },
    { tool: "trend", label: "Noah does the dance", options: { trend_id: "dance-headphones", model: "light", character: "Noah" } },
  ] });
  assert.equal(p2.steps[0].output, "image");
  assert.equal(p2.steps[0].credits, COSTS.character_image);
  assert.equal(p2.steps[1].options.character_asset_id, "$1");
  assert.equal(p2.steps[1].estimate, true);
  assert.equal(p2.steps[2].options.character, "noah");
  assert.equal(p2.steps[2].estimate, false);
  // instruments: concrete inputs are estimated live; a "$N" input falls back to the list price
  const p3 = await pricePlan(ctx as any, { title: "Animate", steps: [
    { tool: "instrument", label: "A fox picture", options: { endpoint: "z-image/turbo", params: { prompt: "a fox" } } },
    { tool: "instrument", label: "Make it move", options: { endpoint: "wan/v2.7/image-to-video", params: { prompt: "the fox turns", duration: 5 }, inputs: { image_url: "$1" } } },
  ] });
  assert.equal(p3.steps[0].output, "image");
  assert.ok(p3.steps[0].credits > 0);
  assert.equal(p3.steps[1].estimate, true);
  assert.deepEqual(p3.steps[1].options.inputs, { image_url: "$1" });
  assert.ok(p3.steps[1].credits > 0, "list price for Wan image-to-video");
});

test("plans the model gets wrong are refused with a reason it can act on", async () => {
  const ctx = ctxFor(fakeSb(baseTables()));
  const bad = async (steps: any[], code: string, re: RegExp) => { await assert.rejects(pricePlan(ctx as any, { title: "x", steps }), (e: any) => { assert.ok(e instanceof AssistantError); assert.equal(e.code, code); assert.match(e.message, re); return true; }); };
  await bad([{ tool: "blueprint", label: "x", source: "$2", options: { copies: 1 } }, { tool: "blueprint", label: "y", source: VID, options: { copies: 1 } }], "plan_invalid", /comes later/);
  await bad([{ tool: "character", label: "x", options: { mode: "animal", prompt: "a fox" } }, { tool: "blueprint", label: "y", source: "$1", options: { copies: 1 } }], "plan_invalid", /makes a image|needs a video/);
  await bad([{ tool: "blueprint", label: "x", source: CAT, options: { copies: 1 } }], "plan_invalid", /is a image/);
  await bad([{ tool: "restyle", label: "x", source: VID, options: { style_name: "Watercolour" } }], "plan_invalid", /Styles: Anime, Clay/);
  await bad([{ tool: "recast", label: "x", source: VID, options: { model: "light", character: "Tom Cruise" } }], "plan_invalid", /no character called/);
  await bad([{ tool: "swap", label: "x", source: "99999999-9999-4999-8999-999999999999", options: { character: "noah" } }], "plan_invalid", /no file with id/);
  await bad([{ tool: "instrument", label: "x", options: { endpoint: "nope/model" } }], "plan_invalid", /not offered/);
  await bad([], "plan_invalid", /at least one step/);
  const closed = { ...ctx, tools: { ...ctx.tools, blueprint: false } };
  await assert.rejects(pricePlan(closed as any, { title: "x", steps: [{ tool: "blueprint", label: "x", source: VID, options: { copies: 1 } }] }), (e: any) => e.code === "plan_invalid" && /not taking jobs/.test(e.message));
  assert.deepEqual(expectedOutput("character", {}, null), { output: "image", seconds: null });
  assert.deepEqual(expectedOutput("trend", { trend_id: "dance-headphones" }, null).output, "video");
});

test("a turn: the model proposes a plan through the tool, the plan is priced and saved with the reply", async () => {
  const tables = baseTables(); const sb = fakeSb(tables, rpcs(tables));
  const { fetchFn, asked } = fakeClaude([
    toolReply("propose_plan", { title: "Cat podcast, ten originals", steps: [{ tool: "swap", label: "Host becomes the cat", source: VID, options: { model: "light", character_asset_id: CAT } }, { tool: "blueprint", label: "Ten originals", source: "$1", options: { copies: 10 } }] }),
    textReply("The host becomes your orange cat, then Blueprint makes ten originals of that video. Confirm in the card to start."),
  ]);
  const c = convo(); tables.studio_conversations.push(c);
  const out = await runTurn(sb, deps(fetchFn), c, { text: "turn this podcast into a cat video and make ten originals of it", attachments: [{ asset_id: VID, name: "podcast.mp4", kind: "video", seconds: 12.2 }], links: [] });
  assert.equal(out.messages.length, 2);
  assert.equal(out.messages[0].role, "user");
  assert.equal(out.messages[1].role, "assistant");
  assert.match(out.messages[1].text, /Confirm in the card/);
  assert.equal(out.messages[1].plan_id, out.plan!.id);
  assert.equal(out.plan!.steps.length, 2);
  assert.equal(out.plan!.total_credits, 13 * COSTS.recast_light_second + 10 * COSTS.blueprint_copy);
  assert.equal(out.title, "Cat podcast, ten originals", "the plan names the chat");
  // the model saw the library and the attachment, and got the priced plan back as the tool result
  assert.equal(asked.length, 2);
  assert.match(sysText(asked[0].system), /podcast\.mp4/);
  assert.match(asked[0].messages[0].content, /Attached: "podcast.mp4" \(video, 12 s\)/);
  const result = JSON.parse(asked[1].messages[2].content[0].content);
  assert.equal(result.ok, true);
  assert.equal(result.plan.total_credits, out.plan!.total_credits);
  assert.equal(asked[0].model, "claude-sonnet-5-5");
  assert.ok(!("temperature" in asked[0]), "the API rejects temperature for this model");
  assert.ok(sb.writes.some((w: any) => w.table === "studio_conversations" && w.op === "update" && w.v.plan?.id === out.plan!.id));
});

test("a turn with a bad plan: the tool refuses, the model reads the reason and answers in words; no plan is kept", async () => {
  const tables = baseTables(); const sb = fakeSb(tables, rpcs(tables));
  const { fetchFn, asked } = fakeClaude([
    toolReply("propose_plan", { title: "x", steps: [{ tool: "restyle", label: "x", source: VID, options: { style_name: "Watercolour" } }] }),
    textReply("We do not have a watercolour style. Anime or Clay?"),
  ]);
  const c = convo(); tables.studio_conversations.push(c);
  const out = await runTurn(sb, deps(fetchFn), c, { text: "restyle it in watercolour", attachments: [], links: [] });
  assert.equal(out.plan, null);
  assert.match(out.messages[1].text, /Anime or Clay/);
  const result = JSON.parse(asked[1].messages[2].content[0].content);
  assert.equal(result.ok, false); assert.equal(result.error, "plan_invalid"); assert.match(result.detail, /Styles: Anime, Clay/);
});

test("the assistant is unavailable without a Claude key, and a Claude outage is a 503 not a crash", async () => {
  const tables = baseTables(); const sb = fakeSb(tables, rpcs(tables));
  const c = convo(); tables.studio_conversations.push(c);
  await assert.rejects(runTurn(sb, deps(fakeClaude([]).fetchFn, { env: { ...ENV, ANTHROPIC_API_KEY: undefined } }), c, { text: "hi", attachments: [], links: [] }), (e: any) => e.code === "assistant_unavailable" && e.status === 503);
  const down: any = async (url: string) => new Response("overloaded", { status: 529 });
  await assert.rejects(runTurn(sb, deps(down), c, { text: "hi", attachments: [], links: [] }), (e: any) => e.code === "assistant_unavailable" && e.status === 503);
});

test("links: TikTok and Instagram are fetched into the library as ready video assets; YouTube and others are declined", async () => {
  assert.equal(linkPlatform("https://www.tiktok.com/@cat/video/7301"), "tiktok");
  assert.equal(linkPlatform("https://vm.tiktok.com/ZMabc/"), "tiktok");
  assert.equal(linkPlatform("https://www.instagram.com/reel/C1x/"), "instagram");
  assert.equal(linkPlatform("https://youtu.be/dQw4w9WgXcQ"), "youtube");
  assert.equal(linkPlatform("https://evil.example/tiktok.com"), null);
  assert.equal(linkPlatform("not a url"), null);
  assert.equal(findMediaUrl({ video: { play_addr: "https://cdn.example/a.mp4" }, download_url: "https://cdn.example/dl.mp4", thumb: "https://cdn.example/t.jpg" }), "https://cdn.example/dl.mp4");
  assert.equal(findMediaUrl({ data: { items: [{ video_versions: [{ url: "https://cdn.example/v1.mp4?x=1" }] }] } }), "https://cdn.example/v1.mp4?x=1");
  assert.equal(findMediaUrl({ title: "no media here" }), null);
  const tables = baseTables(); const sb = fakeSb(tables, rpcs(tables));
  const { fetchFn } = fakeClaude([], () => ({ title: "my cat driving", download_url: "https://cdn.example/dl.mp4" }));
  const a = await importLink(sb, deps(fetchFn), ANN, "https://www.tiktok.com/@cat/video/7301");
  assert.equal(a.kind, "video"); assert.equal(a.name, "my cat driving.mp4"); assert.equal(a.seconds, 7.5);
  const bare = await importLink(sb, deps(fakeClaude([], () => ({ download_url: "https://cdn.example/dl.mp4" })).fetchFn), ANN, "https://www.tiktok.com/@osamas0ns/video/7692");
  assert.equal(bare.name, "TikTok @osamas0ns.mp4", "no caption: the account handle names the clip");
  const row = tables.studio_assets.find((r) => r.id === a.asset_id);
  assert.ok(row); assert.equal(row.status, "ready"); assert.equal(row.probe.source, "tiktok"); assert.equal(row.probe.duration, 7.5); assert.equal(row.probe.poster_key, `${ANN}/assets/${a.asset_id}.jpg`);
  assert.deepEqual(sb.uploads.slice(0, 2).map((u: any) => u.bucket), ["studio-uploads", "studio-outputs"]);
  // YouTube: metadata from the service (title, length), the file from the injected downloader; too long is refused before any download
  let downloaded: string[] = [];
  const yt = fakeClaude([], () => ({ title: "How I edit #shorts", durationMs: 42_000 })).fetchFn;
  const dl = async (url: string, target: string, o: any) => { downloaded.push(url); assert.equal(o.maxSeconds, 600); await writeFile(target, Buffer.from("mp4")); return { title: "How I edit" }; };
  const y = await importLink(sb, deps(yt, { download: dl }), ANN, "https://youtube.com/shorts/dQw4w9WgXcQ");
  assert.equal(y.name, "How I edit.mp4"); assert.deepEqual(downloaded, ["https://youtube.com/shorts/dQw4w9WgXcQ"]);
  assert.equal(tables.studio_assets.find((r) => r.id === y.asset_id).probe.source, "youtube");
  const noTitle = await importLink(sb, deps(fakeClaude([], () => ({})).fetchFn, { download: async (_u: string, target: string) => { await writeFile(target, Buffer.from("mp4")); return { title: null }; } }), ANN, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(noTitle.name, "YouTube dQw4w9WgXcQ.mp4");
  downloaded = [];
  await assert.rejects(importLink(sb, deps(fakeClaude([], () => ({ title: "Long", durationMs: 45 * 60_000 })).fetchFn, { download: dl }), ANN, "https://youtu.be/dQw4w9WgXcQ"), (e: any) => e.code === "link_too_long");
  assert.deepEqual(downloaded, [], "nothing is downloaded for an over-long video");
  await assert.rejects(importLink(sb, deps(yt, { download: async () => { const { LinkError } = await import("../src/studio-youtube.js"); throw new LinkError("link_blocked", "bot check"); } }), ANN, "https://youtu.be/dQw4w9WgXcQ"), (e: any) => e.code === "link_blocked" && e.status === 400);
  await assert.rejects(importLink(sb, deps(fetchFn), ANN, "https://example.com/v.mp4"), (e: any) => e.code === "unsupported_link");
  const { fetchFn: empty } = fakeClaude([], () => ({ title: "nothing" }));
  await assert.rejects(importLink(sb, deps(empty), ANN, "https://www.instagram.com/reel/C1x/"), (e: any) => e.code === "link_no_media");
});

test("a turn with a link: the model calls fetch_link, the asset joins the message's attachments and the plan can use it", async () => {
  const tables = baseTables(); const sb = fakeSb(tables, rpcs(tables));
  const { fetchFn, asked } = fakeClaude([
    toolReply("fetch_link", { url: "https://www.tiktok.com/@cat/video/7301" }),
    { stop_reason: "tool_use", content: [{ type: "tool_use", id: "tu_2", name: "propose_plan", input: { title: "Five originals", steps: [{ tool: "blueprint", label: "Five originals", source: "FILL", options: { copies: 5 } }] } }] },
    textReply("Fetched it. Five originals for 5 credits each; confirm in the card."),
  ], () => ({ desc: "driving", download_url: "https://cdn.example/dl.mp4" }));
  // the second scripted call needs the asset id the first produced: patch it in when Claude is asked
  const patched: any = async (url: string, init: any) => {
    if (url.startsWith("https://api.anthropic.com") && asked.length === 1) { const body = JSON.parse(init.body); const r = JSON.parse(body.messages[2].content[0].content); const id = r.asset.asset_id; const reply = await fetchFn(url, init); const j = await reply.json(); j.content[0].input.steps[0].source = id; return new Response(JSON.stringify(j)); }
    return fetchFn(url, init);
  };
  const c = convo(); tables.studio_conversations.push(c);
  const out = await runTurn(sb, deps(patched), c, { text: "make 5 originals of this", attachments: [], links: ["https://www.tiktok.com/@cat/video/7301"] });
  assert.equal(out.messages[0].attachments!.length, 1);
  assert.equal(out.messages[0].attachments![0].name, "driving.mp4");
  assert.equal(out.plan!.steps[0].source, out.messages[0].attachments![0].asset_id);
  assert.equal(out.plan!.total_credits, 5 * COSTS.blueprint_copy);
});

test("a run: confirm starts step 1; when its job finishes the output is promoted and step 2 starts; the end is announced", async () => {
  const tables = baseTables(); const sb = fakeSb(tables, rpcs(tables));
  const ctx = ctxFor(sb);
  const plan = await pricePlan(ctx as any, { title: "Cat podcast, ten originals", steps: [
    { tool: "swap", label: "Host becomes the cat", source: VID, options: { model: "light", character_asset_id: CAT } },
    { tool: "blueprint", label: "Ten originals", source: "$1", options: { copies: 10 } },
  ] });
  const c = convo({ plan }); tables.studio_conversations.push(c);
  assert.throws(() => startRun(convo()), (e: any) => e.code === "no_plan");
  const run = startRun(c);
  assert.equal(c.plan!.status, "confirmed"); assert.equal(c.status, "running"); assert.equal(run.steps.length, 2);
  const d = deps(fakeClaude([]).fetchFn);
  // a stale copy (as a second advancer would hold) is refused and gets the live row back; it creates nothing
  const stale = { ...c, updated_at: "2020-01-01T00:00:00Z", run: JSON.parse(JSON.stringify(c.run)) };
  const got = await advanceRun(sb, d, stale);
  assert.equal(got.id, c.id); assert.equal(sb.calls.filter((x: any) => x.name === "studio_create_job").length, 0, "a lost claim creates no job");
  await advanceRun(sb, d, c);
  assert.equal(c.run!.steps[0].status, "queued"); assert.equal(c.run!.steps[0].job_id, "job-1");
  assert.equal(c.run!.steps[1].status, "waiting", "step 2 waits for step 1's file");
  const created = sb.calls.filter((x: any) => x.name === "studio_create_job");
  assert.equal(created.length, 1); assert.equal(created[0].args.p_tool, "swap"); assert.equal(created[0].args.p_asset, VID); assert.equal(created[0].args.p_credits, 13 * COSTS.recast_light_second);
  // nothing new while it renders
  tables.studio_jobs[0].status = "running";
  await advanceRun(sb, d, c);
  assert.equal(c.run!.steps[0].status, "running"); assert.equal(sb.calls.filter((x: any) => x.name === "studio_create_job").length, 1);
  // done: the swap's output becomes a library asset and the blueprint job is created on it, priced on the real file
  tables.studio_jobs[0].status = "done"; tables.studio_jobs[0].outputs = [{ index: 1, key: `${ANN}/job-1/01.mp4`, poster_key: `${ANN}/job-1/01.jpg`, kind: "video", duration: 12.0 }];
  await advanceRun(sb, d, c);
  assert.equal(c.run!.steps[0].status, "done"); assert.ok(c.run!.steps[0].asset_id);
  const promoted = tables.studio_assets.find((a) => a.id === c.run!.steps[0].asset_id);
  assert.ok(promoted); assert.equal(promoted.kind, "video"); assert.equal(promoted.status, "ready"); assert.equal(promoted.probe.duration, 12); assert.equal(promoted.probe.derived_from_job, "job-1"); assert.match(promoted.name, /Host becomes the cat · result\.mp4/);
  assert.equal(c.run!.steps[1].status, "queued"); assert.equal(c.run!.steps[1].job_id, "job-2");
  const second = sb.calls.filter((x: any) => x.name === "studio_create_job")[1];
  assert.equal(second.args.p_tool, "blueprint"); assert.equal(second.args.p_asset, promoted.id); assert.equal(second.args.p_credits, 10 * COSTS.blueprint_copy);
  tables.studio_jobs[1].status = "done"; tables.studio_jobs[1].outputs = [{ index: 1, key: `${ANN}/job-2/01.mp4` }];
  await advanceRun(sb, d, c);
  assert.equal(c.run!.status, "done"); assert.equal(c.status, "done");
  assert.match(c.messages[c.messages.length - 1].text, /2 steps are done/);
  assert.equal(c.run!.steps[1].asset_id, null, "a final output is not copied into the library twice");
});

test("a run stops when a step fails, when a slot is busy it waits, and when credits run short it says so", async () => {
  const tables = baseTables();
  let fail: string | null = null;
  const sb = fakeSb(tables, (name, args) => fail && name === "studio_create_job" ? { data: null, error: { message: fail } } : rpcs(tables)(name, args));
  const ctx = ctxFor(sb);
  const plan = await pricePlan(ctx as any, { title: "x", steps: [{ tool: "blueprint", label: "Three", source: VID, options: { copies: 3 } }, { tool: "recast", label: "Noah", source: "$1", options: { model: "light", character: "noah" } }] });
  const c = convo({ plan }); tables.studio_conversations.push(c); startRun(c);
  const d = deps(fakeClaude([]).fetchFn);
  fail = "too_many_jobs";
  await advanceRun(sb, d, c);
  assert.equal(c.run!.status, "running"); assert.equal(c.run!.steps[0].status, "waiting", "waits for a free slot");
  fail = null;
  await advanceRun(sb, d, c);
  assert.equal(c.run!.steps[0].status, "queued");
  tables.studio_jobs[0].status = "failed"; tables.studio_jobs[0].error_code = "render_failed";
  await advanceRun(sb, d, c);
  assert.equal(c.run!.status, "failed"); assert.equal(c.status, "failed"); assert.equal(c.run!.steps[0].status, "failed"); assert.equal(c.run!.steps[1].status, "skipped");
  assert.match(c.messages[c.messages.length - 1].text, /Step 1 \(Three\) did not finish: the renderer could not finish it\. .*try again/);
  // short on credits
  const t2 = baseTables(); const sb2 = fakeSb(t2, (name, args) => name === "studio_create_job" ? { data: null, error: { message: "insufficient_credits" } } : rpcs(t2)(name, args));
  const p2 = await pricePlan(ctxFor(sb2) as any, { title: "x", steps: [{ tool: "blueprint", label: "Fifty", source: VID, options: { copies: 50 } }] });
  const c2 = convo({ plan: p2 }); t2.studio_conversations.push(c2); startRun(c2);
  await advanceRun(sb2, d, c2);
  assert.equal(c2.run!.status, "failed"); assert.match(c2.messages[c2.messages.length - 1].text, /balance is short/);
  assert.equal(startAssistantLoop(() => sb2, { env: { ...ENV, ANTHROPIC_API_KEY: undefined } }), null, "no loop without the key");
});

async function serve(sb: any, fetchFn: any) {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { const u = req.headers["x-test-user"]; if (u) { req.auth = { user_id: u, email: "ann@synthetic.invalid" }; req.profile = { role: "user", user_id: u }; } next(); });
  app.use(accountAccess(() => sb));
  registerAssistant(app, () => sb, deps(fetchFn));
  registerAutomations(app, () => sb, deps(fetchFn));
  const server = app.listen(0); await new Promise((r) => server.once("listening", r));
  const port = (server.address() as any).port, base = `http://127.0.0.1:${port}`;
  const call = async (method: string, path: string, body?: any, headers: Record<string, string> = { "x-test-user": ANN }) => {
    const res = await fetch(base + path, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { call, port, close: () => new Promise((r) => server.close(r)) };
}

test("routes: create, message, confirm, read with hydrated jobs, cancel; strangers get 401 and empty messages 400", async () => {
  const tables = baseTables(); const sb = fakeSb(tables, rpcs(tables));
  const { fetchFn } = fakeClaude([
    toolReply("propose_plan", { title: "Five originals", steps: [{ tool: "blueprint", label: "Five originals", source: VID, options: { copies: 5 } }] }),
    textReply("Five originals for 25 credits. Confirm in the card."),
  ], () => ({ title: "linked clip", download_url: "https://cdn.example/dl.mp4" }));
  const s = await serve(sb, fetchFn);
  try {
    assert.equal((await s.call("GET", "/api/studio/assistant/conversations", undefined, {})).status, 401);
    const list0 = await s.call("GET", "/api/studio/assistant/conversations");
    assert.equal(list0.status, 200); assert.deepEqual(list0.body.conversations, []); assert.equal(list0.body.assistant, true);
    // a link brought into the library outside a chat, for the Automations page and the tool pages
    const linked = await s.call("POST", "/api/studio/links", { url: "https://www.tiktok.com/@cat/video/7301" });
    assert.equal(linked.status, 201, JSON.stringify(linked.body)); assert.equal(linked.body.asset.kind, "video"); assert.equal(linked.body.asset.status, "ready"); assert.ok(linked.body.asset.name.endsWith(".mp4"));
    const badLink = await s.call("POST", "/api/studio/links", { url: "https://example.com/v.mp4" });
    assert.equal(badLink.status, 400); assert.equal(badLink.body.error, "unsupported_link");
    assert.equal((await s.call("POST", "/api/studio/links", { url: "https://youtu.be/dQw4w9WgXcQ" }, {})).status, 401);
    const made = await s.call("POST", "/api/studio/assistant/conversations");
    assert.equal(made.status, 201); assert.equal(made.body.conversation.title, "New chat");
    const id = made.body.conversation.id;
    // without a plan a message is refused before any reply is written (a reply costs us); the dashboard opens the plans
    tables.studio_customers[0].status = "none";
    const refused = await s.call("POST", `/api/studio/assistant/conversations/${id}/messages`, { text: "five originals of my podcast" });
    assert.deepEqual([refused.status, refused.body.error], [402, "subscription_required"]);
    assert.equal((await s.call("POST", `/api/studio/assistant/conversations/${id}/confirm`, {})).status, 402);
    tables.studio_customers[0].status = "active";
    assert.equal((await s.call("POST", `/api/studio/assistant/conversations/${id}/messages`, { text: "   " })).body.error, "message_empty");
    const msg = await s.call("POST", `/api/studio/assistant/conversations/${id}/messages`, { text: "five originals of my podcast", attachments: [VID, "not-an-id"] });
    assert.equal(msg.status, 200, JSON.stringify(msg.body));
    assert.equal(msg.body.conversation.plan.total_credits, 5 * COSTS.blueprint_copy);
    assert.equal(msg.body.conversation.messages[0].attachments.length, 1);
    assert.equal((await s.call("POST", `/api/studio/assistant/conversations/${id}/confirm`, { plan_id: "stale" })).body.error, "plan_stale");
    const ok = await s.call("POST", `/api/studio/assistant/conversations/${id}/confirm`, { plan_id: msg.body.conversation.plan.id });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.conversation.status, "running"); assert.equal(ok.body.conversation.run.steps[0].status, "queued"); assert.equal(ok.body.conversation.jobs.length, 1); assert.equal(ok.body.conversation.jobs[0].tool, "blueprint");
    assert.equal((await s.call("POST", `/api/studio/assistant/conversations/${id}/confirm`)).body.error, "no_plan");
    tables.studio_jobs[0].status = "done"; tables.studio_jobs[0].outputs = [{ index: 1, key: `${ANN}/job-1/01.mp4`, poster_key: `${ANN}/job-1/01.jpg` }];
    const read = await s.call("GET", `/api/studio/assistant/conversations/${id}`);
    assert.equal(read.status, 200);
    assert.match(read.body.conversation.jobs[0].outputs[0].url, /^https:\/\/signed\/.*download=podcast-[a-z]+-01\.mp4/);
    assert.equal(read.body.conversation.jobs[0].outputs[0].poster_url, `https://signed/${ANN}/job-1/01.jpg`);
    assert.equal((await s.call("GET", `/api/studio/assistant/conversations/${id}`, undefined, { "x-test-user": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" })).status, 404);
    assert.equal((await s.call("GET", `/api/studio/assistant/conversations/nope`)).status, 404);
    const cancel = await s.call("POST", `/api/studio/assistant/conversations/${id}/cancel`);
    assert.equal(cancel.status, 200); assert.equal(cancel.body.conversation.status, "canceled");
    assert.match(cancel.body.conversation.messages[cancel.body.conversation.messages.length - 1].text, /Stopped/);
    const list = await s.call("GET", "/api/studio/assistant/conversations");
    assert.equal(list.body.conversations.length, 1); assert.equal(list.body.conversations[0].title, "Five originals");
  } finally { await s.close(); }
});

test("routes: without the migration the reply is a 503 that names it, not a stack trace", async () => {
  const sb: any = { from: () => ({ select: () => ({ eq: () => ({ order: () => ({ limit: async () => ({ data: null, error: { message: 'relation "public.studio_conversations" does not exist' } }) }) }) }) }) };
  const s = await serve(sb, fakeClaude([]).fetchFn);
  try { const r = await s.call("GET", "/api/studio/assistant/conversations"); assert.equal(r.status, 503); assert.equal(r.body.error, "assistant_unavailable"); assert.match(r.body.detail, /migration/); } finally { await s.close(); }
});


test("Anthropic's event stream is read back into blocks: text deltas handed out, tool input assembled from partial JSON", async () => {
  const reply = toolReply("propose_plan", { title: "T", steps: [{ tool: "blueprint", label: "x", source: VID, options: { copies: 2 } }] }, "Let me price that.");
  const deltas: string[] = [];
  const got = await readAnthropicStream(new Response(sse(reply)).body!, (t) => deltas.push(t));
  assert.equal(got.stop_reason, "tool_use");
  assert.equal(deltas.join(""), "Let me price that.");
  assert.equal(deltas.length, 2);
  assert.deepEqual(got.content[0], { type: "text", text: "Let me price that." });
  assert.equal(got.content[1].type, "tool_use"); assert.equal(got.content[1].name, "propose_plan"); assert.deepEqual(got.content[1].input.steps[0].options, { copies: 2 });
  // a round that is only tool calls opens an empty text block; it must not travel back to the API
  const bare = { stop_reason: "tool_use", content: [{ type: "text", text: "" }, { type: "tool_use", id: "tu_9", name: "remember", input: { note: "Prefers Light" } }] };
  const got2 = await readAnthropicStream(new Response(sse(bare)).body!, () => undefined);
  assert.deepEqual(got2.content.map((b: any) => b.type), ["tool_use"]);
  // a mid-stream error from the API is surfaced, not swallowed
  await assert.rejects(readAnthropicStream(new Response('event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n').body!, () => undefined), (e: any) => e.code === "assistant_unavailable" && /Overloaded/.test(e.message));
});

test("a streaming turn reports rounds, text deltas and tool status in order, and the saved text keeps every round in order", async () => {
  const tables = baseTables(); const sb = fakeSb(tables, rpcs(tables));
  const { fetchFn, asked } = fakeClaude([
    toolReply("propose_plan", { title: "Five originals", steps: [{ tool: "blueprint", label: "Five originals", source: VID, options: { copies: 5 } }] }, "Pricing it now."),
    textReply("Five originals for 20 credits. Confirm in the card."),
  ]);
  const c = convo(); tables.studio_conversations.push(c);
  const events: TurnEvent[] = [];
  const out = await runTurn(sb, deps(fetchFn), c, { text: "five originals", attachments: [], links: [] }, (e) => events.push(e));
  assert.ok(asked.every((a) => a.stream === true), "the model is asked to stream");
  const kinds = events.map((e) => e.type);
  assert.deepEqual(kinds, ["round", "delta", "delta", "status", "round", "delta", "delta"]);
  assert.ok(!asked[1].messages[1].content.some((b: any) => b.type === "text" && !b.text), "no empty text block is sent back");
  assert.equal((events[3] as any).text, "Pricing the plan");
  assert.equal(events.filter((e) => e.type === "delta").map((e: any) => e.text).join(""), "Pricing it now.Five originals for 20 credits. Confirm in the card.");
  assert.equal(out.messages[1].text, "Pricing it now.\n\nFive originals for 20 credits. Confirm in the card.", "what it said before the tool ran stays above the answer");
  assert.equal(out.plan!.total_credits, 5 * COSTS.blueprint_copy);
});

test("Stop mid-reply keeps the words so far as an interrupted message and the chat stays usable", async () => {
  const tables = baseTables(); const sb = fakeSb(tables, rpcs(tables));
  const ctl = new AbortController();
  // the fake aborts itself after the first delta reaches the turn
  const { fetchFn } = fakeClaude([textReply("First half of a long answer, second half never arrives.")]);
  const c = convo(); tables.studio_conversations.push(c);
  let deltas = 0;
  const out = await runTurn(sb, deps(fetchFn, { signal: ctl.signal }), c, { text: "tell me everything", attachments: [], links: [] }, (e) => { if (e.type === "delta" && ++deltas === 1) ctl.abort(); });
  const last = out.messages[1];
  assert.equal(last.role, "assistant"); assert.equal(last.interrupted, true);
  assert.ok(last.text.length > 0 && last.text.length < "First half of a long answer, second half never arrives.".length, `partial text kept: ${JSON.stringify(last.text)}`);
  assert.equal(tables.studio_conversations[0].messages.length, 2, "the user message and the partial reply are saved");
});

test("remember: the model files a durable note, duplicates are fine, the limit is honest, and the next turn reads the notes", async () => {
  const tables = baseTables(); const sb = fakeSb(tables, rpcs(tables));
  const { fetchFn, asked } = fakeClaude([
    toolReply("remember", { note: "Always use the Light model; they post the same clip on six accounts." }),
    textReply("Noted."),
    toolReply("remember", { note: "always use the light model; they post the same clip on six accounts." }),
    textReply("Already noted."),
    textReply("Sure."),
  ]);
  const c = convo(); tables.studio_conversations.push(c);
  await runTurn(sb, deps(fetchFn), c, { text: "always use light, I post on six accounts", attachments: [], links: [] });
  assert.equal(tables.studio_assistant_memory.length, 1);
  assert.equal(tables.studio_assistant_memory[0].conversation_id, CONVO);
  const lastResult = (a: any) => JSON.parse(a.messages[a.messages.length - 1].content[0].content);
  assert.equal(lastResult(asked[1]).ok, true);
  await runTurn(sb, deps(fetchFn), c, { text: "again: light model", attachments: [], links: [] });
  assert.equal(tables.studio_assistant_memory.length, 1, "the same note is not kept twice");
  assert.deepEqual(lastResult(asked[3]), { ok: true, already: true });
  await runTurn(sb, deps(fetchFn), c, { text: "hi", attachments: [], links: [] });
  assert.match(sysText(asked[4].system), /WHAT YOU REMEMBER ABOUT THIS PERSON[\s\S]*Always use the Light model/);
  // full memory refuses with a reason
  for (let i = 0; i < MEMORY_LIMIT; i++) tables.studio_assistant_memory.push({ id: `n${i}`, user_id: ANN, note: `note ${i}`, created_at: "2026-10-29T00:00:00Z" });
  const more = fakeClaude([toolReply("remember", { note: "one more thing" }), textReply("ok")]);
  await runTurn(sb, deps(more.fetchFn), c, { text: "remember this", attachments: [], links: [] });
  assert.equal(lastResult(more.asked[1]).error, "memory_full");
});

test("long chats fold: the older part becomes a summary the model reads, the recent messages travel raw, and the fold point is kept", async () => {
  const tables = baseTables(); const sb = fakeSb(tables, rpcs(tables));
  const c = convo(); tables.studio_conversations.push(c);
  for (let i = 0; i < COMPACT_AFTER; i++) c.messages.push({ id: `m${i}`, role: i % 2 ? "assistant" : "user", text: `message ${i}`, at: "2026-10-29T00:00:00Z" });
  assert.equal(needsCompaction(c), true);
  const { fetchFn, asked } = fakeClaude([textReply("The person wants ten originals of podcast.mp4; a 5-copy plan was proposed and confirmed; they prefer Light.")]);
  assert.equal(await compactIfNeeded(sb, deps(fetchFn), c), true);
  assert.equal(asked.length, 1); assert.ok(!("tools" in asked[0]), "summarizing uses no tools"); assert.equal(asked[0].stream, false);
  assert.match(asked[0].messages[0].content, /message 0[\s\S]*message 11/); assert.ok(!asked[0].messages[0].content.includes(`message ${COMPACT_AFTER - 1}`), "the recent messages are not summarized");
  assert.equal(c.summary_through, COMPACT_AFTER - KEEP_RAW); assert.match(c.summary!, /ten originals/);
  assert.equal(tables.studio_conversations[0].summary_through, COMPACT_AFTER - KEEP_RAW);
  assert.equal(needsCompaction(c), false);
  // the next turn: the summary is in the system prompt and only the raw tail goes as messages
  const next = fakeClaude([textReply("Right, ten originals.")]);
  await runTurn(sb, deps(next.fetchFn), c, { text: "where were we?", attachments: [], links: [] });
  assert.match(sysText(next.asked[0].system), /EARLIER IN THIS CHAT[\s\S]*ten originals/);
  assert.equal(next.asked[0].messages.length, KEEP_RAW + 1);
  assert.ok(!JSON.stringify(next.asked[0].messages).includes("message 3"), "summarized messages are not resent");
  // the second fold merges the earlier summary
  for (let i = 0; i < COMPACT_AFTER; i++) c.messages.push({ id: `x${i}`, role: i % 2 ? "assistant" : "user", text: `later ${i}`, at: "2026-10-29T00:00:00Z" });
  const again = fakeClaude([textReply("merged summary")]);
  assert.equal(await compactIfNeeded(sb, deps(again.fetchFn), c), true);
  assert.match(again.asked[0].messages[0].content, /Summary so far:\nThe person wants ten originals/);
});

test("routes: rename, delete (canceling queued steps), search, memory list and delete, and a streamed message", async () => {
  const tables = baseTables(); const sb = fakeSb(tables, rpcs(tables));
  const { fetchFn } = fakeClaude([
    toolReply("propose_plan", { title: "Five originals", steps: [{ tool: "blueprint", label: "Five originals", source: VID, options: { copies: 5 } }] }, "Pricing."),
    textReply("Five originals for 20 credits. Confirm in the card."),
    toolReply("preview_characters", { prompt: "a cat", mode: "animal" }),
    textReply("Pick a cat."),
  ]);
  tables.studio_assistant_memory.push({ id: "aaaaaaaa-0000-4000-8000-000000000001", user_id: ANN, note: "Prefers Light", created_at: "2026-10-29T00:00:00Z" });
  const s = await serve(sb, fetchFn);
  try {
    const made = await s.call("POST", "/api/studio/assistant/conversations");
    const id = made.body.conversation.id;
    // streamed message: events in order, then the whole conversation
    const res = await fetch(`http://127.0.0.1:${(s as any).port}/api/studio/assistant/conversations/${id}/messages`, { method: "POST", headers: { "content-type": "application/json", accept: "text/event-stream", "x-test-user": ANN }, body: JSON.stringify({ text: "five originals of my podcast", attachments: [VID] }) });
    assert.equal(res.status, 200); assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
    const raw = await res.text();
    const events = raw.split("\n\n").filter((x) => x.startsWith("event:")).map((x) => ({ event: x.match(/^event: (\S+)/)![1], data: JSON.parse(x.slice(x.indexOf("data: ") + 6)) }));
    assert.deepEqual(events.map((e) => e.event), ["round", "delta", "delta", "status", "round", "delta", "delta", "done"]);
    const done = events[events.length - 1].data;
    assert.equal(done.conversation.plan.total_credits, 5 * COSTS.blueprint_copy); assert.equal(done.conversation.messages.length, 2); assert.equal(done.conversation.summary_through, 0);
    // a streamed face card arrives with its pictures signed, like a plain read
    const faces = await fetch(`http://127.0.0.1:${(s as any).port}/api/studio/assistant/conversations/${id}/messages`, { method: "POST", headers: { "content-type": "application/json", accept: "text/event-stream", "x-test-user": ANN }, body: JSON.stringify({ text: "make it a cat" }) });
    const raw2 = await faces.text();
    const done2 = JSON.parse(raw2.split("\n\n").filter((x) => x.startsWith("event: done")).map((x) => x.slice(x.indexOf("data: ") + 6))[0]);
    assert.match(done2.conversation.messages.at(-1).choice.existing[0].url, /^https:\/\/signed\//);
    // rename
    const renamed = await s.call("PATCH", `/api/studio/assistant/conversations/${id}`, { title: "  Podcast  originals " });
    assert.equal(renamed.status, 200); assert.equal(renamed.body.conversation.title, "Podcast originals");
    assert.equal((await s.call("PATCH", `/api/studio/assistant/conversations/${id}`, { title: " " })).body.error, "title_empty");
    // search
    assert.equal((await s.call("GET", "/api/studio/assistant/conversations?q=podcast")).body.conversations.length, 1);
    assert.equal((await s.call("GET", "/api/studio/assistant/conversations?q=nothing%25here")).body.conversations.length, 0);
    // memory
    const mem = await s.call("GET", "/api/studio/assistant/memory");
    assert.equal(mem.status, 200); assert.equal(mem.body.notes.length, 1); assert.equal(mem.body.limit, MEMORY_LIMIT);
    assert.equal((await s.call("DELETE", "/api/studio/assistant/memory/aaaaaaaa-0000-4000-8000-000000000001")).status, 200);
    assert.equal((await s.call("GET", "/api/studio/assistant/memory")).body.notes.length, 0);
    assert.equal((await s.call("DELETE", "/api/studio/assistant/memory")).body.deleted, "all");
    // delete a running conversation: its queued step is canceled first
    await s.call("POST", `/api/studio/assistant/conversations/${id}/confirm`, { plan_id: done.conversation.plan.id });
    const del = await s.call("DELETE", `/api/studio/assistant/conversations/${id}`);
    assert.equal(del.status, 200); assert.equal(del.body.deleted, id);
    assert.ok(sb.calls.some((x: any) => x.name === "studio_cancel"), "the queued job was canceled");
    assert.equal(tables.studio_conversations.length, 0);
    assert.equal((await s.call("GET", `/api/studio/assistant/conversations/${id}`)).status, 404);
  } finally { await s.close(); }
});


test("choice cards: the model offers four faces, the person generates them (a character job), the card fills from the job, and a pick is recorded", async () => {
  const tables = baseTables(); const sb = fakeSb(tables, rpcs(tables));
  const { fetchFn } = fakeClaude([
    toolReply("preview_characters", { prompt: "a silver-haired astronaut in her 50s", mode: "human" }),
    textReply("Four takes on the astronaut. Pick one, or upload a photo instead."),
  ]);
  const s = await serve(sb, fetchFn);
  try {
    const made = await s.call("POST", "/api/studio/assistant/conversations"); const id = made.body.conversation.id;
    const msg = await s.call("POST", `/api/studio/assistant/conversations/${id}/messages`, { text: "swap me for a silver-haired astronaut" });
    assert.equal(msg.status, 200, JSON.stringify(msg.body));
    const card = msg.body.conversation.messages[1].choice;
    assert.ok(card, "the assistant message carries a card");
    assert.equal(card.status, "offered"); assert.equal(card.count, 4); assert.equal(card.credits, 4 * COSTS.character_image); assert.equal(card.mode, "human"); assert.equal(card.auto_credits, COSTS.character_image);
    assert.deepEqual(card.existing, [], "the cat is an animal, not offered for a human");
    assert.equal(msg.body.conversation.plan, null, "no plan before the pick");
    // generate: one character job for four portraits
    const gen = await s.call("POST", `/api/studio/assistant/conversations/${id}/choices/${card.id}/generate`);
    assert.equal(gen.status, 200, JSON.stringify(gen.body));
    assert.equal(gen.body.conversation.messages[1].choice.status, "generating");
    const created = sb.calls.filter((x: any) => x.name === "studio_create_job");
    assert.equal(created.length, 1); assert.equal(created[0].args.p_tool, "character"); assert.equal(created[0].args.p_options.count, 4); assert.equal(created[0].args.p_credits, 4 * COSTS.character_image);
    assert.equal((await s.call("POST", `/api/studio/assistant/conversations/${id}/choices/${card.id}/generate`)).body.error, "choice_done");
    // the job finishes with four assets: the card is ready with signed posters
    const job = tables.studio_jobs[0]; job.status = "done"; job.outputs = [1, 2, 3, 4].map((i) => ({ index: i, key: `${ANN}/job-1/${i}.jpg`, poster_key: `${ANN}/job-1/${i}.jpg`, kind: "image", asset_id: `0000000${i}-0000-4000-8000-00000000000${i}` }));
    const read = await s.call("GET", `/api/studio/assistant/conversations/${id}`);
    const ready = read.body.conversation.messages[1].choice;
    assert.equal(ready.status, "ready"); assert.equal(ready.options.length, 4); assert.equal(ready.options[2].name, "Option 3"); assert.match(ready.options[0].url, /^https:\/\/signed\//);
    assert.equal(tables.studio_conversations[0].messages[1].choice.status, "ready", "the settled card is saved");
    // pick
    assert.equal((await s.call("POST", `/api/studio/assistant/conversations/${id}/choices/${card.id}/pick`, { asset_id: "nope" })).body.error, "choice_invalid");
    const pick = await s.call("POST", `/api/studio/assistant/conversations/${id}/choices/${card.id}/pick`, { asset_id: ready.options[1].asset_id });
    assert.equal(pick.status, 200); assert.equal(pick.body.conversation.messages[1].choice.status, "picked"); assert.equal(pick.body.conversation.messages[1].choice.picked, ready.options[1].asset_id);
  } finally { await s.close(); }
});

test("a failed options job marks the card failed and lets the person try again", async () => {
  const tables = baseTables(); const sb = fakeSb(tables, rpcs(tables));
  const c = convo({ messages: [{ id: "m1", role: "assistant", text: "Pick", at: "2026-10-29T00:00:00Z", choice: { id: "ch1", kind: "characters", prompt: "a fox", mode: "animal", count: 4, credits: 40, status: "generating", job_id: "job-9" } }] });
  tables.studio_conversations.push(c); tables.studio_jobs.push({ id: "job-9", user_id: ANN, status: "failed", error_code: "recast_nsfw", outputs: [] });
  await hydrateChoices(sb, ANN, c);
  assert.equal(c.messages[0].choice!.status, "failed"); assert.equal(c.messages[0].choice!.error_code, "recast_nsfw");
});

const PH1 = "11111111-aaaa-4aaa-8aaa-111111111111", PH2 = "22222222-aaaa-4aaa-8aaa-222222222222", PH3 = "33333333-aaaa-4aaa-8aaa-333333333333", PH4 = "44444444-aaaa-4aaa-8aaa-444444444444";
const photo = (id: string, name: string) => ({ id, user_id: ANN, kind: "image", name, object_key: `${ANN}/${id}.jpg`, bytes: 100, status: "ready", probe: {} });
const twoPeople = [{ index: 1, label: "Black cap, varsity jacket, left", box: { x: 0.1, y: 0.2, w: 0.2, h: 0.2 } }, { index: 2, label: "Short dark hair, right", box: { x: 0.6, y: 0.2, w: 0.2, h: 0.2 } }];
const other = (id: string, name: string, people?: any[]) => ({ ...video, id, name, object_key: `${ANN}/${id}.mp4`, probe: { duration: 8, ...(people ? { people, people_v: 4 } : {}) } });

test("automations: every changeable part is an input; the owner's case (same clip, new photos each run) keeps the clip and asks for the photos", async () => {
  const tables = baseTables(); tables.studio_assets.push(photo(PH1, "images.jpg"), photo(PH2, "getty.jpg"), photo(PH3, "images-1.jpg"), photo(PH4, "images-2.jpg"));
  const sb = fakeSb(tables, rpcs(tables));
  const ctx = { ...ctxFor(sb), assets: new Map(tables.studio_assets.map((a: any) => [a.id, a])) };
  const cast = [{ label: twoPeople[0].label, character_asset_id: PH1 }, { label: twoPeople[1].label, character_asset_id: PH2 }];
  const plan = await pricePlan(ctx as any, { title: "Swap both people", steps: [{ tool: "swap", label: "Both people become the photos", source: VID, options: { model: "light", cast } }] });
  const names = new Map([[VID, "snaptik.MP4"], [PH1, "images.jpg"], [PH2, "getty.jpg"]]);
  const t = templateFromPlan(plan, names);
  assert.deepEqual(t.inputs.map((i) => [i.key, i.kind, i.label, !!i.hidden]), [["video_1", "video", "The video", false], ["people_1", "people", "Who plays each person", false]]);
  assert.equal(t.inputs[0].value, VID, "the clip is kept with its id, not only its name");
  assert.equal(t.inputs[1].video_key, "video_1"); assert.equal(t.inputs[1].from_name, "images.jpg, getty.jpg");
  assert.equal(t.steps[0].source, "{video_1}"); assert.equal(t.steps[0].options.who, "{people_1}"); assert.equal(t.steps[0].options.cast, undefined);
  // the answer: the photos change, the clip stays
  const inputs = applyAnswers(t.inputs, ["people_1"]);
  assert.equal(isEachRun(inputs[0], inputs), false); assert.equal(isEachRun(inputs[1], inputs), true);
  assert.throws(() => instantiate(t.steps, inputs, {}), (e: any) => e.code === "input_missing" && /Who plays each person/.test(e.message));
  const next = instantiate(t.steps, inputs, { people_1: { cast: [{ label: cast[0].label, character: null, character_asset_id: PH3 }, { label: cast[1].label, character: null, character_asset_id: PH4 }] } });
  assert.equal(next.steps[0].source, VID, "the same clip");
  assert.deepEqual(next.steps[0].options.cast.map((m: any) => m.character_asset_id), [PH3, PH4]);
  assert.equal((await pricePlan(ctx as any, { title: "x", steps: next.steps })).steps[0].options.cast.length, 2, "the filled recipe prices like a chat plan");
  // saved before the setup question: the video changed every run, everything else stayed
  assert.equal(isEachRun({ key: "video_1", kind: "video", label: "The video" }, []), true);
  assert.equal(isEachRun({ key: "character_1", kind: "character", label: "The character" }, []), false);
});

test("automations: characters, notes, styles, trends, descriptions and pictures each become inputs; made characters ($N) stay part of the recipe", async () => {
  const tables = baseTables(); const sb = fakeSb(tables, rpcs(tables));
  const ctx = ctxFor(sb);
  const plan = await pricePlan(ctx as any, { title: "Cat podcast", steps: [
    { tool: "swap", label: "Host becomes the cat", source: VID, options: { model: "light", character_asset_id: CAT, prompt: "keep the mic", targets: ["Man on the left"] } },
    { tool: "blueprint", label: "Ten originals", source: "$1", options: { copies: 10 } },
    { tool: "restyle", label: "Clay look", source: "$1", options: { style_name: "Clay" } },
    { tool: "character", label: "A fox", options: { mode: "animal", prompt: "a red fox in a hoodie" } },
    { tool: "trend", label: "Fox dances", options: { trend_id: "dance-headphones", model: "light", character_asset_id: "$4" } },
  ] });
  const t = templateFromPlan(plan, new Map([[VID, "podcast.mp4"], [CAT, "Orange cat.jpg"]]));
  assert.deepEqual(t.inputs.map((i) => i.key), ["video_1", "character_1", "people_1", "text_1", "style_1", "text_2", "trend_1"]);
  const by = Object.fromEntries(t.inputs.map((i) => [i.key, i]));
  assert.deepEqual(by.character_1.value, { character: null, character_asset_id: CAT }); assert.equal(by.character_1.from_name, "Orange cat.jpg"); assert.equal(by.character_1.label, "The character · step 1");
  assert.deepEqual(by.people_1.value, { targets: ["Man on the left"] }); assert.equal(by.people_1.hidden, true, "who changes is not its own question");
  assert.equal(by.text_1.value, "keep the mic"); assert.equal(by.text_2.label, "The description · step 4");
  assert.deepEqual(by.style_1.value, { id: STYLES[1].id, name: "Clay" }); assert.equal(by.trend_1.value.id, "dance-headphones");
  assert.equal(t.steps[4].options.character_asset_id, "$4", "the fox made in step 4 is not an input");
  assert.equal(t.steps[1].source, "$1"); assert.equal(t.steps[1].options.copies, 10);
  // the defaults rebuild the same plan
  const inputs = applyAnswers(t.inputs, ["video_1"]);
  assert.equal(by.people_1.video_key, "video_1"); assert.equal(isEachRun(inputs.find((i) => i.key === "people_1")!, inputs), true, "hidden people follow their video");
  const other1 = "ffffffff-ffff-4fff-8fff-ffffffffffff";
  const raw = instantiate(t.steps, inputs, { video_1: other1, character_1: { character: "maya", character_asset_id: null }, text_2: "a grey wolf" });
  assert.equal(raw.steps[0].source, other1); assert.equal(raw.steps[0].options.character, "maya"); assert.equal(raw.steps[0].options.character_asset_id, null);
  assert.equal(raw.steps[0].options.prompt, "keep the mic"); assert.deepEqual(raw.steps[0].options.targets, ["Man on the left"], "instantiate keeps them; settlePeople decides");
  assert.equal(raw.steps[2].options.style_id, STYLES[1].id); assert.equal(raw.steps[3].options.prompt, "a grey wolf"); assert.equal(raw.steps[4].options.trend_id, "dance-headphones");
  // what a request may carry, per kind
  assert.deepEqual(cleanGiven({ video_1: "nope", character_1: "theo", text_1: "  hold  the mug ", people_1: { targets: ["Woman, right"] }, junk: 1 }, inputs), { character_1: { character: "theo", character_asset_id: null }, text_1: "hold the mug", people_1: { targets: ["Woman, right"] } });
});

test("automation runs: a new video's people are found again; several people must be picked on the card, one person gets the first character; deleted photos are named", async () => {
  const tables = baseTables();
  const NEW2 = "abababab-abab-4bab-8bab-abababababab", NEW1 = "cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd";
  tables.studio_assets.push(photo(PH1, "images.jpg"), photo(PH2, "getty.jpg"), other(NEW2, "duo.mp4", twoPeople), other(NEW1, "solo.mp4", [twoPeople[1]]));
  (tables.studio_assets[0] as any).probe = { duration: 12.2, people: twoPeople, people_v: 4 };
  const sb = fakeSb(tables, rpcs(tables));
  const ctx = { ...ctxFor(sb), assets: new Map(tables.studio_assets.map((a: any) => [a.id, a])) };
  const plan = await pricePlan(ctx as any, { title: "Swap both", steps: [{ tool: "swap", label: "Both", source: VID, options: { model: "light", cast: [{ label: twoPeople[0].label, character_asset_id: PH1 }, { label: twoPeople[1].label, character_asset_id: PH2 }] } }] });
  plan.status = "confirmed";
  // the clip changes, the photos stay
  const a = await createAutomation(sb, ANN, { name: "Swap both", plan, conversation_id: CONVO, each_run: ["video_1"] });
  assert.deepEqual(a.inputs.map((i) => [i.key, i.each_run]), [["video_1", true], ["people_1", false]]);
  const d = deps(fakeClaude([]).fetchFn);
  await assert.rejects(runAutomation(sb, d, a, { video_1: NEW2 }), (e: any) => e.code === "people_required" && /duo\.mp4 has 2 people/.test(e.message), "old labels never reach a new video");
  const picked = await runAutomation(sb, d, a, { video_1: NEW2, people_1: { cast: [{ label: "Red hoodie, left", character: null, character_asset_id: PH2 }, { label: "Glasses, right", character: null, character_asset_id: PH1 }] } });
  assert.deepEqual(picked.plan!.steps[0].options.cast.map((m: any) => [m.label, m.character_asset_id]), [["Red hoodie, left", PH2], ["Glasses, right", PH1]]);
  assert.match(picked.messages[0].text, /with duo\.mp4/); assert.equal(picked.title, "Swap both · duo");
  const solo = await runAutomation(sb, d, a, { video_1: NEW1 });
  assert.equal(solo.plan!.steps[0].options.cast, undefined); assert.equal(solo.plan!.steps[0].options.character_asset_id, PH1, "one person: the first photo plays them");
  // the same clip again: the saved people still describe it
  const same = await runAutomation(sb, d, a, { video_1: VID });
  assert.deepEqual(same.plan!.steps[0].options.cast.map((m: any) => m.label), [twoPeople[0].label, twoPeople[1].label]);
  // a kept photo deleted from the library is named
  tables.studio_assets = tables.studio_assets.filter((x: any) => x.id !== PH2);
  await assert.rejects(runAutomation(sb, d, a, { video_1: VID }), (e: any) => e.code === "input_gone" && /person 2 \(getty\.jpg\)/.test(e.message));
  assert.equal(tables.studio_automations[0].runs, 3);
  await assert.rejects(runAutomation(sb, d, a, {}), (e: any) => e.code === "input_missing" && /The video/.test(e.message));
  await assert.rejects(runAutomation(sb, d, a, { video_1: CAT }), (e: any) => e.code === "input_gone");
});

test("automation runs: one character with a picked person on a new two-person clip asks who changes; settlePeople leaves 'everyone' recipes alone", async () => {
  const inputs = applyAnswers([
    { key: "video_1", kind: "video", label: "The video", value: VID },
    { key: "character_1", kind: "character", label: "The character", value: { character: "noah", character_asset_id: null } },
    { key: "people_1", kind: "people", label: "Who changes", value: { targets: ["Man, left"] }, video_key: "video_1", hidden: true },
    { key: "people_2", kind: "people", label: "Who changes", value: {}, video_key: "video_1", hidden: true },
  ] as any, ["video_1"]);
  const NEW2 = "abababab-abab-4bab-8bab-abababababab";
  const ctx = { assets: new Map<string, any>([[NEW2, { id: NEW2, name: "duo.mp4", kind: "video" }]]) };
  await assert.rejects(settlePeople(ctx, inputs, { video_1: NEW2 }, async () => twoPeople), (e: any) => e.code === "people_required" && /Pick who changes/.test(e.message));
  const ok = await settlePeople(ctx, inputs, { video_1: NEW2, people_1: { targets: ["Short dark hair, right"] } }, async () => twoPeople);
  assert.deepEqual(ok.people_1, { targets: ["Short dark hair, right"] }); assert.equal(ok.people_2, undefined, "everyone: nothing named, nothing to check");
  const one = await settlePeople(ctx, inputs, { video_1: NEW2 }, async () => [twoPeople[0]]).catch((e) => e);
  assert.deepEqual(one.people_1, {}, "a single person: the pick is dropped, they change");
  await assert.rejects(settlePeople(ctx, inputs, { video_1: NEW2 }, async () => null), (e: any) => e.code === "people_required", "faces not found: ask rather than guess");
});

test("automation routes: setup questions from a chat, save with answers, the assistant's setup card, older automations upgraded, edit, quote, run, delete", async () => {
  const tables = baseTables(); const sb = fakeSb(tables, rpcs(tables));
  const { fetchFn } = fakeClaude([
    toolReply("propose_plan", { title: "Five originals", steps: [{ tool: "blueprint", label: "Five originals", source: VID, options: { copies: 5 } }] }),
    textReply("Five originals for 20 credits. Confirm in the card."),
    toolReply("save_automation", { name: "Five originals of anything", changes: ["video"] }),
    textReply("Choose what changes each time on the card, then press Save."),
  ]);
  const s = await serve(sb, fetchFn);
  try {
    const made = await s.call("POST", "/api/studio/assistant/conversations"); const id = made.body.conversation.id;
    const msg = await s.call("POST", `/api/studio/assistant/conversations/${id}/messages`, { text: "five originals of my podcast" });
    assert.equal((await s.call("POST", "/api/studio/automations", { conversation_id: id })).body.error, "no_confirmed_plan", "not before Confirm");
    await s.call("POST", `/api/studio/assistant/conversations/${id}/confirm`, { plan_id: msg.body.conversation.plan.id });
    const draft = await s.call("GET", `/api/studio/automations/draft?conversation_id=${id}`);
    assert.equal(draft.status, 200, JSON.stringify(draft.body)); assert.deepEqual(draft.body.draft.inputs.map((i: any) => [i.key, i.from_name, i.each_run]), [["video_1", "podcast.mp4", undefined]]);
    const saved = await s.call("POST", "/api/studio/automations", { conversation_id: id, name: "Podcast originals", each_run: ["video_1"] });
    assert.equal(saved.status, 201, JSON.stringify(saved.body)); assert.equal(saved.body.automation.name, "Podcast originals"); assert.equal(saved.body.automation.inputs[0].each_run, true); assert.equal(saved.body.automation.needs_setup, false);
    // the tool path shows a card and saves nothing until Save is pressed on it
    const viaTool = await s.call("POST", `/api/studio/assistant/conversations/${id}/messages`, { text: "make this an automation" });
    assert.equal(viaTool.status, 200, JSON.stringify(viaTool.body));
    const card = viaTool.body.conversation.messages.at(-1).setup;
    assert.equal(card.status, "open"); assert.equal(card.name, "Five originals of anything"); assert.deepEqual(card.suggested, ["video_1"]);
    assert.equal((await s.call("GET", "/api/studio/automations")).body.automations.length, 1, "not saved by the assistant");
    assert.deepEqual((await s.call("GET", `/api/studio/automations/draft?conversation_id=${id}&setup_id=${card.id}`)).body.draft.suggested, ["video_1"]);
    const fromCard = await s.call("POST", "/api/studio/automations", { conversation_id: id, name: card.name, each_run: [], setup_id: card.id });
    assert.equal(fromCard.status, 201); assert.equal(fromCard.body.automation.inputs[0].each_run, false, "nothing changes: the same video every run");
    assert.equal(tables.studio_conversations[0].messages.find((m: any) => m.setup)?.setup.status, "saved");
    // an automation saved before inputs had kinds: rebuilt on read, video found by its name, the setup asked again
    tables.studio_assets.push(photo(PH1, "images.jpg"), photo(PH2, "getty.jpg"));
    tables.studio_automations.push({ id: "b1aaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", user_id: ANN, name: "Old swap", description: null, runs: 1, last_run_at: null, source_conversation: null, created_at: "2026-10-30T00:00:00Z", updated_at: "2026-10-30T00:00:00Z",
      inputs: [{ key: "video_1", kind: "video", label: "The video", from_name: "podcast.mp4" }],
      steps: [{ index: 1, tool: "swap", label: "Both", source: "{video_1}", options: { model: "light", prompt: "", character_asset_id: PH1, cast: [{ label: "Black cap, left", character_asset_id: PH1 }, { label: "Dark hair, right", character_asset_id: PH2 }] } }] });
    const old = (await s.call("GET", "/api/studio/automations")).body.automations.find((x: any) => x.name === "Old swap");
    assert.equal(old.needs_setup, true); assert.deepEqual(old.inputs.map((i: any) => [i.key, i.value ?? null]), [["video_1", VID], ["people_1", { cast: [{ label: "Black cap, left", character: null, character_asset_id: PH1, name: "images.jpg" }, { label: "Dark hair, right", character: null, character_asset_id: PH2, name: "getty.jpg" }] }]]);
    const fixed = await s.call("PATCH", `/api/studio/automations/${old.id}`, { each_run: ["people_1"] });
    assert.equal(fixed.status, 200, JSON.stringify(fixed.body)); assert.equal(fixed.body.automation.needs_setup, false);
    assert.equal(tables.studio_automations.find((x: any) => x.id === old.id).steps[0].options.who, "{people_1}", "written in the new shape");
    assert.equal((await s.call("POST", `/api/studio/automations/${old.id}/quote`, { inputs: {} })).body.error, "input_missing");
    const q2 = await s.call("POST", `/api/studio/automations/${old.id}/quote`, { inputs: { people_1: { cast: [{ label: "Black cap, left", character_asset_id: PH2 }, { label: "Dark hair, right", character: "maya" }] } } });
    assert.equal(q2.status, 200, JSON.stringify(q2.body));
    // the usual edits, quote, run and delete
    const aid = saved.body.automation.id;
    const renamed = await s.call("PATCH", `/api/studio/automations/${aid}`, { name: "Podcast, 8 originals", steps: [{ index: 1, options: { copies: 8 } }] });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body)); assert.equal(renamed.body.automation.steps[0].options.copies, 8); assert.equal(renamed.body.automation.inputs[0].each_run, true);
    const q = await s.call("POST", `/api/studio/automations/${aid}/quote`, { inputs: { video_1: VID } });
    assert.equal(q.status, 200, JSON.stringify(q.body)); assert.equal(q.body.credits, 8 * COSTS.blueprint_copy);
    assert.equal((await s.call("POST", `/api/studio/automations/${aid}/quote`, { inputs: {} })).body.error, "input_missing");
    const run = await s.call("POST", `/api/studio/automations/${aid}/run`, { inputs: { video_1: VID } });
    assert.equal(run.status, 201, JSON.stringify(run.body)); assert.equal(run.body.conversation.status, "running"); assert.equal(run.body.conversation.automation_id, aid); assert.equal(run.body.conversation.jobs.length, 1);
    const got = await s.call("GET", `/api/studio/automations/${aid}`);
    assert.equal(got.body.automation.runs, 1); assert.equal(got.body.runs.length, 1); assert.equal(got.body.runs[0].run_status, "running");
    assert.equal((await s.call("DELETE", `/api/studio/automations/${aid}`)).body.deleted, aid);
    assert.equal((await s.call("GET", `/api/studio/automations/${aid}`)).status, 404);
  } finally { await s.close(); }
});


test("who plays them: the assistant shows a characters card with the clip's faces as slots; the Who plays answer closes it", async () => {
  const tables = baseTables();
  (tables.studio_assets[0] as any).probe = { duration: 12.2, people_v: 4, people: [{ index: 1, label: "Black cap, left", box: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, key: `${ANN}/assets/${VID}/people/1.jpg` }, { index: 2, label: "Dark hair, right", box: { x: 0.6, y: 0.1, w: 0.2, h: 0.2 }, key: `${ANN}/assets/${VID}/people/2.jpg` }] };
  const sb = fakeSb(tables, rpcs(tables));
  const { fetchFn } = fakeClaude([
    toolReply("choose_characters", { asset_id: VID, reason: "Who replaces the two people" }),
    textReply("Pick who plays each person on the card."),
    textReply("Swap both"),
    textReply("Got it."),
  ]);
  const s = await serve(sb, fetchFn);
  try {
    const made = await s.call("POST", "/api/studio/assistant/conversations"); const id = made.body.conversation.id;
    const r = await s.call("POST", `/api/studio/assistant/conversations/${id}/messages`, { text: "replace both people", attachments: [VID] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const card = r.body.conversation.messages.at(-1).cast;
    assert.equal(card.status, "open"); assert.equal(card.asset_id, VID);
    assert.deepEqual(card.slots.map((x: any) => [x.index, x.label]), [[1, "Black cap, left"], [2, "Dark hair, right"]]);
    assert.match(card.slots[0].url, /people\/1\.jpg/, "the faces are signed for the card");
    const a = await s.call("POST", `/api/studio/assistant/conversations/${id}/messages`, { text: "Who plays: person 1 (Black cap, left) is Maya; person 2 (Dark hair, right) is Orange cat.jpg", attachments: [CAT] });
    assert.equal(a.body.conversation.messages.find((m: any) => m.cast).cast.status, "done");
  } finally { await s.close(); }
});

const P1 = "11111111-0000-4000-8000-000000000001", P2 = "11111111-0000-4000-8000-000000000002", C1 = "11111111-0000-4000-8000-000000000003", X1 = "11111111-0000-4000-8000-000000000004";
test("your characters: pictures used as characters, most used first; made ones show before their first use", () => {
  const imgs = [{ id: P1, name: "images.jpg", created_at: "2026-10-30" }, { id: P2, name: "getty.jpg", created_at: "2026-10-31" }, { id: C1, name: "Character: a fox", created_at: "2026-10-29", probe: { character: true } }, { id: X1, name: "logo.png", created_at: "2026-10-31" }];
  const jobs = [{ options: { character_asset_id: P2 }, created_at: "2026-10-31T09:00" }, { options: { cast: [{ character_asset_id: P1 }, { character_asset_id: P2 }], character_asset_id: P1 }, created_at: "2026-10-31T08:00" }];
  const r = rankCharacters(imgs, jobs);
  assert.deepEqual(r.map((c) => [c.asset_id, c.uses]), [[P2, 2], [P1, 1], [C1, 0]], "a picture counts once per job; never-used plain pictures stay out");
  assert.equal(r[2].name, "a fox"); assert.equal(r[2].made, true);
  assert.deepEqual(characterIdsOf({ cast: [{ character_asset_id: "AAAAAAAA-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }] }), ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"]);
});

test("a request card asks for the video instead of guessing, the next attachment closes it, and the animal card offers the library cat for free", async () => {
  const tables = baseTables(); const sb = fakeSb(tables, rpcs(tables));
  const { fetchFn, asked } = fakeClaude([
    toolReply("request_video", { kind: "video", reason: "The clip to turn into a cat video" }),
    textReply("Drop it below and I will take it from there."),
    textReply("Cat video from a clip"), // the background naming call after the first reply
    toolReply("preview_characters", { prompt: "a tabby cat", mode: "animal" }),
    textReply("Your cat from the library is there for free, or new takes."),
  ]);
  const s = await serve(sb, fetchFn);
  try {
    const made = await s.call("POST", "/api/studio/assistant/conversations"); const id = made.body.conversation.id;
    const m1 = await s.call("POST", `/api/studio/assistant/conversations/${id}/messages`, { text: "turn this into a cat video" });
    const req = m1.body.conversation.messages[1].request;
    assert.ok(req); assert.equal(req.kind, "video"); assert.equal(req.status, "open"); assert.match(req.reason, /cat video/);
    assert.match(sysText(asked[0].system), /never pick a library file for them/);
    await new Promise((r) => setTimeout(r, 30)); // the naming call runs after the reply
    const m2 = await s.call("POST", `/api/studio/assistant/conversations/${id}/messages`, { text: "Here is the video.", attachments: [VID] });
    assert.equal(m2.body.conversation.messages[1].request.status, "done", "the attachment answered the card");
    assert.equal(m2.body.conversation.title, "Cat video from a clip", "named by the model, not the raw message");
    const card = m2.body.conversation.messages[3].choice;
    assert.ok(card); assert.equal(card.mode, "animal");
    assert.deepEqual(card.existing.map((e: any) => e.name), ["Orange cat.jpg"], "the made cat is a free pick");
    assert.match(card.existing[0].url, /^https:\/\/signed\/.*dddddddd.*\.jpg$/, "shown from its own picture when it has no poster");
    assert.ok(!m2.body.conversation.messages[2].text.includes("[People seen"), "the people note stays out of the bubble");
    // Let Clone8 decide: one portrait, one unit of credits, picked for them
    const auto = await s.call("POST", `/api/studio/assistant/conversations/${id}/choices/${card.id}/generate`, { mode: "auto" });
    assert.equal(auto.status, 200, JSON.stringify(auto.body));
    const ch = auto.body.conversation.messages[3].choice;
    assert.equal(ch.auto, true); assert.equal(ch.count, 1); assert.equal(ch.credits, COSTS.character_image);
    assert.equal(sb.calls.filter((x: any) => x.name === "studio_create_job").at(-1).args.p_options.count, 1);
    // an existing character can be picked straight away
    const pickExisting = await s.call("POST", `/api/studio/assistant/conversations/${id}/choices/${card.id}/pick`, { asset_id: CAT });
    assert.equal(pickExisting.status, 200, JSON.stringify(pickExisting.body)); assert.equal(pickExisting.body.conversation.messages[3].choice.picked, CAT);
  } finally { await s.close(); }
});

test("a chat still titled with its first message gets a short name from the model", async () => {
  const tables = baseTables(); const sb = fakeSb(tables, rpcs(tables));
  const c = convo({ title: "turn this into a cat video then make 3 copies of it", messages: [{ id: "u", role: "user", text: "turn this into a cat video then make 3 copies of it", at: "2026-10-29T00:00:00Z" }, { id: "a", role: "assistant", text: "Which video?", at: "2026-10-29T00:00:00Z" }] });
  tables.studio_conversations.push(c);
  const { fetchFn, asked } = fakeClaude([textReply('"Cat video with three copies."')]);
  assert.equal(await titleIfNeeded(sb, deps(fetchFn), c), true);
  assert.equal(c.title, "Cat video with three copies"); assert.equal(tables.studio_conversations[0].title, "Cat video with three copies");
  assert.ok(asked[0].max_tokens <= 32);
  // a plan-named chat is left alone
  const named = convo({ title: "Five originals", messages: c.messages });
  assert.equal(await titleIfNeeded(sb, deps(fakeClaude([]).fetchFn), named), false);
});


test("YouTube helpers: the binary for this machine, the id in every link shape, yt-dlp's complaints in plain words, and the arguments", async () => {
  const { ytDlpAsset, youtubeId, classifyYtDlpError, ytDlpArgs } = await import("../src/studio-youtube.js");
  assert.equal(ytDlpAsset("linux", "x64"), "yt-dlp_linux"); assert.equal(ytDlpAsset("linux", "arm64"), "yt-dlp_linux_aarch64"); assert.equal(ytDlpAsset("darwin", "arm64"), "yt-dlp_macos");
  for (const u of ["https://youtu.be/dQw4w9WgXcQ", "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10s", "https://youtube.com/shorts/dQw4w9WgXcQ", "https://m.youtube.com/watch?v=dQw4w9WgXcQ"]) assert.equal(youtubeId(u), "dQw4w9WgXcQ", u);
  assert.equal(youtubeId("https://www.youtube.com/@channel"), null);
  assert.equal(classifyYtDlpError("ERROR: [youtube] abc: Sign in to confirm you're not a bot").code, "link_blocked");
  assert.equal(classifyYtDlpError("ERROR: File is larger than max-filesize").code, "link_too_large");
  assert.equal(classifyYtDlpError("abc: Private video. Sign in if you've been granted access").code, "link_no_media");
  assert.equal(classifyYtDlpError("something odd").code, "link_fetch_failed");
  const args = ytDlpArgs("https://youtu.be/x", "/tmp/v.mp4", { maxBytes: 10, maxSeconds: 600, node: "/usr/bin/node" });
  assert.ok(args.includes("--no-playlist")); assert.ok(args.includes("--force-ipv4")); assert.equal(args[args.indexOf("--max-filesize") + 1], "10"); assert.equal(args[args.indexOf("--match-filter") + 1], "duration <= 600"); assert.equal(args[args.length - 1], "https://youtu.be/x");
  assert.equal(args[args.indexOf("--js-runtimes") + 1], "node:/usr/bin/node"); assert.ok(args.indexOf("--no-js-runtimes") < args.indexOf("--js-runtimes"), "deno is turned off before node is named");
  assert.ok(!args.includes("--proxy") && !args.includes("--cookies"), "no proxy or cookies unless given");
  const viaProxy = ytDlpArgs("https://youtu.be/x", "/tmp/v.mp4", { maxBytes: 10, maxSeconds: 600, proxy: "socks5://u:p@proxy.example:1080", cookies: "/tmp/c.txt" });
  assert.equal(viaProxy[viaProxy.indexOf("--proxy") + 1], "socks5://u:p@proxy.example:1080"); assert.equal(viaProxy[viaProxy.indexOf("--cookies") + 1], "/tmp/c.txt");
});

test("the face card offers the made characters that match the ask, not every animal in the library", async () => {
  const { matchingCharacters } = await import("../src/studio-assistant.js");
  const mk = (id: string, name: string, mode: string, prompt?: string) => ({ id, kind: "image", name, probe: { character: true, mode, prompt } });
  const lib = [mk("c", "Character: a tabby cat wearing a hollowed watermelon rind as a helmet", "animal"), mk("t", "Character: a tiger mascot with orange fur in a yellow football kit", "animal"), mk("d", "Character: a golden retriever wearing a black gaming headset", "animal"), mk("h", "Character: a rugged 1980s action-movie hero", "human", "a rugged hero"), { id: "v", kind: "video", name: "clip.mp4", probe: {} }];
  assert.deepEqual(matchingCharacters(lib as any, "A friendly tabby cat, natural look, facing the camera", "animal").map((a) => a.id), ["c"]);
  assert.deepEqual(matchingCharacters(lib as any, "a fox in a scarf", "animal").map((a) => a.id), ["c", "t", "d"], "no word in common: every animal is offered rather than a wrong guess");
  assert.deepEqual(matchingCharacters(lib as any, "two tigers", "animal").map((a) => a.id), ["t"], "plural and singular meet");
  assert.deepEqual(matchingCharacters(lib as any, "a rugged action hero", "human").map((a) => a.id), ["h"]);
});


test("plans: a cast is resolved member by member (presets, made characters, \"$N\"), and a trend can take a fetched clip as its source", async () => {
  const tables = baseTables(); const sb = fakeSb(tables, rpcs(tables));
  const ctx = ctxFor(sb) as any;
  const plan = await pricePlan(ctx, { title: "Trio", steps: [
    { tool: "character", label: "A fox", source: null, options: { mode: "animal", prompt: "a red fox" } },
    { tool: "trend", label: "Car 24 with the three", source: VID, options: { model: "light", trend_name: "Car 24", cast: [{ character: "Noah", label: "left" }, { character_asset_id: CAT, label: "middle" }, { character_asset_id: "$1", label: "right" }] } },
  ] });
  const st = plan.steps[1];
  assert.equal(st.tool, "trend"); assert.equal(st.source, VID); assert.equal(st.options.trend_id, null); assert.equal(st.options.trend_name, "Car 24");
  assert.deepEqual(st.options.cast.map((m: any) => [m.character, m.character_asset_id, m.label]), [["noah", null, "left"], [null, CAT, "middle"], [null, "$1", "right"]]);
  assert.equal(st.estimate, true, "a member made by an earlier step settles when it starts");
  assert.ok(st.credits > 0);
  await assert.rejects(pricePlan(ctx, { title: "x", steps: [{ tool: "recast", label: "x", source: VID, options: { model: "light", cast: [{ character: "Noah" }, { character: "nobody-here" }] } }] }), (e: any) => e.code === "plan_invalid");
});


// ---------------------------------------------------------------------------------------------------
// Posting from the chat: the assistant knows what is linked, offers a publish card after a run and on request, and the
// card's buttons post through the same path as the Publish page. Ayrshare is faked; nothing is called for real.
const SOCIAL_ENV: Record<string, string | undefined> = { ...ENV, STUDIO_SOCIAL_ENABLED: "true", AYRSHARE_API_KEY: "ayr-test" };
function withAyr(base: any) {
  const calls: any[] = [];
  const f = async (url: string, init: any) => {
    if (!url.startsWith("https://api.ayrshare.com/api")) return base(url, init);
    const path = url.slice("https://api.ayrshare.com/api".length), body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method, path, body, headers: init.headers });
    if (path === "/user") return new Response(JSON.stringify({ activeSocialAccounts: ["tiktok", "youtube"], displayNames: [{ platform: "tiktok", username: "ann" }, { platform: "youtube", username: "Ann", channelTitle: "Ann Makes" }] }));
    if (path === "/post" && init.method === "POST") return new Response(JSON.stringify({ status: "success", posts: [body.scheduleDate ? { status: "scheduled", id: "ayr-1" } : { status: "success", id: "ayr-1", postIds: body.platforms.map((p: string) => ({ platform: p, status: "success", id: "x", postUrl: `https://${p}.example/1` })) }] }));
    return new Response("{}");
  };
  return { f, calls };
}
const JOBV = "55555555-5555-4555-8555-555555555555";
const doneVideoJob = () => ({ id: JOBV, user_id: ANN, tool: "blueprint", status: "done", options: { copies: 2 }, finished_at: new Date().toISOString(), outputs: [{ index: 1, key: `${ANN}/${JOBV}/01.mp4`, poster_key: `${ANN}/${JOBV}/01.jpg`, kind: "video" }, { index: 2, key: `${ANN}/${JOBV}/02.mp4`, kind: "video" }], created_at: "2026-10-30T00:00:00Z" });

test("knowledge: posting is taught only when on, with what is linked and the quiet rule", () => {
  const base = { tools: { blueprint: true }, costs: COSTS, plans: PLANS, env: ENV, styles: [], user: { plan: "creator", status: "active", balance: 100, parallel_jobs: 2, assets: [], recent_jobs: [] } } as any;
  assert.equal(buildSystemPrompt(base).includes("Posting to their socials"), false);
  const on = buildSystemPrompt({ ...base, social: { enabled: true, linked: ["tiktok", "youtube"], quiet: false } });
  assert.match(on, /Linked right now: TikTok, YouTube/);
  assert.match(on, /Nothing is posted until they press the button/);
  assert.match(buildSystemPrompt({ ...base, social: { enabled: true, linked: [], quiet: true } }), /not now/);
  assert.equal(/ayrshare/i.test(on), false, "the provider is never named");
});

test("a finished run offers its final videos for posting; with nothing linked and a recent no, it stays quiet", async () => {
  for (const [linked, prefs, expectCard] of [[true, [], true], [false, [], true], [false, [{ user_id: ANN, connect_dismissed_at: new Date().toISOString(), connect_dismissals: 1 }], false]] as const) {
    const tables = { ...baseTables(), studio_social_profiles: linked ? [{ user_id: ANN, profile_key: "pk", accounts: [{ platform: "tiktok" }] }] : [], studio_social_prefs: [...prefs] } as any;
    const sb = fakeSb(tables, rpcs(tables));
    const ctx = ctxFor(sb);
    const plan = await pricePlan(ctx as any, { title: "Two originals", steps: [{ tool: "blueprint", label: "Two originals", source: VID, options: { copies: 2 } }] });
    const c = convo({ plan }); tables.studio_conversations.push(c);
    startRun(c);
    const d = deps(fakeClaude([]).fetchFn, { env: SOCIAL_ENV });
    await advanceRun(sb, d, c);
    Object.assign(tables.studio_jobs[0], { status: "done", outputs: [{ index: 1, key: `${ANN}/job-1/01.mp4`, poster_key: `${ANN}/job-1/01.jpg`, kind: "video" }, { index: 2, key: `${ANN}/job-1/02.mp4`, kind: "video" }] });
    await advanceRun(sb, d, c);
    const last = c.messages[c.messages.length - 1];
    assert.equal(c.run!.status, "done");
    assert.equal(!!last.publish, expectCard, `linked=${linked} quiet=${prefs.length > 0}`);
    if (expectCard) {
      assert.equal(last.publish!.items.length, 2); assert.equal(last.publish!.auto, true);
      assert.match(last.text, linked ? /post now or schedule/ : /Connect your socials/);
    } else assert.match(last.text, /results are in the cards/);
  }
});

test("offer_post: the assistant shows a card for the latest video, prefilled with what was asked", async () => {
  const tables = { ...baseTables(), studio_jobs: [doneVideoJob()], studio_social_profiles: [{ user_id: ANN, profile_key: "pk", accounts: [{ platform: "tiktok" }] }], studio_social_prefs: [] } as any;
  const sb = fakeSb(tables, rpcs(tables));
  const { fetchFn, asked } = fakeClaude([toolReply("offer_post", { videos: ["latest"], action: "schedule", platforms: ["tiktok", "instagram"], note: "playful" }), textReply("Pick a time on the card.")]);
  const c = convo(); tables.studio_conversations.push(c);
  const out = await runTurn(sb, deps(fetchFn, { env: SOCIAL_ENV }), c, { text: "schedule my latest video on tiktok and instagram", attachments: [], links: [] });
  const card = out.messages[out.messages.length - 1].publish!;
  assert.equal(card.items.length, 2); assert.equal(card.items[0].job_id, JOBV);
  assert.equal(card.suggested!.action, "schedule"); assert.deepEqual(card.suggested!.platforms, ["tiktok", "instagram"]); assert.equal(card.suggested!.note, "playful");
  const toolResult = JSON.parse(asked[1].messages.at(-1).content[0].content);
  assert.match(toolResult.note, /instagram is not linked/);
  assert.match(sysText(asked[0].system), /Linked right now: TikTok/);
});

test("publish card routes: linking is noticed once, Post now goes out through the shared path, a used card is closed, Ignore closes", async () => {
  const tables = { ...baseTables(), studio_jobs: [doneVideoJob()], studio_social_profiles: [{ user_id: ANN, profile_key: "pk-ann", accounts: [] }], studio_social_prefs: [], studio_social_posts: [] } as any;
  const sb = fakeSb(tables, rpcs(tables));
  const c = convo({ messages: [
    { id: "m1", role: "assistant", text: "All done.", at: "2026-10-30T00:00:00Z", publish: { id: "card-1", items: [{ job_id: JOBV, output_key: `${ANN}/${JOBV}/01.mp4` }], status: "open", linked_seen: [] } },
    { id: "m2", role: "assistant", text: "Another.", at: "2026-10-30T00:00:01Z", publish: { id: "card-2", items: [{ job_id: JOBV, output_key: `${ANN}/${JOBV}/02.mp4` }], status: "open", linked_seen: [] } },
  ] as any });
  tables.studio_conversations.push(c);
  const ayr = withAyr(fakeClaude([]).fetchFn);
  const app = express(); app.use(express.json());
  app.use((req: any, _res, next) => { req.auth = { user_id: ANN, email: "ann@synthetic.invalid" }; req.profile = { role: "user", user_id: ANN }; next(); });
  app.use(accountAccess(() => sb));
  registerAssistant(app, () => sb, deps(ayr.f, { env: SOCIAL_ENV }));
  const server = app.listen(0); await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as any).port}/api/studio/assistant/conversations/${CONVO}`;
  const post = async (path: string, body: any = {}) => { const r = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  try {
    const l1 = await post("/social-linked");
    assert.match(l1.body.conversation.messages.at(-1).text, /TikTok and YouTube are linked/);
    const n = l1.body.conversation.messages.length;
    assert.equal((await post("/social-linked")).body.conversation.messages.length, n, "the same networks are announced once");
    const sent = await post("/publish/card-2", { action: "now", platforms: ["tiktok"], caption: "Launch day" });
    assert.equal(sent.status, 200);
    const msgs = sent.body.conversation.messages;
    assert.equal(msgs.find((m: any) => m.publish?.id === "card-2").publish.status, "sent");
    assert.match(msgs.at(-1).text, /On its way to TikTok/);
    assert.equal(tables.studio_social_posts.length, 1);
    assert.equal(tables.studio_social_posts[0].conversation_id, CONVO);
    const postCall = ayr.calls.find((x) => x.path === "/post");
    assert.equal(postCall.headers["Profile-Key"], "pk-ann"); assert.equal(postCall.body.post, "Launch day");
    assert.equal((await post("/publish/card-2", { action: "now", platforms: ["tiktok"] })).body.error, "card_closed");
    const ig = await post("/publish/card-1/ignore");
    assert.equal(ig.body.conversation.messages.find((m: any) => m.publish?.id === "card-1").publish.status, "ignored");
    assert.equal(tables.studio_social_prefs.length, 0, "with networks linked, ignoring is not a no to linking");
  } finally { await new Promise((r) => server.close(r)); }
});

test("saving a chat never undoes a card press made meanwhile, and keeps the messages the press added", () => {
  const card = (status: any, extra: any = {}) => ({ id: "c1", items: [], status, ...extra });
  const mine: any[] = [{ id: "m1", role: "user", text: "hi", at: "1" }, { id: "m2", role: "assistant", text: "post?", at: "2", publish: card("open", { linked_seen: ["tiktok"] }) }, { id: "m4", role: "assistant", text: "new reply", at: "4" }];
  const stored: any[] = [{ id: "m1", role: "user", text: "hi", at: "1" }, { id: "m2", role: "assistant", text: "post?", at: "2", publish: card("sent", { post_ids: ["p1"], linked_seen: ["youtube"] }) }, { id: "m3", role: "assistant", text: "On its way", at: "3" }];
  const out = mergeMessages(stored, mine);
  assert.deepEqual(out.map((m) => m.id), ["m1", "m2", "m3", "m4"]);
  assert.equal(out[1].publish!.status, "sent"); assert.deepEqual(out[1].publish!.post_ids, ["p1"]);
  assert.deepEqual(out[1].publish!.linked_seen!.sort(), ["tiktok", "youtube"]);
  // a card only moves forward: an open stored card does not reopen one this save closed
  const back = mergeMessages([{ ...stored[1], publish: card("open") }], [{ ...stored[1], publish: card("ignored") }]);
  assert.equal(back[0].publish!.status, "ignored");
});

test("an account: list_account returns its videos most viewed first; import_account_posts refuses without the person's rights word, then starts one import job", async () => {
  const tables = baseTables(); const sb = fakeSb(tables, rpcs(tables));
  const { fetchFn, asked } = fakeClaude([
    toolReply("list_account", { url: "https://www.tiktok.com/@core_live" }),
    toolReply("import_account_posts", { urls: ["https://www.tiktok.com/@core_live/video/7301000000002"], rights_confirmed: false }),
    toolReply("import_account_posts", { urls: ["https://www.tiktok.com/@core_live/video/7301000000002", "https://www.tiktok.com/@core_live/video/7301000000001"], name: "@core_live", rights_confirmed: true }),
    textReply("Two videos are on their way into @core_live."),
  ], (url) => (url.includes("/v3/tiktok/profile/videos") ? { has_more: false, aweme_list: [
    { aweme_id: "7301000000001", desc: "quiet one", create_time: 1761000000, statistics: { play_count: 100, digg_count: 3 }, video: { duration: 20000 } },
    { aweme_id: "7301000000002", desc: "the hit", create_time: 1761000100, statistics: { play_count: 900, digg_count: 80 }, video: { duration: 30000 } },
  ] } : {}));
  const c = convo(); tables.studio_conversations.push(c);
  const out = await runTurn(sb, deps(fetchFn), c, { text: "bring in the best videos from tiktok.com/@core_live", attachments: [], links: [] });
  const r1 = JSON.parse(asked[1].messages[2].content[0].content);
  assert.equal(r1.ok, true); assert.equal(r1.account, "@core_live on tiktok"); assert.equal(r1.posts[0].views, 900); assert.equal(r1.posts[0].seconds, 30); assert.equal(r1.more, null);
  const r2 = JSON.parse(asked[2].messages[4].content[0].content);
  assert.equal(r2.ok, false); assert.equal(r2.error, "rights_required");
  const r3 = JSON.parse(asked[3].messages[6].content[0].content);
  assert.equal(r3.ok, true); assert.equal(r3.videos, 2); assert.ok(r3.credits > 0);
  const jobs = sb.calls.filter((x: any) => x.name === "studio_create_job");
  assert.equal(jobs.length, 1); assert.equal(jobs[0].args.p_tool, "import"); assert.equal(jobs[0].args.p_options.links.length, 2); assert.equal(jobs[0].args.p_options.via, "chat");
  assert.match(out.messages[out.messages.length - 1].text ?? "", /on their way/);
});

test("the assistant knows how long a YouTube link Clips takes: 24 hours once long videos are open to everyone, 3 before", () => {
  const base = { tools: { clips: true }, costs: COSTS, plans: PLANS, env: ENV, styles: [], user: { plan: "creator", status: "active", balance: 100, parallel_jobs: 2, assets: [], recent_jobs: [] } } as any;
  const closed = buildSystemPrompt({ ...base, env: { ...ENV, STUDIO_CLIPS_LONG: "" } });
  assert.match(closed, /a YouTube link up to 3 hours, or an uploaded video up to 4 GB and 3 hours/);
  const open = buildSystemPrompt({ ...base, env: { ...ENV, STUDIO_CLIPS_LONG: "on" } });
  assert.match(open, /a YouTube link up to 24 hours; over 3 hours, reading it never costs more than 350 credits, or an uploaded video up to 4 GB and 3 hours/);
});

// ---------------------------------------------------------------------------------------------------
// Dec 7 2026: replies cut off at the length cap, and stories from a pasted script
// ---------------------------------------------------------------------------------------------------
const cutReply = () => ({ stop_reason: "max_tokens", content: [{ type: "text", text: "I'll plan eight scenes: scene one, the timer above" }, { type: "tool_use", id: "tu_cut", name: "propose_plan", input: {} }] });
const STORY_ENV: Record<string, string | undefined> = { ...ENV, STUDIO_STORIES_ENABLED: "true", STUDIO_KAGE_MOTION_ENABLED: "true", STUDIO_STORY_STYLES_ENABLED: "true", STUDIO_STORY_STYLES_OPEN: "true", STUDIO_STORY_PREMIUM_ENABLED: "true", STUDIO_STORY_EXPLAINER_ENABLED: "true", STUDIO_STORY_EXPLAINER_OPEN: "true" };
const SCRIPT = "In this world, everyone has a timer above their head. It counts down to the moment they meet their soulmate. Mine has said zero for three years. Today a girl walks past me, and her timer says zero too. Then both timers turn red.";

test("a reply cut off at the length cap is asked again, shorter; the cut words are never shown, and the cap is 4000", async () => {
  const tables = baseTables(); const sb = fakeSb(tables, rpcs(tables));
  const { fetchFn, asked } = fakeClaude([cutReply(), textReply("Do you want one finished film, or the scenes as separate clips?")]);
  const c = convo(); tables.studio_conversations.push(c);
  const out = await runTurn(sb, deps(fetchFn), c, { text: "generate the scenes from this script please", attachments: [], links: [] });
  assert.equal(asked.length, 2);
  assert.equal(asked[0].max_tokens, CHAT_MAX_TOKENS); assert.equal(CHAT_MAX_TOKENS, 4000);
  assert.equal(out.messages[1].text, "Do you want one finished film, or the scenes as separate clips?");
  assert.doesNotMatch(out.messages[1].text, /did not get that|timer above/);
  // the retry note rides on the person's turn, so the roles still alternate
  const roles = asked[1].messages.map((m: any) => m.role);
  assert.deepEqual(roles, ["user"]);
  assert.match(JSON.stringify(asked[1].messages[0].content), /cut off at the length limit/);
});

test("cut off twice: the reply says what to do next, never 'say it another way'", async () => {
  const tables = baseTables(); const sb = fakeSb(tables, rpcs(tables));
  const { fetchFn, asked } = fakeClaude([cutReply(), cutReply()]);
  const c = convo(); tables.studio_conversations.push(c);
  const out = await runTurn(sb, deps(fetchFn), c, { text: "make the whole series", attachments: [], links: [] });
  assert.equal(asked.length, 2);
  assert.equal(out.messages[1].text, CUT_OFF_REPLY);
  assert.equal(out.plan, null);
});

test("story steps: a pasted script becomes one Block Town film, priced as the Stories page prices it, words kept exactly", async () => {
  const q = storyStep(STORY_ENV, { style: "blocky", script: SCRIPT, topic: "Everyone has a timer" }, 1);
  assert.ok(q.credits > 0);
  assert.equal(q.options.story.style, "blocky"); assert.equal(q.options.story.script, SCRIPT.replace(/\s+/g, " "));
  assert.equal(q.options.story.byo, undefined, "the chat never makes a film written in the person's own chat");
  assert.equal(q.options.request.script, SCRIPT);
  // the other kinds are written from a topic; a script there is refused with a reason the model can act on
  assert.throws(() => storyStep(STORY_ENV, { style: "explainer", script: SCRIPT }, 2), (e: any) => e.code === "plan_invalid" && /Block Town/.test(e.message));
  const ex = storyStep(STORY_ENV, { style: "explainer", topic: "a bunker under your backyard", seconds: 50 }, 1);
  assert.equal(ex.options.story.kind, "explainer"); assert.equal(ex.options.seconds, 50);
  // too long: refused before pricing, with the count
  assert.throws(() => storyStep(STORY_ENV, { style: "blocky", script: "word ".repeat(450) }, 1), (e: any) => e.code === "plan_invalid" && /450/.test(e.message));
  // closed switches say so instead of pricing a film nobody can make
  assert.throws(() => storyStep({ ...STORY_ENV, STUDIO_STORY_STYLES_OPEN: undefined }, { style: "blocky", script: SCRIPT }, 1), (e: any) => e.code === "plan_invalid" && /not open/.test(e.message));
});

test("a story plan runs as a Kage Motion film job, re-priced at start from what was asked", async () => {
  const tables = baseTables(); const sb = fakeSb(tables, rpcs(tables));
  const ctx = { ...ctxFor(sb), env: STORY_ENV, tools: { ...ctxFor(sb).tools, story: true, story_styles: true } };
  const plan = await pricePlan(ctx as any, { title: "Everyone has a timer", steps: [{ tool: "story", label: "The script as a Block Town film", source: null, options: { style: "blocky", script: SCRIPT } }] });
  assert.equal(plan.steps[0].estimate, false); assert.ok(plan.total_credits > 0);
  assert.equal(plan.steps[0].output, "video");
  // without any story switch the step is refused
  await assert.rejects(pricePlan({ ...ctxFor(sb), env: STORY_ENV } as any, { title: "x", steps: [{ tool: "story", label: "x", source: null, options: { style: "blocky", script: SCRIPT } }] }), (e: any) => /not taking jobs/.test(e.message));
  const c = convo({ plan }); tables.studio_conversations.push(c);
  startRun(c);
  await advanceRun(sb, deps(fakeClaude([]).fetchFn, { env: STORY_ENV }), c);
  const created = sb.calls.filter((x: any) => x.name === "studio_create_job");
  assert.equal(created.length, 1);
  assert.equal(created[0].args.p_tool, "kage_motion"); assert.equal(created[0].args.p_asset, null);
  assert.equal(created[0].args.p_credits, plan.total_credits);
  assert.equal(created[0].args.p_options.story.style, "blocky"); assert.equal(created[0].args.p_options.via, "chat");
});

test("knowledge: with stories open, a pasted script is planned as a film or as scenes, never answered with 'do you have footage'", () => {
  const tools = { ...ctxFor(null).tools, story: true, story_styles: true, story_explainer: true };
  const p = buildSystemPrompt({ tools, costs: COSTS, plans: PLANS, env: STORY_ENV, styles: STYLES, today: "2026-12-07", user: { plan: "starter", status: "active", balance: 300, parallel_jobs: 1, assets: [], recent_jobs: [] } });
  assert.match(p, /Stories \(open\)/); assert.match(p, /Block Town/); assert.match(p, /do not ask for footage/);
  const off = buildSystemPrompt({ tools: ctxFor(null).tools, costs: COSTS, plans: PLANS, env: ENV, styles: STYLES, today: "2026-12-07", user: { plan: "starter", status: "active", balance: 300, parallel_jobs: 1, assets: [], recent_jobs: [] } });
  assert.doesNotMatch(off, /Stories \(open\)/); assert.match(off, /up to six short clips/);
});

test("frame shape: the chat's slips (aspect, ratio, vertical) become the model's aspect_ratio; a wrong name is answered with the real ones", () => {
  const zimage = { schema: { properties: { prompt: { type: "string" }, aspect_ratio: { enum: ["1:1", "2:3", "3:2", "9:16", "16:9"] }, resolution: { enum: ["1k", "2k"] } } } };
  assert.deepEqual(chatParams(zimage, { prompt: "a mansion", aspect: "9:16" }), { prompt: "a mansion", aspect_ratio: "9:16" });
  assert.deepEqual(chatParams(zimage, { ratio: "vertical" }), { aspect_ratio: "9:16" });
  assert.deepEqual(chatParams(zimage, { aspectRatio: "landscape" }), { aspect_ratio: "16:9" });
  assert.deepEqual(chatParams(zimage, { aspect_ratio: "9x16" }), { aspect_ratio: "9:16" });
  assert.deepEqual(chatParams(zimage, { orientation: "square" }), { aspect_ratio: "1:1" });
  // the real name wins over a slip; a value the model does not offer is left for the strict check to refuse
  assert.deepEqual(chatParams(zimage, { aspect_ratio: "2:3", aspect: "9:16" }), { aspect_ratio: "2:3" });
  assert.deepEqual(chatParams(zimage, { aspect: "5:4" }), { aspect_ratio: "5:4" });
  // a model without aspect_ratio is not touched (the check names its settings)
  const edit = { schema: { properties: { prompt: { type: "string" } } } };
  assert.deepEqual(chatParams(edit, { aspect: "9:16" }), { aspect: "9:16" });
  // the prompt shows the setting by its real name
  const p = buildSystemPrompt({ tools: ctxFor(null).tools, costs: COSTS, plans: PLANS, env: ENV, styles: STYLES, today: "2026-12-07", user: { plan: "starter", status: "active", balance: 300, parallel_jobs: 1, assets: [], recent_jobs: [] } });
  assert.match(p, /aspect_ratio \d+:\d+\//); assert.doesNotMatch(p, /[|;] aspect \d/);
});

test("an unknown setting is refused with the model's real settings named", () => {
  const inst: any = { schema: { properties: { prompt: { type: "string" }, aspect_ratio: { enum: ["9:16"] }, image_url: { type: "string" } } }, media_fields: { image_url: "image" }, required: [] };
  assert.throws(() => validateParams(inst, { prompt: "x", aspect: "9:16" }), (e: any) => e.code === "param_unknown" && /settings are: prompt, aspect_ratio$/.test(e.message));
});

test("the prompt goes in two blocks: the shared part (cached for everyone) and the person's own part, with nothing personal in the shared one", async () => {
  const tables = baseTables(); const sb = fakeSb(tables, rpcs(tables));
  const { fetchFn, asked } = fakeClaude([textReply("Hi.")]);
  const c = convo(); tables.studio_conversations.push(c);
  await runTurn(sb, deps(fetchFn), c, { text: "hello", attachments: [], links: [] });
  const sys = asked[0].system;
  assert.ok(Array.isArray(sys) && sys.length === 2);
  assert.deepEqual(sys[0].cache_control, { type: "ephemeral" }); assert.equal(sys[1].cache_control, undefined);
  assert.match(sys[0].text, /THE TOOLS/); assert.match(sys[0].text, /INSTRUMENTS \(id/);
  assert.doesNotMatch(sys[0].text, /podcast\.mp4|Balance:|THIS PERSON|Linked right now/);
  assert.match(sys[1].text, /THIS PERSON[\s\S]*podcast\.mp4/);
  // two different people get the very same shared block (so one cache serves both)
  const other = { ...c, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", user_id: "ffffffff-ffff-4fff-8fff-ffffffffffff", messages: [] };
  tables.studio_conversations.push(other);
  const two = fakeClaude([textReply("Hi.")]);
  await runTurn(sb, deps(two.fetchFn), other, { text: "hello", attachments: [], links: [] });
  assert.equal(two.asked[0].system[0].text, sys[0].text);
});

// ---------------------------------------------------------------------------------------------------
// Dec 7 2026: the chat is the home page's front door: it opens tool pages ready to go, and holds up under load
// ---------------------------------------------------------------------------------------------------
import { openCard, channelOf, openToolRules } from "../src/studio-chat-open.js";
const OPEN_TOOLS = { clips: true, live_clips: true, story_styles: true, story_explainer: true, motivation: true, image: true, drama: true, tiktok_shop: true };

test("open_tool: '@name, 5 clips' opens Live Clips on that channel with the count set; the broadcast is left to pick", () => {
  const c = openCard(OPEN_TOOLS, { page: "live", fields: { channel: "@KaiCenat", count: 5, length: "over a minute", captions: true } });
  assert.equal(c.page, "live"); assert.equal(c.label, "Live Clips");
  assert.deepEqual(c.fields, { platform: "twitch", channel: "kaicenat", count: 5, length: "minute", captions: "bold_pop" });
  assert.match(c.missing.join(), /which broadcast/);
  assert.deepEqual(channelOf("kick.com/xqc"), { platform: "kick", login: "xqc" });
  assert.deepEqual(channelOf("@adin_ross", "kick"), { platform: "kick", login: "adin_ross" });
  assert.equal(channelOf("not a name!"), null);
  // a past broadcast's link needs no pick
  const vod = openCard(OPEN_TOOLS, { page: "live", fields: { url: "https://www.twitch.tv/videos/2345678901", count: 60 } });
  assert.equal(vod.fields.url, "https://www.twitch.tv/videos/2345678901"); assert.equal(vod.fields.count, 50, "capped at the page's 50"); assert.deepEqual(vod.missing, []);
});

test("open_tool: YouTube clips, Block Town scripts, explainers, motivation, images and cliffhangers are checked against what each page offers", () => {
  const yt = openCard(OPEN_TOOLS, { page: "clips", fields: { url: "https://youtu.be/dQw4w9WgXcQ", count: 8, length: "45", format: "whole frame", captions: "karaoke" } });
  assert.deepEqual(yt.fields, { url: "https://youtu.be/dQw4w9WgXcQ", count: 8, length: "long", captions: "karaoke", format: "original" });
  assert.throws(() => openCard(OPEN_TOOLS, { page: "clips", fields: { url: "https://twitch.tv/videos/123456789" } }), /YouTube/);
  const none = openCard(OPEN_TOOLS, { page: "clips", fields: {} });
  assert.match(none.missing.join(), /YouTube link/);
  const town = openCard(OPEN_TOOLS, { page: "town", fields: { script: SCRIPT, topic: "Everyone has a timer", seconds: 999 } });
  assert.equal(town.fields.script, SCRIPT); assert.equal(town.fields.seconds, undefined, "a script sets its own length");
  assert.throws(() => openCard(OPEN_TOOLS, { page: "town", fields: { script: "word ".repeat(500) } }), /500/);
  const ex = openCard(OPEN_TOOLS, { page: "stories", fields: { topic: "what a bunker under your backyard looks like", seconds: 60 } });
  assert.deepEqual(ex.fields, { topic: "what a bunker under your backyard looks like", seconds: 50 });
  const mo = openCard(OPEN_TOOLS, { page: "motivation", fields: { topic: "waking up at 5am", seconds: 60, shape: "vertical" } });
  assert.deepEqual(mo.fields, { topic: "waking up at 5am", seconds: 60, shape: "9:16" });
  const img = openCard(OPEN_TOOLS, { page: "image", fields: { prompt: "a neon samurai in the rain", shape: "portrait", count: 9 } });
  assert.deepEqual(img.fields, { prompt: "a neon samurai in the rain", shape: "9:16", count: 6 });
  const dr = openCard(OPEN_TOOLS, { page: "cliffhanger", fields: { story: "She finds her husband's second phone ringing in the car", vibe: "Thriller", length: 75 } });
  assert.equal(dr.fields.vibe, "thriller"); assert.ok(dr.fields.length === 60 || dr.fields.length === 90); assert.match(dr.missing.join(), /who plays/);
  // a page that is not open, or not a page, is refused with a reason the model can act on
  assert.throws(() => openCard({ clips: true }, { page: "live", fields: { channel: "@x1" } }), (e: any) => e.code === "open_closed");
  assert.throws(() => openCard(OPEN_TOOLS, { page: "rocket", fields: {} }), (e: any) => e.code === "open_unknown" && /clips/.test(e.message));
  // the rules only teach the pages that are open
  const rules = openToolRules({ clips: true }).join("\n");
  assert.match(rules, /YouTube/); assert.doesNotMatch(rules, /Block Town|Streams:/);
});

test("a turn: the model opens a page; the reply carries the card, and the first answer of a chat opens it by itself", async () => {
  const tables = baseTables(); const sb = fakeSb(tables, rpcs(tables));
  const env = { ...ENV, STUDIO_LIVE_CLIPS_ENABLED: "true", STUDIO_LIVE_CLIPS_OPEN: "true", ELEVENLABS_API_KEY: "el", TWITCH_CLIENT_ID: "t", TWITCH_CLIENT_SECRET: "s" };
  const { fetchFn, asked } = fakeClaude([
    toolReply("open_tool", { page: "live", fields: { channel: "@kaicenat", count: 5 } }),
    textReply("Live Clips is opening on @kaicenat with 5 clips set. Pick the broadcast there."),
    toolReply("open_tool", { page: "live", fields: { channel: "@xqc", count: 3 } }),
    textReply("Opening xQc."),
  ]);
  const c = convo(); tables.studio_conversations.push(c);
  const out = await runTurn(sb, deps(fetchFn, { env }), c, { text: "clip @kaicenat give me 5 clips", attachments: [], links: [] });
  const live = (await import("../src/studio-live-clips.js")).liveClipsOpen(env);
  assert.ok(live);
  const m = out.messages[1];
  assert.equal(m.open?.page, "live"); assert.equal(m.open?.auto, true); assert.equal(m.open?.fields.count, 5);
  const result = JSON.parse(asked[1].messages[asked[1].messages.length - 1].content[0].content);
  assert.equal(result.ok, true); assert.match(result.they_choose_on_the_page.join(), /broadcast/);
  const again = await runTurn(sb, deps(fetchFn, { env }), out, { text: "now xqc, 3 clips", attachments: [], links: [] });
  assert.equal(again.messages[3].open?.auto, undefined, "later answers show the card; only the first opens by itself");
});

test("busy Claude: one retry before an error; the hourly message limit stops a loop and counts only this hour's messages", async () => {
  const tables = baseTables(); const sb = fakeSb(tables, rpcs(tables));
  let calls = 0;
  const flaky: any = async (url: string) => { if (!String(url).startsWith("https://api.anthropic.com")) throw new Error("unexpected"); calls++; return calls === 1 ? new Response("overloaded", { status: 529 }) : new Response(JSON.stringify(textReply("Here.")), { status: 200 }); };
  const c = convo(); tables.studio_conversations.push(c);
  const out = await runTurn(sb, deps(flaky), c, { text: "hi", attachments: [], links: [] });
  assert.equal(calls, 2); assert.equal(out.messages[1].text, "Here.");
  const now = Date.now();
  const msgs = (n: number, agoMs: number) => Array.from({ length: n }, (_, k) => ({ id: `m${k}`, role: "user", text: "x", at: new Date(now - agoMs).toISOString() }));
  const t2: any = { studio_conversations: [{ id: "c1", user_id: ANN, updated_at: new Date(now - 60_000).toISOString(), messages: [...msgs(9, 60_000), ...msgs(30, 2 * 3600_000)] }] };
  await checkChatRate(fakeSb(t2), ANN, { STUDIO_CHAT_HOURLY: "10" });
  t2.studio_conversations[0].messages.push(...msgs(1, 1000));
  await assert.rejects(checkChatRate(fakeSb(t2), ANN, { STUDIO_CHAT_HOURLY: "10" }), (e: any) => e.code === "chat_rate_limited" && e.status === 429);
});

test("linking accounts opens Publish on its accounts list (only while posting is on); the paused managed service is never offered", () => {
  const c = openCard({ social: true }, { page: "connect", fields: {} });
  assert.equal(c.label, "Link your accounts"); assert.deepEqual(c.fields, {}); assert.match(c.missing.join(), /secure page/);
  assert.throws(() => openCard({ clips: true }, { page: "connect", fields: {} }), (e: any) => e.code === "open_closed");
  assert.match(openToolRules({ social: true }).join("\n"), /page connect/);
  const p = buildSystemPrompt({ tools: ctxFor(null).tools, costs: COSTS, plans: PLANS, env: ENV, styles: STYLES, today: "2026-12-07", user: { plan: "starter", status: "active", balance: 300, parallel_jobs: 1, assets: [], recent_jobs: [] } });
  assert.doesNotMatch(p, /clone8\.io\/apply|invite-only, by application/);
  assert.match(p, /managed service is paused[^.]*never offer it/);
});

test("a link pasted again hands back the copy already read (its characters are paid for), only when asked", async () => {
  const same = ["https://www.tiktok.com/@cat/video/7301000001", "https://www.tiktok.com/@cat/video/7301000001?is_from_webapp=1&sender_device=pc"];
  assert.equal(linkVideoKey(same[0]), linkVideoKey(same[1])); assert.equal(linkVideoKey("https://www.instagram.com/reel/C1x_a-b/?igsh=z"), linkVideoKey("https://instagram.com/cat/p/C1x_a-b/"));
  assert.equal(linkVideoKey("https://youtu.be/dQw4w9WgXcQ"), linkVideoKey("https://www.youtube.com/watch?v=dQw4w9WgXcQ")); assert.equal(linkVideoKey("https://www.tiktok.com/@cat"), null); assert.equal(linkVideoKey("https://evil.example/video/7301000001"), null);
  const tables = baseTables(), sb = fakeSb(tables, rpcs(tables)); let asked = 0;
  const { fetchFn } = fakeClaude([], () => { asked++; return { title: "cat", download_url: "https://cdn.example/dl.mp4" }; });
  const first = await importLink(sb, deps(fetchFn), ANN, same[0], { reuse: true }); assert.equal(asked, 1);
  const notRead = await importLink(sb, deps(fetchFn), ANN, same[1], { reuse: true });
  assert.notEqual(notRead.asset_id, first.asset_id, "a copy nothing was made from is not handed back");
  tables.studio_assets.find((r) => r.id === first.asset_id).probe.animecopy = { v: 1, characters: [] };
  const n = tables.studio_assets.length, before = asked;
  const again = await importLink(sb, deps(fetchFn), ANN, same[1], { reuse: true });
  assert.equal(again.asset_id, first.asset_id); assert.equal(again.seconds, 7.5); assert.equal(tables.studio_assets.length, n); assert.equal(asked, before, "nothing fetched, nothing stored");
  assert.notEqual((await importLink(sb, deps(fetchFn), ANN, same[1])).asset_id, first.asset_id, "every other page brings it in as before");
  assert.notEqual((await importLink(sb, deps(fetchFn), ANN, "https://www.tiktok.com/@cat/video/73010000019", { reuse: true })).asset_id, first.asset_id, "another video whose number contains this one's");
  tables.studio_assets.find((r) => r.id === first.asset_id).user_id = "someone-else";
  assert.notEqual((await importLink(sb, deps(fetchFn), ANN, same[0], { reuse: true })).asset_id, first.asset_id, "never another person's copy");
});
