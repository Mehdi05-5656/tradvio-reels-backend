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
import { creditValueFloor, higgsfieldCostPerSecond } from "./studio-pricing.js";
import { ANCHOR_SECONDS, MIN_SECONDS } from "./studio-longpath.js";

type Env = Record<string, string | undefined>;
const TOOLS = ["swap", "recast", "restyle", "trend"];
const r2 = (x: number) => Math.round(x * 100) / 100, r4 = (x: number) => Math.round(x * 10000) / 10000;

export function rendererOf(p: any): "cheaper" | "higgsfield_long" | "higgsfield" {
  return p?.renderer === "second" ? "cheaper" : p?.engine === "seedance" || Array.isArray(p?.pieces) ? "higgsfield_long" : "higgsfield";
}
type Row = { id?: string; created_at?: string; tool: string; status: string; error_code: string | null; credits_reserved: number; credits_charged: number | null; progress: any; started_at: string | null; finished_at: string | null; cost_measured: number; cost_estimated: number };
const blank = () => ({ jobs: 0, done: 0, failed: 0, success_rate: null as number | null, avg_render_s: null as number | null, cost_measured_usd: 0, cost_estimated_usd: 0, credits_charged: 0, credits_refunded: 0, revenue_low_usd: 0, gross_margin_low: null as number | null, _run: [] as number[] });

const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2); return Math.round(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2); };
const secs = (a?: string | null, b?: string | null) => (a && b ? Math.max(0, (Date.parse(b) - Date.parse(a)) / 1000) : null);

/** Picked people (studio-presence.ts, on the job as progress.presence): shots rendered vs preserved, parts never sent, the
 *  provider cost they avoided (est.: kept parts at the Light rate per billed second, plus the anchor render a single
 *  rendered part no longer needs), how the check answered, and its failures. Pure. */
export function pickedReport(rows: Row[], lightUsdPerSecond: number) {
  const out = { jobs_checked: 0, shots: 0, shots_rendered: 0, shots_preserved: 0, parts_never_sent: 0, est_cost_avoided_usd: 0,
    answers: { yes: 0, no: 0, unsure: 0 }, second_look_jobs: 0, checked_after_render: 0, put_back_after_render: 0, not_found: 0, check_unavailable: 0, restore_failed: 0 };
  for (const j of rows) {
    if (j.error_code === "target_not_found" && j.status === "failed") out.not_found++;
    if (j.error_code === "target_check_unavailable" && j.status === "failed") out.check_unavailable++;
    if (j.error_code === "restore_failed" && j.status === "failed") out.restore_failed++;
    const pr = j.progress?.presence; if (!pr || !Array.isArray(pr.shots)) continue;
    out.jobs_checked++; if (pr.passes === 2) out.second_look_jobs++;
    const back = new Set((j.progress?.presence_verified?.restore ?? []).map((r: any) => `${r[0]}`));
    for (const s of pr.shots) {
      out.shots++; if (s.present in out.answers) (out.answers as any)[s.present]++;
      const preserved = s.present === "no" || (s.present === "unsure" && back.has(`${s.start}`));
      if (preserved) out.shots_preserved++; else out.shots_rendered++;
    }
    out.checked_after_render += (pr.verify ?? []).length; out.put_back_after_render += back.size;
    const pieces: any[] = Array.isArray(j.progress?.pieces) ? j.progress.pieces : [];
    const kept = pieces.filter((p) => p.keep);
    out.parts_never_sent += kept.length;
    out.est_cost_avoided_usd += kept.reduce((n, p) => n + Math.ceil(Math.max(MIN_SECONDS, p.end - p.start) - 1e-6), 0) * lightUsdPerSecond;
    if (pieces.length > 1 && pieces.length - kept.length <= 1 && kept.length > 0 && !j.progress?.anchor_seconds) out.est_cost_avoided_usd += ANCHOR_SECONDS * lightUsdPerSecond;
  }
  out.est_cost_avoided_usd = r2(out.est_cost_avoided_usd);
  return out;
}

/** Speed by renderer: median seconds per stage (progress.stages, from Dec 17 2026; older jobs have none), and the time to
 *  the first watchable video (the early preview, or the final) and to the final. Pure. */
export function speedReport(rows: Row[]) {
  const by = new Map<string, Record<string, number[]>>();
  const push = (r: string, k: string, v: number | null) => { if (v == null) return; const g = by.get(r) ?? {}; (g[k] ??= []).push(v); by.set(r, g); };
  for (const j of rows) {
    if (j.status !== "done") continue;
    const st = j.progress?.stages ?? {}, r = rendererOf(j.progress);
    push(r, "queue", secs(j.created_at, j.started_at));
    if (!Object.keys(st).length) continue;
    push(r, "prepare", secs(j.started_at, st.prepared ?? st.render_submitted));
    push(r, "provider_queue", st.render_running ? secs(st.render_submitted, st.render_running) : null);
    push(r, "render", secs(st.render_running ?? st.render_submitted, st.render_done));
    push(r, "upscale", secs(st.upscale_submitted, st.upscale_done));
    push(r, "finish", secs(st.upscale_done ?? st.assembled ?? st.render_done, st.finished));
    push(r, "first_watchable", secs(j.created_at, st.preview ?? st.finished));
    push(r, "final", secs(j.created_at, st.finished));
  }
  return [...by.entries()].map(([renderer, g]) => ({ renderer, jobs: Math.max(0, ...Object.values(g).map((x) => x.length)), median_s: Object.fromEntries(Object.entries(g).map(([k, v]) => [k, median(v)])) }));
}

