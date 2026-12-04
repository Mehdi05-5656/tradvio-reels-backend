// Clone8 Studio: Clips from long YouTube videos (over 3 hours, up to 24). Owner, Dec 3 2026: "allow videos up to 24
// hours ... airtight", then: "keeping cost CHEAP for both us and the user ... around 350 MAX". A run under 3 hours is
// untouched; this file is what a longer one does differently. Records: docs/incidents/2026-12-03-clips-long-youtube.md,
// docs/clips/LONG_VIDEO_COST_RND_2026-12-03.md (the measurements behind every choice here).
//
// Reading the whole video the usual way (Scribe on every minute, Opus on every minute, the whole sound through the proxy)
// costs ~$0.67 an hour of video: $8 for 12 hours. Instead:
//  1. YouTube's own automatic captions (a time on every word; 84-96 % the same words as Scribe, times within 0.04 s), one
//     call, ~1 MB an hour. No captions: refused (the quote said 3 hours for such videos before).
//  2. Up to 8 hours, the whole sound too (one chunked download, cut into 30-minute pieces kept in storage), for the
//     loudness of every second: it took the scan from 19 to 28 of production's 30 clips in the R&D test.
//  3. Haiku skims the caption transcript window by window (~$0.0135 an hour) with the loudness, the reaction tags and the
//     heatmap, and nominates about four candidates per clip asked; the loudest stretches, clusters of reaction tags and
//     the heatmap's peaks are added free.
//  4. Only the candidates' stretches (75 s either side, 90 minutes at most) are heard by Scribe, cut from the kept pieces
//     or, over 8 hours, fetched stretch by stretch and kept for the cut.
//  5. Opus decides on those exactly as on any video (studio-clips.ts), and each clip is cut from its own stretch with the
//     sound from the kept pieces or regions. Never the whole video.
// Every step is kept as it goes (captions, sound, loudness, scan, each region heard, picks), so a restart or a second
// attempt re-fetches and re-pays for nothing. Reading is priced flat at 350 credits however long the video (clipsPrice).
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AudioEvent, TimedWord } from "./studio-eleven.js";
import { hearWords, transcribeGroq, STT_RATES, GROQ_MODEL } from "./studio-stt.js";
import { recordEvent } from "./studio-events.js";
import { LinkError, youtubeCaptions, youtubeId, youtubeSound, youtubeSoundSection } from "./studio-youtube.js";

/** Rules for long runs. `after_seconds`: longer than this takes the long path (Clips' old ceiling); `max_seconds`: the new
 *  ceiling for YouTube links. Pieces of 30 minutes, heard with a minute of the next one; three heard and four windows
 *  chosen at once. `sound_bps`: what YouTube's smallest sound track runs at (format 249, measured 5.85 kB/s on a 3.85 h
 *  stream, Dec 3 2026; the lean price assumes 7); `max_sound_bps` refuses a track far bigger than that (a video with no
 *  small track: 128 kb/s over 24 hours is 1.4 GB). */
export const LONG = { after_seconds: 3 * 3600, max_seconds: 24 * 3600, piece_seconds: 1800, hear_parallel: 3, choose_parallel: 4,
  // the cheap scan (R&D Dec 3 2026, docs/clips/LONG_VIDEO_COST_RND_2026-12-03.md): YouTube's captions read by Haiku, with
  // the reaction tags, the heatmap and (up to 8 hours, where the whole sound is fetched) the loudness; then only the
  // candidates' stretches (90 minutes at most, 75 s either side) are heard by Scribe, and Opus decides on those
  scan_model: "claude-haiku-5-5", scan_per_clip: 4, sound_max_seconds: 8 * 3600, heard_budget_seconds: 5400, region_pad: 75, region_max: 360,
  extra_tags: 20, extra_loud_per_clip: 2, extra_heat: 10, region_tries: [3_000, 10_000],
  /** reading a long video never costs more than this (owner, Dec 3 2026: "around 350 MAX") */ read_cap_credits: 350,
  sound_bps: 6_500, max_sound_bps: 20_000, room_share: 0.85, room_wait_ms: 20 * 60_000, sweep_hours: 48, heard_days: 7 };
/** Who may clip YouTube videos over 3 hours (and gets the 350-credit reading cap): STUDIO_CLIPS_LONG "on" for everyone,
 *  or a list of account ids (the owner first, as STUDIO_CLIPS_LEAN was opened); unset or "off", nobody: links stop at 3
 *  hours and are priced by the minute, exactly as before Dec 3 2026. */
export function longClipsOn(env: Record<string, string | undefined>, userId?: string | null): boolean {
  const v = String(env.STUDIO_CLIPS_LONG ?? "").trim();
  if (v === "on") return true;
  if (!v || v === "off") return false;
  return !!userId && v.split(/[\s,]+/).includes(userId);
}
export const isLongRun = (seconds: number) => Number(seconds) > LONG.after_seconds;
/** The most one try at the sound may take: 6 minutes an hour of video, at least 20 (the old ceiling), at most 150. A try
 *  that runs out leaves its bytes, and the next try carries on from them. */
export const soundTimeoutMs = (seconds: number) => Math.min(150 * 60_000, Math.max(20 * 60_000, Math.ceil(seconds / 3600) * 6 * 60_000));
/** The waits before each further try at the sound (each on a fresh proxy session). */
export const SOUND_TRIES = [3_000, 8_000, 20_000, 45_000];

