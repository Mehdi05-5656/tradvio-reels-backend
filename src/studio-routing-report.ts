// The swap routing report (routing V2, Dec 17 2026; owner: "internal reporting so we can understand how often each renderer
// is used and why"). Owner-only: GET /api/studio/admin/routing?days=30. Totals only, no user ids, emails or pictures.
// Per renderer and per routing reason: jobs, finished, failed, success rate, render time, provider cost split into
// measured (the vendor's own figure) and estimated (list price or our table), credits charged and refunded, revenue at the
// lowest-priced credit and the gross margin it gives; provider refusal categories; fallback counts.
// A job's renderer: the cheaper one (progress.renderer "second"), Higgsfield's long path (pieces / seedance), or Higgsfield.
// Its reason: progress.route_reason (written by studio-recast.ts from Dec 17 2026; older jobs show "not_recorded").
import type { Express } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isStudioAdmin } from "./studio-admin-auth.js";
import { PLANS } from "./studio.js";
import { creditValueFloor } from "./studio-pricing.js";

type Env = Record<string, string | undefined>;
const TOOLS = ["swap", "recast", "restyle", "trend"];
const r2 = (x: number) => Math.round(x * 100) / 100, r4 = (x: number) => Math.round(x * 10000) / 10000;

export function rendererOf(p: any): "cheaper" | "higgsfield_long" | "higgsfield" {
  return p?.renderer === "second" ? "cheaper" : p?.engine === "seedance" || Array.isArray(p?.pieces) ? "higgsfield_long" : "higgsfield";
}
type Row = { tool: string; status: string; error_code: string | null; credits_reserved: number; credits_charged: number | null; progress: any; started_at: string | null; finished_at: string | null; cost_measured: number; cost_estimated: number };
const blank = () => ({ jobs: 0, done: 0, failed: 0, success_rate: null as number | null, avg_render_s: null as number | null, cost_measured_usd: 0, cost_estimated_usd: 0, credits_charged: 0, credits_refunded: 0, revenue_low_usd: 0, gross_margin_low: null as number | null, _run: [] as number[] });

/** The report from job rows (pure, for tests). `floor` = net USD per credit on the lowest-priced plan. */
export function routingReport(rows: Row[], floor: number) {
  const byRenderer = new Map<string, ReturnType<typeof blank>>(), byReason = new Map<string, ReturnType<typeof blank>>();
  const rejections: Record<string, number> = {}; let directFailed = 0, refusalFallback = 0;
  const add = (m: Map<string, ReturnType<typeof blank>>, k: string, j: Row) => {
    const g = m.get(k) ?? blank(); m.set(k, g); g.jobs++;
    const charged = Number(j.credits_charged) || 0, ended = j.status === "done" || j.status === "failed" || j.status === "canceled";
    if (j.status === "done") { g.done++; g.credits_charged += charged; g.credits_refunded += Math.max(0, (Number(j.credits_reserved) || 0) - charged); }
    if (j.status === "failed" || j.status === "canceled") { g.failed++; g.credits_refunded += Number(j.credits_reserved) || 0; }
    if (j.status === "done" && j.started_at && j.finished_at) g._run.push((Date.parse(j.finished_at) - Date.parse(j.started_at)) / 1000);
    if (ended) { g.cost_measured_usd += j.cost_measured; g.cost_estimated_usd += j.cost_estimated; }
  };
  for (const j of rows) {
    const p = j.progress ?? {};
    add(byRenderer, rendererOf(p), j); add(byReason, `${rendererOf(p)} | ${p.route_reason ?? "not_recorded"}`, j);
    const cat = p.rejection?.category ?? (j.status === "failed" ? `code:${j.error_code ?? "unknown"}` : null);
    if (cat && (j.status === "failed" || p.rejection)) rejections[`${p.rejection?.provider ?? "unknown"}:${cat}`] = (rejections[`${p.rejection?.provider ?? "unknown"}:${cat}`] ?? 0) + 1;
    if (String(p.second_renderer?.refused ?? "").startsWith("failed")) directFailed++;
    if (String(p.route_reason ?? "").startsWith("refusal_fallback")) refusalFallback++;
  }
  const fin = (m: Map<string, ReturnType<typeof blank>>) => [...m.entries()].map(([key, g]) => {
    const ended = g.done + g.failed, cost = g.cost_measured_usd + g.cost_estimated_usd;
    g.revenue_low_usd = g.credits_charged * floor;
    const { _run, ...rest } = g;
    return { key, ...rest, success_rate: ended ? r4(g.done / ended) : null, avg_render_s: _run.length ? Math.round(_run.reduce((a, b) => a + b, 0) / _run.length) : null,
      cost_measured_usd: r4(g.cost_measured_usd), cost_estimated_usd: r4(g.cost_estimated_usd), revenue_low_usd: r2(g.revenue_low_usd),
      gross_margin_low: g.revenue_low_usd > 0 ? r4((g.revenue_low_usd - cost) / g.revenue_low_usd) : null };
  }).sort((a, b) => b.jobs - a.jobs);
  return { jobs: rows.length, by_renderer: fin(byRenderer), by_reason: fin(byReason), rejections, fallbacks: { direct_failed_then_usual_path: directFailed, refusal_then_cheaper: refusalFallback },
    notes: ["cost_measured = the vendor's own figure; cost_estimated = list price or our rate table", "revenue and margin at the lowest-priced credit (Studio yearly); every other plan earns more", "includes internal test accounts"] };
}

export function registerRoutingReport(app: Express, sbFn: () => SupabaseClient, deps: { env?: Env } = {}) {
  const env = deps.env ?? process.env;
  app.get("/api/studio/admin/routing", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      const sb = sbFn();
      if (!(await isStudioAdmin(req, sb, env))) return res.status(404).json({ error: "not_found" });
      const days = Math.min(365, Math.max(1, Math.round(Number(req.query.days ?? 30)) || 30));
      const since = new Date(Date.now() - days * 86_400_000).toISOString();
      const jobs = await sb.from("studio_jobs").select("id,tool,status,error_code,credits_reserved,credits_charged,progress,started_at,finished_at").in("tool", TOOLS).gte("created_at", since).order("created_at", { ascending: false }).limit(5000);
      if (jobs.error) throw jobs.error;
      const list: any[] = jobs.data ?? [], costs = new Map<string, { m: number; e: number }>();
      for (let i = 0; i < list.length; i += 200) {
        const c = await sb.from("studio_costs").select("job_id,usd,basis").in("job_id", list.slice(i, i + 200).map((j) => j.id));
        if (c.error) throw c.error;
        for (const r of c.data ?? []) { const t = costs.get(r.job_id) ?? { m: 0, e: 0 }; if (r.basis === "metered") t.m += Number(r.usd) || 0; else t.e += Number(r.usd) || 0; costs.set(r.job_id, t); }
      }
      const rows: Row[] = list.map((j) => { const c = costs.get(j.id); return { ...j, cost_measured: c?.m ?? 0, cost_estimated: c ? c.e : Number(j.progress?.spend_usd) || 0 }; });
      res.json({ days, ...routingReport(rows, creditValueFloor(PLANS)) });
    } catch (e: any) { console.log(`[admin] routing report: ${String(e?.message ?? e).slice(0, 200)}`); res.status(500).json({ error: "admin_failed" }); }
  });
}
