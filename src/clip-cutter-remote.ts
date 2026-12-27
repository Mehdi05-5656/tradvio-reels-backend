// The remote clip cutter (Dec 25 2026): a Clips run's ffmpeg work on Render Workflows, one small machine per clip.
//
// Why: on Dec 25 the backend cut at most ~110 clips an hour, two at a time, while customers asked for more than that in
// three separate hours, so runs waited 20 minutes for their first clip. A test the same day cut 20 clips side by side in 86 s.
//
// How it is kept safe:
//  - Off unless STUDIO_REMOTE_CUT names the account (or says "on") AND the key and the workflow's name are set.
//  - The other service holds no key of ours. The backend still fetches from YouTube, asks the framing model, checks the
//    plan's storage and stores the clip; the machine gets links to one clip's temporary files, and nothing else. No
//    customer words are in what it is sent (Render keeps a run's input for 30 days): the captions travel as a file.
//  - Anything that goes wrong there (cannot start, too slow, fails) sends the clip to this server's own cutter, as today.
//    Three failures in ten minutes and the remote cutter is left alone for ten minutes.
//  - A clip is stored once, by the backend, after its file is back and measured: a lost machine cannot make a duplicate.
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Gate } from "./studio-capacity.js";
import { recordCost } from "./studio-costs.js";
import { recordEvent } from "./studio-events.js";
import { FAR_SOURCES, noteFarSpend, resetStandby } from "./clip-cutter-standby.js";
import { ownerAlert } from "./vendor-alerts.js";

type Env = Record<string, string | undefined>;
/** What the machine is asked (JSON, links and numbers only). `v`: the two sides must agree on the shape. */
export type RemoteSource = { video: string; audio: string | null; /** read over the network, never downloaded (a customer's upload, up to 4 GB) */ stream: boolean; offset: number; audioOffset: number };
export type LookInput = { v: 1; src: RemoteSource; start: number; seconds: number; /** the picture must become a tall one: look for the shots and take the stills */ frame: boolean; /** where the stills go */ stills: string };
export type Info = { w: number; h: number; fps: number | null; seconds: number; start: number | null; vSeconds?: number };
export type LookResult = { info: Info; looked: boolean; cuts: number[]; times: number[]; ms: number };
export type RenderInput = { v: 1; src: RemoteSource; start: number; seconds: number; /** the filter graph, with ASS_TOKEN and FONTS_TOKEN where this server's paths would be */ graph: string; ass: string | null; af: string; loud: string; posterAt: number; out: string; still: string };
export type RenderResult = { seconds: number; bytes: number; ms: number };
export const ASS_TOKEN = "__ASS__", FONTS_TOKEN = "__FONTS__";

/** The Render API key: its own if set, else the one the admin's server buttons already use (ops-actions.ts). Dec 26 2026:
 *  both can act on the whole Render account, so a second one would only be one more to lose. */
const renderKey = (env: Env) => env.STUDIO_REMOTE_CUT_KEY || env.RENDER_API_KEY || "";
/** STUDIO_REMOTE_CUT: "on" for everyone, a list of account ids for those accounts only, unset or "off" for nobody. Also
 *  needs a Render API key (renderKey) and STUDIO_REMOTE_CUT_WORKFLOW (the workflow's slug). */
