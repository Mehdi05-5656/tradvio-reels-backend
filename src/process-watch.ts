// What the server's CPU is spent on (Dec 26 2026).
//
// Before the 02:21 PT restart of Dec 26 the backend sat at 3.8 of 4 CPUs and finished 2,214 s of clips in an hour; after
// it the same CPU finished 4,248 s. Something used CPU without making clips, and nothing recorded what: Render shows one
// number for the whole server. Every 5 minutes this notes which programs are running, how long each has run, the CPU each
// used since the last look, and whether the run it worked for is still going. It only looks: it never stops anything.
//
// Command lines hold signed links and the proxy's password. They are read only to find the temp folder a process works
// in, and never leave this file: what is recorded is a program's name, times, and a run's id.
// Linux only (/proc). STUDIO_PROCESS_WATCH=off turns it off.
import { readFile, readdir } from "node:fs/promises";
import { recordEvent } from "./studio-events.js";
import { trackedRuns } from "./studio-tmp-guard.js";

export const PROCESS_WATCH = { every_ms: 5 * 60_000, hz: 100, old_s: 15 * 60, top: 12, stray_min_cpu: 0.05 };

export type Proc = { pid: number; ppid: number; name: string; cpu_s: number; ended_s: number; start_s: number; dir: string | null };
const NAMES = new Set(["node", "npm", "sh", "bash", "ffmpeg", "ffprobe", "yt-dlp", "curl", "du", "nice", "python3", "chrome"]);
/** Only known program names are kept: anything else (a process can call itself what it likes) is "other". */
const nameOf = (comm: string) => { const c = comm.toLowerCase(); if (NAMES.has(c)) return c; if (c.startsWith("yt-dlp")) return "yt-dlp"; if (c.startsWith("node") || c.startsWith("npm")) return "node"; if (c.startsWith("python")) return "python3"; return "other"; };

/** One process from /proc/<pid>/stat and its command line (null when it is not readable as one). */
export function parseProc(stat: string, cmdline: string, hz = PROCESS_WATCH.hz): Proc | null {
  // "123 (a name) S 1 ...": the name may hold spaces and brackets, so the fields are counted after its last bracket
  const open = stat.indexOf("("), close = stat.lastIndexOf(")");
  if (open < 0 || close < open) return null;
  const f = stat.slice(close + 2).trim().split(/\s+/), n = (i: number) => Number(f[i]);
  const pid = Number(stat.slice(0, open).trim());
  if (![pid, n(1), n(11), n(12), n(13), n(14), n(19)].every(Number.isFinite)) return null;
  const dir = /(?:studio-clips-|studio-live-)[A-Za-z0-9]{6}(?![A-Za-z0-9])/.exec(cmdline)?.[0] ?? null;
  return { pid, ppid: n(1), name: nameOf(stat.slice(open + 1, close)), cpu_s: (n(11) + n(12)) / hz, ended_s: (n(13) + n(14)) / hz, start_s: n(19) / hz, dir };
}

export type Look = { at: number; up_s: number; procs: Proc[] };
/** Every process of this container. Null where there is no /proc (a Mac). */
export async function lookAtProcesses(root = "/proc", now = Date.now()): Promise<Look | null> {
  const names = await readdir(root).catch(() => null);
  const up = Number((await readFile(`${root}/uptime`, "utf8").catch(() => "")).split(" ")[0]);
  if (!names || !(up > 0)) return null;
  const procs: Proc[] = [];
  for (const id of names) {
    if (!/^\d+$/.test(id)) continue;
    // (one that ended while we looked is simply not there any more)
    const [stat, cmd] = await Promise.all([readFile(`${root}/${id}/stat`, "utf8").catch(() => ""), readFile(`${root}/${id}/cmdline`, "utf8").catch(() => "")]);
    const p = stat ? parseProc(stat, cmd) : null;
    if (p) procs.push(p);
  }
  return { at: now, up_s: up, procs };
}

export type Reading = {
  over_s: number; count: number;
  /** CPUs used since the last look: the web server itself, its children that ended meanwhile, and each program still going */
  server: number; ended: number; by_program: Record<string, { n: number; cpu: number }>;
  strays: number; stray_cpu: number;
  top: Array<{ program: string; age_s: number; cpu: number; cpu_s: number; stray: "no_parent" | "run_over" | null; old: boolean; job: string | null }>;
};
/** Pure: two looks compared. A stray is a process the server no longer owns (its parent died), or one still working in
 *  the folder of a Clips run that is no longer going. */
