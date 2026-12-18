// The swap lab (owner, Dec 17 2026: "Investigate whether you can execute the experiments through an isolated
// server-side job using the existing Render environment credentials without exposing them"). Admin-only, for R&D:
//   1. a pass-through to a short allowlist of models on the picture host (masks, upscalers, stills), priced before it
//      is sent, refused over a per-call and a total cap, and booked in the cost ledger as source "lab";
//   2. a per-job anchor override (options.lab_anchor) honoured only when the job's account is a Studio admin.
// No customer reaches either: the routes answer 404 to anyone but an admin, and the override is ignored for others.
// The key never leaves the server; only the host's own result links come back.
import type { Express } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isStudioAdmin, adminEmails } from "./studio-admin-auth.js";
import { FAL_QUEUE, falEnabled, falPoll, falSubmit } from "./studio-fal.js";
import { recordCost, flushCosts } from "./studio-costs.js";
import type { AnchorMode } from "./studio-longpath.js";

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;
/** What the caller says about the input, to price it: seconds, frames, and the output's width and height. */
export type LabUnits = { seconds?: number; frames?: number; fps?: number; width?: number; height?: number; images?: number };

const mp = (u: LabUnits) => ((Number(u.width) || 0) * (Number(u.height) || 0)) / 1e6;
const frames = (u: LabUnits) => Number(u.frames) || Math.ceil((Number(u.seconds) || 0) * (Number(u.fps) || 30));
/** The allowlist with each model's list price (fal model pages, read Dec 17 2026). */
export const LAB_MODELS: Record<string, { what: string; price: (u: LabUnits) => number }> = {
  "fal-ai/sam-3/video": { what: "SAM 3 video masks", price: (u) => Math.ceil(frames(u) / 16) * 0.005 },
  "fal-ai/sam-3-1/video": { what: "SAM 3.1 video masks", price: (u) => Math.ceil(frames(u) / 16) * 0.01 },
  // not priced on its page when read; assumed the same as SAM 3.1 video and booked as an estimate
  "fal-ai/sam-3-1/video-rle": { what: "SAM 3.1 video masks (RLE)", price: (u) => Math.ceil(frames(u) / 16) * 0.01 },
  "fal-ai/bytedance-upscaler/upscale/video": { what: "ByteDance upscale (today's)", price: (u) => (Number(u.seconds) || 0) * 0.0072 * ((Number(u.fps) || 30) > 30 ? 2 : 1) },
  "openimaginglab/flashvsr-plus": { what: "FlashVSR+ upscale", price: (u) => mp(u) * frames(u) * 0.0005 },
  "fal-ai/seedvr/upscale/video": { what: "SeedVR2 upscale", price: (u) => mp(u) * frames(u) * 0.001 },
  "topaz/upscale/video/precision": { what: "Topaz Precision upscale", price: (u) => (Number(u.seconds) || 0) * 0.02 },
  "bytedance/seedream/v5.5/edit": { what: "Seedream 5.5 edit (anchor still)", price: (u) => Math.max(1, Number(u.images) || 1) * 0.03 },
};
export const LAB_CALL_CAP_USD = 3;
/** The owner's experiment budget for swap round 5 (Dec 17 2026): $40 for the whole round, cumulative. $11.40 was spent
 *  before the lab existed (6 synthetic clips $5.04, 5 baseline swaps $6.36, in studio_costs), so the lab may spend what
 *  is left: $28.60. STUDIO_LAB_CAP_USD overrides it. */
export const LAB_ROUND_CAP_USD = 28.6;
export const labTotalCap = (env: Env = process.env) => { const raw = env.STUDIO_LAB_CAP_USD, v = Number(raw); return raw !== undefined && raw !== "" && Number.isFinite(v) && v >= 0 ? v : LAB_ROUND_CAP_USD; };
/** The lab's own switch, independent of every other feature: off unless STUDIO_LAB=on. Off, its routes answer 404 and
 *  the anchor choice is ignored. */
export const labEnabled = (env: Env = process.env) => String(env.STUDIO_LAB ?? "").trim().toLowerCase() === "on";

/** What the lab has spent: its own calls (studio_costs source "lab") plus every cost of a job that carried the lab's
 *  anchor choice (those render through the product, so their costs are booked under the job). */
export async function labSpent(sb: SupabaseClient): Promise<number> {
  const own = await sb.from("studio_costs").select("usd").eq("source", "lab").limit(5000);
  if (own.error) throw own.error;
  let usd = (own.data ?? []).reduce((a: number, x: any) => a + (Number(x.usd) || 0), 0);
  const jobs = await (sb.from("studio_jobs").select("id") as any).not("options->>lab_anchor", "is", null).limit(500);
  if (jobs.error) throw jobs.error;
  const ids = (jobs.data ?? []).map((j: any) => j.id);
  if (ids.length) {
    const c = await sb.from("studio_costs").select("usd").in("job_id", ids).limit(5000);
    if (c.error) throw c.error;
    usd += (c.data ?? []).reduce((a: number, x: any) => a + (Number(x.usd) || 0), 0);
  }
  return Math.round(usd * 1e6) / 1e6;
}

