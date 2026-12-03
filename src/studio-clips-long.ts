// Clone8 Studio: Clips from long YouTube videos (over 3 hours, up to 24). Owner, Dec 3 2026: "allow videos up to 24
// hours ... an airtight solution". A run under 3 hours is untouched; this file is what a longer one does differently.
//
// What broke past 3 hours, and what this does instead (audit Dec 3 2026, docs/incidents/2026-12-03-clips-long-youtube.md):
//  - The sound came down in one yt-dlp call with a 20-minute ceiling and no way back after a restart. Through the proxy it
//    runs at 40 kB/s to 2 MB/s (Render logs, Nov 30-Dec 3 2026), and the server restarts several times a day (one run's
//    sound was fetched five times across five restarts on Dec 2). A 12-hour sound is ~250 MB.
//    Now: one download with a ceiling that grows with the video, retried on a fresh proxy session (yt-dlp carries on
//    from the bytes it already has), then cut on this server into 30-minute pieces (ffmpeg's segment muxer, which writes
//    each piece's exact start: measured at 0.0 ms against the whole track) that go to storage at once. From then on a
//    restart or a second attempt never fetches the sound again.
//  - The whole sound went to speech-to-text in one request (a 115-minute file was refused for credits on Dec 1 while
//    small ones went through). Now: piece by piece, three at a time, each with the first minute of the next piece so a
//    word on a seam is heard whole; the seam is put in the longest pause of that minute. Each piece's words are kept a
//    week (by video and sound track), so an interrupted run, or a second run of the same video, does not pay again.
//  - The choosing is unchanged (Opus over 40-minute windows) but saved window by window, so a restart re-reads none.
//  - The cut: each clip's picture is its own stretch, as every YouTube run's is; its sound is the piece (or the two
//    pieces) it falls in, fetched from storage. A long run NEVER falls back to the whole video (24 hours of 720p is
//    ~8 GB on a server whose temp disk evicts it at 2 GB): a stretch that fails every try costs its clip, and a spare
//    takes its place.
//  - Disk: before the sound comes down the run waits (up to 20 minutes) until the temp folder has room for it twice
//    (the download, then its pieces, for the few seconds the split takes); at most three pieces sit on disk after that.
//  - The pieces are removed from storage when the run settles; a sweep removes any a dead run left behind.
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AudioEvent, TimedWord } from "./studio-eleven.js";
import { hearWords } from "./studio-stt.js";
import { LinkError, youtubeId, youtubeSound } from "./studio-youtube.js";

/** Rules for long runs. `after_seconds`: longer than this takes the long path (Clips' old ceiling); `max_seconds`: the new
 *  ceiling for YouTube links. Pieces of 30 minutes, heard with a minute of the next one; three heard and four windows
 *  chosen at once. `sound_bps`: what YouTube's smallest sound track runs at (format 249, measured 5.85 kB/s on a 3.85 h
 *  stream, Dec 3 2026; the lean price assumes 7); `max_sound_bps` refuses a track far bigger than that (a video with no
 *  small track: 128 kb/s over 24 hours is 1.4 GB). */
export const LONG = { after_seconds: 3 * 3600, max_seconds: 24 * 3600, piece_seconds: 1800, hear_overlap: 60, hear_parallel: 3, choose_parallel: 4,
  sound_bps: 6_500, max_sound_bps: 20_000, room_share: 0.85, room_wait_ms: 20 * 60_000, sweep_hours: 48, heard_days: 7 };
/** The long path is on unless STUDIO_CLIPS_LONG=off (then YouTube links stop at 3 hours, as before). */
export const longClipsOn = (env: Record<string, string | undefined>) => env.STUDIO_CLIPS_LONG !== "off";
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
/** Where a piece's words are kept a week: by video, sound track and piece (its start and end are checked on use). */
export const heardPieceKey = (url: string, language: string | null, k: number) => {
  const id = youtubeId(url);
  return id ? `cache/youtube/${id}-${language ? language.replace(/[^A-Za-z-]/g, "") : "orig"}-long${LONG.piece_seconds}/${k}.json` : null;
};