export function readProcesses(prev: Look, cur: Look, self: number, runs: Array<{ id: string; dirs: Iterable<string> }>): Reading {
  const over = Math.max(1, cur.up_s - prev.up_s), r2 = (x: number) => Math.round(x * 100) / 100;
  const was = new Map(prev.procs.map((p) => [`${p.pid}:${p.start_s}`, p]));
  const byPid = new Map(cur.procs.map((p) => [p.pid, p]));
  const jobOf = new Map<string, string>();
  for (const r of runs) for (const d of r.dirs) jobOf.set(d.slice(d.lastIndexOf("/") + 1), r.id);
  // the server's own line up (npm, sh, the container's first process) and everything it started
  const above = new Set<number>();
  for (let p = byPid.get(self); p && !above.has(p.pid); p = byPid.get(p.ppid)) above.add(p.pid);
  const owned = (p: Proc) => { const seen = new Set<number>(); for (let q: Proc | undefined = p; q && !seen.has(q.pid); q = byPid.get(q.ppid)) { if (q.pid === self) return true; seen.add(q.pid); } return false; };
  const used = (p: Proc) => Math.max(0, p.cpu_s - (was.get(`${p.pid}:${p.start_s}`)?.cpu_s ?? 0)) / over;
  const me = byPid.get(self), before = me ? was.get(`${me.pid}:${me.start_s}`) : undefined;
  const by: Record<string, { n: number; cpu: number }> = {}; const rows: Reading["top"] = [];
  for (const p of cur.procs) {
    if (above.has(p.pid)) continue;
    const cpu = used(p), k = (by[p.name] ??= { n: 0, cpu: 0 }); k.n++; k.cpu += cpu;
    const job = p.dir ? jobOf.get(p.dir) ?? null : null, age = Math.max(0, cur.up_s - p.start_s);
    // (a run's folder is noted a moment after it is made: a process seconds old is not judged)
    rows.push({ program: p.name, age_s: Math.round(age), cpu: r2(cpu), cpu_s: Math.round(p.cpu_s), stray: !owned(p) ? "no_parent" : p.dir && !job && age > 60 ? "run_over" : null, old: age >= PROCESS_WATCH.old_s, job });
  }
  for (const k of Object.values(by)) k.cpu = r2(k.cpu);
  const strays = rows.filter((x) => x.stray);
  rows.sort((a, b) => Number(!!b.stray) - Number(!!a.stray) || b.cpu - a.cpu || b.age_s - a.age_s);
  return { over_s: Math.round(over), count: rows.length, server: r2(me ? used(me) : 0), ended: r2(me && before ? Math.max(0, me.ended_s - before.ended_s) / over : 0), by_program: by, strays: strays.length, stray_cpu: r2(strays.reduce((a, x) => a + x.cpu, 0)), top: rows.slice(0, PROCESS_WATCH.top) };
}

type Deps = { look?: () => Promise<Look | null>; record?: typeof recordEvent; self?: number; everyMs?: number };
/** Starts the watch (web service). A reading every 5 minutes as an event; a log line only when a stray is using CPU. */
export function startProcessWatch(env: Record<string, string | undefined> = process.env, log: (l: string) => void = (l) => console.log(l), deps: Deps = {}): NodeJS.Timeout | null {
  if (env.STUDIO_PROCESS_WATCH === "off") return null;
  const look = deps.look ?? (() => lookAtProcesses()), record = deps.record ?? recordEvent;
  let prev: Look | null = null, busy = false, said = false;
  const tick = async () => {
    if (busy) return; busy = true;
    try {
      const cur = await look(); if (!cur) return;
      if (prev) {
        const r = readProcesses(prev, cur, deps.self ?? process.pid, trackedRuns());
        record({ kind: "vendor", name: "process_watch", props: { instance: env.RENDER_INSTANCE_ID ?? null, ...r } });
        if (r.stray_cpu >= PROCESS_WATCH.stray_min_cpu) log(`[process-watch] ${r.strays} process(es) no run owns are using ${r.stray_cpu} CPU: ${JSON.stringify(r.top.filter((x) => x.stray).slice(0, 4))}`);
      }
      if (!said) { said = true; log(`[process-watch] on: ${cur.procs.length} processes`); }
      prev = cur;
    } catch (e: any) { log(`[process-watch] look failed: ${String(e?.message ?? e).slice(0, 160)}`); }
    finally { busy = false; }
  };
  void tick();
  const t = setInterval(tick, deps.everyMs ?? PROCESS_WATCH.every_ms); t.unref?.();
  return t;
}
