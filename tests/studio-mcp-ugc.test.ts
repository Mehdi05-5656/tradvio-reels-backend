import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { MCP_PATH, MCP_TOOLS, registerMcp } from "../src/studio-mcp.js";
import { MODEL_TOOLS } from "../src/studio-mcp-models.js";
import { SKILL_TOOLS } from "../src/studio-mcp-skills.js";
import { SOCIAL_TOOLS } from "../src/studio-mcp-social.js";
import { runUgcTool, UGC_TOOLS } from "../src/studio-mcp-ugc.js";
import { UGC_TEMPLATES } from "../src/studio-ugc-templates.js";

type Call = { method: string; path: string; body?: any };
const fakeStudio = (answers: Record<string, { status: number; json: any }>) => {
  const calls: Call[] = [];
  const call = async (method: "GET" | "POST", path: string, body?: unknown) => { calls.push({ method, path, body }); return answers[`${method} ${path.split("?")[0]}`] ?? { status: 404, json: { error: "nope" } }; };
  return { call, calls };
};
const T = UGC_TEMPLATES[0];
const CONFIG = { status: 200, json: { price: { credits: 20 }, templates: [{ id: T.id, title: T.title, line: T.line, fps: T.fps, body_seconds: 26.43, hook: T.hook, cues: T.cues, guidance: T.guidance, endings: T.endings, keyword: T.keyword, ready: true }] } };
const ME = { status: 200, json: { balance: 900, active: true } };
const HOOK = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", BODY = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const text = (r: any) => r.content[0].text as string;

test("the UGC tools have unique names, none clashing with the connector's others, and each explains itself", () => {
  const names = [...MCP_TOOLS, ...MODEL_TOOLS, ...SKILL_TOOLS, ...SOCIAL_TOOLS, ...UGC_TOOLS].map((t) => t.name);
  assert.equal(new Set(names).size, names.length);
  for (const t of UGC_TOOLS) assert.ok(t.description.length > 60, t.name);
});

