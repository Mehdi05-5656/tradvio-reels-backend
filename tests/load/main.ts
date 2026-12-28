// Load test of Clips on a rented copy of the live server (docs/clip-cutter/LOAD_TEST.md). Holds the test's jobs and
// files in memory, runs the real Clips code as a child process (tests/load/app.ts), measures, and checks every clip.
// Commands (header x-load-token): POST /run {scenario}, POST /stop, GET /result. It runs nothing by itself, and stops
// itself when the watcher (tests/load/watch.mjs, which reads the live line) has not said "clear" for 3 minutes.
import http from "node:http";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { readFile, writeFile, rm, open } from "node:fs/promises";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pass } from "./pass.js";

const run = promisify(execFile), env = process.env, OUT = Number(env.PORT) || 10000, PORT = OUT + 50, TOKEN = env.LOAD_TOKEN ?? "";
if (TOKEN.length < 16) { console.log("LOAD_TOKEN missing"); process.exit(2); }
const PUB = env.RENDER_EXTERNAL_URL || `http://127.0.0.1:${PORT}`, SECRET = randomUUID();
const LEASE = (Number(env.LOAD_LEASE_S) || 600) * 1000, CLEAR = (Number(env.LOAD_CLEAR_S) || 180) * 1000;
const APP = join(import.meta.dirname, "app.js"), CHECK = join(process.cwd(), `.load-check-${PORT}`); mkdirSync(CHECK, { recursive: true }); // (outside the temp folder: the check must not fill what is measured)
// What a customer's run carries, as on live (Dec 27 2026): YouTube runs are "lean" (the space booked for them depends on it),
// and 58 % of runs burn captions in, most in this style.
const CAPTIONS = { style: { x: 0.5, y: 0.7, id: "bold_pop", box: null, dim: null, anim: "pop", font: "montserrat_black", glow: null, name: "Bold Pop", size: 80, color: "#FFFFFF", lines: 1, upper: true, words: 3, active: { box: null, color: "#FFE600", scale: 1.12 }, shadow: { x: 0, y: 5, blur: 8, alpha: 0.55, color: "#000000" }, keyword: "#3DFF8B", lineGap: 0.78, outline: { color: "#000000", width: 7 }, spacing: 0.28, maxWidth: 0.86 }, censor: false, fillers: true, keywords: true };
type Job = Record<string, any>; type Item = { captions?: boolean; url?: string; seconds: number; clips: number; quality?: string; stream?: any; at?: number };
type Scenario = { name: string; doors?: number; keep?: number; hold?: number; runs: number; downloads: number; items: Item[]; drill?: "restart" | "crash" | "downloads" | "storage" | "machines"; drill_at_s?: number; tape?: "record" | "replay"; tape_scale?: number; check?: any; max_min?: number };
let T: Record<string, any[]> = {}, files = new Map<string, Buffer>(), children: ChildProcess[] = [], port = PORT + 10;
let state: any = { status: "idle" }, stopWhy = "", clearAt = 0, completes = new Map<string, number>(), checks: any[] = [], samples: any[] = [], lines: string[] = [];
const U = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", iso = (t = Date.now()) => new Date(t).toISOString(), sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- the job list: the live database's rules (studio_claim, _renew, _complete, _release, _fail) ----
const mine = (a: any) => T.studio_jobs.find((j) => j.id === a.p_job && j.lease_token === a.p_token && j.status === "running");
const rpc: Record<string, (a: any) => any> = {
  studio_claim: (a) => {
    const now = Date.now(), dead = (j: Job) => j.status === "running" && Date.parse(j.lease_until) < now;
    for (const j of T.studio_jobs) if (dead(j) && j.attempts >= 3) Object.assign(j, { status: "failed", error_code: "worker_lost", finished_at: iso() });
    const j = T.studio_jobs.filter((x) => x.tool === a.p_tool && (x.status === "queued" || dead(x))).sort((x, y) => (x.created_at < y.created_at ? -1 : 1))[0];
    if (!j) return null;
    return Object.assign(j, { status: "running", worker: a.p_worker, lease_token: randomUUID(), lease_until: iso(now + LEASE), attempts: j.attempts + 1, started_at: j.started_at ?? iso() });
  },
  studio_renew: (a) => { const j = mine(a); if (!j) return false; j.lease_until = iso(Date.now() + LEASE); if (a.p_progress) j.progress = a.p_progress; return true; },
  studio_complete: (a) => { const j = mine(a); if (!j) return null; completes.set(j.id, (completes.get(j.id) ?? 0) + 1); return Object.assign(j, { status: "done", finished_at: iso(), credits_charged: a.p_credits_charged, lease_token: null }); },
  studio_release: (a) => { const j = mine(a); if (!j) return false; Object.assign(j, { status: "queued", lease_token: null, lease_until: null, worker: null, attempts: Math.max(0, j.attempts - 1), released: (j.released ?? 0) + 1 }); return true; },
  studio_fail: (a) => { const j = mine(a); if (!j) return null; const again = a.p_retry && j.attempts < 3; return Object.assign(j, { status: again ? "queued" : "failed", error_code: a.p_reason, detail: a.p_detail, lease_token: null, finished_at: again ? null : iso() }); },
  studio_library_usage: () => [{ files: 0, bytes: 0 }],
};
const at = (r: any, k: string) => k.split(/->>?/).reduce((v, p) => v?.[p], r);
function query(ops: any[]) {
  const table = ops[0][1], rows = (T[table] ??= []); let out: any[] | null = null, set: any = null, del = false, one = false, head = false, count = false; const f: Array<(r: any) => boolean> = [], sorts: any[] = []; let lim = Infinity;
  for (const [op, a, b] of ops.slice(1)) {
    if (op === "insert" || op === "upsert") { out = (Array.isArray(a) ? a : [a]).map((v) => { const r = { id: v.id ?? randomUUID(), created_at: iso(), ...v }; rows.push(r); return r; }); if (table === "studio_assets") for (const r of out) void check(r); }
    else if (op === "update") set = a; else if (op === "delete") del = true;
    else if (op === "select") { if (b?.head) head = true; if (b?.count) count = true; }
    else if (op === "eq") f.push((r) => String(at(r, a)) === String(b)); else if (op === "neq") f.push((r) => at(r, a) !== b); else if (op === "in") f.push((r) => b.includes(at(r, a)));
    else if (op === "gt") f.push((r) => at(r, a) > b); else if (op === "gte") f.push((r) => at(r, a) >= b); else if (op === "lt") f.push((r) => at(r, a) < b); else if (op === "lte") f.push((r) => at(r, a) <= b);
    else if (op === "is") f.push((r) => (at(r, a) ?? null) === b); else if (op === "order") sorts.push([a, b?.ascending !== false]); else if (op === "limit") lim = a; else if (op === "single" || op === "maybeSingle") one = true;
    else if (op !== "abortSignal") { lines.push(`UNKNOWN QUERY ${table}.${op}`); return { data: null, error: { message: `load test: ${op} is not supported` } }; }
  }
  if (!out) { out = rows.filter((r) => f.every((x) => x(r))); if (set) out.forEach((r) => Object.assign(r, set)); if (del) T[table] = rows.filter((r) => !out!.includes(r)); }
  for (const [k, up] of sorts.reverse()) out = [...out].sort((x, y) => (at(x, k) < at(y, k) ? -1 : 1) * (up ? 1 : -1));
  const n = out.length; out = out.slice(0, lim);
  return { data: head ? null : one ? out[0] ?? null : out, error: null, ...(count ? { count: n } : {}) };
}