const BUCKET = "studio-outputs";
export const soundFolder = (jobId: string) => `cache/clips-sound/${jobId}`;
const manifestKey = (jobId: string) => `${soundFolder(jobId)}/manifest.json`;
const pieceKey = (jobId: string, k: number) => `${soundFolder(jobId)}/${k}.mp4`;
export type Piece = { k: number; start: number; end: number; bytes: number; key?: string };
export type LongDeps = {
  env?: Record<string, string | undefined>; fetch?: typeof fetch; log?: (l: string) => void;
  sound?: (url: string, target: string, language: string | null, signal?: AbortSignal, fresh?: boolean) => Promise<string>;
  words?: (audio: Buffer) => Promise<TimedWord[] | { words: TimedWord[]; events: AudioEvent[]; language?: string | null }>;
  loudness?: (audio: string, dir: string) => Promise<number[]>;
  /** the downloaded sound, cut into pieces (ffmpeg's segment muxer); each with its exact start and end */
  split?: (file: string, outDir: string, pieceSeconds: number) => Promise<Array<{ file: string; start: number; end: number }>>;
  /** what the server's temp folder holds, in bytes */
  tmpUsed?: () => Promise<number>;
  /** the waits before each further try at the sound (tests) */
  soundWaits?: number[];
  /** the video's captions file (youtubeCaptions), or null when it has none */
  captions?: (url: string, target: string) => Promise<string | null>;
  /** one region's sound (youtubeSoundSection) */
  section?: (url: string, start: number, end: number, target: string, fresh: boolean) => Promise<{ file: string; t0: number }>;
  probe?: (file: string) => Promise<{ start: number | null; seconds: number; audio: boolean } | null>;
  /** a piece of sound to words, when the video has no captions (transcribeGroq) */
  groq?: (audio: Buffer) => Promise<{ words: TimedWord[]; language?: string | null }>;
};
export type LongCtx = {
  sb: SupabaseClient; deps: LongDeps; env: Record<string, string | undefined>; log: (l: string) => void;
  job: { id: string; user_id: string; signal?: AbortSignal };
  dir: string; url: string; language: string | null; seconds: number;
  /** saves where the run is (its message); throws when the lease is gone */
  renew: (progress: Record<string, any>) => Promise<void>;
  /** the bytes that came through the proxy (the cost ledger and the settled price) */
  spent: (bytes: number) => void;
  tmpLimit: number;
  tmpUsed: () => Promise<number>;
  ffmpeg: (args: string[], o?: { timeoutMs?: number }) => Promise<string>;
};
/** A long-run problem with its own code; `retry`: another attempt may get through (the pieces already kept are reused). */
export class LongError extends Error { constructor(public code: string, message: string, public status = 502, public retry = true) { super(message); } }