test("skills: the recipe says what to film as advice, sends the person to Clone8 to upload, and never hands over a reference hook", async () => {
  const s = fakeStudio({ "GET /api/studio/ugc/config": CONFIG });
  const r = (await runUgcTool("clone8_ugc_skills", {}, s.call))!;
  const t = text(r);
  assert.match(t, /Skill clipping_stopwatch: Clips: stopwatch how-to/); assert.match(t, /20 credits a finished video/); assert.match(t, /Nothing is generated/);
  assert.match(t, /advice only/); assert.match(t, /Sitting down, in a room: usually yes/); assert.match(t, /Computer in frame/); assert.match(t, /Pretend typing/);
  assert.match(t, /app\.clone8\.io\/#studio\/library/); assert.match(t, /clone8_library/); assert.match(t, /clone8_ugc_takes/); assert.match(t, /confirm: true/);
  assert.match(t, /A hook: any length up to 30 seconds, ideally under 7/); assert.match(t, /at least 27 seconds/);
  assert.match(t, /a recipe, not new rules/);
  for (const ref of T.reference_hooks) assert.ok(!t.includes(ref), `the recipe must not carry a reference hook: ${ref}`);
  assert.doesNotMatch(t, /\$5k/);
  assert.equal(r.structuredContent?.credits, 20);
  assert.equal((await runUgcTool("clone8_ugc_skills", { skill: "nope" }, s.call))!.isError, true);
  // closed for this person: the Studio's own refusal, in its words
  const closed = (await runUgcTool("clone8_ugc_skills", {}, fakeStudio({ "GET /api/studio/ugc/config": { status: 403, json: { error: "ugc_off", detail: "UGC Skills is not open yet" } } }).call))!;
  assert.equal(closed.isError, true); assert.match(text(closed), /not open yet/);
  assert.equal(await runUgcTool("clone8_account", {}, s.call), null, "not one of these tools");
});

test("takes: what is said, a hook's start and end from the words, whether a body lines up; frames only when asked", async () => {
  const takes = { status: 200, json: { body_seconds: 26.43, hook_seconds: { min: 2, max: 8 }, look: BODY, strip: "QUJD", takes: [
    { asset_id: HOOK, name: "hook 1.mov", seconds: 6.37, width: 1920, height: 1080, long_enough_for_body: false, words: [{ w: "nobody", t0: 1.2, t1: 1.5 }, { w: "believes", t0: 1.5, t1: 1.9 }, { w: "this", t0: 1.9, t1: 2.2 }], hook_suggest: { start: 0.95, end: 2.95, fits: true } },
    { asset_id: BODY, name: "body.mov", seconds: 41.8, width: 1920, height: 1080, long_enough_for_body: true, words: [], timed: { timed: true, body_start_s: 11.3782, rate: 1.000261 } },
    { asset_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", name: "free.mov", seconds: 35, long_enough_for_body: true, words: [], timed: { timed: false, why: "The guide's count-in is not heard in this take." } },
  ] } };
  const s = fakeStudio({ "POST /api/studio/ugc/takes": takes });
  const r = (await runUgcTool("clone8_ugc_takes", { skill: "clipping_stopwatch", asset_ids: [HOOK, BODY, "not-an-id"], look: BODY }, s.call))!;
  assert.deepEqual(s.calls[0].body, { template: "clipping_stopwatch", asset_ids: [HOOK, BODY], look: BODY });
  const t = text(r);
  assert.match(t, /hook 1\.mov .*says "nobody believes this" \(first word at 1\.2 s, last ends at 2\.2 s\)\. As a hook: 0\.9 s to 3\.0 s\. Too short for a body/);
  assert.match(t, /body\.mov .*nobody speaks in it\. As a body: timed, it lines up with the screen \(the body starts at 11\.4 s\)/);
  assert.match(t, /free\.mov .*As a body: free take only\. The guide's count-in is not heard/);
  assert.match(t, /8 frames spread across body\.mov/);
  assert.deepEqual(r.content[1], { type: "image", data: "QUJD", mimeType: "image/jpeg" });
  const plain = (await runUgcTool("clone8_ugc_takes", { skill: "clipping_stopwatch", asset_ids: [HOOK] }, fakeStudio({ "POST /api/studio/ugc/takes": { status: 200, json: { ...takes.json, strip: null, look: null } } }).call))!;
  assert.equal(plain.content.length, 1, "no picture unless asked");
  assert.equal((await runUgcTool("clone8_ugc_takes", { skill: "clipping_stopwatch", asset_ids: [] }, s.call))!.isError, true);
  assert.equal((await runUgcTool("clone8_ugc_takes", { asset_ids: [HOOK] }, s.call))!.isError, true, "which skill");
});

test("hook check: their own passes; a copy comes back with the reason, not as an error; no line is fine", async () => {
  const own = fakeStudio({ "POST /api/studio/ugc/hook-check": { status: 200, json: { ok: true, why: "", note: null } } });
  assert.match(text((await runUgcTool("clone8_ugc_hook_check", { skill: "clipping_stopwatch", line: "My roommate thinks clipping is fake so I timed it", hook_asset_id: HOOK }, own.call))!), /their own/);
  assert.deepEqual(own.calls[0].body, { template: "clipping_stopwatch", text: "My roommate thinks clipping is fake so I timed it", hook_asset_id: HOOK });
  const copy = (await runUgcTool("clone8_ugc_hook_check", { skill: "clipping_stopwatch", line: "How to make it" }, fakeStudio({ "POST /api/studio/ugc/hook-check": { status: 200, json: { ok: false, why: "Too close to a reference hook." } } }).call))!;
  assert.ok(!copy.isError); assert.match(text(copy), /Not usable: Too close to a reference hook/); assert.equal(copy.structuredContent?.ok, false);
  const none = fakeStudio({});
  assert.match(text((await runUgcTool("clone8_ugc_hook_check", { skill: "clipping_stopwatch", line: "  " }, none.call))!), /No line is fine/); assert.equal(none.calls.length, 0);
});

test("make: without confirm the price and what will be made, nothing started; with confirm the job; a refusal in the Studio's words", async () => {
  const quoted = { status: 200, json: { tool: "ugc_video", credits: 20, summary: "Clips: stopwatch how-to · 31 s", options: { hook: { in: 0.95, frames: 60 }, body: { timed: true, start: 11.3782 } } } };
  const s = fakeStudio({ "POST /api/studio/quote": quoted, "GET /api/studio/me": ME, "POST /api/studio/jobs": { status: 201, json: { job: { id: "job-9" } } } });
  const args = { skill: "clipping_stopwatch", hook: { asset_id: HOOK, start: 0.95, end: 2.95 }, body: { asset_id: BODY, timed: true }, hook_lines: ["Nobody believes this", "so I timed it"], ending: "5 clips ready to post|(comment \"CLIPS\" for the link)" };
  const price = (await runUgcTool("clone8_ugc_make", args, s.call))!;
  assert.match(text(price), /20 credits \(balance 900\)\. Nothing has been spent/); assert.match(text(price), /Hook 2\.0 s from 0\.9 s, with "Nobody believes this \/ so I timed it" above it; body timed to the screen \(starts at 11\.4 s\)/);
  assert.ok(!s.calls.some((c) => c.path === "/api/studio/jobs"), "no job without confirm");
  assert.deepEqual(s.calls.find((c) => c.path === "/api/studio/quote")!.body, { tool: "ugc_video", asset_id: BODY, options: { template: "clipping_stopwatch", hook: { asset_id: HOOK, in: 0.95, out: 2.95 }, body: { asset_id: BODY, timed: true, start: 0 }, hook_text: ["Nobody believes this", "so I timed it"], ending: "5 clips ready to post|(comment \"CLIPS\" for the link)" } });
  const go = (await runUgcTool("clone8_ugc_make", { ...args, confirm: true }, s.call))!;
  assert.equal(go.structuredContent?.job_id, "job-9"); assert.match(text(go), /clone8_job/); assert.match(text(go), /#studio\/library/);
  // the Studio refuses before any credit: its words reach the chat, nothing is started
  const no = fakeStudio({ "POST /api/studio/quote": { status: 409, json: { error: "ugc_guide_not_heard", detail: "The guide's count-in is not heard in this take. Film with the guide playing at a normal volume and the phone already recording, or use this take as a free one." } }, "GET /api/studio/me": ME });
  const refused = (await runUgcTool("clone8_ugc_make", { ...args, confirm: true }, no.call))!;
  assert.equal(refused.isError, true); assert.match(text(refused), /use this take as a free one/); assert.ok(!no.calls.some((c) => c.path === "/api/studio/jobs"));
  // no plan: said with the price, never started
  const planless = fakeStudio({ "POST /api/studio/quote": quoted, "GET /api/studio/me": { status: 200, json: { balance: 0, active: false } }, "POST /api/studio/jobs": { status: 201, json: { job: { id: "x" } } } });
  const np = (await runUgcTool("clone8_ugc_make", { ...args, confirm: true }, planless.call))!;
  assert.match(text(np), /needs a Clone8 plan first/); assert.ok(!planless.calls.some((c) => c.path === "/api/studio/jobs"));
  assert.equal((await runUgcTool("clone8_ugc_make", { skill: "clipping_stopwatch", hook: { asset_id: "x" }, body: { asset_id: BODY } }, s.call))!.isError, true);
});

// ------------------------------------------------------------------ who is shown the tools
const ON = { STUDIO_MCP_ENABLED: "true", STUDIO_MCP_OPEN: "true", SUPABASE_URL: "https://proj.supabase.co" };
async function serve(env: Record<string, string>) {
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { const u = req.header("x-test-user"); (req as any).auth = u ? { user_id: u, email: "someone@example.com" } : null; next(); });
  const fetchFn = (async () => new Response(JSON.stringify(CONFIG.json), { status: 200 })) as typeof fetch;
  registerMcp(app, () => ({}) as any, { env, fetchFn });
  const srv = app.listen(0); return { base: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() };
}
const rpc = async (base: string, body: unknown) => (await fetch(`${base}${MCP_PATH}`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "x-test-user": "u1", authorization: "Bearer t" }, body: JSON.stringify(body) })).json();

test("a customer is shown the UGC tools only once UGC Skills is open to everyone; before that the tools do not exist for them", async () => {
  const names = async (env: Record<string, string>) => { const s = await serve(env); try { return ((await rpc(s.base, { jsonrpc: "2.0", id: 1, method: "tools/list" })).result.tools as any[]).map((t) => t.name); } finally { s.close(); } };
  const ugc = UGC_TOOLS.map((t) => t.name);
  assert.ok(!(await names(ON)).some((n) => ugc.includes(n)), "feature off");
  assert.ok(!(await names({ ...ON, STUDIO_UGC_ENABLED: "true" })).some((n) => ugc.includes(n)), "on for admins only: a customer sees none of them");
  const open = await names({ ...ON, STUDIO_UGC_ENABLED: "true", STUDIO_UGC_OPEN: "true" });
  for (const n of ugc) assert.ok(open.includes(n), n);
  // and calling one by name while it is not theirs finds no such tool
  const s = await serve({ ...ON, STUDIO_UGC_ENABLED: "true" });
  try { const r = await rpc(s.base, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "clone8_ugc_skills", arguments: {} } }); assert.equal(r.result.isError, true); assert.match(r.result.content[0].text, /No tool called clone8_ugc_skills/); } finally { s.close(); }
  const o = await serve({ ...ON, STUDIO_UGC_ENABLED: "true", STUDIO_UGC_OPEN: "true" });
  try { const r = await rpc(o.base, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "clone8_ugc_skills", arguments: {} } }); assert.match(r.result.content[0].text, /Skill clipping_stopwatch/); } finally { o.close(); }
});