export function remoteCutOn(env: Env, userId?: string | null): boolean {
  const v = String(env.STUDIO_REMOTE_CUT ?? "").trim();
  if (!v || v === "off" || !renderKey(env) || !env.STUDIO_REMOTE_CUT_WORKFLOW) return false;
  return v === "on" || (!!userId && v.split(/[\s,]+/).includes(userId));
}
const int = (v: string | undefined, d: number, lo: number, hi: number) => { const n = Math.round(Number(v)); return v && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
/** STUDIO_REMOTE_CUT_PER_RUN (default 4): one run's clips cut side by side. STUDIO_REMOTE_CUT_SLOTS (default 16): all runs'. */
export const remotePerRun = (env: Env) => int(env.STUDIO_REMOTE_CUT_PER_RUN, 4, 1, 10);
export const remoteSlots = (env: Env) => int(env.STUDIO_REMOTE_CUT_SLOTS, 16, 1, 50);
let gate: Gate | null = null;
export const remoteGate = (env: Env): Gate => (gate ??= new Gate(remoteSlots(env), false, "remote_cut"));

/** The remote cutter could not do this clip: the caller cuts it here. */
export class RemoteCutError extends Error { constructor(message: string, public counts = true) { super(message); } }

export const REMOTE_BREAKER = { trip: 3, window_ms: 10 * 60_000, pause_ms: 10 * 60_000 };
const breaker = { fails: [] as number[], until: 0 };
export const remotePaused = (now = Date.now()) => breaker.until > now;
export function noteRemote(ok: boolean, log: (l: string) => void = () => undefined, now = Date.now(), env: Env = process.env) {
  if (ok) { breaker.fails = []; return; }
  breaker.fails = [...breaker.fails.filter((t) => now - t < REMOTE_BREAKER.window_ms), now];
  if (breaker.fails.length < REMOTE_BREAKER.trip || remotePaused(now)) return;
  breaker.until = now + REMOTE_BREAKER.pause_ms; breaker.fails = [];
  log(`[clips] remote cutter paused for 10 min after ${REMOTE_BREAKER.trip} failures; clips are cut on this server`);
  recordEvent({ kind: "vendor", name: "remote_cut_paused", props: { until: new Date(breaker.until).toISOString() } });
  void ownerAlert("far_cut_failing", "The extra cutting machines are failing", `${REMOTE_BREAKER.trip} clips failed on the extra cutting machines within ten minutes, so they are left alone for ten minutes and then tried again. Nobody loses a clip: those are cut on the main server, but a line may form.\n\nThis email repeats every 6 hours at most while it lasts.`, 6 * 3600_000, { env, log });
}
export function resetRemote() { breaker.fails = []; breaker.until = 0; gate = null; starts.next = 0; reads.next = 0; resetStandby(); }

/** Render allows ~30 starts and 400 reads a minute for the whole account: ours are spaced under that. */
const starts = { next: 0, gap: 2_500 }, reads = { next: 0, gap: 220 };
export const REMOTE_WAIT = { poll_ms: 3_000, /** a start may wait this long for its turn */ turn_ms: 45_000, /** not running yet */ start_ms: 60_000, look_ms: 5 * 60_000, render_ms: 8 * 60_000 };
const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((ok, no) => {
  if (signal?.aborted) return no(new RemoteCutError("the run was stopped", false));
  const stop = () => { clearTimeout(t); no(new RemoteCutError("the run was stopped", false)); };
  const t = setTimeout(() => { signal?.removeEventListener("abort", stop); ok(); }, ms);
  signal?.addEventListener("abort", stop, { once: true });
});
async function turn(line: { next: number; gap: number }, max: number, signal?: AbortSignal) {
  const now = Date.now(), at = Math.max(now, line.next);
  // (busy, not broken: it does not count towards the pause)
  if (at - now > max) throw new RemoteCutError("too many clips are starting at once", false);
  line.next = at + line.gap;
  if (at > now) await sleep(at - now, signal);
}
export type RemoteDeps = { env: Env; fetch?: typeof fetch; log?: (l: string) => void; signal?: AbortSignal; wait?: Partial<typeof REMOTE_WAIT> };

/** Starts one task and waits for its answer. A task given up on is cancelled, so it stops costing. */
export async function runTask<T>(d: RemoteDeps, task: string, input: unknown, maxMs: number): Promise<T> {
  const f = d.fetch ?? fetch, W = { ...REMOTE_WAIT, ...d.wait };
  const api = async (method: string, path: string, body?: unknown) => {
    const r = await f(`https://api.render.com/v1${path}`, { method, headers: { authorization: `Bearer ${renderKey(d.env)}`, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20_000) });
    return { status: r.status, json: r.status === 204 ? null : await r.json().catch(() => null) as any };
  };
  const idempotencyKey = randomUUID();
  let id = "";
  for (let k = 0; !id; k++) {
    await turn(starts, W.turn_ms, d.signal);
    // (the key makes a repeat safe: an answer lost on the way never starts a second machine)
    const r = await api("POST", "/task-runs", { task: `${d.env.STUDIO_REMOTE_CUT_WORKFLOW}/${task}`, input: [input], idempotencyKey }).catch((e) => ({ status: 0, json: { message: String(e?.message ?? e) } }));
    if (r.status >= 200 && r.status < 300 && r.json?.id) { id = r.json.id; break; }
    const again = r.status === 0 || r.status === 429 || r.status >= 500;
    if (!again || k >= 2) throw new RemoteCutError(`could not start ${task} (${r.status}) ${String(r.json?.message ?? "").slice(0, 120)}`);
    await sleep(Math.min(W.poll_ms * (k + 1), 10_000), d.signal);
  }
  const t0 = Date.now(); let ran = 0;
  try {
    for (;;) {
      await sleep(W.poll_ms, d.signal);
      await turn(reads, 30_000, d.signal);
      const r = await api("GET", `/task-runs/${id}`).catch(() => null); // (one lost answer is not a failure: the clock decides)
      const s = r?.status === 200 ? r.json?.status : null;
      if (s === "completed" || s === "succeeded") { const out = r!.json.results?.[0]; if (!out) throw new RemoteCutError(`${task} answered nothing`); return out as T; }
      if (s === "failed" || s === "canceled") throw new RemoteCutError(`${task} ${s}: ${String(r!.json.error ?? "").slice(0, 200)}`);
      if (s === "running" && !ran) ran = Date.now();
      if (!ran && Date.now() - t0 > W.start_ms) throw new RemoteCutError(`${task} did not start in ${Math.round(W.start_ms / 1000)} s`);
      if (Date.now() - (ran || t0) > maxMs) throw new RemoteCutError(`${task} took over ${Math.round(maxMs / 1000)} s`);
    }
  } catch (e: any) {
    void api("DELETE", `/task-runs/${id}`).catch(() => undefined);
    // (a machine that ran and gave nothing back is paid for too: its time is counted, or a fault that repeats would cost
    // money no alarm sees)
    if (ran && e && typeof e === "object") e.machineMs = Date.now() - ran;
    throw e;
  }
}

const BUCKET = "studio-outputs", ROOT = "_cut";
/** A clip's temporary files: put there for the machine, or by it, and removed when the clip is done. */
export class TempFiles {
  private keys: string[] = [];
  /** bytes handed to the machine, and bytes it handed back (the data's cost) */
  sent = 0; back = 0;
  private dir = `${ROOT}/${new Date().toISOString().slice(0, 10)}/${randomUUID()}`;
  constructor(private sb: SupabaseClient, private f: typeof fetch = fetch) {}
  private key(name: string) { const k = `${this.dir}/${name}`; this.keys.push(k); return k; }
  /** Stores bytes; answers a link that reads them for an hour. */
  async give(name: string, body: Buffer, contentType: string): Promise<string> {
    const k = this.key(name), b = this.sb.storage.from(BUCKET);
    const up = await b.upload(k, body, { contentType, upsert: false });
    if (up.error) throw new RemoteCutError(`${name} could not be handed over: ${String(up.error.message ?? up.error).slice(0, 120)}`);
    this.sent += body.length;
    return this.link(k);
  }
  private async link(k: string) {
    const s = await this.sb.storage.from(BUCKET).createSignedUrl(k, 3600);
    if (s.error || !s.data?.signedUrl) throw new RemoteCutError("no link to a temporary file");
    return s.data.signedUrl;
  }
  /** A link the machine can write one file to. */
  async slot(name: string): Promise<{ key: string; put: string }> {
    const key = this.key(name), s = await this.sb.storage.from(BUCKET).createSignedUploadUrl(key, { upsert: true }); // (a repeat after a lost answer writes over the first: without this, storage refuses it, seen on live storage Dec 26)
    if (s.error || !s.data?.signedUrl) throw new RemoteCutError("no link to write a temporary file");
    return { key, put: s.data.signedUrl };
  }
  /** Brings a file the machine wrote into this server's temp folder. */
  async fetchTo(key: string, file: string) {
    const r = await this.f(await this.link(key), { signal: AbortSignal.timeout(120_000) });
    if (!r.ok || !r.body) throw new RemoteCutError(`the finished file could not be read (${r.status})`);
    await pipeline(Readable.fromWeb(r.body as any), createWriteStream(file));
    this.back += (await stat(file)).size;
  }
  async clear() { const ks = this.keys.splice(0); if (ks.length) await this.sb.storage.from(BUCKET).remove(ks).then(() => undefined, () => undefined); }
}
/** Files left by a server that stopped mid-clip: every day's folder older than yesterday's (UTC). */
export async function sweepTemp(sb: SupabaseClient, log: (l: string) => void = () => undefined, now = Date.now()) {
  try {
    const b = sb.storage.from(BUCKET), keep = new Date(now - 86400_000).toISOString().slice(0, 10);
    const days = ((await b.list(ROOT, { limit: 100 })).data ?? []).map((x: any) => String(x.name)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d < keep);
    let n = 0;
    for (const d of days) for (const c of (await b.list(`${ROOT}/${d}`, { limit: 1000 })).data ?? []) {
      const files = ((await b.list(`${ROOT}/${d}/${c.name}`, { limit: 100 })).data ?? []).map((x: any) => `${ROOT}/${d}/${c.name}/${x.name}`);
      if (files.length) { await b.remove(files); n += files.length; }
    }
    if (n) log(`[clips] removed ${n} temporary files of the remote cutter`);
  } catch { /* the next sweep tries again */ }
}

/** Machine time at the listed rate ($0.40 an hour for 2 CPU / 4 GB), against the run it was for (withCostRun). */
export const REMOTE_USD_PER_HOUR = 0.4;
/** Moving a clip's files, at list prices: out of Render $0.15 a GB, out of storage $0.09. What is handed over leaves this
 *  server once and storage twice (the machine reads it to look, then to render); what comes back leaves the machine
 *  once and storage once. A customer's own upload, read in place, is not counted: its bytes are not known here. */
export const dataUsd = (sent: number, back: number) => (sent * (0.15 + 2 * 0.09) + back * (0.15 + 0.09)) / 1e9;
/** One clip's time with the remote cutter. */
export class RemoteClip {
  private ms = 0;
  private src: RemoteSource | null = null;
  readonly files: TempFiles;
  constructor(private d: RemoteDeps, sb: SupabaseClient, private dir: string, private tag: string) { this.files = new TempFiles(sb, d.fetch); }
  /** A task, its machine time counted whether it worked or not. */
  private async task<T extends { ms: number }>(name: string, input: unknown, maxMs: number): Promise<T> {
    try { const r = await runTask<T>(this.d, name, input, maxMs); this.ms += Number(r.ms) || 0; return r; }
    catch (e: any) { this.ms += Number(e?.machineMs) || 0; throw e; }
  }
  /** `sound`: writes the clip's piece of the sound, starting exactly at the clip's start, to the file given. */
  async handOver(src: { video: string; audio: string | null; offset?: number }, start: number, sound: (file: string) => Promise<unknown>) {
    if (/^https:/.test(src.video) && !src.audio) { this.src = { video: src.video, audio: null, stream: true, offset: 0, audioOffset: 0 }; return; }
    // (a whole downloaded video would be sent whole for one clip: that rare fallback stays here)
    if (src.offset == null || /^http/.test(src.video)) throw new RemoteCutError("this source is cut here", false);
    if ((await stat(src.video)).size > 150e6) throw new RemoteCutError("the stretch is too big to hand over", false);
    let audio: string | null = null;
    if (src.audio) {
      const f = join(this.dir, `far-${this.tag}.flac`);
      try { await sound(f); audio = await this.files.give("sound", await readFile(f), "video/mp4"); } finally { await rm(f, { force: true }).catch(() => undefined); }
    }
    this.src = { video: await this.files.give("picture", await readFile(src.video), "video/mp4"), audio, stream: false, offset: src.offset, audioOffset: start };
  }
  async look(start: number, seconds: number, frame: boolean): Promise<LookResult & { frames: Array<{ t: number; jpg: Buffer }> }> {
    const slot = await this.files.slot("stills");
    const r = await this.task<LookResult>("look", { v: 1, src: this.src!, start, seconds, frame, stills: slot.put } satisfies LookInput, { ...REMOTE_WAIT, ...this.d.wait }.look_ms);
    if (!r.info || !(r.info.seconds > 0)) throw new RemoteCutError("the stretch could not be read there");
    if (!r.looked) return { ...r, frames: [] };
    const f = join(this.dir, `far-${this.tag}.json`);
    try {
      await this.files.fetchTo(slot.key, f);
      const jpgs: string[] = JSON.parse(await readFile(f, "utf8"));
      if (!Array.isArray(jpgs) || jpgs.length !== r.times.length) throw new RemoteCutError("some stills are missing");
      return { ...r, frames: r.times.map((t, k) => ({ t, jpg: Buffer.from(jpgs[k], "base64") })) };
    } finally { await rm(f, { force: true }).catch(() => undefined); }
  }
  async render(p: { start: number; seconds: number; graph: string; ass: string | null; af: string; loud: string; posterAt: number; out: string; still: string }) {
    const out = await this.files.slot("clip"), still = await this.files.slot("poster");
    const ass = p.ass ? await this.files.give("captions", Buffer.from(p.ass), "text/plain") : null;
    const r = await this.task<RenderResult>("render", { v: 1, src: this.src!, start: p.start, seconds: p.seconds, graph: p.graph, ass, af: p.af, loud: p.loud, posterAt: p.posterAt, out: out.put, still: still.put } satisfies RenderInput, { ...REMOTE_WAIT, ...this.d.wait }.render_ms);
    await Promise.all([this.files.fetchTo(out.key, p.out), this.files.fetchTo(still.key, p.still)]);
    if ((await stat(p.out)).size !== r.bytes) throw new RemoteCutError("the finished file came back incomplete");
  }
  async done() {
    const machine = (this.ms / 3600_000) * REMOTE_USD_PER_HOUR, data = this.ms > 0 ? dataUsd(this.files.sent, this.files.back) : 0;
    if (this.ms > 0) {
      try {
        // (its own provider name: rows named "render" are taken off the server's monthly bill in cost-overheads.ts, and this is a separate bill)
        recordCost({ provider: "render_workflows", product: "workflow clip cutter (2 CPU / 4 GB)", source: FAR_SOURCES.machine, units: { seconds: Math.round(this.ms / 100) / 10 }, usd: machine, basis: "estimated", note: "the machine's working seconds at the listed hourly rate; start-up not included" });
        if (data > 0) recordCost({ provider: "render_workflows", product: "workflow clip cutter, data transfer", source: FAR_SOURCES.data, units: { bytes_sent: this.files.sent, bytes_back: this.files.back }, usd: data, basis: "estimated", note: "the clip's temporary files at list prices: out of Render $0.15/GB, out of storage $0.09/GB" });
      } catch { /* the ledger never fails a run */ }
      noteFarSpend(machine + data, this.d.env, Date.now(), this.d.log);
    }
    this.ms = 0; this.files.sent = 0; this.files.back = 0;
    await this.files.clear();
  }
}
