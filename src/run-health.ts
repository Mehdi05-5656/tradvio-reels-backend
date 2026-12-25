// Studio run health (owner, Dec 3 2026: "set up something that tracks any issues, how long users are waiting in line,
// any errors/problems with runs, all things relevant"). Next to clips-watch.ts (each Clips run's outcome, margin and
// cost) and the failure alerts (studio_failures), this keeps what nothing else did:
//   - waiting: how long each run waits to start (studio_jobs started_at - created_at) and in each line on the server
//     (the cutter, the long-video read limit: a `queue_wait` event per wait of a second or more, tagged with its run);
//   - problems that do not fail a run: framing fell back to the whole picture, a stretch failed every try, a clip was
//     replaced by a spare (`run_problem` events, noteProblem);
//   - the server every 5 minutes: runs going and waiting by tool, the cutter's line and its longest current wait, the
//     long-read line, CPU and memory (`health_snapshot` events, per instance).
// It emails the owner (ownerAlert, each kind at most once an hour) when: a run has waited over 10 minutes to start;
// someone has waited 15+ minutes at the cutter; CPU sat at 90 %+ for three snapshots running (15 min); memory passed
// 85 %; 3+ framing fallbacks or 5+ failed stretches in an hour. Once a day after 07:00 PT a "Studio health" email
// sums up the last 24 hours (kept as a `health_digest` event). GET /api/studio/admin/health?hours=24 (owner only)
// answers with the same numbers for the admin panel's Health page. Events are kind "vendor" without dollars: kept in
// our table only (no product analytics, no cost rows). Off with STUDIO_RUN_HEALTH=off. Never throws.
import { readAllResult } from "./read-all.js";
import type { Express } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readFile } from "node:fs/promises";
import { hostname } from "node:os";
import { containerMemory, cutGate, longReadGate, onQueueWait, type QueueWait } from "./studio-capacity.js";
import { recordEvent } from "./studio-events.js";
import { tmpReading } from "./studio-tmp-guard.js";
import { ownerAlert } from "./vendor-alerts.js";
import { OWNER_ID } from "./owner-id.js";
import { isStudioAdmin } from "./studio-admin-auth.js";
import { digestDue, THEIR_SIDE } from "./clips-watch.js";
import type { MailDeps } from "./studio-mail.js";

type Env = Record<string, string | undefined>;
const MIN = 60_000, HOUR = 3_600_000;
const INSTANCE = (process.env.RENDER_INSTANCE_ID || hostname() || "local").slice(-12);
export { OWNER_ID } from "./owner-id.js";
export const LIMITS = { start_wait_ms: 10 * MIN, cutter_wait_ms: 15 * MIN, cpu_share: 0.9, cpu_snapshots: 3, mem_share: 0.85, framing_per_hour: 3, stretch_per_hour: 5 };

// ------------------------------------------------------------------------------------------------ recording
/** A wait in a server line, against its run. */
export function recordWait(w: QueueWait) {
  recordEvent({ kind: "vendor", name: "queue_wait", user_id: w.run?.user_id ?? null, props: { job: w.run?.job_id ?? null, tool: w.run?.tool ?? null, gate: w.gate, ms: Math.round(w.ms), quick: w.quick || undefined } });
}
export { noteProblem, type ProblemKind } from "./run-problems.js";

// ------------------------------------------------------------------------------------------------ the server now
let lastCpu: { usec: number; at: number } | null = null;
/** CPU used since the last reading, as a share of the container's CPUs (cgroup v2, else v1); null where unreadable. */
export async function cpuShare(read: (p: string) => Promise<string> = (p) => readFile(p, "utf8"), now = Date.now()): Promise<{ share: number; cpus: number } | null> {
  let usec = NaN, cpus = NaN;
  try {
    usec = Number((await read("/sys/fs/cgroup/cpu.stat")).match(/^usage_usec (\d+)$/m)?.[1]);
    const [q, p] = (await read("/sys/fs/cgroup/cpu.max")).trim().split(/\s+/);
    cpus = q === "max" ? NaN : Number(q) / Number(p);
  } catch {
    try {
      usec = Number((await read("/sys/fs/cgroup/cpuacct/cpuacct.usage")).trim()) / 1000;
      cpus = Number((await read("/sys/fs/cgroup/cpu/cpu.cfs_quota_us")).trim()) / Number((await read("/sys/fs/cgroup/cpu/cpu.cfs_period_us")).trim());
    } catch { return null; }
  }
  if (!Number.isFinite(usec)) return null;
  const prev = lastCpu; lastCpu = { usec, at: now };
  if (!prev || now <= prev.at || !(cpus > 0)) return null;
  return { share: Math.max(0, Math.min(1, (usec - prev.usec) / 1000 / (now - prev.at) / cpus)), cpus };
}
export const resetCpuForTests = () => { lastCpu = null; };