// ---- every finished clip is opened and checked, then dropped from memory ----
let checking: Promise<unknown> = Promise.resolve();
const check = (row: any) => (checking = checking.then(async () => {
  const key = `studio-uploads/${row.object_key}`, body = files.get(key), f = join(CHECK, `${row.id}.mp4`), bad: string[] = [];
  const j = T.studio_jobs.find((x) => x.id === row.probe?.clip?.job_id);
  if (!body) bad.push("not stored"); else try {
    await writeFile(f, body);
    const p = JSON.parse((await run("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", f])).stdout), v = p.streams.find((s: any) => s.codec_type === "video"), a = p.streams.find((s: any) => s.codec_type === "audio");
    const want = j?.options.quality === "1080" || j?.options.stream ? [1080, 1920] : [720, 1280], len = row.probe.clip.end - row.probe.clip.start;
    if (!v || v.width !== want[0] || v.height !== want[1]) bad.push(`size ${v?.width}x${v?.height}`);
    if (!a) bad.push("no sound"); else if (Math.abs(Number(a.duration) - Number(v?.duration)) > 0.35) bad.push(`sound ${a.duration} against picture ${v?.duration}`);
    if (Math.abs(Number(p.format.duration) - len) > 1) bad.push(`${p.format.duration} s, wanted ${len.toFixed(1)}`);
    if (body.length !== row.bytes) bad.push("bytes differ");
  } catch (e: any) { bad.push(`unreadable: ${String(e?.message ?? e).slice(0, 80)}`); }
  await rm(f, { force: true }); files.delete(key); files.delete(`studio-outputs/${row.probe?.poster_key}`);
  checks.push({ job: row.probe?.clip?.job_id, rank: row.probe?.clip?.rank, bad });
}).catch(() => undefined));

