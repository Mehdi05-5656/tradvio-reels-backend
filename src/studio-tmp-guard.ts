// The temp folder's guard (Dec 25 2026).
//
// Render caps the temp folder at 2 GB per instance, and going over it does not fail one download: it evicts the whole
// server, and every job on it stops at once. Dec 25 2026, 13:15 UTC: four YouTube Clips runs and a Live Clips run on a
// long Twitch broadcast were downloading side by side during the Christmas sign-up surge, the folder went over, and the
// backend restarted (the same cap as Nov 7 2026). The check before a new run looked at the disk's free space, which does
// not show the cap, so it never held a run back.
//
// Now, measured every few seconds (du, niced, off the main thread):
//   - a new run starts only while what the folder holds, plus what the runs already going have booked and not yet
//     written, plus room for one more run, stays under STUDIO_TMP_ADMIT of the cap (default 85 %);
//   - from STUDIO_TMP_TRIM (default 75 %) the kept videos (the Clips reuse cache, optional by design) are dropped;
//   - from STUDIO_TMP_STOP (default 90 %) the run using the most space is stopped and handed back to the queue (the
//     attempt given back, its saved work kept: it carries on later, never charged for the stop). One run waits instead
//     of every run on the server stopping. A run stopped this way twice and too big again the third time ends with its
//     credits returned, rather than going round forever.
// Dec 25 2026, later the same day: files left by killed yt-dlp processes filled the folder, and the guard blamed the
// runs. It ended three runs that held 6-135 MB each, then held every new run for 45 minutes with nothing going. So:
// what yt-dlp left behind is cleared from the trim line on; a run holding little is never stopped (it would free
// nothing); only a run that is really big counts towards ending; and the log says what fills the folder.
// STUDIO_TMP_GUARD=off turns it all off (the admission check then lets everything through, as before).
import { readdir, rm, stat } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordEvent } from "./studio-events.js";
import { studioFail } from "./studio-fail.js";
import { ytdlpTemps } from "./ytdlp-temps.js";

export const TMP_GUARD = { admit: 0.85, trim: 0.75, stop: 0.9, every_ms: 5_000, cap_gb: 2, new_run_bytes: 150e6, max_stops: 2, settle_ms: 60_000, min_stop_bytes: 100e6, big_run_share: 0.25, leftover_ms: 10 * 60_000 };

const share = (v: string | undefined, d: number) => (Number(v) > 0 && Number(v) < 1 ? Number(v) : d);
export function tmpGuardConfig(env: Record<string, string | undefined> = process.env) {
  const cap = (Number(env.STUDIO_TMP_LIMIT_GB) > 0 ? Number(env.STUDIO_TMP_LIMIT_GB) : TMP_GUARD.cap_gb) * 1e9;
  const stop = share(env.STUDIO_TMP_STOP, TMP_GUARD.stop);
  const admit = Math.min(share(env.STUDIO_TMP_ADMIT, TMP_GUARD.admit), stop);
  const trim = Math.min(share(env.STUDIO_TMP_TRIM, TMP_GUARD.trim), stop);
  return { on: env.STUDIO_TMP_GUARD !== "off", cap, admit, trim, stop };
}

/** What a run is expected to write to the temp folder at its peak, from its options (an estimate: the stop is the net). */
export function bookingFor(options: any): number {
  const seconds = Number(options?.seconds) || 3600;
  if (options?.stream) return 300e6;                                         // Live Clips: the sound in pieces and the clips' stretches
  if (options?.lean) return Math.min(seconds, 3 * 3600) * 7_000 + 60e6;      // the sound, plus a few clips' stretches at once
  if (options?.platform === "upload" || options?.asset_id) return 200e6;     // an upload read from storage in place
  return Math.min(seconds * 210_000, 1.5e9);                                 // the whole video
}

/** What fetching a whole video needs at its peak: its picture and sound, and the merged file written beside them. */
export const wholeVideoBytes = (seconds: number, hd: boolean) => 2 * Math.max(60, seconds || 3600) * (hd ? 150_000 : 110_000);
/** The largest share of the folder one run falling back to the whole video may take. */
export const WHOLE = { share: 0.35, wait_ms: 10 * 60_000, look_ms: 5_000 };
let wholeGoing = false;
/** Fetches a whole video in place of failed stretches: one at a time on the server, once the folder has room for all of
 *  it. Dec 26 2026: when YouTube refused many stretches at once, long videos came down whole beside each other, the folder
 *  went from 38 % past its 2 GB in about two minutes and Render stopped the server. Resolves false, with nothing
 *  fetched, when the video is too big for the folder or no room came in time: the caller goes on without those clips. */