const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const r2 = (n: number) => Math.round(n * 100) / 100;
const hm = (s: number) => { const t = Math.max(0, Math.round(s / 60)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`; };

async function loadJson(sb: SupabaseClient, key: string): Promise<any | null> {
  const r = await sb.storage.from(BUCKET).download(key).catch(() => null);
  if (!r || (r as any).error || !(r as any).data) return null;
  try { return JSON.parse(Buffer.from(await (r as any).data.arrayBuffer()).toString("utf8")); } catch { return null; }
}
async function saveJson(sb: SupabaseClient, key: string, v: unknown): Promise<void> {
  const up = await sb.storage.from(BUCKET).upload(key, Buffer.from(JSON.stringify(v)), { contentType: "text/plain", upsert: true });
  if (up.error) throw up.error;
}

// ---------------------------------------------------------------------------------------------------
// Pure parts (tested on their own)
// ---------------------------------------------------------------------------------------------------
/** ffmpeg's segment list (csv: file,start,end), as pieces in order. */
export function parseSegmentList(csv: string): Array<{ file: string; start: number; end: number }> {
  return csv.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => { const [file, a, b] = l.split(","); return { file, start: Number(a), end: Number(b) }; })
    .filter((x) => x.file && Number.isFinite(x.start) && Number.isFinite(x.end) && x.end > x.start);
}
/** The pieces a stretch of the video [a, b] falls in (one, or two across a seam). */
export function piecesFor(pieces: Piece[], a: number, b: number): Piece[] {
  const out = pieces.filter((p) => p.end > a && p.start < b);
  return out.length ? out : pieces.slice(-1);
}

// ---------------------------------------------------------------------------------------------------
// The sound: fetched once, cut into pieces, kept in storage
// ---------------------------------------------------------------------------------------------------
/** Splits a sound file into pieces without re-encoding (ffmpeg's segment muxer writes each piece's exact start). */
export function splitSoundWith(ffmpeg: LongCtx["ffmpeg"]) {
  return async (file: string, outDir: string, pieceSeconds: number) => {
    await mkdir(outDir, { recursive: true });
    const list = join(outDir, "list.csv");
    await ffmpeg(["-v", "error", "-nostdin", "-y", "-i", file, "-map", "0:a:0", "-c", "copy", "-f", "segment", "-segment_format", "mp4", "-segment_time", String(pieceSeconds),
      "-reset_timestamps", "1", "-segment_list", list, "-segment_list_type", "csv", join(outDir, "p%04d.mp4")], { timeoutMs: 20 * 60_000 });
    return parseSegmentList(await readFile(list, "utf8")).map((s) => ({ ...s, file: join(outDir, s.file) }));
  };
}
/** An ffconcat list of local files (the pieces a clip's sound crosses). */
export async function writeConcat(list: string, files: string[]) {
  await writeFile(list, `ffconcat version 1.0\n${files.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n")}\n`);
}
/** Waits until the temp folder has room for `need` bytes (under LONG.room_share of its cap), up to 20 minutes. */
async function waitForRoom(c: LongCtx, need: number) {
  const until = Date.now() + LONG.room_wait_ms;
  for (let told = false; ; ) {
    const used = await c.tmpUsed().catch(() => 0);
    if (used + need <= c.tmpLimit * LONG.room_share) return;
    if (need > c.tmpLimit * LONG.room_share) throw new LongError("clip_sound_too_large", "This video's sound is too large for us to read", 422, false);
    if (c.job.signal?.aborted) throw new LongError("lease_lost", "lease lost", 409, false);
    if (Date.now() > until) throw new LongError("clips_server_busy", "Our servers are busy with other long videos; trying again shortly", 503, true);
    if (!told) { told = true; c.log(`[clips-long] waiting for room ${JSON.stringify({ job: c.job.id, need_mb: Math.round(need / 1e6), used_mb: Math.round(used / 1e6) })}`); }
    await c.renew({ message: "Waiting for room on our servers" });
    await sleep(30_000);
  }
}
/** The run's sound pieces: kept in storage from an earlier attempt, or fetched now (once), split and kept. */
export async function longSound(c: LongCtx): Promise<{ pieces: Piece[]; bytes: number }> {
  const kept = await loadJson(c.sb, manifestKey(c.job.id));
  if (kept && Array.isArray(kept.pieces) && kept.pieces.length) { c.log(`[clips-long] sound kept ${JSON.stringify({ job: c.job.id, pieces: kept.pieces.length })}`); return { pieces: kept.pieces, bytes: 0 }; }
  await waitForRoom(c, c.seconds * LONG.sound_bps * 2.1);
  await c.renew({ message: "Fetching the sound" });
  const target = join(c.dir, "long-sound"), began = Date.now();
  const maxBytes = Math.round(Math.min(c.seconds * LONG.max_sound_bps, c.tmpLimit * LONG.room_share * 0.45));
  const once = (fresh: boolean) => (c.deps.sound
    ? c.deps.sound(c.url, target, c.language, c.job.signal, fresh)
    : youtubeSound(c.url, target, { env: c.env, fetch: c.deps.fetch, language: c.language, signal: c.job.signal, fresh, timeoutMs: soundTimeoutMs(c.seconds), maxBytes }));
  let file: string | null = null, last: any = null;
  const waits = c.deps.soundWaits ?? SOUND_TRIES;
  for (let i = 0; i <= waits.length && !file; i++) {
    try { file = await once(i > 0); } catch (e: any) {
      last = e;
      if (e?.code === "link_stopped" || c.job.signal?.aborted) throw new LongError("lease_lost", "lease lost", 409, false);
      if (e instanceof LinkError && e.code === "link_too_large") throw new LongError("clip_sound_too_large", "This video's sound is too large for us to read (it has no small sound track)", 422, false);
      if (e instanceof LinkError && e.code === "link_no_media") throw new LongError("link_no_media", e.message, 422, false);
      if (i === waits.length) break;
      c.log(`[clips-long] sound try ${i + 1} of ${c.job.id} failed (${e?.code ?? "error"}: ${String(e?.message ?? e).slice(0, 100)}); trying again`);
      await sleep(waits[i]);
    }
  }
  // (what a failed download pulled through the proxy is still paid for)
  const part = await partBytes(c.dir, "long-sound");
  if (!file) { if (part > 0) c.spent(part); throw new LongError("clips_youtube_refused", `YouTube would not let our servers fetch this video's sound just now (${String(last?.message ?? last).slice(0, 80)})`, 502, true); }
  const bytes = (await stat(file)).size;
  c.spent(bytes);
  c.log(`[clips-long] sound ${JSON.stringify({ job: c.job.id, mb: Math.round(bytes / 1e5) / 10, seconds: Math.round((Date.now() - began) / 1000), bytes_per_video_second: Math.round(bytes / Math.max(1, c.seconds)) })}`);
  await c.renew({ message: "Getting the sound ready" });
  const parts = await (c.deps.split ?? splitSoundWith(c.ffmpeg))(file, join(c.dir, "pieces"), LONG.piece_seconds);
  await rm(file, { force: true });
  if (!parts.length) throw new LongError("clips_no_sound", "The video's sound could not be read", 502, true);
  const pieces: Piece[] = [];
  for (const [k, p] of parts.entries()) {
    const b = await readFile(p.file);
    const up = await c.sb.storage.from(BUCKET).upload(pieceKey(c.job.id, k), b, { contentType: "video/mp4", upsert: true });
    if (up.error) throw new LongError("clips_storage_failed", `the sound could not be kept (${up.error.message})`, 502, true);
    pieces.push({ k, start: p.start, end: p.end, bytes: b.length });
    await rm(p.file, { force: true });
  }
  await rm(join(c.dir, "pieces"), { recursive: true, force: true });
  await saveJson(c.sb, manifestKey(c.job.id), { v: 1, url: c.url, language: c.language, seconds: c.seconds, pieces, at: Date.now() });
  return { pieces, bytes };
}
async function partBytes(dir: string, prefix: string): Promise<number> {
  try { let n = 0; for (const x of (await readdir(dir)).filter((n) => n.startsWith(prefix))) n += (await stat(join(dir, x)).catch(() => ({ size: 0 }))).size; return n; } catch { return 0; }
}
/** A piece from storage, written to `target`. */
export async function pieceDownload(c: Pick<LongCtx, "sb" | "job">, k: number | Piece, target: string, waits = [2_000, 6_000]): Promise<string> {
  const key = typeof k === "number" ? pieceKey(c.job.id, k) : k.key ?? pieceKey(c.job.id, k.k);
  for (let i = 0; ; i++) {
    const r = await c.sb.storage.from(BUCKET).download(key).catch((e: any) => ({ data: null, error: e }));
    if (!(r as any).error && (r as any).data) { await writeFile(target, Buffer.from(await (r as any).data.arrayBuffer())); return target; }
    // (storage answers an odd request with an error and the next one fine: two more tries before the piece counts as lost)
    if (i >= waits.length) throw new LongError("clips_sound_missing", `piece ${typeof k === "number" ? k : k.k} of the sound could not be read back (${String((r as any).error?.message ?? "missing").slice(0, 80)})`, 502, true);
    await sleep(waits[i]);
  }
}

// ---------------------------------------------------------------------------------------------------
// A clip's sound, and clearing up
// ---------------------------------------------------------------------------------------------------
/** The sound under one clip: the piece it falls in (or both pieces across a seam, as an ffconcat list), with the time the
 *  first piece starts at (the cut seeks the sound to the clip's start less that). `files`: removed after the cut. */
export async function longClipSound(c: Pick<LongCtx, "sb" | "job">, pieces: Piece[], from: number, to: number, dir: string, tag: string): Promise<{ audio: string; offset: number; files: string[] }> {
  const cover = piecesFor(pieces, Math.max(0, from), to);
  const files = await Promise.all(cover.map((p) => pieceDownload(c, p, join(dir, `snd-${tag}-${p.k}.mp4`))));
  if (files.length === 1) return { audio: files[0], offset: cover[0].start, files };
  const list = join(dir, `snd-${tag}.ffconcat`);
  await writeConcat(list, files);
  return { audio: list, offset: cover[0].start, files: [...files, list] };
}
/** Removes a run's sound pieces from storage (when it settles). */
export async function dropLongSound(sb: SupabaseClient, jobId: string, log: (l: string) => void = () => undefined): Promise<void> {
  try {
    const l = await sb.storage.from(BUCKET).list(soundFolder(jobId), { limit: 1000 });
    const names = ((l as any).data ?? []).map((x: any) => x.name).filter(Boolean);
    if (names.length) { const r = await sb.storage.from(BUCKET).remove(names.map((n: string) => `${soundFolder(jobId)}/${n}`)); if ((r as any).error) throw (r as any).error; }
  } catch (e: any) { log(`[clips-long] sound of ${jobId} not removed: ${String(e?.message ?? e).slice(0, 120)}`); }
}
/** Removes the sound a dead run left behind: any run's folder whose job is no longer queued or running. */
export async function sweepLongSound(sb: SupabaseClient, log: (l: string) => void = (l) => console.log(l)): Promise<number> {
  try {
    const l = await sb.storage.from(BUCKET).list("cache/clips-sound", { limit: 1000 });
    const ids = ((l as any).data ?? []).map((x: any) => String(x.name ?? "")).filter((n: string) => /^[0-9a-f-]{36}$/.test(n));
    if (!ids.length) return 0;
    const live = await sb.from("studio_jobs").select("id,status").in("id", ids);
    if (live.error) return 0;
    const busy = new Set((live.data ?? []).filter((j: any) => j.status === "queued" || j.status === "running").map((j: any) => j.id));
    const gone = ids.filter((id: string) => !busy.has(id));
    for (const id of gone) await dropLongSound(sb, id, log);
    if (gone.length) log(`[clips-long] swept the sound of ${gone.length} finished run(s)`);
    return gone.length;
  } catch (e: any) { log(`[clips-long] sweep failed: ${String(e?.message ?? e).slice(0, 120)}`); return 0; }
}

// ---------------------------------------------------------------------------------------------------
// The cheap scan: captions, loudness, candidates, and hearing only the candidates
// ---------------------------------------------------------------------------------------------------
/** YouTube's json3 captions as timed words, and their sound tags ("[laughter]", "[screaming]") as sounds. A bleeped
 *  word ("[ __ ]") stays a word; a line without word times has its words spread over the line. */
export function parseCaptions(j: any): { words: TimedWord[]; events: AudioEvent[] } {
  const words: TimedWord[] = [], events: AudioEvent[] = [];
  for (const e of j?.events ?? []) {
    const segs: any[] = Array.isArray(e?.segs) ? e.segs : [];
    if (!segs.length || !Number.isFinite(Number(e.tStartMs))) continue;
    const t0 = Number(e.tStartMs) / 1000, dur = Math.max(0, Number(e.dDurationMs) || 0) / 1000, timed = segs.some((x) => x?.tOffsetMs != null);
    segs.forEach((x, i) => {
      const at = r2(timed ? t0 + (Number(x?.tOffsetMs) || 0) / 1000 : t0 + (dur * i) / segs.length);
      let text = String(x?.utf8 ?? "");
      for (const m of text.match(/\[[^\]]+\]/g) ?? []) if (!/__/.test(m)) events.push({ text: `(${m.slice(1, -1).trim().toLowerCase()})`, start: at, end: r2(at + 2) });
      text = text.replace(/\[[^\]]+\]/g, (m) => (/__/.test(m) ? " (bleep) " : " ")).replace(/>>/g, " ");
      text.split(/\s+/).filter(Boolean).forEach((w, n) => words.push({ text: w, start: r2(at + n * 0.25), end: r2(at + n * 0.25 + 0.3), speaker: null }));
    });
  }
  words.sort((a, b) => a.start - b.start);
  for (let i = 0; i < words.length; i++) words[i].end = r2(Math.max(words[i].start + 0.1, Math.min(words[i].start + 1.2, words[i + 1]?.start ?? words[i].start + 0.5)));
  return { words, events };
}
/** Timed segments (the backup transcript source, a time per line) as words spread across each line. */
export function wordsFromSegments(segs: Array<{ start: number; end: number; text: string }>): TimedWord[] {
  const out: TimedWord[] = [];
  for (const g of segs) {
    const ws = String(g.text ?? "").replace(/\[[^\]]+\]/g, " ").split(/\s+/).filter(Boolean);
    const span = Math.max(0.3, Number(g.end) - Number(g.start)), step = span / Math.max(1, ws.length);
    ws.forEach((w, i) => out.push({ text: w, start: r2(Number(g.start) + i * step), end: r2(Number(g.start) + (i + 1) * step), speaker: null }));
  }
  return out.sort((a, b) => a.start - b.start);
}
export type Cand = { start: number; end: number; score: number; from: "scan" | "loud" | "tag" | "heat" | "grid" };
export type Region = { k: number; start: number; end: number };
/** The stretches to hear: the candidates in order (the scan's by score, then the loud peaks, the reaction tags and the
 *  heatmap's peaks, taking turns), each padded `pad` seconds either side, merged where they touch, until `budget`
 *  seconds; then cut so none is longer than `max` (a stretch of sound is fetched in one call). */
