// The daily tracker, step 5 (owner, Nov 29 2026): every run as one line, and each feature's numbers.
//
// One run = one studio_jobs row, read with what the cost ledger (studio_costs) holds for it:
//   - the feature as the person saw it (Stories, In This Town and Signature run on the Kage worker; Live Clips on Clips;
//     a preset is an Instruments or Kage job that names one);
//   - done / failed / cancelled, whose side a failure was on (failure-watch.ts THEIRS: a bad link, a refused video and
//     the like are the person's), and whether it finished on a retry (that is a success);
//   - credits charged, what they are worth at our cheapest credit (creditValueFloor) and at the rate the person's plan
//     pays, our cost by supplier, how much of that cost is an estimate, and the margin both ways.
// featureStats sums any set of runs. The tracker writes one "feature" line per feature per day from it
// (daily-metrics.ts), and the Google Sheet (tracker-sheet.ts) is built from the same functions, so the two agree.
// Pure: no reads here. Our own accounts and test re-runs (options.via = "test-rerun") are dropped by the callers.
import { THEIRS } from "./failure-watch.js";
import { creditValueFloor } from "./studio-pricing.js";
import { PLANS } from "./studio.js";
import { TOOL_LABEL, creditValueFor, isOnUs, jobCost } from "./studio-admin.js";
import { ptDay } from "./proxy-reconcile.js";

type Env = Record<string, string | undefined>;
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r2 = (x: number) => Math.round(x * 100) / 100, r4 = (x: number) => Math.round(x * 10000) / 10000;

export const isTestRerun = (j: { options?: any }) => j.options?.via === "test-rerun";

/** The features in the order the sheet shows them. A feature not named here is listed after these, by its own name. */
export const FEATURES = ["Clips", "Live Clips", "Stories Express", "Stories Signature", "In This Town", "Signature in own Claude", "Captions", "Split screen", "Reshoot",
  "Stunts", "Swap", "Recast", "Restyle", "Trends", "Characters", "Instruments", "Presets", "Skills", "Kage", "Motivation", "Post captions", "Blueprint", "Blueprint versions", "Films", "Import"] as const;
const LABEL: Record<string, string> = { ...TOOL_LABEL, restyle: "Restyle", post_captions: "Post captions", kage: "Kage remix" };
/** The feature a run counts under. */
export function featureOfRun(j: { tool: string; options?: any }): string {
  const o = j.options ?? {}, s = o.story && typeof o.story === "object" ? o.story : null;
  if (j.tool === "kage_motion") {
    if (s?.byo === true) return "Signature in own Claude";
    if (s?.style === "blocky") return "In This Town";
    if (s) return s.engine === "premium" ? "Stories Signature" : "Stories Express";
    if (o.motivation) return "Motivation";
    if (o.anime_episode?.toon) return "Toonshift";
    if (o.anime_refilm) return "SEKAI new take";
    return o.preset ? "Presets" : "Kage";
  }
  if (j.tool === "clips") return o.stream ? "Live Clips" : "Clips";
  if (o.anime_place) return "SEKAI place"; if (o.anime_make) return "SEKAI characters and places";
  if (j.tool === "instrument") return o.preset ? "Presets" : "Instruments";
  return LABEL[j.tool] ?? String(j.tool);
}

// ---------------------------------------------------------------------------------------------------
// Cost: the ledger's rows for a run, by supplier, and how much of it is an estimate
// ---------------------------------------------------------------------------------------------------
export const SUPPLIERS = ["anthropic", "elevenlabs", "aws", "proxy", "higgsfield", "worker", "other"] as const;
export type Supplier = (typeof SUPPLIERS)[number];
export const SUPPLIER_NAME: Record<Supplier, string> = { anthropic: "Anthropic", elevenlabs: "ElevenLabs", aws: "AWS render", proxy: "Proxy", higgsfield: "Higgsfield", worker: "Worker time", other: "Other suppliers" };
export function supplierOf(provider: string | null | undefined): Supplier {
  const p = String(provider ?? "").toLowerCase();
  if (p === "anthropic") return "anthropic";
  if (p.startsWith("elevenlabs")) return "elevenlabs";
  if (p === "aws") return "aws";
  if (p === "youtube_proxy" || p.includes("proxy")) return "proxy";
  if (p === "higgsfield") return "higgsfield";
  if (p === "render") return "worker";
  return "other";
}
export type CostRow = { job_id: string | null; provider: string | null; basis: string | null; usd: number | string | null };
/** A cost the supplier measured and billed is "metered"; a list price or our own rate per unit is an estimate. */
export const isMetered = (basis: string | null | undefined) => basis === "metered" || basis === "invoice";
const HIGGSFIELD_TOOLS = new Set(["recast", "swap", "restyle", "trend", "character", "instrument"]);

