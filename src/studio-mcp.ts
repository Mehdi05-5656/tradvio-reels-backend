// The Clone8 connector: an MCP server people add to Claude (and later ChatGPT) so they can make Clone8 videos from
// their chat. docs/mcp/PLAN.md, step 2: the owner's account only, and we run the AI (normal credit prices).
//
// One rule makes it safe: the connector never decides anything itself. Every tool calls the Studio's own routes on this
// same server, with the person's own sign-in, so prices, credit checks, rate limits, closed tools and refusals are
// exactly the website's. Sign-in is Supabase's OAuth 2.1 server, which issues the same tokens `auth.ts` already checks.
//
// Switches: STUDIO_MCP_ENABLED (the endpoint exists; otherwise 404), STUDIO_MCP_OPEN (customers may use it; otherwise
// the owner's account only). Stateless: a new server per request, nothing held between calls.
import type { Express, Request, Response } from "express";
import { resolve } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { isStudioAdmin } from "./studio-admin-auth.js";
import { storyByoEnabled, storyByoOpen } from "./studio-stories.js";
import { STORY_TEMPLATES } from "./studio-story-templates.js";
import { MODEL_TOOLS, runModelTool } from "./studio-mcp-models.js";
import { SKILL_TOOLS, runSkillTool } from "./studio-mcp-skills.js";
import { SOCIAL_TOOLS, runSocialTool } from "./studio-mcp-social.js";
import { UGC_TOOLS, runUgcTool } from "./studio-mcp-ugc.js";
import { ugcEnabled, ugcOpen } from "./studio-ugc.js";
import { skillsSharedWith } from "./studio-ugc-skills.js";
import { chatgptSafe, clientOf, groupsOf, listV2, modelToolsShown, runV2, v2Enabled, v2Open } from "./studio-mcp-v2.js";
import type { Ctx, Group } from "./mcp-v2/common.js";

type Env = Record<string, string | undefined>;
export const mcpEnabled = (env: Env = process.env) => env.STUDIO_MCP_ENABLED === "true";
export const mcpOpen = (env: Env = process.env) => mcpEnabled(env) && env.STUDIO_MCP_OPEN === "true";
/** Emails let in before the connector opens, for testing it with fresh accounts (STUDIO_MCP_TESTERS, comma-separated).
 *  Read from the verified sign-in token's email, never from anything the request says about itself. */