export type Snapshot = {
  at: string; instance: string;
  running: Record<string, number>; waiting: Record<string, number>;
  oldest_start_wait_s: number; oldest_start_tool: string | null;
  cutter: { busy: number; line: number; longest_s: number }; long_read: { busy: number; line: number; longest_s: number };
  cpu: number | null; mem: number | null;
  /** the temp folder (studio-tmp-guard.ts): share of Render's cap, what runs have booked, the reading's age; null when the guard is not running */ tmp?: { used: number | null; booked_mb: number; age_s: number } | null;
};
/** Jobs going and waiting (parked films waiting on the person's own Claude are not waiting on us). */
export async function snapshot(sb: SupabaseClient, deps: { env?: Env; now?: number; cpu?: () => Promise<{ share: number } | null>; mem?: () => Promise<{ used: number; limit: number } | null> } = {}): Promise<Snapshot> {
  const env = deps.env ?? process.env, now = deps.now ?? Date.now();
  const r = await sb.from("studio_jobs").select("tool,status,created_at,progress").in("status", ["running", "queued"]).limit(500);
  const running: Record<string, number> = {}, waiting: Record<string, number> = {};
  let oldest = 0, oldestTool: string | null = null;
  for (const j of r.data ?? []) {
    if (j.status === "running") { running[j.tool] = (running[j.tool] ?? 0) + 1; continue; }
    if (String(j.progress?.parked ?? "false") === "true") continue;
    waiting[j.tool] = (waiting[j.tool] ?? 0) + 1;
    const age = now - Date.parse(j.created_at);
    if (age > oldest) { oldest = age; oldestTool = j.tool; }
  }
  const c = cutGate(env), l = longReadGate(env);
  const cpu = await (deps.cpu ?? (() => cpuShare()))().catch(() => null);
  const mem = await (deps.mem ?? (() => containerMemory()))().catch(() => null);
  return {
    at: new Date(now).toISOString(), instance: INSTANCE, running, waiting,
    oldest_start_wait_s: Math.round(oldest / 1000), oldest_start_tool: oldestTool,
    cutter: { busy: c.busy, line: c.queued, longest_s: Math.round(c.oldestWaitMs(now) / 1000) },
    long_read: { busy: l.busy, line: l.queued, longest_s: Math.round(l.oldestWaitMs(now) / 1000) },
    cpu: cpu ? Math.round(cpu.share * 1000) / 1000 : null, mem: mem ? Math.round((mem.used / mem.limit) * 1000) / 1000 : null,
    tmp: tmpReading(env, now),
  };
}