export function labPrice(endpoint: string, units: LabUnits): number | null {
  const m = LAB_MODELS[endpoint];
  if (!m) return null;
  const usd = m.price(units ?? {});
  return Number.isFinite(usd) && usd > 0 ? Math.round(usd * 1e6) / 1e6 : null;
}

/** Links the host may be sent: https only, and never one that points back at the host's queue with our key. */
export function cleanInput(input: any): Record<string, any> | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const s = JSON.stringify(input);
  if (s.length > 20000) return null;
  for (const m of s.matchAll(/"(?:[a-z_]*url[s]?)"\s*:\s*"([^"]*)"/gi)) if (!/^https:\/\//.test(m[1])) return null;
  if (s.includes(FAL_QUEUE)) return null;
  return input;
}

/** The admin's per-job anchor choice, only for an admin's own job (looked up by the job's account). */
export async function labAnchorFor(sb: SupabaseClient, job: { user_id?: string | null; options?: any }, env: Env = process.env): Promise<AnchorMode | null> {
  const v = String(job?.options?.lab_anchor ?? "").trim().toLowerCase();
  if (v !== "off" && v !== "longest" && v !== "short") return null;
  if (!job.user_id || !labEnabled(env)) return null;
  try {
    const r = await (sb as any).auth.admin.getUserById(job.user_id);
    const u = r?.data?.user;
    const email = String(u?.email ?? "").toLowerCase();
    return email && u?.email_confirmed_at && adminEmails(env).includes(email) ? v : null;
  } catch { return null; }
}

let labQueue: Promise<unknown> = Promise.resolve();
function labSerial<T>(fn: () => Promise<T>): Promise<T> {
  const run = labQueue.then(fn, fn);
  labQueue = run.catch(() => undefined);
  return run;
}

export function registerLab(app: Express, sbFn: () => SupabaseClient, deps: { env?: Env; fetch?: Fetch } = {}) {
  const env = deps.env ?? process.env, f = deps.fetch ?? fetch;
  app.post("/api/studio/admin/lab/fal", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      const sb = sbFn();
      if (!labEnabled(env) || !(await isStudioAdmin(req, sb, env))) return res.status(404).json({ error: "not_found" });
      if (!falEnabled(env)) return res.status(503).json({ error: "host_not_configured" });
      const endpoint = String(req.body?.endpoint ?? ""), units: LabUnits = req.body?.units ?? {};
      const usd = labPrice(endpoint, units);
      if (usd == null) return res.status(400).json({ error: "endpoint_or_units", allowed: Object.keys(LAB_MODELS) });
      if (usd > LAB_CALL_CAP_USD) return res.status(400).json({ error: "over_call_cap", usd, cap: LAB_CALL_CAP_USD });
      const input = cleanInput(req.body?.input);
      if (!input) return res.status(400).json({ error: "input" });
      // one submission at a time, and its cost written before the next one is checked: the ledger is buffered for a few
      // seconds, so calls sent back to back used to see a total that lagged (Dec 17 2026: a batch of 9 read $3.62 of a
      // real $5.97). The web service runs one instance, so an in-process queue is enough.
      const out = await labSerial(async () => {
      const spent = await labSpent(sb), cap = labTotalCap(env);
      if (spent + usd > cap + 1e-9) return { status: 402, body: { error: "over_lab_cap", spent, usd, cap } };
      const sub = await falSubmit(f, env, endpoint, input);
      recordCost({ provider: "fal", product: endpoint, source: "lab", tool: "lab", user_id: (req as any).auth?.user_id ?? null, units: Object.fromEntries(Object.entries(units).filter(([, v]) => Number.isFinite(Number(v))).map(([k, v]) => [k, Number(v)])), usd, basis: endpoint.endsWith("-rle") ? "estimated" : "list", note: String(req.body?.note ?? LAB_MODELS[endpoint].what).slice(0, 300), ref: sub.request_id });
      await flushCosts();
      return { status: 200, body: { ...sub, usd, spent: spent + usd, cap } };
      });
      res.status(out.status).json(out.body);
    } catch (e: any) { console.log(`[lab] submit: ${String(e?.message ?? e).slice(0, 200)}`); res.status(502).json({ error: "lab_failed", detail: String(e?.message ?? e).slice(0, 300) }); }
  });
  app.post("/api/studio/admin/lab/fal/status", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      const sb = sbFn();
      if (!labEnabled(env) || !(await isStudioAdmin(req, sb, env))) return res.status(404).json({ error: "not_found" });
      const status_url = String(req.body?.status_url ?? ""), response_url = String(req.body?.response_url ?? "");
      // only the host's own queue: the key is attached to these calls
      if (!status_url.startsWith(`${FAL_QUEUE}/`) || !response_url.startsWith(`${FAL_QUEUE}/`)) return res.status(400).json({ error: "urls" });
      const r = await falPoll(f, env, { status_url, response_url });
      res.json(r);
    } catch (e: any) { res.status(502).json({ error: "lab_failed", detail: String(e?.message ?? e).slice(0, 300) }); }
  });
}
