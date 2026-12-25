// How much work the Studio's video runs take on at once (Nov 2 2026).
//
// A Clips run is about half waiting (the download through the proxy, then speech-to-text and choosing, which run on
// other companies' servers) and half cutting (ffmpeg, which takes a whole CPU). So several runs are active side by
// side, and only the cutting goes through the cutter: one clip at a time per slot, first come first served, so runs
// take turns clip by clip and every run keeps moving. Captions renders use the same cutter, one video at a time, so a
// short captions job waits at most for one clip, never for a whole Clips run.
//
// A new run is only taken on while the server has room: memory under a ceiling (the container's own figure, which
// counts ffmpeg and yt-dlp too) and enough free disk for another download.
import { statfs, readFile } from "node:fs/promises";
import { AsyncLocalStorage } from "node:async_hooks";
import { tmpdir } from "node:os";
import { currentCostRun, recordCost } from "./studio-costs.js";
import { BACKEND_USD_MONTH, backendUsdPerSecond } from "./cost-overheads.js";
import { tmpAdmission } from "./studio-tmp-guard.js";

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const num = (v: string | undefined, d: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);

export type Capacity = { runs: number; captionsRuns: number; cutSlots: number; memCeiling: number; diskFloorGb: number };
/** STUDIO_CLIPS_MAX_RUNS (Clips runs active at once, default 5), STUDIO_CAPTIONS_MAX_RUNS (default 3), STUDIO_CUT_SLOTS
 *  (clips or captions renders at once, default 1: one per CPU), STUDIO_MEM_CEILING (share of the container's memory
 *  above which no new run starts, default 0.75), STUDIO_DISK_FLOOR_GB (free disk a new run needs, default 2). */
export function capacity(env: Record<string, string | undefined> = process.env): Capacity {
  return {
    runs: clamp(Math.round(num(env.STUDIO_CLIPS_MAX_RUNS, 5)), 1, 12),
    captionsRuns: clamp(Math.round(num(env.STUDIO_CAPTIONS_MAX_RUNS, 3)), 1, 12),
    cutSlots: clamp(Math.round(num(env.STUDIO_CUT_SLOTS, 1)), 1, 16),
    memCeiling: clamp(num(env.STUDIO_MEM_CEILING, 0.75), 0.3, 0.95),
    diskFloorGb: clamp(num(env.STUDIO_DISK_FLOOR_GB, 2), 0.2, 100),
  };
}

/** Work running in the cutter (Dec 3 2026): its ffmpeg gets the CPU ahead of every other video job (niceFor). */
const cutterCtx = new AsyncLocalStorage<boolean>();
export const inCutter = () => cutterCtx.getStore() === true;
/** The nice level for an ffmpeg/yt-dlp child (Linux): 5 inside the cutter, 15 for everything else (downloads, sound
 *  prep, a long run's reading). Dec 3 2026 live test: with the cutter and other runs' audio work at the same level,
 *  framing timed out on two clips, one a customer's. The web server itself stays at 0. */
export const niceFor = () => (inCutter() ? 5 : 15);
/** How many fast-lane turns in a row before the oldest normal waiter is served (so small jobs never starve a big run). */
export const FAST_LANE_STREAK = 3;
type Waiter = { go: () => void; order: number; quick: boolean; seq: number; since: number };
/** A wait that ended (run-health.ts records it against the run): which line, how long, the run it belongs to. */
export type QueueWait = { gate: string; ms: number; quick: boolean; run: { job_id: string; user_id: string | null; tool: string } | null };
let waitHook: ((w: QueueWait) => void) | null = null;
/** run-health.ts listens here; waits under a second are not reported. */
export const onQueueWait = (fn: ((w: QueueWait) => void) | null) => { waitHook = fn; };
/** A gate with `slots` places, served in arrival order of the requests (owner, Dec 3 2026: "puts people in line
 *  properly in the order their request was received"): `order` is when the run was asked for (the job's created_at),
 *  so a run's every clip keeps its place, rather than whichever clip happens to be ready first. `quick` work (a short
 *  Captions render, a short Split screen render) takes a fast lane and waits for at most the cut in progress, up to
 *  FAST_LANE_STREAK turns in a row while normal work waits. `run` waits for a place, runs the work, frees the place.
 *  `onWait` is called once when the work has to wait (to tell the person). `cutter`: the work is marked as the
 *  cutter's (niceFor). */