function start(s: Scenario, extra: Record<string, string> = {}) {
  port++;
  const e: Record<string, string | undefined> = { ...env, STUDIO_REMOTE_CUT: "off", STUDIO_DOORS: String(s.doors ?? 1), STUDIO_KEEPALIVE_S: s.keep ? String(s.keep) : "", LOAD_HOLD_MS: String(s.hold ?? 0), PORT: String(OUT), STUDIO_CLIPS_MAX_RUNS: String(s.runs), STUDIO_YT_STRETCH_SLOTS: String(s.downloads), ANTHROPIC_API_KEY: "load-test", ELEVENLABS_API_KEY: "load-test", LOAD_HUB: `http://127.0.0.1:${PORT}/${SECRET}`, LOAD_PUBLIC: `${PUB}/${SECRET}`, LOAD_APP_PORT: String(port), RENDER_INSTANCE_ID: `load-${port}`, STUDIO_CLIPS_CACHE_GB: "0", ...extra };
  delete e.LOAD_TOKEN;
  const c = spawn(process.execPath, [APP], { env: e, stdio: ["ignore", "pipe", "pipe"] }) as ChildProcess & { port: number; since: number }; c.port = port; c.since = Date.now();
  for (const o of [c.stdout!, c.stderr!]) o.on("data", (d) => { for (const l of String(d).split("\n")) if (l.trim()) { const x = `${iso().slice(11, 19)} ${l.replace(/\w+:\/\/[^\s"]*@\S+/g, "[address]").slice(0, 400)}`; lines.push(x); if (lines.length > 20_000) lines.splice(0, 5000); console.log(x); } });
  c.on("exit", (code, sig) => { lines.push(`${iso().slice(11, 19)} [load] app ${c.port} ended ${code ?? sig}`); children = children.filter((x) => x !== c); });
  children.push(c); return c;
}
const cpuUs = async () => { try { return Number(/usage_usec (\d+)/.exec(await readFile("/sys/fs/cgroup/cpu.stat", "utf8"))![1]); } catch { return 0; } };
const memNow = async () => { try { return Number(await readFile("/sys/fs/cgroup/memory.current", "utf8")); } catch { return 0; } };
let lastCpu = 0, lastAt = 0;
async function sample() {
  const c = children.at(-1) as any; if (!c) return; const t0 = Date.now(); let p: any = null;
  try { p = await (await fetch(`http://127.0.0.1:${OUT}/`, { signal: AbortSignal.timeout(20_000) })).json(); } catch { /* down or frozen */ }
  const ms = Date.now() - t0, u = await cpuUs(), now = Date.now(), cpu = lastCpu ? (u - lastCpu) / 1000 / (now - lastAt) : 0; lastCpu = u; lastAt = now;
  if (now - c.since < 15_000) return; // (starting up)
  samples.push({ ms: p ? ms : 20_000, lag: p?.lag_ms ?? null, tmp: p?.tmp?.used ?? null, cpu, mem: await memNow(), running: T.studio_jobs.filter((j) => j.status === "running").length, waiting: T.studio_jobs.filter((j) => j.status === "queued").length });
}
const q = (a: number[], p: number) => { const s = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(s.length * p))] * 100) / 100 : null; };
const has = (re: RegExp) => lines.filter((l) => re.test(l)).length;
function report(s: Scenario, t0: number) {
  const J = T.studio_jobs, min = (a: any, b: any) => (Date.parse(a) - Date.parse(b)) / 60_000, done = J.filter((j) => j.status === "done"), waits = J.filter((j) => j.started_at).map((j) => min(j.started_at, j.created_at)), total = done.map((j) => min(j.finished_at, j.created_at));
  const madeBy = (id: string) => checks.filter((c) => c.job === id);
  return { name: s.name, runs: s.runs, downloads: s.downloads, drill: s.drill ?? null, stopped: stopWhy || null, minutes: Math.round((Date.now() - t0) / 6000) / 10,
    jobs: J.length, finished: done.length, failed: J.filter((j) => j.status === "failed").map((j) => `${j.error_code}: ${String(j.detail ?? "").slice(0, 100)}`), left: J.filter((j) => ["queued", "running"].includes(j.status)).length,
    wait_min: { middle: q(waits, 0.5), p90: q(waits, 0.9), longest: q(waits, 1) }, total_min: { middle: q(total, 0.5), p90: q(total, 0.9), longest: q(total, 1) }, runs_per_hour: Math.round(done.length / ((Date.now() - t0) / 3600_000) * 10) / 10,
    clips: { made: checks.length, wanted: J.reduce((a, j) => a + j.options.count, 0), wrong: checks.filter((c) => c.bad.length), twice: checks.length - new Set(checks.map((c) => `${c.job}:${c.rank}`)).size, short_runs: done.filter((j) => new Set(madeBy(j.id).map((c) => c.rank)).size < j.options.count).map((j) => `${madeBy(j.id).length}/${j.options.count}`) },
    charged_twice: [...completes.values()].filter((n) => n > 1).length, second_tries: J.filter((j) => j.attempts > 1).length,
    page_ms: { middle: q(samples.map((x) => x.ms), 0.5), p95: q(samples.map((x) => x.ms), 0.95), worst: q(samples.map((x) => x.ms), 1) }, freeze_ms: { p95: q(samples.map((x) => x.lag), 0.95), worst: q(samples.map((x) => x.lag), 1) },
    cpu_of_8: { middle: q(samples.map((x) => x.cpu), 0.5), p95: q(samples.map((x) => x.cpu), 0.95) }, memory_gb: q(samples.map((x) => x.mem / 1e9), 1), folder_pct: q(samples.filter((x) => x.tmp != null).map((x) => x.tmp * 100), 1),
    log: { guard_stops: has(/\[tmp-guard\].*stopping/), held_back: has(/holding new runs/), machines_paused: has(/remote cutter paused/), crashed: has(/crashed/), unknown_queries: has(/UNKNOWN QUERY/), downloads_refused: has(/download refused/), fetched_in_replay: has(/not saved, fetched/) } };
}
const RESULTS: any[] = []; let checkOut: any = null, startT: (x: Record<string, string>) => ChildProcess = () => { throw new Error("no scenario"); };
async function go(s: Scenario) {
  T = { studio_jobs: [], studio_assets: [], studio_collections: [], studio_events: [], studio_customers: [{ user_id: U, plan_id: "business", status: "active", owner_pass: true }] };
  if (s.tape !== "replay") files = new Map(); else for (const k of files.keys()) if (!k.startsWith("tape/")) files.delete(k);
  completes = new Map(); checks = []; samples = []; lines = []; stopWhy = ""; lastCpu = 0;
  await sleep(500); await frontDown(); // the app takes the public port
  const t0 = Date.now(); state = { status: "running", name: s.name, since: iso() }; const tape: Record<string, string> = s.tape ? { LOAD_TAPE: s.tape, LOAD_TAPE_SCALE: String(s.tape_scale ?? 1) } : {};
  if (s.check) { const c = start(s, { LOAD_CHECK: JSON.stringify(s.check) }); while (children.includes(c)) { if (Date.now() - clearAt > CLEAR) stopWhy ||= "no all-clear"; if (stopWhy) c.kill("SIGKILL"); await sleep(1000); } const r = { name: s.name, stopped: stopWhy || null, check: checkOut }; checkOut = null; RESULTS.push(r); state = { status: "idle", last: s.name }; console.log("RESULT " + JSON.stringify(r)); return; }
  startT = (x) => start(s, { ...tape, ...x });
  startT(s.drill === "downloads" ? { LOAD_FAIL_DOWNLOADS: "0.3" } : s.drill === "machines" ? { STUDIO_REMOTE_CUT_WORKFLOW: "load-test-no-such-workflow" } : {});
  const ticker = setInterval(() => void sample().catch(() => undefined), 5000), todo = [...s.items].sort((a, b) => (a.at ?? 0) - (b.at ?? 0)); let drilled = false; const ballast = join(tmpdir(), "load-ballast");
  for (;;) {
    const el = (Date.now() - t0) / 1000;
    while (todo.length && (todo[0].at ?? 0) <= el) { const i = todo.shift()!, id = randomUUID(), col = randomUUID();
      T.studio_collections.push({ id: col, user_id: U, status: "processing" });
      T.studio_jobs.push({ id, user_id: U, tool: "clips", status: "queued", attempts: 0, asset_id: null, progress: {}, credits_reserved: 9999, created_at: iso(), started_at: null, options: { collection_id: col, platform: i.stream ? i.stream.platform : "youtube", url: i.url ?? null, seconds: i.seconds, minutes: Math.round(i.seconds / 60), length: "standard", format: "vertical", quality: i.quality ?? "720", count: i.clips, cap: i.clips, max_clips: i.clips, price: { analysis: 10, per_clip: 2, lite: 5 }, youtube_direct: true, captions: i.captions ? CAPTIONS : null, ...(i.stream ? { stream: i.stream } : { lean: true }) } }); }
    if (!drilled && s.drill && el > (s.drill_at_s ?? 420)) { drilled = true; const old = children[0]; lines.push(`${iso().slice(11, 19)} [load] drill: ${s.drill}`);
      if (s.drill === "restart") { startT({}); setTimeout(() => { old?.kill("SIGTERM"); setTimeout(() => old?.kill("SIGKILL"), 30_000); }, 121_000); }
      if (s.drill === "crash") { old?.kill("SIGKILL"); setTimeout(() => startT({}), 20_000); }
      if (s.drill === "storage") { const h = await open(ballast, "w"); for (let k = 0; k < 11; k++) await h.write(Buffer.alloc(100e6, 1)); await h.close(); setTimeout(() => void rm(ballast, { force: true }), 300_000); } }
    if ((env.LOAD_SMOKE !== "1" || env.LOAD_CLEAR_S) && Date.now() - clearAt > CLEAR) stopWhy ||= "no all-clear from the live line in time";
    if (el > (s.max_min ?? 180) * 60) stopWhy ||= "time limit";
    if (stopWhy || (!todo.length && T.studio_jobs.every((j) => ["done", "failed"].includes(j.status)))) break;
    await sleep(1000);
  }
  clearInterval(ticker); await rm(ballast, { force: true }); for (const c of children) { c.kill("SIGTERM"); setTimeout(() => c.kill("SIGKILL"), 15_000); }
  while (children.length) await sleep(200); await frontUp();
  await checking; const r = report(s, t0); RESULTS.push(r); state = { status: "idle", last: s.name }; console.log("RESULT " + JSON.stringify(r));
}