export type HealthAlert = { key: string; subject: string; text: string };
/** Pure: the alerts for this snapshot, the ones before it (newest last) and the last hour's problems. */
export function healthAlerts(s: Snapshot, before: Snapshot[], problems: Array<{ kind: string }>): HealthAlert[] {
  const out: HealthAlert[] = [];
  const mins = (sec: number) => Math.round(sec / 60);
  if (s.oldest_start_wait_s * 1000 >= LIMITS.start_wait_ms)
    out.push({ key: "health_start_wait", subject: `A ${s.oldest_start_tool ?? "run"} has waited ${mins(s.oldest_start_wait_s)} min to start`, text: `The oldest waiting run (${s.oldest_start_tool}) was asked for ${mins(s.oldest_start_wait_s)} minutes ago and has not started.\nGoing now: ${JSON.stringify(s.running)}; waiting: ${JSON.stringify(s.waiting)}.\nUsual cause: no worker taking that tool (a stopped service, a full server) or every place taken. Check the Health page and the service's logs.` });
  if (s.cutter.longest_s * 1000 >= LIMITS.cutter_wait_ms)
    out.push({ key: "health_cutter_wait", subject: `Someone has waited ${mins(s.cutter.longest_s)} min at the cutter`, text: `${s.cutter.line} cut(s) are in the queue at the cutter; the longest has waited ${mins(s.cutter.longest_s)} minutes.\nGoing now: ${JSON.stringify(s.running)}. CPU ${s.cpu == null ? "?" : Math.round(s.cpu * 100) + " %"}.\nIf this keeps happening, it is time for more cutting rooms (docs/clips/QUEUE_2026-12-03.md: release the cutter during network waits; the Kage worker as a second room).` });
  const hot = [...before.slice(-(LIMITS.cpu_snapshots - 1)), s];
  if (hot.length >= LIMITS.cpu_snapshots && hot.every((x) => x.cpu != null && x.cpu >= LIMITS.cpu_share))
    out.push({ key: "health_cpu", subject: `The web service's CPU has been at ${Math.round((s.cpu ?? 0) * 100)} % for 15+ minutes`, text: `CPU at or over ${LIMITS.cpu_share * 100} % for the last ${hot.length} snapshots (5 minutes apart).\nGoing now: ${JSON.stringify(s.running)}; cutter line ${s.cutter.line}; long reads ${s.long_read.busy} reading, ${s.long_read.line} waiting.\nRuns slow down for everyone while this lasts.` });
  if (s.mem != null && s.mem >= LIMITS.mem_share)
    out.push({ key: "health_memory", subject: `The web service's memory is at ${Math.round(s.mem * 100)} %`, text: `Memory at ${Math.round(s.mem * 100)} % of the container (new runs stop starting at 75 %, STUDIO_MEM_CEILING). Going now: ${JSON.stringify(s.running)}.` });
  const framing = problems.filter((p) => p.kind === "framing_fallback").length, stretch = problems.filter((p) => p.kind === "stretch_failed").length;
  if (framing >= LIMITS.framing_per_hour)
    out.push({ key: "health_framing", subject: `${framing} clips lost their framing in the last hour`, text: `${framing} clips fell back to the whole picture (not cropped to vertical) in the last hour: usually the server was too busy to read the frames in time, or the framing call failed. See the Health page for which runs.` });
  if (stretch >= LIMITS.stretch_per_hour)
    out.push({ key: "health_stretch", subject: `${stretch} clip stretches failed every try in the last hour`, text: `${stretch} stretches of YouTube video could not be fetched after every try in the last hour (spares took their place where there were any). Usual causes: YouTube refusing the proxy, a format that will not download. See the Health page.` });
  return out;
}

