// Connector v2 (docs/api/INTEGRATIONS_PLAN.md §2.2): the shared pieces every feature tool uses.
//
// The rule is the connector's own (studio-mcp.ts): a tool never decides anything itself. It turns the chat's plain
// choices into the same request the feature's page sends, and calls the Studio's own routes as the person, so prices,
// plan checks, open/closed features and refusals are exactly the website's. A tool that spends prices first and starts
// only with confirm: true.
//
// ChatGPT (plugin guidelines §5.1, §5.3): a plugin may not sell credits or link to a checkout page. So when the client
// is ChatGPT, refusals say what is short and where the person's account is, never a pricing or checkout link.
import type { StudioCall } from "../studio-mcp.js";

export const APP_URL = "https://app.clone8.io";
export type Client = "claude" | "chatgpt" | "other";
export type Block = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
export type Result = { content: Block[]; structuredContent?: Record<string, unknown>; isError?: boolean };
export type Ctx = { client: Client };

export const ok = (text: string, data?: Record<string, unknown>): Result => ({ content: [{ type: "text", text }], ...(data ? { structuredContent: data } : {}) });
export const err = (text: string, data?: Record<string, unknown>): Result => ({ content: [{ type: "text", text }], ...(data ? { structuredContent: data } : {}), isError: true });

/** Where to send someone who needs credits or a plan: a link everywhere except ChatGPT, which forbids checkout links. */
export const topUp = (ctx: Ctx) => (ctx.client === "chatgpt" ? "They can top up or pick a plan in their Clone8 account on clone8.io" : `More credits or a plan: ${APP_URL}/#studio/pricing`);

/** The Studio's refusal, in its own words when it gave some. */
export function refusal(r: { status: number; json: any }, ctx: Ctx): Result {
  const j = r.json ?? {};
  if (j.error === "insufficient_credits") return err(`Not enough credits: this needs ${j.needed}, the balance is ${j.balance}. ${topUp(ctx)}.`, { error: j.error, needed: j.needed, balance: j.balance });
  if (j.error === "subscription_required") return err(`Making this needs a Clone8 plan. ${topUp(ctx)} (then ask again).`, { error: j.error });
  if (j.error === "too_many_jobs") return err("Clone8 is already making as many videos as this plan allows at once. Try again when one has finished (clone8_recent shows them).", { error: j.error });
  if (j.error === "tool_not_open" || j.error === "tool_unknown") return err(String(j.detail ?? "That is not open on this account yet."), { error: j.error });
  return err(String(j.detail ?? j.message ?? j.error ?? `Clone8 said ${r.status}`), { error: j.error ?? `http_${r.status}` });
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown) => UUID.test(String(v ?? ""));
export const CONFIRM = { type: "boolean", description: "false or left out: price it only, nothing is spent. true: start it (only after the person agreed to the price)." } as const;
export const ASSET = { type: "string", description: "a video's asset id from clone8_library (or clone8_add_media / clone8_upload_link)" } as const;

/** Annotations every v2 tool carries (ChatGPT asks for all three; Claude for read-only or destructive). */
export const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;
export const MAKE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

export type JobRequest = { tool: string; asset_id: string | null; options: Record<string, unknown> };

/** Prices a Studio job, or starts it when confirmed, exactly as the feature's page does through /quote and /jobs.
 *  `what`: a one-line description for the chat when the Studio's own summary is thin. `page`: where it shows in the app. */
export async function priceOrStart(call: StudioCall, req: JobRequest, confirm: unknown, ctx: Ctx, o: { page: string; what?: string; timeoutMs?: number; feature: string }): Promise<Result> {
  const t = { timeoutMs: o.timeoutMs ?? 60_000 };
  const [quote, me] = await Promise.all([call("POST", "/api/studio/quote", req, t), call("GET", "/api/studio/me")]);
  if (quote.status !== 200) return refusal(quote, ctx);
  const credits = Number(quote.json.credits ?? quote.json.quote?.credits);
  const summary = String(quote.json.summary ?? quote.json.quote?.summary ?? o.what ?? o.feature);
  const balance = me.status === 200 ? Number(me.json.balance) : null;
  const planless = me.status === 200 && !me.json.active && !me.json.owner_pass;
  if (planless) return ok(`${summary}: ${credits} credits. Making needs a Clone8 plan first. ${topUp(ctx)}. Nothing has been spent.`, { credits, balance, summary, started: false, needs_plan: true });
  if (confirm !== true) {
    const short = balance != null && balance < credits;
    return ok(`${summary}: ${credits} credits${balance != null ? ` (balance ${balance}${short ? `, not enough. ${topUp(ctx)}` : ""})` : ""}. Nothing has been spent: ask the person, then call again with confirm: true.`, { credits, balance, summary, started: false });
  }
  // which v2 tool started it rides in a header; the Studio stamps it on the job for the admin's counts (studio.ts)
  const r = await call("POST", "/api/studio/jobs", req, { ...t, headers: { "x-clone8-feature": o.feature } }); if (r.status !== 201) return refusal(r, ctx);
  const job = r.json.job ?? {};
  return ok(`Started: ${summary}, ${credits} credits. Job ${job.id}. Follow it with clone8_job; it also appears in ${APP_URL}/#studio/${o.page}.`, { started: true, job_id: job.id, credits, summary });
}

/** A free helper step: one GET or POST to the feature's own route, its answer handed back as it is (trimmed). */
export async function helper(call: StudioCall, method: "GET" | "POST", path: string, body: unknown, ctx: Ctx, render: (j: any) => string, timeoutMs = 60_000): Promise<Result> {
  const r = await call(method, path, body, { timeoutMs }); if (r.status !== 200) return refusal(r, ctx);
  return ok(render(r.json), r.json && typeof r.json === "object" && !Array.isArray(r.json) ? r.json : { result: r.json });
}

/** One v2 tool: its definition, the group it belongs to (for ?tools=), the Studio switch that says it is open
 *  (a key of GET /api/studio/plans `tools`; null = always listed), and how it runs. */
export type FeatureTool = {
  def: { name: string; title: string; description: string; inputSchema: Record<string, unknown>; annotations: Record<string, unknown> };
  group: Group;
  open: string | null;
  run: (a: any, call: StudioCall, ctx: Ctx) => Promise<Result>;
};
export const GROUPS = ["clips", "ads", "shorts", "edit", "post", "make"] as const;
export type Group = typeof GROUPS[number];