// ---- the public port while no app runs ----
let front: http.Server | null = null;
const frontUp = async () => { if (front) return; const f = http.createServer(pass(`http://127.0.0.1:${PORT}`)); await new Promise<void>((ok) => f.listen(OUT, "0.0.0.0", ok)); front = f; };
const frontDown = async () => { const f = front; front = null; if (f) await new Promise<void>((ok) => { f.close(() => ok()); f.closeAllConnections(); }); };
const body = async (r: http.IncomingMessage) => { const c: Buffer[] = []; for await (const x of r) c.push(x as Buffer); return Buffer.concat(c); };
http.createServer(async (rq, rs) => {
  const url = new URL(rq.url ?? "/", "http://x"), json = (x: any, code = 200) => { rs.writeHead(code, { "content-type": "application/json" }); rs.end(JSON.stringify(x)); };
  try {
    if (url.pathname === "/") return json({ ok: true });
    if (url.pathname.startsWith(`/${SECRET}/`)) {
      const p = decodeURIComponent(url.pathname.slice(SECRET.length + 1));
      if (p.startsWith("/fs/")) { const k = p.slice(4);
        if (rq.method === "PUT") { files.set(k, await body(rq)); return json({ ok: true }); }
        const b = files.get(k); if (!b) return json({}, 404); const m = /bytes=(\d+)-(\d*)/.exec(rq.headers.range ?? "");
        if (m) { const a = Number(m[1]), z = m[2] ? Math.min(Number(m[2]), b.length - 1) : b.length - 1; rs.writeHead(206, { "content-range": `bytes ${a}-${z}/${b.length}`, "content-length": z - a + 1, "accept-ranges": "bytes" }); return rs.end(b.subarray(a, z + 1)); }
        rs.writeHead(200, { "content-length": b.length, "accept-ranges": "bytes" }); return rs.end(b); }
      const b = JSON.parse(String(await body(rq)));
      if (p === "/rpc") return json(rpc[b.fn] ? { data: rpc[b.fn](b.args), error: null } : { data: null, error: { message: `load test: ${b.fn}` } });
      if (p === "/db") return json(query(b.ops));
      if (p === "/check") { checkOut = b; return json({ ok: true }); }
      if (p === "/fsrm") { for (const k of b.keys) files.delete(k); return json({ data: [], error: null }); }
    }
    if (rq.headers["x-load-token"] !== TOKEN) return json({}, 404);
    if (url.pathname === "/clear") { clearAt = Date.now(); return json({ ok: true }); }
    if (url.pathname === "/stop") { stopWhy ||= `stopped: ${url.searchParams.get("why") ?? "asked"}`; return json({ ok: true }); }
    if (url.pathname === "/result") return json({ state, results: RESULTS, jobs: (T.studio_jobs ?? []).map((j) => ({ s: j.status, a: j.attempts, m: j.progress?.message ?? null })), last: samples.at(-1), log: lines.slice(-Number(url.searchParams.get("log") ?? 0) || lines.length) });
    if (url.pathname === "/run" && rq.method === "POST") { if (state.status === "running") return json({ error: "busy" }, 409); const s = JSON.parse(String(await body(rq))) as Scenario; clearAt = Date.now(); void go(s).catch((e) => { state = { status: "broken", error: String(e?.stack ?? e) }; }); return json({ ok: true }); }
    json({}, 404);
  } catch (e: any) { json({ error: String(e?.message ?? e) }, 500); }
}).listen(PORT, "127.0.0.1", () => { console.log(`[load] waiting on ${OUT}`); void frontUp(); });