export type Run = {
  id: string; user_id: string; /** the first 8 characters of the account id: never an email */ person: string;
  at: string; day: string; time: string; tool: string; feature: string;
  status: "done" | "failed" | "canceled" | "in progress"; error_code: string | null; fault: "ours" | "theirs" | null;
  /** finished after more than one attempt: a success */ retried: boolean; /** made for free to make up for a failed one */ on_us: boolean;
  credits: number; credits_returned: number; value_floor: number; value_paid: number;
  cost: Record<Supplier, number>; /** null: a finished run with no cost on record anywhere */ cost_usd: number | null; cost_estimated_usd: number;
  basis: "metered" | "estimated" | "part estimated" | "job's own estimate" | "none recorded" | "nothing spent";
  margin_floor: number | null; margin_paid: number | null; minutes: number | null;
};

const PT_TIME = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Los_Angeles", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** One run's line. `costs` are the ledger rows that name this job; `customer` is the person's studio_customers row. */
export function runOf(j: any, costs: CostRow[], customer: any | undefined, env: Env = process.env): Run {
  const status: Run["status"] = j.status === "done" ? "done" : j.status === "failed" ? "failed" : j.status === "canceled" ? "canceled" : "in progress";
  const code = j.error_code ? String(j.error_code) : null;
  const fault: Run["fault"] = status === "failed" ? (code && THEIRS.has(code) ? "theirs" : "ours") : null;
  const credits = num(j.credits_charged), onUs = isOnUs(j);
  const cost: Record<Supplier, number> = { anthropic: 0, elevenlabs: 0, aws: 0, proxy: 0, higgsfield: 0, worker: 0, other: 0 };
  let total = 0, estimated = 0; let basis: Run["basis"];
  if (costs.length) {
    for (const c of costs) { const usd = num(c.usd); cost[supplierOf(c.provider)] += usd; total += usd; if (!isMetered(c.basis)) estimated += usd; }
    basis = estimated <= 0.00005 ? "metered" : estimated >= total - 0.00005 ? "estimated" : "part estimated";
  } else {
    // before the ledger (Nov 11 2026), and the tools that still keep their price on the job: the job's own figure
    const own = jobCost({ ...j, _metered: undefined }, env);
    if (own.source !== "none") { total = estimated = own.usd; cost[HIGGSFIELD_TOOLS.has(j.tool) ? "higgsfield" : "other"] = own.usd; basis = "job's own estimate"; }
    else basis = status === "done" ? "none recorded" : "nothing spent";
  }
  const known = basis !== "none recorded";
  const floor = creditValueFloor(PLANS), vFloor = credits * floor, vPaid = credits * creditValueFor(customer);
  const margin = (v: number) => (known && !onUs && status === "done" && v > 0 ? r4((v - total) / v) : null);
  const at = String(j.created_at), t = Date.parse(at), ms = j.started_at && j.finished_at ? Date.parse(j.finished_at) - Date.parse(j.started_at) : NaN;
  return {
    id: String(j.id), user_id: String(j.user_id), person: String(j.user_id).slice(0, 8), at, day: Number.isFinite(t) ? ptDay(t) : "", time: Number.isFinite(t) ? PT_TIME.format(new Date(t)) : "",
    tool: String(j.tool), feature: featureOfRun(j), status, error_code: code, fault, retried: status === "done" && num(j.attempts) > 1, on_us: onUs,
    credits, credits_returned: status === "failed" || status === "canceled" ? Math.max(0, num(j.credits_reserved) - credits) : 0,
    value_floor: r4(vFloor), value_paid: r4(vPaid),
    cost: Object.fromEntries(SUPPLIERS.map((s) => [s, r4(cost[s])])) as Record<Supplier, number>, cost_usd: known ? r4(total) : null, cost_estimated_usd: r4(estimated), basis,
    margin_floor: margin(vFloor), margin_paid: margin(vPaid), minutes: Number.isFinite(ms) && ms >= 0 ? Math.round(ms / 6000) / 10 : null,
  };
}

/** Every run's line, newest first. `jobs` already without our own accounts; test re-runs are dropped here. */
export function runsOf(jobs: any[], costs: CostRow[], customers: any[], env: Env = process.env): Run[] {
  const byJob = new Map<string, CostRow[]>();
  for (const c of costs) if (c.job_id) { const l = byJob.get(String(c.job_id)) ?? []; l.push(c); byJob.set(String(c.job_id), l); }
  const cust = new Map<string, any>(customers.map((c) => [String(c.user_id), c]));
  return jobs.filter((j) => !isTestRerun(j)).map((j) => runOf(j, byJob.get(String(j.id)) ?? [], cust.get(String(j.user_id)), env)).sort((a, b) => b.at.localeCompare(a.at));
}