export function regionsFrom(cands: Cand[], o: { budget: number; pad: number; max: number; duration: number }): Region[] {
  const scan = cands.filter((c) => c.from === "scan").sort((a, b) => b.score - a.score);
  const rest = (f: Cand["from"]) => cands.filter((c) => c.from === f);
  const loud = rest("loud"), tag = rest("tag"), heat = rest("heat").sort((a, b) => b.score - a.score), grid = rest("grid");
  const order: Cand[] = [...scan.slice(0, Math.ceil(scan.length / 2))];
  for (let i = 0; i < Math.max(loud.length, tag.length, heat.length, scan.length); i++) for (const c of [loud[i], tag[i], heat[i], scan[Math.ceil(scan.length / 2) + i]]) if (c) order.push(c);
  // (samples spread across the video come last: only a video with nothing else to go on, over 8 hours without captions)
  order.push(...grid);
  let spans: Array<[number, number]> = [];
  const size = () => spans.reduce((a, [x, y]) => a + (y - x), 0);
  for (const c of order) {
    const a = Math.max(0, c.start - o.pad), b = Math.min(o.duration, c.end + o.pad);
    if (!(b > a)) continue;
    const next = [...spans, [a, b] as [number, number]].sort((x, y) => x[0] - y[0]);
    const merged: Array<[number, number]> = [];
    for (const [x, y] of next) { const last = merged[merged.length - 1]; if (last && x <= last[1] + 5) last[1] = Math.max(last[1], y); else merged.push([x, y]); }
    if (merged.reduce((t, [x, y]) => t + (y - x), 0) > o.budget && spans.length) break;
    spans = merged;
    if (size() >= o.budget) break;
  }
  const out: Region[] = [];
  for (const [x, y] of spans) { const n = Math.max(1, Math.ceil((y - x) / o.max)), step = (y - x) / n; for (let i = 0; i < n; i++) out.push({ k: out.length, start: r2(x + i * step), end: r2(i === n - 1 ? y : x + (i + 1) * step + 15) }); }
  return out;
}
/** ffprobe of a sound file: where it starts, how long, whether it has sound. */
export function probeSound(file: string): Promise<{ start: number | null; seconds: number; audio: boolean } | null> {
  return new Promise((resolve) => {
    const child = spawn("ffprobe", ["-v", "error", "-show_entries", "format=start_time,duration:stream=codec_type", "-of", "json", file], { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    child.stdout.on("data", (b) => { out += b.toString(); });
    child.on("error", () => resolve(null));
    child.on("close", () => { try { const j = JSON.parse(out); resolve({ start: j.format?.start_time != null ? Number(j.format.start_time) : null, seconds: Number(j.format?.duration) || 0, audio: (j.streams ?? []).some((x: any) => x.codec_type === "audio") }); } catch { resolve(null); } });
  });
}
export const captionsKey = (url: string) => { const id = youtubeId(url); return id ? `cache/youtube/${id}-captions.json` : null; };
/** The video's captions as words: kept a week by video, else fetched (three tries) and kept. Empty when it has none. */
export async function longCaptions(c: LongCtx): Promise<{ words: TimedWord[]; events: AudioEvent[]; bytes: number }> {
  const key = captionsKey(c.url);
  const kept = key ? await loadJson(c.sb, key) : null;
  if (kept && Array.isArray(kept.words) && Date.now() - Number(kept.at) < LONG.heard_days * 86400_000) return { words: kept.words, events: kept.events ?? [], bytes: 0 };
  const target = join(c.dir, "captions");
  let file: string | null = null, last: any = null;
  // (a refusal now and then is normal through the proxy; four tries on fresh sessions, the last a minute later)
  const waits = [5_000, 20_000, 60_000];
  for (let i = 0; i <= waits.length; i++) {
    try { file = await (c.deps.captions ? c.deps.captions(c.url, target) : youtubeCaptions(c.url, target, { env: c.env, fetch: c.deps.fetch, signal: c.job.signal, fresh: i > 0, seconds: c.seconds })); last = null; break; } catch (e: any) {
      last = e;
      if (e?.code === "link_stopped" || c.job.signal?.aborted) throw new LongError("lease_lost", "lease lost", 409, false);
      if (e instanceof LinkError && e.code === "link_no_media") throw new LongError("link_no_media", e.message, 422, false);
      if (i < waits.length) await sleep((c.deps as any).captionWaits?.[i] ?? waits[i]);
    }
  }
  if (last) throw new LongError("clips_youtube_refused", `YouTube would not let our servers read this video just now (${String(last?.message ?? last).slice(0, 80)})`, 502, true);
  if (!file) return { words: [], events: [], bytes: 0 };
  const raw = await readFile(file);
  c.spent(raw.length);
  let parsed: { words: TimedWord[]; events: AudioEvent[] };
  try { parsed = parseCaptions(JSON.parse(raw.toString("utf8"))); } catch { parsed = { words: [], events: [] }; }
  if (key && parsed.words.length) await saveJson(c.sb, key, { ...parsed, at: Date.now() }).catch(() => undefined);
  c.log(`[clips-long] captions ${JSON.stringify({ job: c.job.id, kb: Math.round(raw.length / 1000), words: parsed.words.length, tags: parsed.events.length })}`);
  return { ...parsed, bytes: raw.length };
}
/** No captions (measured Dec 3 2026: 39 of 265 long streams and podcasts, mostly fans' re-uploads of Kick and Twitch
 *  streams): up to 8 hours the whole sound is fetched anyway, so its pieces go through Groq Whisper (words and times, no
 *  speakers or laughs; $0.04 an hour) and stand in for the captions. Three pieces at a time, each kept. */
export async function longTranscribe(c: LongCtx, pieces: Piece[]): Promise<{ words: TimedWord[]; events: AudioEvent[]; seconds: number }> {
  const out: TimedWord[][] = new Array(pieces.length);
  let next = 0, stop: any = null, done = 0, seconds = 0;
  const worker = async () => {
    while (next < pieces.length && !stop) {
      const i = next++, p = pieces[i], key = `${soundFolder(c.job.id)}/words-${p.k}.json`;
      try {
        const kept = await loadJson(c.sb, key);
        if (kept && Array.isArray(kept.words)) { out[i] = kept.words; done++; continue; }
        const sub = join(c.dir, `words-${p.k}`);
        await mkdir(sub, { recursive: true });
        try {
          const f = await pieceDownload(c, p, join(sub, "a.mp4")), mp3 = join(sub, "a.mp3");
          await c.ffmpeg(["-v", "error", "-nostdin", "-y", "-i", f, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", "32k", mp3], { timeoutMs: 10 * 60_000 });
          const audio = await readFile(mp3), len = p.end - p.start;
          const heard = c.deps.groq ? await c.deps.groq(audio) : await transcribeGroq({ env: c.env, fetch: c.deps.fetch }, { audio });
          if (!c.deps.groq) recordEvent({ user_id: c.job.user_id ?? null, kind: "vendor", name: "groq_whisper", usd: (len / 3600) * STT_RATES.groq, props: { use: "clips", seconds: Math.round(len), model: c.env.GROQ_STT_MODEL || GROQ_MODEL, job: c.job.id, long: true } });
          seconds += len;
          out[i] = heard.words.map((w) => ({ ...w, start: r2(w.start + p.start), end: r2(w.end + p.start), speaker: null }));
          await saveJson(c.sb, key, { words: out[i] }).catch(() => undefined);
        } finally { await rm(sub, { recursive: true, force: true }).catch(() => undefined); }
        done++;
        await c.renew({ message: `Writing down what is said (${done} of ${pieces.length})` });
      } catch (e) { stop ??= e; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(LONG.hear_parallel, pieces.length) }, worker));
  if (stop) throw stop;
  return { words: out.flat().sort((a, b) => a.start - b.start), events: [], seconds };
}
/** Over 8 hours without captions (the whole sound would cost ~$0.19 an hour to fetch and write down): where to listen
 *  instead, within the same 90 minutes as any long run: the heatmap's most-replayed stretches first, then samples spread
 *  evenly across the video. It hears an eighth of a 12-hour video, so it can miss moments; the run says so. */
export function sampleCands(duration: number, replay: Array<{ start: number; end: number; score: number }>, o: { budget?: number; pad?: number; span?: number } = {}): Cand[] {
  const budget = o.budget ?? LONG.heard_budget_seconds, pad = o.pad ?? LONG.region_pad, span = o.span ?? 30;
  const heat = replay.filter((r) => r.start > 0 && r.score >= 0.3).sort((a, b) => b.score - a.score).slice(0, 12).map((r) => ({ start: r.start, end: Math.max(r.end, r.start + span), score: r.score, from: "heat" as const }));
  const n = Math.max(1, Math.floor(budget / (span + 2 * pad)));
  const grid = Array.from({ length: n }, (_, i) => { const at = ((i + 0.5) * duration) / n; return { start: Math.max(0, at - span / 2), end: Math.min(duration, at + span / 2), score: 0, from: "grid" as const }; });
  return [...heat, ...grid];
}
/** The loudness of every second, from the kept pieces of the sound (no speech-to-text): kept with the run's sound. */
export async function longLoudness(c: LongCtx, pieces: Piece[]): Promise<number[]> {
  const key = `${soundFolder(c.job.id)}/loud.json`;
  const kept = await loadJson(c.sb, key);
  if (kept && Array.isArray(kept.rms) && kept.rms.length) return kept.rms;
  const parts: number[][] = new Array(pieces.length);
  let next = 0;
  const worker = async () => {
    while (next < pieces.length) {
      const i = next++, p = pieces[i], sub = join(c.dir, `loud-${p.k}`);
      await mkdir(sub, { recursive: true });
      try { const f = await pieceDownload(c, p, join(sub, "a.mp4")); parts[i] = (await (c.deps.loudness ?? (async () => [] as number[]))(f, sub).catch(() => [] as number[])).slice(0, Math.ceil(p.end - p.start)); }
      finally { await rm(sub, { recursive: true, force: true }).catch(() => undefined); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(LONG.hear_parallel, pieces.length) }, worker));
  const total = Math.ceil(pieces[pieces.length - 1]?.end ?? 0), rms = new Array(total).fill(-90);
  pieces.forEach((p, i) => (parts[i] ?? []).forEach((v, j) => { const at = Math.round(p.start) + j; if (at < total) rms[at] = v; }));
  if (rms.some((v) => v > -90)) await saveJson(c.sb, key, { rms }).catch(() => undefined);
  return rms;
}
/** The candidate regions heard by Scribe, three at a time, each kept (a restart hears none again). Their sound comes from
 *  the kept pieces of the whole sound, or (over 8 hours, never fetched whole) is fetched region by region and kept for
 *  the cut. A region whose sound cannot be fetched is skipped; none at all is an error. */
/** The words of heard regions as one list, each spoken word once. A long span is heard as parts that run 15 s into the
 *  next (regionsFrom), so a word on the seam is heard whole; both parts then hold that overlap's words. Dec 3 2026 live
 *  test (q6fgVVmdpgY, clip 4): kept both, the transcript read "You You know, know, the the memes memes...". Each overlap
 *  is now cut at its longest pause (by the earlier part's words) and each side keeps its own words. */
export function joinRegionWords(parts: Array<{ start: number; end: number; words: TimedWord[] }>): TimedWord[] {
  const sorted = [...parts].sort((a, b) => a.start - b.start);
  const out: TimedWord[] = [];
  let from = -Infinity;
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i], next = sorted[i + 1];
    let to = Infinity;
    if (next && next.start < cur.end) {
      // the overlap: where the earlier part's words pause longest (else its middle)
      const inside = cur.words.filter((w) => w.end > next.start && w.start < cur.end).sort((a, b) => a.start - b.start);
      to = (next.start + cur.end) / 2;
      let gap = -1;
      for (let k = 1; k < inside.length; k++) { const g = inside[k].start - inside[k - 1].end; if (g > gap) { gap = g; to = (inside[k - 1].end + inside[k].start) / 2; } }
      if (inside.length === 1) to = Math.max(to, inside[0].end);
    }
    for (const w of cur.words) if (w.start >= from && w.start < to) out.push(w);
    // (a part that does not overlap the next one leaves the next one all its words)
    from = Number.isFinite(to) ? to : -Infinity;
  }
  return out.sort((a, b) => a.start - b.start);
}
export async function hearRegions(c: LongCtx, regions: Region[], pieces: Piece[] | null): Promise<{ words: TimedWord[]; events: AudioEvent[]; language: string | null; sound: Piece[]; heard_s: number; skipped: number }> {
  const out: Array<{ words: TimedWord[]; events: AudioEvent[]; language: string | null; sound: Piece | null } | null> = new Array(regions.length).fill(null);
  let next = 0, stop: any = null, skipped = 0, done = 0;
  const hearOne = async (r: Region) => {
    const key = `${soundFolder(c.job.id)}/heard-r${r.k}.json`;
    const kept = await loadJson(c.sb, key);
    if (kept && Math.abs(Number(kept.start) - r.start) < 0.5 && Math.abs(Number(kept.end) - r.end) < 0.5 && Array.isArray(kept.words)) return kept;
    const sub = join(c.dir, `region-${r.k}`);
    await mkdir(sub, { recursive: true });
    try {
      const mp3 = join(sub, "sound.mp3"), len = r.end - r.start;
      let origin: number, sound: Piece | null = null;
      if (pieces) {
        const snd = await longClipSound(c, pieces, r.start, r.end, sub, `r${r.k}`);
        await c.ffmpeg(["-v", "error", "-nostdin", "-y", "-ss", (r.start - snd.offset).toFixed(3), ...(snd.audio.endsWith(".ffconcat") ? ["-f", "concat", "-safe", "0"] : []), "-i", snd.audio, "-t", len.toFixed(3), "-vn", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", "32k", mp3], { timeoutMs: 5 * 60_000 });
        origin = r.start;
      } else {
        let got: { file: string; t0: number } | null = null, last: any = null;
        const tries = [0, ...LONG.region_tries];
        for (let i = 0; i < tries.length && !got; i++) {
          if (tries[i]) await sleep(tries[i]);
          if (c.job.signal?.aborted) throw new LongError("lease_lost", "lease lost", 409, false);
          try { got = await (c.deps.section ? c.deps.section(c.url, r.start, r.end + 3, join(sub, "sec"), i > 0) : youtubeSoundSection(c.url, r.start, r.end + 3, join(sub, "sec"), { env: c.env, fetch: c.deps.fetch, signal: c.job.signal, fresh: i > 0, probe: probeSound })); } catch (e: any) { last = e; if (e?.code === "link_stopped") throw new LongError("lease_lost", "lease lost", 409, false); }
        }
        if (!got) { c.log(`[clips-long] region ${r.k} of ${c.job.id} not heard: ${String(last?.message ?? last).slice(0, 120)}`); return null; }
        c.spent((await stat(got.file)).size);
        // kept for the cut (as an mp4: its time 0 is the region's first sound, t0)
        const kept = join(sub, "r.mp4");
        await c.ffmpeg(["-v", "error", "-nostdin", "-y", "-i", got.file, "-map", "0:a:0", "-c", "copy", kept], { timeoutMs: 2 * 60_000 });
        const info = await (c.deps.probe ?? probeSound)(kept);
        const b = await readFile(kept);
        const skey = `${soundFolder(c.job.id)}/r${r.k}.mp4`;
        const up = await c.sb.storage.from(BUCKET).upload(skey, b, { contentType: "video/mp4", upsert: true });
        if (up.error) throw new LongError("clips_storage_failed", `the sound could not be kept (${up.error.message})`, 502, true);
        sound = { k: r.k, start: r2(got.t0 * 1000) / 1000, end: got.t0 + (info?.seconds || len + 3), bytes: b.length, key: skey };
        await c.ffmpeg(["-v", "error", "-nostdin", "-y", "-i", kept, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", "32k", mp3], { timeoutMs: 5 * 60_000 });
        origin = got.t0;
      }
      const audio = await readFile(mp3), seconds = len + (pieces ? 0 : 3);
      const heard = c.deps.words ? await c.deps.words(audio) : await hearWords({ env: c.env, fetch: c.deps.fetch, log: c.log }, { audio, events: true, seconds, use: "clips", userId: c.job.user_id ?? null, job: c.job.id });
      const words = (Array.isArray(heard) ? heard : heard.words).map((w) => ({ ...w, start: r2(w.start + origin), end: r2(w.end + origin) })).filter((w) => w.start >= r.start - 0.5 && w.start < r.end + 0.5);
      const events = (Array.isArray(heard) ? [] : heard.events ?? []).map((e) => ({ ...e, start: r2(e.start + origin), end: r2(e.end + origin) }));
      const res = { start: r.start, end: r.end, words, events, language: Array.isArray(heard) ? null : heard.language ?? null, sound };
      await saveJson(c.sb, key, res).catch(() => undefined);
      return res;
    } finally { await rm(sub, { recursive: true, force: true }).catch(() => undefined); }
  };
  const worker = async () => {
    while (next < regions.length && !stop) {
      const i = next++;
      try { out[i] = await hearOne(regions[i]); if (!out[i]) skipped++; done++; await c.renew({ message: `Listening to the best parts (${done} of ${regions.length})` }); } catch (e) { stop ??= e; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(LONG.hear_parallel, regions.length) }, worker));
  if (stop) throw stop;
  const got = out.filter(Boolean) as Array<NonNullable<(typeof out)[number]>>;
  if (!got.length) throw new LongError("clips_youtube_refused", "YouTube would not let our servers fetch this video's sound just now", 502, true);
  const tally = new Map<string, number>();
  for (const x of got) if (x.language) tally.set(x.language, (tally.get(x.language) ?? 0) + x.words.length);
  const sound = got.map((x) => x.sound).filter(Boolean) as Piece[];
  if (sound.length) await saveJson(c.sb, `${soundFolder(c.job.id)}/regions.json`, { pieces: sound }).catch(() => undefined);
  return { words: joinRegionWords(out.flatMap((x, i) => (x ? [{ start: regions[i].start, end: regions[i].end, words: x.words }] : []))), events: got.flatMap((x) => x.events), language: [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null, sound,
    heard_s: Math.round(regions.reduce((a, r) => a + (r.end - r.start), 0)), skipped };
}
/** A run over 8 hours: the regions' sound kept by an earlier attempt (for the cut). */
export async function keptRegionSound(sb: SupabaseClient, jobId: string): Promise<Piece[] | null> {
  const j = await loadJson(sb, `${soundFolder(jobId)}/regions.json`);
  return j && Array.isArray(j.pieces) && j.pieces.length ? j.pieces : null;
}

/** ffmpeg (for the module's defaults; studio-clips passes its own, which runs at a lower priority). */
export function plainFfmpeg(args: string[], o: { timeoutMs?: number } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), o.timeoutMs ?? 300_000);
    child.stderr.on("data", (b) => { err += b.toString(); if (err.length > 100_000) err = err.slice(-50_000); });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => { clearTimeout(timer); code === 0 ? resolve(err) : reject(new Error(err.trim().slice(-300) || `ffmpeg ${code}`)); });
  });
}