export async function wholeVideoTurn(id: string, bytes: number, work: () => Promise<unknown>, o: { env?: Record<string, string | undefined>; signal?: AbortSignal; waitMs?: number; lookMs?: number } = {}): Promise<boolean> {
  const c = tmpGuardConfig(o.env ?? process.env);
  if (!c.on) { await work(); return true; }
  if (bytes > WHOLE.share * c.cap) return false;
  // (kept clear of the line where the guard starts stopping runs)
  const fits = () => !last.active || last.used == null || last.used + last.booked + bytes <= c.stop * c.cap - TMP_GUARD.min_stop_bytes;
  for (const until = Date.now() + (o.waitMs ?? WHOLE.wait_ms); wholeGoing || !fits();) {
    if (o.signal?.aborted || Date.now() >= until) return false;
    await new Promise((ok) => setTimeout(ok, o.lookMs ?? WHOLE.look_ms));
  }
  if (o.signal?.aborted) return false;
  wholeGoing = true;
  const r = runs.get(id);
  // (booked on the run, and at once in the last reading, so nothing else starts into the same room)
  if (r) r.booked += bytes;
  last.booked += bytes;
  try { await work(); return true; }
  finally { wholeGoing = false; if (r) r.booked -= bytes / 2; /* the parts are gone, the merged file stays */ }
}

type Run = { id: string; token: string; booked: number; dirs: Set<string>; stop: () => void; settled: Promise<unknown> | null };
const runs = new Map<string, Run>();
const stops = new Map<string, number>();
const last = { at: 0, used: null as number | null, booked: 0, active: false };

/** A run the guard may stop: `stop` aborts it (the run then leaves quietly, as when its lease is lost). */
export function trackRun(id: string, o: { token: string; booked: number; stop: () => void }) { runs.set(id, { id, token: o.token, booked: o.booked, dirs: new Set(), stop: o.stop, settled: null }); }
export function runSettled(id: string, p: Promise<unknown>) { const r = runs.get(id); if (r) r.settled = p; }
export function untrackRun(id: string) { runs.delete(id); }
/** The temp folder a run works in (its size is what the guard weighs when choosing which run to stop). */
export function noteRunDir(id: string | undefined, dir: string | null | undefined) { if (id && dir) runs.get(id)?.dirs.add(dir); }
/** For tests. */
export function resetTmpGuard() { runs.clear(); stops.clear(); last.at = 0; last.used = null; last.booked = 0; last.active = false; wholeGoing = false; }
export const trackedRuns = () => [...runs.values()];
/** The last reading, for the health snapshot: how full the folder is (share of the cap), what is booked, and how old the
 *  reading is. Null while the guard is not running; `used` null when the folder could not be read. */
export function tmpReading(env: Record<string, string | undefined> = process.env, now = Date.now()): { used: number | null; booked_mb: number; age_s: number } | null {
  if (!last.active) return null;
  return { used: last.used == null ? null : Math.round((last.used / tmpGuardConfig(env).cap) * 1000) / 1000, booked_mb: Math.round(last.booked / 1e6), age_s: Math.round((now - last.at) / 1000) };
}

/** Bytes under a folder, hard links counted once (du -sk, niced, in its own process). Null when it cannot be read. */
export function duBytes(path: string): Promise<number | null> {
  return new Promise((ok) => {
    let out = "";
    const p = spawn("nice", ["-n", "15", "du", "-sk", path], { stdio: ["ignore", "pipe", "ignore"] });
    const t = setTimeout(() => { p.kill("SIGKILL"); ok(null); }, 20_000);
    p.stdout.on("data", (b) => { out += b; });
    p.on("error", () => { clearTimeout(t); ok(null); });
    // (du exits 1 when a file vanished while it walked: its total is still good)
    p.on("close", () => { clearTimeout(t); const first = out.trim().split(/\s+/)[0]; const kb = first ? Number(first) : NaN; ok(Number.isFinite(kb) && kb >= 0 ? kb * 1024 : null); });
  });
}

/** Clears what yt-dlp left behind: its own folders no process uses any more, and unpacked copies (_MEI...) older than
 *  10 minutes (only short lookups still unpack straight into the temp folder). */