/** Technical completion vs confirmed quality: finished jobs, and those an admin marked (progress.quality) or the
 *  after-render check confirmed. Pure. */
export function qualityReport(rows: Row[]) {
  const done = rows.filter((j) => j.status === "done");
  const marked = done.filter((j) => j.progress?.quality?.verdict);
  return { done: done.length, confirmed_ok: marked.filter((j) => j.progress.quality.verdict === "ok").length, defects: marked.filter((j) => j.progress.quality.verdict === "defect").length,
    not_reviewed: done.length - marked.length,
    recent: done.slice(0, 20).map((j) => ({ id: j.id, tool: j.tool, renderer: rendererOf(j.progress), reason: j.progress?.route_reason ?? "not_recorded", finished_at: j.finished_at, quality: j.progress?.quality ?? null,
      kept_shots: (j.progress?.presence?.shots ?? []).filter((s: any) => s.present === "no").length })) };
}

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
      const jobs = await sb.from("studio_jobs").select("id,tool,status,error_code,credits_reserved,credits_charged,progress,created_at,started_at,finished_at").in("tool", TOOLS).gte("created_at", since).order("created_at", { ascending: false }).limit(5000);
      if (jobs.error) throw jobs.error;
      const list: any[] = jobs.data ?? [], costs = new Map<string, { m: number; e: number }>();
      for (let i = 0; i < list.length; i += 200) {
        const c = await sb.from("studio_costs").select("job_id,usd,basis").in("job_id", list.slice(i, i + 200).map((j) => j.id));
        if (c.error) throw c.error;
        for (const r of c.data ?? []) { const t = costs.get(r.job_id) ?? { m: 0, e: 0 }; if (r.basis === "metered") t.m += Number(r.usd) || 0; else t.e += Number(r.usd) || 0; costs.set(r.job_id, t); }
      }
      const rows: Row[] = list.map((j) => { const c = costs.get(j.id); return { ...j, cost_measured: c?.m ?? 0, cost_estimated: c ? c.e : Number(j.progress?.spend_usd) || 0 }; });
      res.json({ days, ...routingReport(rows, creditValueFloor(PLANS)), picked: pickedReport(rows, higgsfieldCostPerSecond("light", env)), speed: speedReport(rows), quality: qualityReport(rows) });
    } catch (e: any) { console.log(`[admin] routing report: ${String(e?.message ?? e).slice(0, 200)}`); res.status(500).json({ error: "admin_failed" }); }
  });
  // The owner's quality mark on a finished Swap/Recast ("looks right" / "defect", or cleared), kept on the job
  // (progress.quality: verdict, note, by, at). No customer sees it.
  app.post("/api/studio/admin/routing/quality", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      const sb = sbFn();
      if (!(await isStudioAdmin(req, sb, env))) return res.status(404).json({ error: "not_found" });
      const id = String(req.body?.job_id ?? ""), verdict = req.body?.verdict === "ok" || req.body?.verdict === "defect" ? req.body.verdict : null;
      if (!/^[0-9a-f-]{36}$/i.test(id)) return res.status(400).json({ error: "job_id" });
      const j = await sb.from("studio_jobs").select("id,status,tool,progress").eq("id", id).maybeSingle();
      if (j.error) throw j.error;
      if (!j.data || j.data.status !== "done" || !TOOLS.includes(j.data.tool)) return res.status(404).json({ error: "job_not_found" });
      const quality = verdict ? { verdict, note: String(req.body?.note ?? "").trim().slice(0, 300) || null, by: String((req as any).auth?.email ?? "admin"), at: new Date().toISOString() } : null;
      const w = await sb.from("studio_jobs").update({ progress: { ...(j.data.progress ?? {}), quality } }).eq("id", id).eq("status", "done");
      if (w.error) throw w.error;
      res.json({ ok: true, quality });
    } catch (e: any) { console.log(`[admin] routing quality: ${String(e?.message ?? e).slice(0, 200)}`); res.status(500).json({ error: "admin_failed" }); }
  });
  // A finished job's video for the owner to watch before marking it (signed for 15 minutes).
  app.get("/api/studio/admin/routing/job/:id/video", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      const sb = sbFn();
      if (!(await isStudioAdmin(req, sb, env))) return res.status(404).json({ error: "not_found" });
      if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(404).json({ error: "job_not_found" });
      const j = await sb.from("studio_jobs").select("status,tool,outputs").eq("id", req.params.id).maybeSingle();
      if (j.error) throw j.error;
      const key = (Array.isArray(j.data?.outputs) ? j.data!.outputs : []).find((o: any) => typeof o?.key === "string" && /\.mp4$/.test(o.key))?.key;
      if (!j.data || j.data.status !== "done" || !TOOLS.includes(j.data.tool) || !key) return res.status(404).json({ error: "job_not_found" });
      const s = await sb.storage.from("studio-outputs").createSignedUrl(key, 900);
      if (s.error || !s.data) throw s.error ?? new Error("not signed");
      res.json({ url: s.data.signedUrl });
    } catch (e: any) { console.log(`[admin] routing video: ${String(e?.message ?? e).slice(0, 200)}`); res.status(500).json({ error: "admin_failed" }); }
  });
}