// ------------------------------------------------------------------------------------------------ the window
const pct = (v: number[], p: number) => { if (!v.length) return null; const s = [...v].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))]; };
const stats = (v: number[]) => ({ n: v.length, p50: pct(v, 0.5), p90: pct(v, 0.9), max: v.length ? Math.max(...v) : null });
export type HealthWindow = {
  hours: number; since: string;
  tools: Array<{ tool: string; runs: number; done: number; failed: number; ours: number; theirs: number; running: number; handed_back: number; start_wait_s: ReturnType<typeof stats>; line_wait_s: ReturnType<typeof stats> }>;
  start_wait_s: ReturnType<typeof stats>; line_wait_s: ReturnType<typeof stats>;
  slowest: Array<{ job: string; tool: string; at: string; start_wait_s: number; line_wait_s: number; owner: boolean }>;
  failures: Array<{ at: string; job: string | null; tool: string; kind: string; code: string; detail: string | null; theirs: boolean; owner: boolean }>;
  problems: { counts: Record<string, number>; recent: Array<{ at: string; job: string | null; tool: string | null; kind: string; detail: string; owner: boolean }> };
  peaks: { running: number; cutter_line: number; cutter_longest_s: number; long_line: number; cpu: number | null; mem: number | null };
  series: Array<{ at: string; running: number; waiting: number; cutter_line: number; cpu: number | null; mem: number | null }>;
  owner_excluded: boolean;
};
/** Pure: the window's numbers from its rows. Customers' runs only unless `withOwner`. */
export function healthWindow(rows: { jobs: any[]; waits: any[]; problems: any[]; failures: any[]; snapshots: any[] }, hours: number, now = Date.now(), withOwner = false): HealthWindow {
  const keep = (u: string | null | undefined) => withOwner || u !== OWNER_ID;
  const lineByJob = new Map<string, number>();
  for (const w of rows.waits) { const j = w.props?.job; if (j) lineByJob.set(j, (lineByJob.get(j) ?? 0) + (Number(w.props?.ms) || 0) / 1000); }
  const jobs = rows.jobs.filter((j) => keep(j.user_id));
  const startOf = (j: any) => (j.started_at ? (Date.parse(j.started_at) - Date.parse(j.created_at)) / 1000 : j.status === "queued" && String(j.progress?.parked ?? "false") !== "true" ? (now - Date.parse(j.created_at)) / 1000 : null);
  const failByJob = new Map<string, any>(); for (const f of rows.failures) if (f.kind === "failed" && f.job_id) failByJob.set(f.job_id, f);
  const byTool = new Map<string, any[]>(); for (const j of jobs) byTool.set(j.tool, [...(byTool.get(j.tool) ?? []), j]);
  const r1 = (x: number | null) => (x == null ? null : Math.round(x));
  const st = (v: number[]) => { const s = stats(v); return { n: s.n, p50: r1(s.p50), p90: r1(s.p90), max: r1(s.max) }; };
  const tools = [...byTool.entries()].map(([tool, js]) => {
    const failed = js.filter((j) => j.status === "failed");
    const theirs = failed.filter((j) => THEIR_SIDE.has(String(failByJob.get(j.id)?.code ?? j.error_code ?? ""))).length;
    return { tool, runs: js.length, done: js.filter((j) => j.status === "done").length, failed: failed.length, ours: failed.length - theirs, theirs,
      running: js.filter((j) => j.status === "running" || j.status === "queued").length, handed_back: js.filter((j) => Number(j.attempts) > 1).length,
      start_wait_s: st(js.map(startOf).filter((x): x is number => x != null && x >= 0)), line_wait_s: st(js.map((j) => lineByJob.get(j.id) ?? 0)) };
  }).sort((a, b) => b.runs - a.runs);
  const slowest = jobs.map((j) => ({ job: j.id, tool: j.tool, at: j.created_at, start_wait_s: Math.round(startOf(j) ?? 0), line_wait_s: Math.round(lineByJob.get(j.id) ?? 0), owner: j.user_id === OWNER_ID }))
    .filter((x) => x.start_wait_s + x.line_wait_s >= 60).sort((a, b) => b.start_wait_s + b.line_wait_s - (a.start_wait_s + a.line_wait_s)).slice(0, 10);
  const failures = rows.failures.filter((f) => keep(f.user_id)).map((f) => ({ at: f.at, job: f.job_id, tool: f.tool, kind: f.kind, code: f.code, detail: f.detail ? String(f.detail).slice(0, 240) : null, theirs: THEIR_SIDE.has(String(f.code)), owner: f.user_id === OWNER_ID }))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 40);
  const probs = rows.problems.filter((p) => keep(p.user_id));
  const counts: Record<string, number> = {}; for (const p of probs) counts[p.props?.kind ?? "?"] = (counts[p.props?.kind ?? "?"] ?? 0) + 1;
  const snaps = rows.snapshots.map((x) => x.props ?? {}).filter((x) => x.at);
  const sumv = (o: any) => Object.values(o ?? {}).reduce((a: number, b: any) => a + (Number(b) || 0), 0) as number;
  const step = Math.max(1, Math.ceil(snaps.length / 288));
  return {
    hours, since: new Date(now - hours * HOUR).toISOString(), tools,
    start_wait_s: st(jobs.map(startOf).filter((x): x is number => x != null && x >= 0)), line_wait_s: st(jobs.map((j) => lineByJob.get(j.id) ?? 0)),
    slowest, failures,
    problems: { counts, recent: probs.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)).slice(0, 40).map((p) => ({ at: p.created_at, job: p.props?.job ?? null, tool: p.props?.tool ?? null, kind: p.props?.kind ?? "?", detail: String(p.props?.detail ?? ""), owner: p.user_id === OWNER_ID })) },
    peaks: {
      running: Math.max(0, ...snaps.map((x) => sumv(x.running))), cutter_line: Math.max(0, ...snaps.map((x) => Number(x.cutter?.line) || 0)), cutter_longest_s: Math.max(0, ...snaps.map((x) => Number(x.cutter?.longest_s) || 0)),
      long_line: Math.max(0, ...snaps.map((x) => Number(x.long_read?.line) || 0)),
      cpu: snaps.some((x) => x.cpu != null) ? Math.max(...snaps.filter((x) => x.cpu != null).map((x) => Number(x.cpu))) : null,
      mem: snaps.some((x) => x.mem != null) ? Math.max(...snaps.filter((x) => x.mem != null).map((x) => Number(x.mem))) : null,
    },
    series: snaps.filter((_, i) => i % step === 0).map((x) => ({ at: x.at, running: sumv(x.running), waiting: sumv(x.waiting), cutter_line: Number(x.cutter?.line) || 0, cpu: x.cpu ?? null, mem: x.mem ?? null })),
    owner_excluded: !withOwner,
  };
}
async function loadWindow(sb: SupabaseClient, hours: number) {
  const since = new Date(Date.now() - hours * HOUR).toISOString();
  const [jobs, waits, problems, failures, snapshots] = await Promise.all([
    // every row of the window, 1,000 a request (a 30-day window held 1,255 jobs and 2,027 snapshots on Dec 11 2026)
    readAllResult<any>((a, b) => sb.from("studio_jobs").select("id,user_id,tool,status,created_at,started_at,finished_at,attempts,error_code,progress").gte("created_at", since).order("created_at", { ascending: false }).order("id").range(a, b), 50_000),
    readAllResult<any>((a, b) => sb.from("studio_events").select("user_id,props,created_at").eq("kind", "vendor").eq("name", "queue_wait").gte("created_at", since).order("id").range(a, b), 50_000),
    readAllResult<any>((a, b) => sb.from("studio_events").select("user_id,props,created_at").eq("kind", "vendor").eq("name", "run_problem").gte("created_at", since).order("id").range(a, b), 20_000),
    readAllResult<any>((a, b) => sb.from("studio_failures").select("at,job_id,user_id,tool,kind,code,detail").gte("at", since).order("at", { ascending: false }).order("id").range(a, b), 20_000),
    readAllResult<any>((a, b) => sb.from("studio_events").select("props,created_at").eq("kind", "vendor").eq("name", "health_snapshot").gte("created_at", since).order("created_at", { ascending: true }).order("id").range(a, b), 50_000),
  ]);
  for (const r of [jobs, waits, problems, failures, snapshots]) if (r.error) throw r.error;
  return { jobs: jobs.data ?? [], waits: waits.data ?? [], problems: problems.data ?? [], failures: failures.data ?? [], snapshots: snapshots.data ?? [] };
}