export async function sweepLeftovers(root: string, log: (l: string) => void, now = Date.now()): Promise<number> {
  let n = 0;
  for (const name of await readdir(root).catch(() => [] as string[])) {
    const path = join(root, name);
    if (name.startsWith("ytdlp-")) { if (ytdlpTemps.has(path)) continue; }
    else if (name.startsWith("_MEI")) { const st = await stat(path).catch(() => null); if (!st || now - st.mtimeMs < TMP_GUARD.leftover_ms) continue; }
    else continue;
    await rm(path, { recursive: true, force: true }).then(() => { n++; }, () => undefined);
  }
  if (n) log(`[tmp-guard] cleared ${n} leftover yt-dlp folder(s)`);
  return n;
}

/** What fills the folder, biggest first, by kind of folder ("studio-clips- x4 610 MB"). For the log. */
export function whatFills(root: string): Promise<string> {
  return new Promise((ok) => {
    let out = "";
    const p = spawn("nice", ["-n", "15", "du", "-k", "-d", "1", root], { stdio: ["ignore", "pipe", "ignore"] });
    const t = setTimeout(() => { p.kill("SIGKILL"); ok("unknown"); }, 20_000);
    p.stdout.on("data", (b) => { out += b; });
    p.on("error", () => { clearTimeout(t); ok("unknown"); });
    p.on("close", () => {
      clearTimeout(t);
      const kinds = new Map<string, { n: number; kb: number }>();
      for (const line of out.split("\n")) {
        const m = /^(\d+)\s+(.+)$/.exec(line); if (!m || m[2] === root) continue;
        const name = m[2].slice(m[2].lastIndexOf("/") + 1);
        const kind = name.startsWith("_MEI") ? "_MEI" : name.replace(/-[A-Za-z0-9]{6}$/, "-");
        const k = kinds.get(kind) ?? { n: 0, kb: 0 }; k.n++; k.kb += Number(m[1]); kinds.set(kind, k);
      }
      ok([...kinds].sort((a, b) => b[1].kb - a[1].kb).slice(0, 6).map(([k, v]) => `${k} x${v.n} ${Math.round(v.kb / 1000)} MB`).join(", ") || "nothing");
    });
  });
}

type Deps = { measure?: (path: string) => Promise<number | null>; root?: string; cacheDir?: string; now?: () => number };

/** Whether a new run may start, from the last measurement. Lets everything through while the guard is not running
 *  (tests, local runs, STUDIO_TMP_GUARD=off) or has no reading yet. */
export function tmpAdmission(env: Record<string, string | undefined> = process.env, need = TMP_GUARD.new_run_bytes): { ok: boolean; why?: string } {
  const c = tmpGuardConfig(env);
  if (!c.on || !last.active || last.used == null) return { ok: true };
  const total = last.used + last.booked + need;
  if (total > c.admit * c.cap) return { ok: false, why: `temp folder ${Math.round((last.used / c.cap) * 100)}% used, ${Math.round(last.booked / 1e6)} MB booked by runs going` };
  return { ok: true };
}

/** One look: measures the folder and each tracked run's own folders, drops the kept videos or stops the biggest run
 *  when it must. Returns what it saw and did (for the log and the tests). */
export async function guardTick(sb: any, env: Record<string, string | undefined>, log: (l: string) => void, deps: Deps = {}): Promise<{ used: number | null; booked: number; trimmed?: number; stopped?: string }> {
  const c = tmpGuardConfig(env), measure = deps.measure ?? duBytes, root = deps.root ?? tmpdir();
  const used = await measure(root);
  // each run's booking counts only for what it has not written yet
  let booked = 0;
  const sizes = new Map<string, number>();
  for (const r of runs.values()) {
    let mine = 0;
    for (const d of r.dirs) mine += (await measure(d)) ?? 0;
    sizes.set(r.id, mine); booked += Math.max(0, r.booked - mine);
  }
  last.at = (deps.now ?? Date.now)(); last.used = used; last.booked = booked; last.active = true;
  if (used == null) return { used, booked };
  const out: { used: number | null; booked: number; trimmed?: number; stopped?: string } = { used, booked };
  if (used >= c.trim * c.cap) {
    out.trimmed = await dropKeptVideos(deps.cacheDir ?? join(root, "clone8-clips-cache"), log);
    // (when something was cleared, the next look decides on the new reading)
    if (await sweepLeftovers(root, log)) return out;
  }
  if (used >= c.stop * c.cap) {
    const biggest = [...runs.values()].sort((a, b) => (sizes.get(b.id) ?? 0) - (sizes.get(a.id) ?? 0))[0];
    const size = biggest ? sizes.get(biggest.id) ?? 0 : 0;
    // (a run holding little is not what fills the folder: stopping it would cost its customer and free nothing)
    if (biggest && size >= TMP_GUARD.min_stop_bytes) { out.stopped = biggest.id; await stopRun(sb, biggest, { used, cap: c.cap, size }, log); }
  }
  return out;
}