export const mcpTesters = (env: Env = process.env) => new Set(String(env.STUDIO_MCP_TESTERS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter((e) => e.includes("@")));
// Under /api/studio/ on purpose: the access boundary (account-access.ts) lets a signed-in person through to the Studio's
// routes and refuses everything else to anyone but the operator, so a path outside it would be refused for customers.
export const MCP_PATH = "/api/studio/mcp";
const APP_URL = "https://app.clone8.io";

/** A call to one of the Studio's own routes, as the person. */
export type StudioCall = (method: "GET" | "POST", path: string, body?: unknown, o?: { timeoutMs?: number; headers?: Record<string, string> }) => Promise<{ status: number; json: any }>;

const STORY_SECONDS = [30, 50] as const;
// Block Town (the blocky story style, studio-stories.ts): its own lengths; always Signature
const BLOCKY_SECONDS = [30, 45, 60, 90, 120] as const;
const TEMPLATE = { type: "string", enum: STORY_TEMPLATES.map((t) => t.id), description: `blocky only: a ready story shape; give your twist as the topic. ${STORY_TEMPLATES.map((t) => `${t.id}: ${t.name} (${t.hook})`).join("; ")}` };
const STYLE = { type: "string", enum: ["worlds", "blocky"], default: "worlds", description: "story only. worlds: the house look, a cut-open 3D scene with no character (the default). blocky: Block Town, toy-brick characters acting out a short story in a town; always made with Signature; may be the person's own script." };
const MUSIC = { type: "boolean", description: "story only: background music on (true) or off (false). Leave it out for the style's default: Block Town has music, Worlds has none. Ask the person if they have not said." };
const SCRIPT = { type: "string", maxLength: 4000, description: "Block Town only: the person's own story script, read word for word (12 to 400 words); its length sets the video's" };
const MOTIVATION_SECONDS = [30, 45, 60, 90] as const;
// Films (studio-longform.ts): the Films page's own choices, in the words a person would use in chat
const FILM_MINUTES = [2, 5, 10] as const;
const FILM_KINDS = { auto: "auto", "true story": "true", "what if": "speculative", fiction: "fiction" } as const;
const FILM_FEELS = ["auto", "true-crime", "horror", "mystery", "wonder", "history", "comedy", "thriller", "drama"] as const;

/** The raw-model tools (plan §0 finding 1): hidden from customers when STUDIO_MCP_MODEL_TOOLS=admins. Presets stay. */
const RAW_MODEL_TOOLS = new Set(["clone8_models", "clone8_model", "clone8_generate"]);

/** What the chat's AI sees: names, what each does, what it costs, and that starting one spends credits. */
export const MCP_TOOLS = [
  { name: "clone8_account", title: "Account and credits", description: "The person's Clone8 plan and credit balance, and how many videos they made in the last 30 days. Free to call.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  { name: "clone8_catalog", title: "What Clone8 can make", description: "What Clone8 can make right now from this chat, with each kind's length choices. Free to call. Use clone8_quote for a price.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  {
    name: "clone8_quote", title: "Price a video", description: "The price in credits of a video before making it, and the person's balance. Free to call; spends nothing.",
    inputSchema: { type: "object", properties: { kind: { type: "string", enum: ["story", "motivation", "film"] }, seconds: { type: "integer", description: "story: 30 or 50; motivation: 30, 45, 60 or 90" }, minutes: { type: "integer", enum: [...FILM_MINUTES], description: "film only: 2, 5 or 10" }, engine: { type: "string", enum: ["express", "signature"], description: "story only. express: the default, faster and cheaper. signature: built from scratch for the idea, takes longer, costs more." }, style: STYLE, music: MUSIC, script: SCRIPT } , required: ["kind"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "clone8_make_story", title: "Make a story video",
    description: "Make a narrated vertical 3D story video about a topic. Style worlds (the default): a cut-open 3D scene with no character, e.g. \"How does a hot air balloon fly?\". Style blocky (Block Town): toy-brick characters acting out a short story in a town, e.g. \"a town where nobody is ever late\"; always Signature; may be the person's own script (script). SPENDS CREDITS. Without confirm: true it only returns the price; tell the person the price and call again with confirm: true once they agree. Takes about 15 minutes (Express) or 30 minutes (Signature); follow it with clone8_job.",
    inputSchema: { type: "object", properties: { topic: { type: "string", minLength: 6, maxLength: 600 }, seconds: { type: "integer", enum: [...new Set([...STORY_SECONDS, ...BLOCKY_SECONDS])].sort((a, b) => a - b), default: 50, description: "worlds: 30 or 50; blocky: 30, 45, 60, 90 or 120 (a template or a script sets its own)" }, engine: { type: "string", enum: ["express", "signature"], default: "express" }, style: STYLE, music: MUSIC, script: SCRIPT, template: TEMPLATE, confirm: { type: "boolean", description: "true only after the person agreed to the price" } }, required: ["topic"] },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  },
  {
    name: "clone8_make_motivation", title: "Make a motivation video",
    description: "Make a narrated motivation video (cinematic clips, a deep voice, sound effects) about a topic, or from the person's own script. SPENDS CREDITS. Without confirm: true it only returns the price; tell the person and call again with confirm: true once they agree. Takes about 3 minutes; follow it with clone8_job.",
    inputSchema: { type: "object", properties: { topic: { type: "string", maxLength: 600 }, script: { type: "string", maxLength: 4000, description: "the person's own words, instead of a topic" }, seconds: { type: "integer", enum: [...MOTIVATION_SECONDS], default: 45 }, wide: { type: "boolean", description: "16:9 instead of vertical 9:16" }, confirm: { type: "boolean" } } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  },
  {
    name: "clone8_make_film", title: "Make a film",
    description: "Make a narrated widescreen (16:9) film of 2, 5 or 10 minutes from a story prompt, e.g. \"The Gardner museum heist\": researched, written, illustrated, narrated and cut, with a YouTube title, description and thumbnail. SPENDS CREDITS. Without confirm: true it only returns the price; tell the person and call again with confirm: true once they agree. Takes about 30 minutes (2 min) to 75 minutes (10 min); follow it with clone8_job now and then.",
    inputSchema: { type: "object", properties: { prompt: { type: "string", minLength: 6, maxLength: 600, description: "what the story is about" }, minutes: { type: "integer", enum: [...FILM_MINUTES], default: 10 }, kind: { type: "string", enum: Object.keys(FILM_KINDS), default: "auto", description: "true story (researched and checked), what if (real facts, imagined scenario), fiction, or auto (decided from the prompt)" }, feel: { type: "string", enum: [...FILM_FEELS], default: "auto" }, confirm: { type: "boolean", description: "true only after the person agreed to the price" } }, required: ["prompt"] },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  },
  { name: "clone8_job", title: "Check a video", description: "How a video is getting on: its step while it is made, then links to watch and download it (the links last 15 minutes). Free to call.", inputSchema: { type: "object", properties: { job_id: { type: "string" } }, required: ["job_id"] }, annotations: { readOnlyHint: true } },
  { name: "clone8_recent", title: "Recent videos", description: "The person's most recent videos (up to 10), newest first, with their state. Free to call.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
] as const;

// Signature written in the person's own chat (docs/mcp/PLAN.md, step 3; src/studio-byo.ts): listed only for accounts
// that may use it (STUDIO_STORY_BYO_ENABLED, and STUDIO_STORY_BYO_OPEN or the owner's account)
const JOB = { job_id: { type: "string", description: "the id clone8_make_signature_in_chat gave" } };
const SCENE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false };
export const BYO_MCP_TOOLS = [
  {
    name: "clone8_make_signature_in_chat", title: "Make a Signature story, written by you",
    description: "Make a Signature 3D story video (vertical, narrated) where YOU, in this chat, write its 3D scene as code with the scene tools, instead of Clone8's own AI: the person pays far fewer credits. Clone8 writes the script, records the narrator, renders and checks every line. Takes 30-60 minutes of your work in this chat. SPENDS CREDITS. Without confirm: true it only returns the price; tell the person (and that you will write the scene here), then call again with confirm: true once they agree. Then read the brief with clone8_scene_brief.",
    inputSchema: { type: "object", properties: { topic: { type: "string", minLength: 6, maxLength: 600, description: "what the story is about, e.g. \"Want a treehouse in your backyard?\" (worlds) or \"a town where nobody is ever late\" (blocky)" }, style: STYLE, music: MUSIC, script: SCRIPT, template: TEMPLATE, seconds: { type: "integer", enum: [...BLOCKY_SECONDS], description: "blocky only: 30, 45, 60, 90 or 120 (a template or a script sets its own)" }, confirm: { type: "boolean", description: "true only after the person agreed to the price" } }, required: ["topic"] },
    annotations: SCENE,
  },
  { name: "clone8_scene_brief", title: "Read the scene brief", description: "The brief for writing the film's scene: the rules, the kit (your manual, as source code) and an example film, in parts. Read every part, in order, before writing. Free.", inputSchema: { type: "object", properties: { ...JOB, part: { type: "integer", minimum: 1 } }, required: ["job_id"] }, annotations: { readOnlyHint: true } },
  { name: "clone8_write_scene", title: "Write the scene", description: "write_scene in the brief: write the scene file, or its first part (at most about 250 lines; add the rest with clone8_append_scene). Once, for the first version; fix with clone8_edit_scene.", inputSchema: { type: "object", properties: { ...JOB, code: { type: "string" } }, required: ["job_id", "code"] }, annotations: SCENE },
  { name: "clone8_append_scene", title: "Add to the scene", description: "Add the next part of the scene file after clone8_write_scene's first part, in order, until the file is whole; then clone8_typecheck.", inputSchema: { type: "object", properties: { ...JOB, code: { type: "string" } }, required: ["job_id", "code"] }, annotations: SCENE },
  { name: "clone8_edit_scene", title: "Edit the scene", description: "edit_scene in the brief: replace one exact passage of the scene file (old_text must appear exactly once).", inputSchema: { type: "object", properties: { ...JOB, old_text: { type: "string" }, new_text: { type: "string" } }, required: ["job_id", "old_text", "new_text"] }, annotations: SCENE },
  { name: "clone8_typecheck", title: "Check the scene", description: "typecheck in the brief: type-check the scene file and its rules.", inputSchema: { type: "object", properties: { ...JOB }, required: ["job_id"] }, annotations: { readOnlyHint: true } },
  { name: "clone8_render_stills", title: "Render stills", description: "render_stills in the brief: up to 8 frames you choose, back as one picture. Counts against the budget.", inputSchema: { type: "object", properties: { ...JOB, frames: { type: "array", items: { type: "integer" }, maxItems: 8 } }, required: ["job_id", "frames"] }, annotations: SCENE },
  { name: "clone8_render_preview", title: "Render a preview", description: "render_preview in the brief: the whole film as one contact sheet. Counts against the budget.", inputSchema: { type: "object", properties: { ...JOB }, required: ["job_id"] }, annotations: SCENE },
  { name: "clone8_finish", title: "Finish the scene", description: "finish in the brief: end your work, with your report. Every line is then checked; call clone8_scene_wait for the result.", inputSchema: { type: "object", properties: { ...JOB, report: { type: "string" } }, required: ["job_id", "report"] }, annotations: SCENE },
  { name: "clone8_scene_wait", title: "Wait for Clone8", description: "The answer to a call that was still being worked on, the film's script when it is ready, the lines to repair after the check, or where the film is. Free.", inputSchema: { type: "object", properties: { ...JOB }, required: ["job_id"] }, annotations: { readOnlyHint: true } },
] as const;
const SCENE_TOOL: Record<string, string> = { clone8_write_scene: "write_scene", clone8_append_scene: "append_scene", clone8_edit_scene: "edit_scene", clone8_typecheck: "typecheck", clone8_render_stills: "render_stills", clone8_render_preview: "render_preview", clone8_finish: "finish" };

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
type Result = { content: Content[]; structuredContent?: Record<string, unknown>; isError?: boolean };
const withImages = (text: string, images: unknown, data?: Record<string, unknown>): Result => ({ content: [{ type: "text", text }, ...(Array.isArray(images) ? images : []).map((d) => ({ type: "image" as const, data: String(d), mimeType: "image/jpeg" }))], ...(data ? { structuredContent: data } : {}) });
const ok = (text: string, data?: Record<string, unknown>): Result => ({ content: [{ type: "text", text }], ...(data ? { structuredContent: data } : {}) });
const err = (text: string, data?: Record<string, unknown>): Result => ({ content: [{ type: "text", text }], ...(data ? { structuredContent: data } : {}), isError: true });
const nearest = (v: unknown, from: readonly number[], d: number) => { const n = Number(v); return Number.isFinite(n) ? from.reduce((a, b) => (Math.abs(b - n) < Math.abs(a - n) ? b : a), from[0]) : d; };
/** The Studio's refusal, in its own words when it gave some. */
const refusal = (r: { status: number; json: any }) => {
  const j = r.json ?? {};
  if (j.error === "insufficient_credits") return err(`Not enough credits: this needs ${j.needed}, the balance is ${j.balance}. More credits: ${APP_URL}/#studio/pricing`, { error: j.error, needed: j.needed, balance: j.balance });
  if (j.error === "subscription_required") return err(`Making videos needs a Clone8 plan. The person can pick one here: ${APP_URL}/#studio/pricing (then ask again).`, { error: j.error, pricing: `${APP_URL}/#studio/pricing` });
  if (j.error === "too_many_jobs") return err("Clone8 is already making as many videos as this plan allows at once. Try again when one has finished (clone8_recent shows them).", { error: j.error });
  return err(String(j.detail ?? j.message ?? j.error ?? `Clone8 said ${r.status}`), { error: j.error ?? `http_${r.status}` });
};

/** A Block Town story's options (the Studio checks them again, as for the website). */
const blockyOptions = (topic: string, a: any): Record<string, unknown> => {
  const script = String(a?.script ?? "").trim();
  const tpl = STORY_TEMPLATES.find((t) => t.id === a?.template);
  return { topic, style: "blocky", engine: "premium", seconds: nearest(a?.seconds ?? tpl?.seconds, BLOCKY_SECONDS, 45), ...(script ? { script } : {}), ...(tpl ? { template: tpl.id } : {}), ...musicOf(a) };
};

/** The person's music switch, when the chat gave one (a boolean only; anything else is left to the style's default). */
const musicOf = (a: any): { music?: boolean } => (typeof a?.music === "boolean" ? { music: a.music } : {});

/** The Studio request each make/quote tool stands for. */
export function studioRequest(name: string, a: any): { tool: string; options: Record<string, unknown> } | { invalid: string } {
  if (name === "clone8_make_story" || (name === "clone8_quote" && a?.kind === "story")) {
    const topic = String(a?.topic ?? "A story, priced").trim();
    if (name === "clone8_make_story" && topic.length < 6) return { invalid: "The topic needs at least 6 characters." };
    if (a?.style === "blocky") return { tool: "story", options: blockyOptions(topic, a) };
    const signature = a?.engine === "signature";
    return { tool: "story", options: { topic, seconds: nearest(a?.seconds, STORY_SECONDS, 50), kind: "explainer", format: "auto", world: "auto", captions: "auto", sidekick: "", stage: "all", ...(signature ? { engine: "premium" } : {}), ...musicOf(a) } };
  }
  if (name === "clone8_make_signature_in_chat") {
    const topic = String(a?.topic ?? "").trim();
    if (topic.length < 6) return { invalid: "The topic needs at least 6 characters." };
    if (a?.style === "blocky") return { tool: "story", options: { ...blockyOptions(topic, a), byo: true } };
    return { tool: "story", options: { topic, seconds: 50, kind: "explainer", format: "auto", world: "auto", captions: "auto", sidekick: "", stage: "all", engine: "premium", byo: true, ...musicOf(a) } };
  }
  if (name === "clone8_make_motivation" || (name === "clone8_quote" && a?.kind === "motivation")) {
    const script = String(a?.script ?? "").trim(), topic = String(a?.topic ?? "").trim();
    if (name === "clone8_make_motivation" && !script && topic.length < 3) return { invalid: "Give a topic or the person's own script." };
    const shape = a?.wide ? "16:9" : "9:16";
    return { tool: "motivation", options: script ? { script, shape } : { topic: topic || "A video, priced", seconds: nearest(a?.seconds, MOTIVATION_SECONDS, 45), shape } };
  }
  if (name === "clone8_make_film" || (name === "clone8_quote" && a?.kind === "film")) {
    const prompt = String(a?.prompt ?? "A film, priced").replace(/\s+/g, " ").trim();
    if (name === "clone8_make_film" && prompt.length < 6) return { invalid: "Say what the story is about, in at least 6 characters." };
    const kind = (FILM_KINDS as Record<string, string>)[String(a?.kind ?? "auto").toLowerCase()] ?? "auto";
    const feel = (FILM_FEELS as readonly string[]).includes(String(a?.feel)) ? String(a.feel) : "auto";
    return { tool: "longform", options: { prompt: prompt.slice(0, 600), minutes: nearest(a?.minutes, FILM_MINUTES, 10), mode: kind, genre: feel } };
  }
  return { invalid: "kind must be story, motivation or film" };
}

const pageOf = (tool: string, options: any) => (tool === "kage_motion" && options?.motivation ? "motivation" : tool === "kage_motion" && options?.story ? "stories" : tool === "story" ? "stories" : tool === "longform" ? "films" : tool === "ugc_video" ? "ugc" : tool);

/** Runs one tool for the person. Exported for the tests. */
export async function runTool(name: string, a: any, call: StudioCall): Promise<Result> {
  if (name === "clone8_account") {
    const r = await call("GET", "/api/studio/me"); if (r.status !== 200) return refusal(r);
    const s = r.json.subscription; const plan = s?.plan?.name ?? null; const pass = !!r.json.owner_pass;
    // (the Studio counts at most 200 of the last 30 days' jobs, so 200 means "200 or more")
    const n = Number(r.json.usage_30d?.jobs ?? 0); const count = n >= 200 ? "200 or more" : String(n);
    return ok(`${pass ? "Owner pass" : plan ? `${plan} plan${r.json.active ? "" : " (not active)"}` : "No plan"} · ${r.json.balance} credits · ${count} videos in the last 30 days.`, { plan, owner_pass: pass, active: !!r.json.active || pass, balance: r.json.balance, videos_30d: count });
  }
  if (name === "clone8_catalog") {
    const r = await call("GET", "/api/studio/plans"); if (r.status !== 200) return refusal(r);
    const t = r.json.tools ?? {}; const kinds: Record<string, unknown>[] = [];
    if (t.story_explainer) kinds.push({ kind: "story", what: "a narrated vertical 3D story (no character) about any topic", seconds: [...STORY_SECONDS], engines: t.story_premium ? ["express", "signature"] : ["express"] });
    if (t.story_styles) kinds.push({ kind: "story", style: "blocky", what: `Block Town: a narrated vertical story with toy-brick characters in a town, from a topic, a template (${STORY_TEMPLATES.map((x) => `${x.id}: ${x.name}`).join(", ")}) or the person's own script (style: blocky)`, seconds: [...BLOCKY_SECONDS], engines: ["signature"] });
    if (t.motivation) kinds.push({ kind: "motivation", what: "a narrated motivation video with cinematic clips and sound effects", seconds: [...MOTIVATION_SECONDS] });
    // Films before they open: the Studio prices one only for the accounts it lets make them (the owner), so ask it
    const films = !!t.longform || (await call("POST", "/api/studio/quote", { tool: "longform", asset_id: null, options: { prompt: "A film, priced", minutes: 10 } })).status === 200;
    if (films) kinds.push({ kind: "film", what: "a narrated widescreen film from a story prompt, with its YouTube title, description and thumbnail", minutes: [...FILM_MINUTES], kinds: Object.keys(FILM_KINDS), feels: [...FILM_FEELS] });
    return ok(kinds.length ? kinds.map((k) => `${k.kind}: ${k.what} (${k.minutes ? `${(k.minutes as number[]).join(" / ")} min` : `${(k.seconds as number[]).join(" / ")} s`}${k.engines ? `; ${(k.engines as string[]).join(" or ")}` : ""})`).join("\n") : "Nothing can be made from chat right now.", { kinds });
  }
  if (name === "clone8_quote" || name === "clone8_make_story" || name === "clone8_make_motivation" || name === "clone8_make_film" || name === "clone8_make_signature_in_chat") {
    const q = studioRequest(name, a); if ("invalid" in q) return err(q.invalid);
    const body = { tool: q.tool, asset_id: null, options: q.options };
    const [quote, me] = await Promise.all([call("POST", "/api/studio/quote", body), call("GET", "/api/studio/me")]);
    if (quote.status !== 200) return refusal(quote);
    const credits = Number(quote.json.credits ?? quote.json.quote?.credits); const balance = me.status === 200 ? Number(me.json.balance) : null; const summary = String(quote.json.summary ?? quote.json.quote?.summary ?? "");
    // no plan: say so with the price, before anyone agrees to something that cannot start
    const planless = me.status === 200 && !me.json.active && !me.json.owner_pass;
    if (planless && (name === "clone8_quote" || a?.confirm !== true)) return ok(`${summary}: ${credits} credits. Making videos needs a Clone8 plan first; the person can pick one here: ${APP_URL}/#studio/pricing. Nothing has been spent.`, { credits, balance, summary, started: false, plan_needed: true, pricing: `${APP_URL}/#studio/pricing` });
    if (name === "clone8_quote" || a?.confirm !== true) {
      const short = balance != null && balance < credits;
      return ok(`${summary}: ${credits} credits${balance != null ? ` (balance ${balance}${short ? `, not enough: ${APP_URL}/#studio/pricing` : ""})` : ""}.${name === "clone8_quote" ? "" : " Nothing has been spent: ask the person, then call again with confirm: true."}`, { credits, balance, summary, started: false });
    }
    const r = await call("POST", "/api/studio/jobs", body); if (r.status !== 201) return refusal(r);
    const job = r.json.job ?? {};
    if (name === "clone8_make_signature_in_chat") return ok(`Started: ${summary}, ${credits} credits. job_id ${job.id}. Clone8 is writing the script and recording the narrator (a minute or two). Now read the brief, every part in order: clone8_scene_brief with this job_id (part 1 first). Then call clone8_scene_wait for the film's script and write the scene.`, { started: true, job_id: job.id, credits, summary });
    return ok(`Started: ${summary}, ${credits} credits. Job ${job.id}. Check it with clone8_job; it also appears in ${APP_URL}/#studio/${pageOf(q.tool, q.options)}.`, { started: true, job_id: job.id, credits, summary });
  }
  if (name === "clone8_scene_brief") {
    const id = String(a?.job_id ?? ""); if (!/^[0-9a-f-]{36}$/i.test(id)) return err("job_id is the id clone8_make_signature_in_chat returned.");
    const r = await call("GET", `/api/studio/byo/${id}/brief?part=${Math.max(1, Math.floor(Number(a?.part ?? 1)) || 1)}`); if (r.status !== 200) return refusal(r);
    if (!r.json.ready) return ok(`Not ready yet: ${r.json.note ?? "the script and the narrator are being made"}. Ask again in about 30 seconds.`, { ready: false });
    const { part, parts } = r.json; const next = part < parts ? `\n\n[End of part ${part} of ${parts}. Read part ${part + 1} next.]` : `\n\n[End of the brief (${parts} parts). Now call clone8_scene_wait for this film's script, then write the scene.]`;
    return ok(`[The brief, part ${part} of ${parts}]\n\n${r.json.text}${next}`, { ready: true, part, parts });
  }
  if (SCENE_TOOL[name]) {
    const id = String(a?.job_id ?? ""); if (!/^[0-9a-f-]{36}$/i.test(id)) return err("job_id is the id clone8_make_signature_in_chat returned.");
    const { job_id: _j, ...input } = a ?? {};
    const r = await call("POST", `/api/studio/byo/${id}/calls?wait=40`, { tool: SCENE_TOOL[name], input }, { timeoutMs: 55_000 });
    if (r.status !== 200) return refusal(r);
    return withImages(String(r.json.text ?? ""), r.json.images, { done: !!r.json.done, call_id: r.json.call_id });
  }
  if (name === "clone8_scene_wait") {
    const id = String(a?.job_id ?? ""); if (!/^[0-9a-f-]{36}$/i.test(id)) return err("job_id is the id clone8_make_signature_in_chat returned.");
    const r = await call("GET", `/api/studio/byo/${id}/wait?wait=40`, undefined, { timeoutMs: 55_000 }); if (r.status !== 200) return refusal(r);
    const j = r.json;
    if (j.kind === "state" && j.status === "done") return runTool("clone8_job", { job_id: id }, call);
    const head = j.kind === "call" ? `[The answer to your ${j.tool}]\n` : j.kind === "message" ? "[From Clone8]\n" : "";
    return withImages(`${head}${j.text ?? ""}`, j.images, { kind: j.kind, status: j.status ?? null });
  }
  if (name === "clone8_job") {
    const id = String(a?.job_id ?? ""); if (!/^[0-9a-f-]{36}$/i.test(id)) return err("job_id is the id clone8_make_* returned.");
    const r = await call("GET", `/api/studio/jobs/${id}`); if (r.status !== 200) return refusal(r);
    const j = r.json.job ?? {}; const outs = (Array.isArray(j.outputs) ? j.outputs : []).map((o: any) => ({ url: o.url ?? null, poster_url: o.poster_url ?? null, ...(o.title ? { title: String(o.title) } : {}) }));
    const step = j.progress?.step ?? j.progress?.stage ?? null;
    const parked = j.status === "queued" && j.progress?.parked === true;
    const hold = parked && j.progress?.hold && typeof j.progress.hold === "object" ? j.progress.hold : null;
    if (hold) return ok(`Waiting for the person's choice: Kling, the video engine, keeps refusing ${(hold.who ?? []).map((w: any) => w.name).filter(Boolean).join(" and ") || "a famous character"}. ${Math.round(Number(hold.made_s) || 0)} of ${Math.round(Number(hold.total_s) || 0)} s are filmed. Only they can choose, on the film's page: ${APP_URL}/#studio/${pageOf(j.tool, j.options)} (use our own characters, see another design, or stop and pay only for the seconds filmed). With no answer in 24 hours it stops on those terms.`, { status: "waiting_for_choice", step, outputs: [], error: null });
    if (parked) return ok(`Waiting for you: this film's script and narrator are ready and its scene is yours to write (it is written in this chat). Carry on with clone8_scene_wait and this job_id; if this chat no longer has the brief, read it again with clone8_scene_brief (part 1 first). It waits up to 7 days, then the credits go back.`, { status: "waiting_for_you", step, outputs: [], error: null });
    const text = j.status === "done" ? `Done. ${outs.map((o: any, i: number) => `${o.title ? `“${o.title}” ` : ""}Video${outs.length > 1 ? ` ${i + 1}` : ""}: ${o.url}`).join("\n")}\n(Links last 15 minutes; it is kept in ${APP_URL}/#studio/${pageOf(j.tool, j.options)}.)` : j.status === "failed" || j.status === "canceled" ? `${j.status === "failed" ? "It failed" : "It was canceled"}${j.error_code ? ` (${j.error_code})` : ""}; the credits it held were returned.` : `${j.status === "queued" ? "Waiting to start" : "Being made"}${step ? `: ${step}` : ""}. Check again in a minute or two.`;
    return ok(text, { status: j.status, step, outputs: outs, error: j.error_code ?? null });
  }
  if (name === "clone8_recent") {
    const r = await call("GET", "/api/studio/jobs?limit=10"); if (r.status !== 200) return refusal(r);
    const jobs = (r.json.jobs ?? []).slice(0, 10).map((j: any) => ({ job_id: j.id, kind: pageOf(j.tool, j.options), status: j.status === "queued" && j.progress?.hold ? "waiting for the person's choice on the film's page" : j.status === "queued" && j.progress?.parked === true ? "waiting for you to write its scene (clone8_scene_wait to carry on)" : j.status, created_at: j.created_at }));
    return ok(jobs.length ? jobs.map((j: any) => `${j.created_at?.slice(0, 16).replace("T", " ")} · ${j.kind} · ${j.status} · ${j.job_id}`).join("\n") : "No videos yet.", { jobs });
  }
  return err(`No tool called ${name}`);
}

/** The MCP server for one request, acting as one person. */
/** `base`: the connector's own public address (where its logo is served). */
/** `ugc`: this person can use UGC Skills (admins until it opens), so its tools are listed and run for them. */
/** `models`: the raw-model tools are listed and run (STUDIO_MCP_MODEL_TOOLS; default yes). `v2`: the feature tools
 *  (studio-mcp-v2.ts), with `admin` (lists features before they open), `groups` (?tools=) and `client` (?client=). */
export function mcpServer(call: StudioCall, o: { base: string; byo?: boolean; ugc?: boolean; models?: boolean; v2?: boolean; admin?: boolean; groups?: Set<Group>; client?: Ctx["client"] } = { base: "https://mcp.clone8.io" }) {
  const models = o.models !== false, ctx: Ctx = { client: o.client ?? "claude" };
  const server = new Server({ name: "clone8", title: "Clone8", version: "1.0.0", websiteUrl: "https://clone8.io", icons: [{ src: `${o.base}/icon.png`, mimeType: "image/png", sizes: ["512x512"] }, { src: `${o.base}/favicon-64.png`, mimeType: "image/png", sizes: ["64x64"] }] } as any, { capabilities: { tools: {} }, instructions: "Clone8 makes short videos and long films from an idea, and runs every top video, picture and sound model (clone8_models, clone8_generate) and ready-made presets (clone8_presets, clone8_run_preset); media comes from the person's library (clone8_library) or a public link (clone8_add_media). Skills are ready-made recipes run by their command, e.g. /product-ad (clone8_skills, clone8_skill); when the person names one, read it with clone8_skill and follow its steps; save a recipe as their own skill only when they ask (clone8_save_skill). Finished videos can be posted to the person's linked accounts (clone8_accounts, clone8_post): show them exactly what will be posted where and when, and post only after their yes. Always give the person the price (clone8_quote, or a make tool without confirm) and wait for their agreement before calling a make tool with confirm: true. Then follow the job with clone8_job and give them the link." });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [...MCP_TOOLS, ...(models ? MODEL_TOOLS : MODEL_TOOLS.filter((t) => !RAW_MODEL_TOOLS.has(t.name))), ...SKILL_TOOLS, ...SOCIAL_TOOLS, ...(o.byo ? BYO_MCP_TOOLS : []), ...(o.ugc ? UGC_TOOLS : []), ...(o.v2 && o.groups ? await listV2(call, { admin: !!o.admin, groups: o.groups }) : [])] as any }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    try {
      const args = req.params.arguments ?? {};
      if (!models && RAW_MODEL_TOOLS.has(req.params.name)) return err(`No tool called ${req.params.name}`) as any;
      const v2 = o.v2 && o.groups ? await runV2(req.params.name, args, call, ctx, o.groups) : null;
      const out = v2 ?? ((await runModelTool(req.params.name, args, call)) ?? (await runSkillTool(req.params.name, args, call, { models })) ?? (await runSocialTool(req.params.name, args, call)) ?? (o.ugc ? await runUgcTool(req.params.name, args, call) : null) ?? (await runTool(req.params.name, args, call)));
      return (ctx.client === "chatgpt" ? chatgptSafe(out as any) : out) as any;
    }
    catch (e: any) { return err(`Clone8 could not do that just now (${String(e?.message ?? e).slice(0, 120)}).`) as any; }
  });
  return server;
}

/** The answer to a connector that is not signed in yet: where to learn how to sign in (RFC 9728). The access boundary
 *  sends it, because it answers signed-out requests before the connector's own handler runs. */
export function mcpChallenge(req: Request, env: Env = process.env): string | null {
  return mcpEnabled(env) ? `Bearer resource_metadata="${baseUrl(req, env)}/.well-known/oauth-protected-resource${MCP_PATH}"` : null;
}

const baseUrl = (req: Request, env: Env) => env.STUDIO_MCP_BASE_URL || `${String(req.header("x-forwarded-proto") ?? req.protocol).split(",")[0]}://${req.get("host")}`;

/** The routes. `loopback` is where the Studio's own routes answer (this same server). */
export function registerMcp(app: Express, sbFn: () => SupabaseClient, o: { env?: Env; loopback?: string; fetchFn?: typeof fetch } = {}) {
  const env = o.env ?? process.env; const fetchFn = o.fetchFn ?? fetch;
  // RFC 9728: where a connector learns which server signs people in (Supabase's OAuth 2.1 server)
  const metadata = (req: Request, res: Response) => {
    if (!mcpEnabled(env)) return res.status(404).json({ error: "not_found" });
    const supa = String(env.SUPABASE_URL ?? "").replace(/\/$/, "");
    res.json({ resource: `${baseUrl(req, env)}${MCP_PATH}`, authorization_servers: [`${supa}/auth/v1`], bearer_methods_supported: ["header"], resource_name: "Clone8", resource_documentation: "https://clone8.io" });
  };
  app.get("/.well-known/oauth-protected-resource", metadata);
  // the Clone8 logo at the connector's address: chat apps show the icon of the server's own domain beside its name
  const brand = (file: string, type: string) => (_req: Request, res: Response) => { res.setHeader("Cache-Control", "public, max-age=86400"); res.type(type).sendFile(resolve(process.cwd(), "assets/brand", file)); };
  app.get("/favicon.ico", brand("favicon.ico", "image/x-icon"));
  app.get("/favicon-64.png", brand("favicon-64.png", "image/png"));
  app.get("/apple-touch-icon.png", brand("apple-touch-icon.png", "image/png"));
  app.get("/icon.png", brand("icon-512.png", "image/png"));
  app.get(`/.well-known/oauth-protected-resource${MCP_PATH}`, metadata);

  app.all(MCP_PATH, async (req, res) => {
    if (!mcpEnabled(env)) return res.status(404).json({ error: "not_found" });
    const a = req.auth as any;
    if (!a?.user_id) {
      res.setHeader("WWW-Authenticate", mcpChallenge(req, env)!);
      return res.status(401).json({ error: "unauthorized", detail: "Sign in to Clone8 to use the connector" });
    }
    if (req.method !== "POST") return res.status(405).setHeader("Allow", "POST").json({ error: "method_not_allowed" });
    const tester = typeof a.email === "string" && mcpTesters(env).has(a.email.toLowerCase());
    let admin: boolean | null = null; const isAdmin = async () => (admin ??= await isStudioAdmin(req, sbFn(), env));
    if (!mcpOpen(env) && !tester && !(await isAdmin())) return res.status(403).json({ error: "connector_not_open", detail: "The Clone8 connector is not open yet" });
    const byo = storyByoEnabled(env) && (storyByoOpen(env) || (await isAdmin()));
    // UGC tools: Clone8's admins until open, and anyone a skill with templates was shared with (they came by invite)
    const ugc = ugcEnabled(env) && (ugcOpen(env) || (await isAdmin()) || (await skillsSharedWith(sbFn(), String(a.user_id)).catch(() => [] as string[])).length > 0);
    const auth = String(req.header("authorization") ?? ""); const loop = o.loopback ?? `http://127.0.0.1:${Number(env.PORT || 10000)}`;
    const call: StudioCall = async (method, path, body, co) => {
      const r = await fetchFn(`${loop}${path}`, { method, headers: { ...(co?.headers ?? {}), authorization: auth, "content-type": "application/json", "x-clone8-via": "mcp" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(co?.timeoutMs ?? 30_000) });
      const text = await r.text(); let json: any = null; try { json = text ? JSON.parse(text) : null; } catch { json = { error: "bad_response" }; }
      return { status: r.status, json };
    };
    // connector v2 (studio-mcp-v2.ts): admins and testers while STUDIO_MCP_V2; everyone once STUDIO_MCP_V2_OPEN
    const v2 = v2Enabled(env) && (v2Open(env) || tester || (await isAdmin()));
    // the admin check is one database read: only made when a switch needs it, so the connector's cost stays as it was
    const models = modelToolsShown(false, env) || (await isAdmin());
    const server = mcpServer(call, { base: baseUrl(req, env), byo, ugc, models, v2, admin: v2 ? await isAdmin() : false, groups: groupsOf(req.query?.tools), client: clientOf(req.query?.client) });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => { void transport.close(); void server.close(); });
    try { await server.connect(transport); await transport.handleRequest(req as any, res as any, req.body); }
    catch (e: any) { if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "internal error" }, id: null }); }
  });
}