// ------------------------------------------------------------------------------------------------ the daily email
export function healthDigest(w: HealthWindow): { subject: string; text: string } {
  const m = (s: number | null) => (s == null ? "-" : s < 90 ? `${s} s` : `${Math.round(s / 60)} min`);
  const runs = w.tools.reduce((a, t) => a + t.runs, 0), ours = w.tools.reduce((a, t) => a + t.ours, 0), theirs = w.tools.reduce((a, t) => a + t.theirs, 0);
  const lines = [
    `Customers' runs in the last ${w.hours} hours: ${runs}; failed on our side ${ours}, on theirs ${theirs} (the owner's test runs are left out).`,
    `Waiting to start: median ${m(w.start_wait_s.p50)}, 9 in 10 under ${m(w.start_wait_s.p90)}, longest ${m(w.start_wait_s.max)}.`,
    `Waiting in line on the server (the cutter, long reads), per run: median ${m(w.line_wait_s.p50)}, 9 in 10 under ${m(w.line_wait_s.p90)}, longest ${m(w.line_wait_s.max)}.`,
    `Busiest moment: ${w.peaks.running} runs going, ${w.peaks.cutter_line} in the cutter's queue (longest wait ${m(w.peaks.cutter_longest_s)}), ${w.peaks.long_line} long videos waiting to read; CPU peak ${w.peaks.cpu == null ? "-" : Math.round(w.peaks.cpu * 100) + " %"}, memory peak ${w.peaks.mem == null ? "-" : Math.round(w.peaks.mem * 100) + " %"}.`,
    "", "By tool:",
    ...w.tools.map((t) => `- ${t.tool}: ${t.runs} runs, ${t.done} done, ${t.ours} failed (ours), ${t.theirs} failed (theirs)${t.handed_back ? `, ${t.handed_back} handed back by a restart` : ""}; start median ${m(t.start_wait_s.p50)}, line median ${m(t.line_wait_s.p50)} (longest ${m(t.line_wait_s.max)})`),
    "", `Problems inside runs that still finished: ${Object.entries(w.problems.counts).map(([k, n]) => `${k} ${n}`).join(", ") || "none"}.`,
    ...(w.slowest.length ? ["", "Longest waits:", ...w.slowest.slice(0, 5).map((s) => `- ${s.tool} ${s.job}: ${m(s.start_wait_s)} to start, ${m(s.line_wait_s)} in line`)] : []),
    ...(w.failures.filter((f) => !f.theirs && f.kind === "failed").length ? ["", "Failures on our side:", ...w.failures.filter((f) => !f.theirs && f.kind === "failed").slice(0, 8).map((f) => `- ${f.tool} ${f.code}: ${String(f.detail ?? "").slice(0, 120)}`)] : []),
    "", "Admin panel > Health has the details.",
  ];
  return { subject: `Studio health: ${runs} runs, ${ours} failed on our side, longest line wait ${m(w.line_wait_s.max)}`, text: lines.join("\n") };
}