export type Piece = { k: number; start: number; end: number; bytes: number };
export type PieceHeard = { k: number; start: number; end: number; words: TimedWord[]; events: AudioEvent[]; rms: number[]; language: string | null };
export type LongDeps = {
  env?: Record<string, string | undefined>; fetch?: typeof fetch; log?: (l: string) => void;
  sound?: (url: string, target: string, language: string | null, signal?: AbortSignal, fresh?: boolean) => Promise<string>;
  words?: (audio: Buffer) => Promise<TimedWord[] | { words: TimedWord[]; events: AudioEvent[]; language?: string | null }>;
  loudness?: (audio: string, dir: string) => Promise<number[]>;
  /** the downloaded sound, cut into pieces (ffmpeg's segment muxer); each with its exact start and end */
  split?: (file: string, outDir: string, pieceSeconds: number) => Promise<Array<{ file: string; start: number; end: number }>>;
  /** the sound sent to speech-to-text: the piece (and the head of the next one), mono 16 kHz mp3, `seconds` long */
  pieceSound?: (inputs: string[], target: string, seconds: number) => Promise<void>;
  /** what the server's temp folder holds, in bytes */
  tmpUsed?: () => Promise<number>;
  /** the waits before each further try at the sound (tests) */
  soundWaits?: number[];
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
/** Where two pieces' words meet: the middle of the longest pause in [from, to] as the earlier piece heard it (the middle
 *  of the range when nobody speaks there). */
export function seamAt(words: Array<{ start: number; end: number }>, from: number, to: number): number {
  const w = words.filter((x) => x.end > from && x.start < to).sort((a, b) => a.start - b.start);
  let gap = -1, at = (from + to) / 2, prev = from;
  for (const x of w) { const g = x.start - prev; if (g > gap) { gap = g; at = prev + g / 2; } prev = Math.max(prev, x.end); }
  if (to - prev > gap) at = prev + (to - prev) / 2;
  return Math.min(to, Math.max(from, at));
}
/** The pieces heard, as one: each word and sound once (on its side of the seam), the loudness of every second, and the
 *  language most of the words were in. */
export function mergeHeard(reads: PieceHeard[]): { words: TimedWord[]; events: AudioEvent[]; rms: number[]; language: string | null } {
  const r = [...reads].sort((a, b) => a.k - b.k);
  const cuts: number[] = [];
  for (let i = 1; i < r.length; i++) {
    const s = r[i].start;
    cuts.push(seamAt(r[i - 1].words, s + 5, Math.min(s + LONG.hear_overlap - 5, r[i].end)));
  }
  const keep = <T extends { start: number }>(i: number, xs: T[]) => xs.filter((x) => (i === 0 || x.start >= cuts[i - 1]) && (i === r.length - 1 || x.start < cuts[i]));
  const words = r.flatMap((x, i) => keep(i, x.words)), events = r.flatMap((x, i) => keep(i, x.events));
  const total = r.length ? Math.ceil(r[r.length - 1].end) : 0;
  const any = r.some((x) => x.rms.length);
  const rms = any ? new Array(total).fill(-90) : [];
  if (any) for (const x of r) { const o = Math.round(x.start); x.rms.slice(0, Math.ceil(x.end - x.start)).forEach((v, j) => { if (o + j < total) rms[o + j] = v; }); }
  const tally = new Map<string, number>();
  for (const x of r) if (x.language) tally.set(x.language, (tally.get(x.language) ?? 0) + Math.max(1, x.words.length));
  const language = [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  return { words, events, rms, language };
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
/** The mp3 sent to speech-to-text: the piece, and the head of the next one when there is one (ffmpeg's concat). */
export function pieceSoundWith(ffmpeg: LongCtx["ffmpeg"]) {
  return async (inputs: string[], target: string, seconds: number) => {
    let input: string[] = ["-i", inputs[0]];
    if (inputs.length > 1) { const list = `${target}.ffconcat`; await writeConcat(list, inputs); input = ["-f", "concat", "-safe", "0", "-i", list]; }
    await ffmpeg(["-v", "error", "-nostdin", "-y", ...input, "-t", seconds.toFixed(3), "-vn", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", "32k", target], { timeoutMs: 15 * 60_000 });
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
export async function pieceDownload(c: Pick<LongCtx, "sb" | "job">, k: number, target: string, waits = [2_000, 6_000]): Promise<string> {
  for (let i = 0; ; i++) {
    const r = await c.sb.storage.from(BUCKET).download(pieceKey(c.job.id, k)).catch((e: any) => ({ data: null, error: e }));
    if (!(r as any).error && (r as any).data) { await writeFile(target, Buffer.from(await (r as any).data.arrayBuffer())); return target; }
    // (storage answers an odd request with an error and the next one fine: two more tries before the piece counts as lost)
    if (i >= waits.length) throw new LongError("clips_sound_missing", `piece ${k} of the sound could not be read back (${String((r as any).error?.message ?? "missing").slice(0, 80)})`, 502, true);
    await sleep(waits[i]);
  }
}

// ---------------------------------------------------------------------------------------------------
// Hearing, piece by piece
// ---------------------------------------------------------------------------------------------------
async function hearPiece(c: LongCtx, pieces: Piece[], i: number): Promise<PieceHeard & { fresh: boolean }> {
  const p = pieces[i], nx = pieces[i + 1], key = heardPieceKey(c.url, c.language, p.k);
  if (key) {
    const kept = await loadJson(c.sb, key);
    if (kept && Array.isArray(kept.words) && Math.abs(Number(kept.start) - p.start) < 0.5 && Math.abs(Number(kept.end) - p.end) < 0.5 && Date.now() - Number(kept.at) < LONG.heard_days * 86400_000)
      return { k: p.k, start: p.start, end: p.end, words: kept.words, events: kept.events ?? [], rms: kept.rms ?? [], language: kept.language ?? null, fresh: false };
  }
  const sub = join(c.dir, `hear-${p.k}`);
  await mkdir(sub, { recursive: true });
  try {
    const inputs = [await pieceDownload(c, p.k, join(sub, "a.mp4"))];
    if (nx) inputs.push(await pieceDownload(c, nx.k, join(sub, "b.mp4")));
    const len = p.end - p.start, seconds = len + (nx ? Math.min(LONG.hear_overlap, nx.end - nx.start) : 0);
    const mp3 = join(sub, "sound.mp3");
    await (c.deps.pieceSound ?? pieceSoundWith(c.ffmpeg))(inputs, mp3, seconds);
    for (const f of inputs) await rm(f, { force: true });
    const rms = (await (c.deps.loudness ?? (async () => [] as number[]))(mp3, sub).catch((e: any) => { c.log(`[clips-long] loudness of piece ${p.k} skipped: ${String(e?.message ?? e).slice(0, 100)}`); return [] as number[]; })).slice(0, Math.ceil(len));
    const audio = await readFile(mp3);
    const heard = c.deps.words ? await c.deps.words(audio) : await (async () => {
      const h = await hearWords({ env: c.env, fetch: c.deps.fetch, log: c.log }, { audio, events: true, seconds, use: "clips", userId: c.job.user_id ?? null, job: c.job.id });
      if (h.door === "groq") c.log(`[clips-long] piece ${p.k} of ${c.job.id} heard through the backup door`);
      return h;
    })();
    const words = (Array.isArray(heard) ? heard : heard.words).map((w) => ({ ...w, start: r2(w.start + p.start), end: r2(w.end + p.start) }));
    const events = (Array.isArray(heard) ? [] : heard.events ?? []).map((e) => ({ ...e, start: r2(e.start + p.start), end: r2(e.end + p.start) }));
    const out: PieceHeard = { k: p.k, start: p.start, end: p.end, words, events, rms, language: Array.isArray(heard) ? null : heard.language ?? null };
    if (key) await saveJson(c.sb, key, { ...out, at: Date.now() }).catch((e: any) => c.log(`[clips-long] piece ${p.k} words not kept: ${String(e?.message ?? e).slice(0, 100)}`));
    return { ...out, fresh: true };
  } finally { await rm(sub, { recursive: true, force: true }).catch(() => undefined); }
}
/** Every piece heard (three at a time; those heard before are reused), then merged into one transcript. */
export async function longHear(c: LongCtx, pieces: Piece[]): Promise<ReturnType<typeof mergeHeard> & { heard: number; reused: number }> {
  const reads: PieceHeard[] = new Array(pieces.length);
  let next = 0, done = 0, reused = 0, stop: any = null;
  const total = pieces[pieces.length - 1]?.end ?? c.seconds;
  const worker = async () => {
    while (next < pieces.length && !stop) {
      const i = next++;
      try {
        if (c.job.signal?.aborted) throw new LongError("lease_lost", "lease lost", 409, false);
        const r = await hearPiece(c, pieces, i);
        reads[i] = r; done++; if (!r.fresh) reused++;
        await c.renew({ message: `Listening to every word (${hm(Math.min(total, done * LONG.piece_seconds))} of ${hm(total)})` });
      } catch (e) { stop ??= e; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(LONG.hear_parallel, pieces.length) }, worker));
  if (stop) throw stop;
  c.log(`[clips-long] heard ${JSON.stringify({ job: c.job.id, pieces: pieces.length, reused })}`);
  return { ...mergeHeard(reads), heard: done, reused };
}

// ---------------------------------------------------------------------------------------------------
// A clip's sound, and clearing up
// ---------------------------------------------------------------------------------------------------
/** The sound under one clip: the piece it falls in (or both pieces across a seam, as an ffconcat list), with the time the
 *  first piece starts at (the cut seeks the sound to the clip's start less that). `files`: removed after the cut. */
export async function longClipSound(c: Pick<LongCtx, "sb" | "job">, pieces: Piece[], from: number, to: number, dir: string, tag: string): Promise<{ audio: string; offset: number; files: string[] }> {
  const cover = piecesFor(pieces, Math.max(0, from), to);
  const files = await Promise.all(cover.map((p) => pieceDownload(c, p.k, join(dir, `snd-${tag}-${p.k}.mp4`))));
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