async function dropKeptVideos(dir: string, log: (l: string) => void): Promise<number> {
  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith(".mp4"));
  // (each is a hard link: a run reading the same video keeps its own copy)
  for (const n of names) await rm(join(dir, n), { force: true }).catch(() => undefined);
  if (names.length) log(`[tmp-guard] dropped ${names.length} kept video(s) to make room`);
  return names.length;
}

async function stopRun(sb: any, r: Run, at: { used: number; cap: number; size: number }, log: (l: string) => void) {
  runs.delete(r.id);
  const n = (stops.get(r.id) ?? 0) + (at.size >= TMP_GUARD.big_run_share * at.cap ? 1 : 0); stops.set(r.id, n);
  // (only a stop of a really big run counts towards ending it)
  const pct = Math.round((at.used / at.cap) * 100), mb = Math.round(at.size / 1e6);
  log(`[tmp-guard] temp folder ${pct}% used: stopping ${r.id} (${mb} MB, ${n} stop(s) counted)`);
  try { r.stop(); } catch { /* already stopping */ }
  // (the run leaves quietly and clears its folder; only then does the job go back, so no second copy starts beside it)
  if (r.settled) await Promise.race([r.settled.catch(() => undefined), new Promise((ok) => setTimeout(ok, TMP_GUARD.settle_ms))]);
  const giveUp = n > TMP_GUARD.max_stops;
  try {
    if (giveUp) {
      const f = await studioFail(sb, { p_job: r.id, p_token: r.token, p_reason: "tmp_too_big", p_retry: false,
        p_detail: `This video needed more working space than the server has right now (stopped ${n} times to keep other runs going). Your credits went back.` });
      if (f.error) throw f.error;
    } else {
      const rel = await sb.rpc("studio_release", { p_job: r.id, p_token: r.token, p_reason: "tmp_full" });
      if (rel.error) throw rel.error;
    }
  } catch (e: any) {
    // (the lease runs out on its own: the job is not lost, only later)
    log(`[tmp-guard] could not hand back ${r.id}: ${String(e?.message ?? e).slice(0, 160)}`);
  }
  recordEvent({ kind: "feature", name: "tmp_guard_stop", props: { job: r.id, used_pct: pct, run_mb: mb, stop: n, gave_up: giveUp } });
}

/** Starts the guard (on the web service, beside the job loops). */
export function startTmpGuard(sbFn: () => any, env: Record<string, string | undefined> = process.env, log: (l: string) => void = (l) => console.log(l), deps: Deps = {}): NodeJS.Timeout | null {
  if (!tmpGuardConfig(env).on) return null;
  let busy = false, lastNote = 0, blind = 0, said = false;
  const tick = async () => {
    if (busy) return; busy = true;
    try {
      let sb: any = null; try { sb = sbFn(); } catch { /* no database: stops cannot hand back, the lease does */ }
      const r = await guardTick(sb, env, log, deps);
      const c = tmpGuardConfig(env);
      // the first reading is said, and a guard that cannot read the folder says so (a minute of misses, then every hour):
      // otherwise its silence looks the same whether all is well or it sees nothing
      if (r.used != null) { blind = 0; if (!said) { said = true; log(`[tmp-guard] on: ${Math.round(r.used / 1e6)} MB of ${Math.round(c.cap / 1e6)} MB used`); } }
      else if (++blind % 720 === 12) log("[tmp-guard] cannot read the temp folder: new runs are not held back");
      // a line every 5 minutes while the folder is past the admission line, so the log shows the pressure
      if (r.used != null && r.used + r.booked > c.admit * c.cap && Date.now() - lastNote > 300_000) { lastNote = Date.now(); log(`[tmp-guard] ${Math.round(r.used / 1e6)} MB used + ${Math.round(r.booked / 1e6)} MB booked of ${Math.round(c.cap / 1e6)} MB: new runs wait. In it: ${await whatFills(deps.root ?? tmpdir())}`); }
    } catch (e: any) { log(`[tmp-guard] look failed: ${String(e?.message ?? e).slice(0, 160)}`); }
    finally { busy = false; }
  };
  void tick();
  return setInterval(tick, TMP_GUARD.every_ms);
}