// ---------------------------------------------------------------------------------------------------
// A set of runs, summed
// ---------------------------------------------------------------------------------------------------
export type Stats = {
  runs: number; people: number; done: number; done_on_retry: number; failed_ours: number; failed_theirs: number; canceled: number; in_progress: number;
  /** done ÷ (done + failures that were ours); null when neither happened */ success_rate: number | null;
  refunded: number; credits_returned: number; credits: number; value_floor_usd: number; value_paid_usd: number;
  cost_usd: number; cost_estimated_usd: number; cost_by_supplier: Record<Supplier, number>; cost_unknown_runs: number; on_us_runs: number; on_us_cost_usd: number;
  margin_floor: number | null; margin_paid: number | null; margin_median: number | null; margin_lowest: number | null; minutes_avg: number | null;
};
const median = (v: number[]) => { if (!v.length) return null; const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** The numbers of a set of runs. The margin counts what failed runs cost too; runs made on us are kept apart (their
 *  cost is shown, they are not a sale), and so are finished runs with no cost on record (no honest margin). */
export function featureStats(runs: Run[]): Stats {
  const done = runs.filter((r) => r.status === "done"), ours = runs.filter((r) => r.fault === "ours").length;
  const sold = runs.filter((r) => !r.on_us && r.cost_usd != null), onUs = runs.filter((r) => r.on_us);
  const sum = (l: Run[], f: (r: Run) => number) => l.reduce((n, r) => n + f(r), 0);
  const cost = sum(sold, (r) => r.cost_usd ?? 0), vFloor = sum(sold, (r) => r.value_floor), vPaid = sum(sold, (r) => r.value_paid);
  const margins = sold.map((r) => r.margin_paid).filter((m): m is number => m != null), mins = done.map((r) => r.minutes).filter((m): m is number => m != null);
  const med = median(margins);
  return {
    runs: runs.length, people: new Set(runs.map((r) => r.user_id)).size, done: done.length, done_on_retry: done.filter((r) => r.retried).length,
    failed_ours: ours, failed_theirs: runs.filter((r) => r.fault === "theirs").length, canceled: runs.filter((r) => r.status === "canceled").length, in_progress: runs.filter((r) => r.status === "in progress").length,
    success_rate: done.length + ours > 0 ? r4(done.length / (done.length + ours)) : null,
    refunded: runs.filter((r) => r.credits_returned > 0).length, credits_returned: sum(runs, (r) => r.credits_returned), credits: sum(runs, (r) => r.credits),
    value_floor_usd: r2(sum(runs.filter((r) => !r.on_us), (r) => r.value_floor)), value_paid_usd: r2(sum(runs.filter((r) => !r.on_us), (r) => r.value_paid)),
    cost_usd: r2(cost), cost_estimated_usd: r2(sum(sold, (r) => r.cost_estimated_usd)),
    cost_by_supplier: Object.fromEntries(SUPPLIERS.map((s) => [s, r2(sum(sold, (r) => r.cost[s]))])) as Record<Supplier, number>,
    cost_unknown_runs: runs.filter((r) => r.cost_usd == null).length, on_us_runs: onUs.length, on_us_cost_usd: r2(sum(onUs, (r) => r.cost_usd ?? 0)),
    margin_floor: vFloor > 0 ? r4((vFloor - cost) / vFloor) : null, margin_paid: vPaid > 0 ? r4((vPaid - cost) / vPaid) : null,
    margin_median: med == null ? null : r4(med), margin_lowest: margins.length ? r4(Math.min(...margins)) : null,
    minutes_avg: mins.length ? Math.round((mins.reduce((a, b) => a + b, 0) / mins.length) * 10) / 10 : null,
  };
}

/** Runs grouped by feature, in the sheet's order. */
export function byFeature(runs: Run[]): Array<[string, Run[]]> {
  const m = new Map<string, Run[]>();
  for (const r of runs) { const l = m.get(r.feature) ?? []; l.push(r); m.set(r.feature, l); }
  const known = FEATURES as readonly string[];
  return [...m.entries()].sort((a, b) => { const i = known.indexOf(a[0]), k = known.indexOf(b[0]); return (i < 0 ? 999 : i) - (k < 0 ? 999 : k) || a[0].localeCompare(b[0]); });
}