export class Gate {
  private active = 0;
  private waiting: Waiter[] = [];
  private seq = 0;
  private quickStreak = 0;
  constructor(public slots: number, private cutter = false, public name = cutter ? "cutter" : "gate") {}
  get busy() { return this.active; }
  get queued() { return this.waiting.length; }
  /** How long the longest current waiter has waited (ms), 0 with nobody waiting. */
  oldestWaitMs(now = Date.now()) { return this.waiting.reduce((m, w) => Math.max(m, now - w.since), 0); }
  /** `book: false`: the caller books its own machine time (Captions' render, recordRender). */
  async run<T>(work: () => Promise<T>, onWait?: () => void | Promise<void>, o: { book?: boolean; order?: number; quick?: boolean } = {}): Promise<T> {
    if (this.active >= this.slots) {
      try { await onWait?.(); } catch { /* telling is best effort */ }
      const since = Date.now();
      await new Promise<void>((go) => this.waiting.push({ go, order: Number.isFinite(o.order) ? Number(o.order) : since, quick: !!o.quick, seq: this.seq++, since }));
      const ms = Date.now() - since;
      if (ms >= 1000 && waitHook) { try { waitHook({ gate: this.name, ms, quick: !!o.quick, run: currentCostRun() }); } catch { /* reporting never fails a run */ } }
    } else this.active++;
    const t0 = Date.now();
    try { return this.cutter ? await cutterCtx.run(true, work) : await work(); }
    finally {
      if (o.book !== false) bookCutterTime(Date.now() - t0, this.slots);
      const next = this.pick();
      if (next) next.go(); // the place passes straight to the next in line
      else this.active--;
    }
  }
  /** The next waiter: the fast lane (oldest first) unless it has had FAST_LANE_STREAK turns in a row while normal work
   *  waits; otherwise the earliest request (ties: who came to the gate first). */
  private pick(): Waiter | undefined {
    if (!this.waiting.length) return undefined;
    const earliest = (xs: Waiter[]) => xs.reduce((a, b) => (b.order < a.order || (b.order === a.order && b.seq < a.seq) ? b : a));
    const quick = this.waiting.filter((w) => w.quick), normal = this.waiting.filter((w) => !w.quick);
    let w: Waiter;
    if (quick.length && (!normal.length || this.quickStreak < FAST_LANE_STREAK)) { w = earliest(quick); this.quickStreak = normal.length ? this.quickStreak + 1 : 0; }
    else { w = earliest(normal.length ? normal : quick); this.quickStreak = 0; }
    this.waiting.splice(this.waiting.indexOf(w), 1);
    return w;
  }
}
/** The cost ledger (owner, Nov 29 2026: every feature's margin from real costs, 50 % floor): what runs in the cutter
 *  holds the backend server's CPUs (ffmpeg cuts, renders, joins: Clips, Live Clips, Split screen, Stunts, Reshoot, the
 *  editor), so its seconds are booked against the run it belongs to (withCostRun) at the server plan's rate, shared by
 *  the cutter's slots. Outside a run nothing is booked (the day's server bill row covers it, less what runs booked). */