// ------------------------------------------------------------------------------------------------ the loop and route
export function startRunHealth(sbFn: () => SupabaseClient, deps: MailDeps & { everyMs?: number; now?: () => number } = {}): ReturnType<typeof setInterval> | null {
  const env = deps.env ?? process.env, log = deps.log ?? ((l: string) => console.log(l)), now = deps.now ?? Date.now;
  if (env.STUDIO_RUN_HEALTH === "off") return null;
  onQueueWait(recordWait);
  const before: Snapshot[] = [];
  let lastDigest = "";
  void cpuShare().catch(() => null); // (the first reading only sets the baseline)
  const tick = async () => {
    const sb = sbFn(), t = now();
    const s = await snapshot(sb, { env, now: t });
    recordEvent({ kind: "vendor", name: "health_snapshot", props: s });
    const hour = await sb.from("studio_events").select("props").eq("kind", "vendor").eq("name", "run_problem").gte("created_at", new Date(t - HOUR).toISOString()).limit(500);
    for (const a of healthAlerts(s, before, (hour.data ?? []).map((x: any) => ({ kind: x.props?.kind })))) {
      log(`[run-health] ${a.subject}`);
      await ownerAlert(a.key, a.subject, a.text, HOUR, { ...deps, env, log });
    }
    before.push(s); if (before.length > 12) before.shift();
    const d = digestDue(t);
    if (d.due && lastDigest !== d.day) {
      lastDigest = d.day;
      const had = await sb.from("studio_events").select("id").eq("name", "health_digest").eq("props->>day", d.day).limit(1);
      if (!had.error && !(had.data ?? []).length) {
        const w = healthWindow(await loadWindow(sb, 24), 24, t);
        recordEvent({ kind: "vendor", name: "health_digest", props: { day: d.day, start_wait_s: w.start_wait_s, line_wait_s: w.line_wait_s, peaks: w.peaks, problems: w.problems.counts, tools: w.tools.map((x) => ({ tool: x.tool, runs: x.runs, ours: x.ours, theirs: x.theirs })) } });
        const m = healthDigest(w);
        await ownerAlert(`health_digest_${d.day}`, m.subject, m.text, 24 * HOUR, { ...deps, env, log });
      }
    }
  };
  const run = () => { void tick().catch((e) => log(`[run-health] ${String(e?.message ?? e).slice(0, 160)}`)); };
  const timer = setInterval(run, deps.everyMs ?? 5 * MIN);
  timer.unref?.();
  return timer;
}

export function registerRunHealth(app: Express, sbFn: () => SupabaseClient, deps: { env?: Env } = {}) {
  const env = deps.env ?? process.env;
  app.get("/api/studio/admin/health", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      const sb = sbFn();
      if (!(await isStudioAdmin(req, sb, env))) return res.status(404).json({ error: "not_found" });
      const hours = Math.min(24 * 30, Math.max(1, Math.round(Number(req.query.hours ?? 24)) || 24));
      const [now, rows] = await Promise.all([snapshot(sb, { env, cpu: async () => null }), loadWindow(sb, hours)]);
      res.json({ now, window: healthWindow(rows, hours, Date.now(), req.query.owner === "1"), limits: LIMITS });
    } catch (e: any) {
      console.log(`[admin] health: ${String(e?.message ?? e).slice(0, 200)}`);
      res.status(500).json({ error: "admin_failed" });
    }
  });
}