// ------------------------------------------------------------------ a skill's own templates (UGC Skills plan 2)
const TID = "354f2468-0674-4870-8059-da84cd09be02";
const SKILL_UGC = { role: "creator", owner_name: "Mehdi", payer: "owner", price: 20, cap: 300, templates: [
  { id: TID, name: "Clipping, stopwatch", line: "Clip a stream while the clock runs.", state: "live", guide: "https://signed/guide.mp4", parts: { hook: { min: 1, max: 30, ideal: 7, line: true }, body: { seconds: 26.43 } },
    directions: [{ id: "d1", line: "Sit at a desk, laptop in frame", more: "Your own room", at: 5, pic: null, must: false }, { id: "d2", line: "Say \"CLIPS\" at the end", more: null, at: 28, pic: null, must: true }] },
  { id: "11515a1b-af30-4e6e-a7e6-f0613a626b89", name: "Draft one", line: "", state: "draft", guide: null, parts: { hook: { min: 1, max: 30, ideal: 7 }, body: { seconds: 20 } }, directions: [] }] };

test("a skill with templates: Claude is told to say first what to film (a hook of any length, ideally under 7 s; a body reacting to the screen recording, which is already in)", async () => {
  const { skillRecipe } = await import("../src/studio-mcp-ugc.js");
  const t = skillRecipe({ slug: "clone8-clipping" }, SKILL_UGC);
  assert.match(t, /^UGC TEMPLATES OF \/clone8-clipping \(from Mehdi\)\. Mehdi pays for these videos: they cost the person nothing \(up to 300 credits/);
  assert.match(t, /FIRST, before anything else, tell the person plainly what to film/);
  assert.match(t, /A hook: any length, ideally under 7 seconds\. Close to the camera, saying their opening in their own words/);
  assert.match(t, /A body: about 26 seconds of them reacting to the screen recording\. The screen recording is already in the template: they do not upload it\. Easiest: play the guide/);
  assert.match(t, new RegExp(`template: skill:${TID}`)); assert.match(t, new RegExp(`#studio/skill\\?id=clone8-clipping&t=${TID}`));
  assert.match(t, /- Sit at a desk, laptop in frame \(Your own room\)/); assert.match(t, /Say "CLIPS" at the end \[the owner marked this a must\]/);
  assert.doesNotMatch(t, /Draft one/, "a creator never sees a draft");
  assert.match(skillRecipe({ slug: "x" }, { ...SKILL_UGC, role: "owner" }), /You make these on your own credits: 20 a video\./);
  assert.equal(skillRecipe({ slug: "x" }, { templates: [] }), "");
  // the skill run carries it
  const { runSkillTool } = await import("../src/studio-mcp-skills.js");
  const s = fakeStudio({ "GET /api/studio/skills/clone8-clipping": { status: 200, json: { skill: { slug: "clone8-clipping", title: "Clone8 Clipping", line: "", by: "community", author: "Mehdi", instructions: "Coach them." }, ugc: SKILL_UGC } } });
  const r = await runSkillTool("clone8_skill", { skill: "/clone8-clipping" }, s.call as any);
  assert.match(text(r), /<steps>\nCoach them\.\n<\/steps>[\s\S]*FIRST, before anything else/);
});

test("the UGC tools on a skill's template: listed for the person, takes read with its id, made through the skill (price and who pays first)", async () => {
  const s = fakeStudio({
    "GET /api/studio/ugc/skills": { status: 200, json: { skills: [{ slug: "clone8-clipping", title: "Clone8 Clipping", ...SKILL_UGC, templates: [SKILL_UGC.templates[0]] }] } },
    "GET /api/studio/ugc/config": { status: 403, json: { error: "ugc_off" } },
    "POST /api/studio/ugc/skill-make": { status: 200, json: { quote: { options: { hook: { in: 0.9, frames: 135 }, body: { timed: true, start: 11.38 } } }, credits: 20, payer: "owner", owner_name: "Mehdi", template: "Clipping, stopwatch", started: false } },
  });
  const list = (await runUgcTool("clone8_ugc_skills", {}, s.call as any))!;
  assert.match(text(list), /FIRST, before anything else/, "one skill: its recipe straight away, even when Clone8's own template is closed to this person");
  const priced = (await runUgcTool("clone8_ugc_make", { skill: `skill:${TID}`, hook: { asset_id: HOOK, start: 0.9, end: 5.4 }, body: { asset_id: BODY, timed: true } }, s.call as any))!;
  assert.match(text(priced), /^"Clipping, stopwatch": hook 4\.5 s from 0\.9 s, no line over it; body lined up with the screen \(starts at 11\.4 s\)\. Paid by Mehdi \(free for the person\)\. Nothing has been started/);
  assert.equal(s.calls.filter((c) => c.path === "/api/studio/ugc/skill-make").length, 1); assert.equal(s.calls.at(-1)!.body.dry, true);
  assert.ok(!s.calls.some((c) => c.path === "/api/studio/jobs" || c.path === "/api/studio/quote"), "never the general job route");
  await runUgcTool("clone8_ugc_make", { skill: `skill:${TID}`, hook: { asset_id: HOOK }, body: { asset_id: BODY }, confirm: true }, s.call as any);
  const last = s.calls.at(-1)!; assert.equal(last.path, "/api/studio/ugc/skill-make"); assert.equal(last.body.dry, undefined); assert.equal(last.body.template_id, `skill:${TID}`);
});