export function bookCutterTime(ms: number, slots = 1) {
  const run = currentCostRun(); const s = Math.max(0, ms) / 1000;
  if (!run || !(s > 0)) return;
  try {
    recordCost({ provider: "render", product: "web service tradvio-reels-backend (Pro 2 CPU / 4 GB), cutter time", source: `${run.tool}_cutter`,
      units: { seconds: Math.round(s * 10) / 10, slots }, usd: (s * backendUsdPerSecond()) / Math.max(1, slots), basis: "estimated",
      note: `the cutter's share of the $${BACKEND_USD_MONTH} monthly server plan for the seconds this run held it` });
  } catch { /* the ledger never fails a run */ }
}
let gate: Gate | null = null;
/** The one cutter of this server (clips and captions renders share it). */
export function cutGate(env: Record<string, string | undefined> = process.env): Gate {
  if (!gate) gate = new Gate(capacity(env).cutSlots, true);
  return gate;
}
export const resetCutGate = () => { gate = null; };
/** STUDIO_CLIPS_LONG_MAX_READS (default 2): Clips runs over 3 hours reading at once (their captions, sound pieces,
 *  loudness and heard regions: audio work outside the cutter, Dec 3 2026). A third waits its turn ("In the queue"); a run
 *  waiting here does not count against STUDIO_CLIPS_MAX_RUNS, so short runs keep starting. */
export const longReads = (env: Record<string, string | undefined> = process.env) => clamp(Math.round(num(env.STUDIO_CLIPS_LONG_MAX_READS, 2)), 1, 8);
let longGate: Gate | null = null;
export function longReadGate(env: Record<string, string | undefined> = process.env): Gate {
  if (!longGate) longGate = new Gate(longReads(env), false, "long_read");
  return longGate;
}
export const resetLongReadGate = () => { longGate = null; };

/** The container's memory that cannot be given back (processes' own memory, not the disk cache the kernel frees when
 *  it needs to) and its limit, from cgroup v2 or v1; null where it cannot be read (a laptop). */
export async function containerMemory(read: (p: string) => Promise<string> = (p) => readFile(p, "utf8")): Promise<{ used: number; limit: number } | null> {
  const stat = async (file: string, key: string) => { const m = (await read(file)).match(new RegExp(`^${key} (\\d+)$`, "m")); return m ? Number(m[1]) : NaN; };
  const read2 = async (usedFile: string, statFile: string, statKey: string, limitFile: string) => {
    const lim = (await read(limitFile)).trim();
    const limit = lim === "max" ? NaN : Number(lim);
    if (!Number.isFinite(limit) || limit <= 0 || limit >= 1e15) return null;
    let used = await stat(statFile, statKey).catch(() => NaN);
    if (!Number.isFinite(used)) used = Number((await read(usedFile)).trim());
    return Number.isFinite(used) ? { used, limit } : null;
  };
  try { return await read2("/sys/fs/cgroup/memory.current", "/sys/fs/cgroup/memory.stat", "anon", "/sys/fs/cgroup/memory.max"); } catch { /* not cgroup v2 */ }
  try { return await read2("/sys/fs/cgroup/memory/memory.usage_in_bytes", "/sys/fs/cgroup/memory/memory.stat", "total_rss", "/sys/fs/cgroup/memory/memory.limit_in_bytes"); } catch { /* not cgroup v1 */ }
  return null;
}
/** Free bytes on the disk the runs download to; null when it cannot be read. */
export async function freeDisk(dir = tmpdir()): Promise<number | null> {
  try { const s = await statfs(dir); return Number(s.bavail) * Number(s.bsize); } catch { return null; }
}
/** Whether this server can take on another run now. What cannot be measured does not block. */
export async function roomForAnother(env: Record<string, string | undefined> = process.env, probes: { memory?: typeof containerMemory; disk?: typeof freeDisk } = {}): Promise<{ ok: boolean; why?: string }> {
  const cap = capacity(env);
  const mem = await (probes.memory ?? containerMemory)();
  if (mem && mem.used / mem.limit >= cap.memCeiling) return { ok: false, why: `memory ${Math.round((mem.used / mem.limit) * 100)}%` };
  const disk = await (probes.disk ?? freeDisk)();
  if (disk != null && disk < cap.diskFloorGb * 1e9) return { ok: false, why: `disk ${Math.round(disk / 1e8) / 10} GB free` };
  // the disk's free space does not show Render's 2 GB temp cap: the guard's last reading does (studio-tmp-guard.ts)
  const tmp = tmpAdmission(env);
  if (!tmp.ok) return tmp;
  return { ok: true };
}
