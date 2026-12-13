// Connector v2 (docs/api/INTEGRATIONS_PLAN.md §2.2): every live Clone8 feature as a tool, behind its own switches.
//
// Switches (all read from the web service's env; none set = the connector exactly as it was):
//   STUDIO_MCP_V2=true          the feature tools exist, for Clone8's admins and STUDIO_MCP_TESTERS only
//   STUDIO_MCP_V2_OPEN=true     ... for everyone who uses the connector
//   STUDIO_MCP_MODEL_TOOLS      "all" (default, today's behaviour) or "admins": who sees the raw-model tools
//                               (clone8_models / clone8_model / clone8_generate). Plan §0 finding 1 and §8.
// A feature tool is listed only when that feature is open in the Studio (GET /api/studio/plans `tools`), or to admins,
// for whom the Studio's own routes decide. `?tools=clips,ads` on the connector's URL narrows the list to those groups;
// `?client=chatgpt` switches the wording ChatGPT's rules need (mcp-v2/common.ts).
import type { StudioCall } from "./studio-mcp.js";
import { GROUPS, type Ctx, type FeatureTool, type Group, type Result } from "./mcp-v2/common.js";
import { CLIPS_TOOLS } from "./mcp-v2/clips.js";
import { ADS_TOOLS } from "./mcp-v2/ads.js";
import { SHORTS_TOOLS } from "./mcp-v2/shorts.js";
import { EDIT_TOOLS } from "./mcp-v2/edit.js";
import { POST_TOOLS } from "./mcp-v2/post.js";
import { MAKE_TOOLS } from "./mcp-v2/make.js";

type Env = Record<string, string | undefined>;
const on = (v: unknown) => /^(1|true|yes|on)$/i.test(String(v ?? ""));
export const v2Enabled = (env: Env = process.env) => on(env.STUDIO_MCP_V2);
export const v2Open = (env: Env = process.env) => v2Enabled(env) && on(env.STUDIO_MCP_V2_OPEN);
/** Whether this person sees the raw-model tools. Default "all": the connector as it has been since Nov 26. */
export const modelToolsShown = (admin: boolean, env: Env = process.env) => String(env.STUDIO_MCP_MODEL_TOOLS ?? "all").trim().toLowerCase() !== "admins" || admin;

export const V2_TOOLS: FeatureTool[] = [...CLIPS_TOOLS, ...ADS_TOOLS, ...SHORTS_TOOLS, ...EDIT_TOOLS, ...POST_TOOLS, ...MAKE_TOOLS];
const BY_NAME = new Map(V2_TOOLS.map((t) => [t.def.name, t]));

/** `?tools=` on the URL: known groups only; nothing or nothing known = every group. */
export function groupsOf(q: unknown): Set<Group> {
  const want = String(q ?? "").split(",").map((s) => s.trim().toLowerCase()).filter((s): s is Group => (GROUPS as readonly string[]).includes(s));
  return new Set(want.length ? want : GROUPS);
}

/** `?client=` on the URL. */
export const clientOf = (q: unknown): Ctx["client"] => (String(q ?? "").toLowerCase() === "chatgpt" ? "chatgpt" : String(q ?? "") ? "other" : "claude");

/** The feature tools this person sees now. One read of the Studio's open-feature map per list. */
export async function listV2(call: StudioCall, o: { admin: boolean; groups: Set<Group> }): Promise<FeatureTool["def"][]> {
  let open: Record<string, unknown> = {};
  if (!o.admin) { const r = await call("GET", "/api/studio/plans"); open = r.status === 200 ? (r.json?.tools ?? {}) : {}; }
  return V2_TOOLS.filter((t) => o.groups.has(t.group) && (o.admin || t.open === null || !!open[t.open])).map((t) => t.def);
}

/** Runs one feature tool; null when the name is not one of them (or its group is not in this connection). */
export async function runV2(name: string, a: any, call: StudioCall, ctx: Ctx, groups: Set<Group>): Promise<Result | null> {
  const t = BY_NAME.get(name); if (!t || !groups.has(t.group)) return null;
  return t.run(a ?? {}, call, ctx);
}

/** ChatGPT forbids checkout links: any pricing link in a tool's answer (the older tools' wording too) becomes plain words. */
export function chatgptSafe<R extends { content?: { type: string; text?: string }[] }>(r: R): R {
  const fix = (s: string) => s.replace(/(?:More credits(?: or a plan)?: |the person can pick one here: |: )?https:\/\/app\.clone8\.io\/#studio\/pricing/gi, " They can top up or pick a plan in their Clone8 account on clone8.io").replace(/\s{2,}/g, " ");
  return { ...r, content: (r.content ?? []).map((c) => (c.type === "text" && typeof c.text === "string" ? { ...c, text: fix(c.text) } : c)) };
}
