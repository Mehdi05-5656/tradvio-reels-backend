// Clone8 Studio: Clips. A long video in (a YouTube link up to 24 hours, or an upload up to 4 GB and 3 hours; links over
// 3 hours take the long path in studio-clips-long.ts), the moments that stand
// out, each a ready library video framed on whoever is talking.
//
// How a run finds and cuts them:
//  - The whole video is read once (YouTube through yt-dlp and our proxy; uploads through a signed address). Its sound
//    goes to speech-to-text with a time and a speaker for every word, and the sounds that are not speech (laughter,
//    applause, cheering). The loudness of every second is measured too, so shouting, hype and crowd reactions show.
//  - Claude Opus reads the transcript with those signals (and YouTube's chapters and "most replayed" peaks) and picks the
//    moments a stranger would stop scrolling for, as many as the person asked for at most, and only strong ones.
//  - Each cut starts where a thought starts and ends where one ends, after the payoff and any laugh or applause it
//    earned, never as the speaker carries on. The length is a goal: a great moment runs a little shorter or longer.
//    The "1 min+" length is the exception: TikTok pays only for videos over a minute, so those never run under 61 s.
//  - Framing: a still every second goes to a vision model (Haiku; STUDIO_CLIPS_FRAME_MODEL) with the words and speakers; it says who is
//    talking and where their face is. The crop follows them (a pan as they walk, a cut when another person speaks) and
//    shows the whole picture (on a blurred fill) when nobody is there to frame: slides, a game, a wide room.
//  - Price: reading the video (by its length) plus a price per clip, reserved for the clips asked for. A run is charged
//    for the clips it makes; what it does not make goes back. About 2-2.5x OpusClip per video (CLIP_RATES), with
//    safety nets so a vendor price change can never sell a run at a loss.
import { CLIP_MARK, clipMarkOpen, clipRunCredits, markAss } from "./clip-mark.js";
import { claudeBody } from "./claude-body.js";
import { withCostRun } from "./studio-costs.js";
import { cutLines, qualityOf } from "./studio-quality.js";
import { studioFail } from "./studio-fail.js";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { link, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { capacity, cutGate, longReadGate, niceFor, roomForAnother, type Capacity } from "./studio-capacity.js";
import { noteProblem } from "./run-problems.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { creditValueFloor, logClaudeCost, OVERHEAD, type PlanLike } from "./studio-pricing.js";
import { recordEvent } from "./studio-events.js";
import type { AudioEvent, TimedWord } from "./studio-eleven.js";
import { hearWords, scribeDown } from "./studio-stt.js";
import { dav1dReady, youtubeAudio, youtubeDownload, youtubeId, youtubeInfo, youtubeSound, youtubeStretch, LinkError } from "./studio-youtube.js";
import { noteScrapeCreators } from "./vendor-alerts.js";
import { checkUpload } from "./studio-limits.js";
import { claimJob, handBack, handoverOn, heldElsewhere, keepSound, shouldHandOver, takeSound } from "./studio-leases.js";
import { bookingFor, noteRunDir, runSettled, trackRun, untrackRun, wholeVideoBytes, wholeVideoTurn } from "./studio-tmp-guard.js";
import { LONG, LongError, longClipsOn, isLongRun, longSound, longClipSound, dropLongSound, sweepLongSound, longCaptions, longLoudness, longTranscribe, sampleCands, wordsFromSegments, regionsFrom, hearRegions, keptRegionSound, type Cand, type Piece, type LongCtx } from "./studio-clips-long.js";
import { ASS_TOKEN, FONTS_TOKEN, RemoteClip, noteRemote, remoteCutOn, remoteGate, remotePaused, remotePerRun, remoteSlots, sweepTemp } from "./clip-cutter-remote.js";
import { alwaysFar, farSetUp, hereFull, lineNow, overDayLimit, readLine } from "./clip-cutter-standby.js";
import { OPENING_CUT, firstOpeningCut, openingCuts } from "./opening-cut.js";

// ---------------------------------------------------------------------------------------------------
// Rules and prices
// ---------------------------------------------------------------------------------------------------
/** Clip lengths in seconds. `low`-`high` is the goal the chooser aims for; `min`-`max` is never crossed. "minute" is
 *  for TikTok's Creator Rewards (videos over one minute only): never under 61 s, as close to it as the moment allows. */
export const CLIP_LENGTHS = {
  short: { min: 12, low: 15, target: 22, high: 30, max: 40, label: "Short" },
  standard: { min: 18, low: 24, target: 32, high: 45, max: 55, label: "About 30 s" },
  long: { min: 40, low: 45, target: 60, high: 90, max: 100, label: "Long" },
  minute: { min: 61, low: 61, target: 64, high: 70, max: 78, label: "1 min+" },
} as const;
export type ClipLength = keyof typeof CLIP_LENGTHS;
export type ClipFormat = "vertical" | "original";
export const CLIP_LIMITS = { min_source: 120, max_source: 3 * 3600, max_clips: 50, min_score: 60 };
/** Spare moments chosen past the count asked for: cut only when a clip cannot be (2 to 5, about a third of the count). */
export const spareCount = (cap: number) => Math.min(5, Math.max(2, Math.ceil(cap * 0.3)));
/** A video only Clips takes: over 10 minutes or 512 MB. Every other tool reads its source whole. */
export const LONG_SOURCE = { seconds: 600, bytes: 536_870_912 };
export const isLongSource = (a: { bytes?: number | null; probe?: any } | null | undefined): boolean =>
  !!a && (Number(a.bytes) > LONG_SOURCE.bytes || Number(a.probe?.duration) > LONG_SOURCE.seconds || a.probe?.long_source === true);

/** What a run costs us, at list prices (the vendors' discounts stay our margin). */
export const CLIP_COST = {
  transcribe_usd_per_hour: 0.22,          // ElevenLabs scribe_v1 with word times, speakers and sound events
  choose_usd_per_hour: 0.5,               // Claude Opus over the transcript and its signals, high effort; kept wide
  render_usd_per_clip: 0.004,             // web-service CPU and the stored file
  lookup_usd: 2 * OVERHEAD.scrapecreators_usd_per_call,
  // the whole video comes through the proxy once (the smallest 1080p version). Measured on live runs Nov 1-7 2026: talks
  // 103-105 kB/s, vlogs and busy videos 134-222 kB/s (a 22-min MrBeast video 222, which left an 8% margin at the old
  // 105); 720p over an hour 89 kB/s (a 2.4 h stream; the old figure was 60). Priced at the busy end, so a busy video
  // keeps the margin; a talk is still priced by its minutes (the per-minute rate is higher than its bytes)
  full_bytes_per_second: 210_000, full_bytes_per_second_long: 95_000, long_after_seconds: 3600,
  clip_bytes_per_second: 200_000,         // a short 1080p video with sound (imports): measured 133-166 kB/s, kept with margin
};
export const FRAME_MODEL = "claude-haiku-5-5";
/** Lean runs (STUDIO_CLIPS_LEAN): what each yt-dlp call pulls through the proxy besides the media (the watch page and
 *  the player's answers), measured through a counting proxy on Nov 15 2026 at about 1 MB; and how many clips' stretches
 *  are fetched ahead of the cutter. */
/** The waits before the second and third try of a refused download (ms). */
export const DOWNLOAD_TRIES = [3_000, 10_000];
/** Whether a downloaded file has a picture: false only when ffprobe read it and found none (a file it cannot read is
 *  left to the cutter, as before). */
async function hasPicture(file: string, deps: ClipsDeps): Promise<boolean | null> {
  try { return (deps.lines ? await deps.lines(file) : (await probeLocal(file)).h) > 0; } catch { return null; }
}
/** Waits before each retry of a stretch (each on a fresh proxy session). STUDIO_CLIPS_STRETCH_RETRY_MS="3000,8000,20000,45000". */
/** What the person reads when their video disappears from YouTube while we work on it. */
export const VIDEO_GONE = "The channel made this video private or took it down while we were making your clips";
/** The pause before the one more try a failed stretch gets when a second one fails (lean rescue, Nov 29 2026). */
export const stretchRescueMs = (env: Record<string, string | undefined>) => { const n = Number(env.STUDIO_CLIPS_STRETCH_RESCUE_MS); return Number.isFinite(n) && n >= 0 ? Math.min(n, 120_000) : 30_000; };
export const stretchRetryMs = (env: Record<string, string | undefined>) => { const v = String(env.STUDIO_CLIPS_STRETCH_RETRY_MS ?? "").split(",").filter((s) => s.trim() !== "").map(Number).filter((x) => Number.isFinite(x) && x >= 0); return v.length ? v.slice(0, 6) : [3000, 8000, 20000, 45000]; };
/** Waits before each retry of the lean sound (each on a fresh proxy session) before the run falls back to the whole video.
 *  Dec 17 2026: two runs in 24 h (d094e185, cc656733) went to the whole video after YouTube's "confirm you're not a bot"
 *  answered the sound three times within 20-36 s, and the very next request (the whole video) went through; the 113-min
 *  one then fetched 958 MB (~$6.00 of proxy) instead of ~60 MB. The sound is a few MB, so it gets the stretches' patience
 *  (about 76 s in all) before the whole video. STUDIO_CLIPS_SOUND_RETRY_MS="3000,8000,20000,45000". */
export const soundRetryMs = (env: Record<string, string | undefined>) => { const v = String(env.STUDIO_CLIPS_SOUND_RETRY_MS ?? "").split(",").filter((s) => s.trim() !== "").map(Number).filter((x) => Number.isFinite(x) && x >= 0); return v.length ? v.slice(0, 6) : [3000, 8000, 20000, 45000]; };
export const LEAN = { call_bytes: 1_000_000, ahead: 3,
  // what comes through the proxy in a lean run (Nov 15 2026, three videos through the real proxy): the sound at
  // ~6.3 kB/s of video (kept at 7), and per clip its stretch, the clip plus ~7 s (a second either side and the keyframe
  // before it) at ~120-150 kB/s for 1080 lines at 30 fps (kept at 150, the busy end)
  sound_bytes_per_second: 7_000, stretch_extra_seconds: 7, stretch_bytes_per_second: 150_000,
  // HD (1080 lines at the source's own frame rate, every HD run since Nov 21): measured on live runs Nov 22 2026 at 218
  // kB/s median, 262 average, 363 at the 90th percentile (a busy 60 fps video), against ~125 for 720. Kept at 350, the
  // busy end, as 150 is for 720: a busy HD video keeps the clip's margin (a43cb8fc's clips ran at a loss on the 720 price)
  hd_stretch_bytes_per_second: 350_000,
  // an HD clip takes about twice a 720 clip's server time (1.18-2.08 s per second of clip against 0.68)
  hd_render_factor: 2 };
/** Whether YouTube runs fetch the sound and each clip's stretch instead of the whole video (STUDIO_CLIPS_LEAN). */
export const leanOn = (env: Record<string, string | undefined>) => env.STUDIO_CLIPS_LEAN === "on";
/** STUDIO_CLIPS_AV1: clip stretches in YouTube's AV1 track when it has one at the height asked (studio-youtube.ts
 *  av1Format): "on" for everyone, a list of account ids for those accounts only, unset or "off" for nobody. Also needs
 *  libdav1d in the server's ffmpeg (checked once; without it the switch does nothing). */
export function clipsAv1On(env: Record<string, string | undefined>, userId?: string | null): boolean {
  const v = String(env.STUDIO_CLIPS_AV1 ?? "").trim();
  if (v === "on") return true;
  if (!v || v === "off") return false;
  return !!userId && v.split(/[\s,]+/).includes(userId);
}
/** STUDIO_CLIPS_LEAN: "on" for everyone, "off" (or unset) for nobody, or a list of account ids (comma separated) for
 *  those accounts only: lean is proven on live runs of our own accounts before customers get it (Nov 15 2026). */
export function leanFor(env: Record<string, string | undefined>, userId?: string | null): boolean {
  const v = String(env.STUDIO_CLIPS_LEAN ?? "").trim();
  if (v === "on") return true;
  if (!v || v === "off") return false;
  return !!userId && v.split(/[\s,]+/).includes(userId);
}
/** The environment as one account's run and quote see it (STUDIO_CLIPS_LEAN resolved to "on" or "off"). */
export const leanEnv = (env: Record<string, string | undefined>, userId?: string | null): Record<string, string | undefined> => ({ ...env, STUDIO_CLIPS_LEAN: leanFor(env, userId) && !(leanPaused() && env.STUDIO_CLIPS_LEAN_PAUSE === "on") ? "on" : "off" });
/** Lean's safety switch (Nov 15 2026: the first live lean runs all fell back to the whole video, priced lean): when 2
 *  of the last 10 lean runs fell back, lean pauses itself for an hour, for quotes and runs alike, and says so in the
 *  log and the event record. The runs themselves never fail on it: they take the whole download, priced as before.
 *  Dec 26 2026: it only says so now (STUDIO_CLIPS_LEAN_PAUSE=on makes it pause again). The runs fall back when YouTube
 *  refuses us, and then an hour of whole videos for everyone is the worst answer: ten times the data through the same
 *  refused connections, long videos that do not fit the 2 GB temp folder (the 12:22 PT crash), higher quotes. At 12:49
 *  PT it did just that, and a run that had waited 1 h 50 min was refused its whole video three times in 46 s. */
export const LEAN_BREAKER = { window: 10, trip: 2, pause_ms: 3600_000 };
const breaker = { recent: [] as boolean[], pausedUntil: 0, loaded: false };
export const leanPaused = (now = Date.now()) => breaker.pausedUntil > now;
export function noteLeanOutcome(fellBack: boolean, log: (l: string) => void = (l) => console.log(l), now = Date.now()) {
  breaker.recent = [...breaker.recent, fellBack].slice(-LEAN_BREAKER.window);
  if (fellBack && breaker.recent.filter(Boolean).length >= LEAN_BREAKER.trip && !leanPaused(now)) {
    breaker.pausedUntil = now + LEAN_BREAKER.pause_ms;
    log(`[clips] lean in trouble: ${breaker.recent.filter(Boolean).length} of the last ${breaker.recent.length} lean runs fell back to the whole video`);
    recordEvent({ kind: "feature", name: "clips_lean_paused", props: { fell_back: breaker.recent.filter(Boolean).length, of: breaker.recent.length, until: new Date(breaker.pausedUntil).toISOString() } });
  }
}
/** The switch's memory survives a restart: the last lean runs' outcomes, read once from the event record. */
export async function loadLeanHistory(sb: SupabaseClient, now = Date.now()) {
  if (breaker.loaded) return; breaker.loaded = true;
  const r = await sb.from("studio_events").select("props,created_at").eq("kind", "feature").eq("name", "clips_done").gte("created_at", new Date(now - 24 * 3600_000).toISOString()).order("created_at", { ascending: true }).limit(200);
  if (r.error) return;
  const lean = ((r.data ?? []) as any[]).filter((x) => x.props?.timing?.lean);
  breaker.recent = lean.map((x) => !!x.props.timing.lean.fallback).slice(-LEAN_BREAKER.window);
  const last = lean.filter((x) => x.props.timing.lean.fallback).pop();
  if (breaker.recent.filter(Boolean).length >= LEAN_BREAKER.trip && last) breaker.pausedUntil = Math.max(0, Date.parse(last.created_at) + LEAN_BREAKER.pause_ms);
}
/** For tests. */
export function resetLeanBreaker() { breaker.recent = []; breaker.pausedUntil = 0; breaker.loaded = false; }
/** Framing, per second of clip: one still a second plus the words to the framing model (~250 tokens a still). */
export function frameUsdPerSecond(env: Record<string, string | undefined> = process.env): number {
  const m = String(env.STUDIO_CLIPS_FRAME_MODEL || FRAME_MODEL);
  return m.includes("opus") ? 0.0018 : m.includes("sonnet") ? 0.0009 : 0.0001;
}
/** The price (owner's decision, Oct 31 2026: about 2-2.5x OpusClip per video, which bills $0.10 a minute of video):
 *  reading the video by the minute, and each clip. Safety nets: never under 35% margin on reading and 50% on a clip at
 *  the cheapest credit we sell, whatever the vendors charge. */
export const CLIP_RATES = { youtube_per_minute: 5, upload_per_minute: 2, lite_per_minute: 1, analysis_min: 10, lite_min: 5, captions_per_clip: 3,
  per_clip: { short: 5, standard: 5, long: 8, minute: 8 } as Record<ClipLength, number> };
/** Lean runs' prices (owner's decision, Nov 15 2026: "keep the same margins as before; the goal was cheaper for them,
 *  more credits to keep spending"). The whole download was most of a run's cost; lean cut a typical run's cost from
 *  ~$1.60 to ~$0.85, so reading a YouTube video drops from 5 to 2 credits a minute and the captions add-on from 3 to 2 a
 *  clip; clips stay at 5 (8 long). A 25-min, 10-clip run with captions: 205 -> 120 credits, each plan's margin within
 *  1-2 points of before (Starter monthly ~71 %, Studio yearly ~50 %). With the switch off the old prices stand. */
export const LEAN_RATES = { youtube_per_minute: 2, captions_per_clip: 2 };
/** What reading a YouTube video over 3 hours costs us (the cheap scan, studio-clips-long.ts), measured Dec 3 2026: the
 *  captions (~1 MB an hour through the proxy) and Haiku's skim ($0.0135 an hour) by the hour; the whole sound for its
 *  loudness up to 8 hours (else only the heard regions' sound); Scribe on at most 90 minutes of candidates; Opus deciding
 *  on them (measured $0.47-0.74 a run on Dec 3 2026, live and local; kept at $0.75). The sound at YouTube's smallest
 *  track as measured (LONG.sound_bps). Worst case, a video just under 8 hours with no captions (Groq too): ~$2.73,
 *  51 % margin at 350 credits and the cheapest credit. */
export const LONG_COST = { scan_usd_per_hour: 0.02, decide_usd: 0.75 };
export function longReadUsd(seconds: number, env: Record<string, string | undefined>): number {
  const soundS = seconds <= LONG.sound_max_seconds ? seconds : LONG.heard_budget_seconds;
  // (up to 8 hours, a video without captions is also written down by Groq: counted for every video, to be safe)
  const groq = seconds <= LONG.sound_max_seconds ? (seconds / 3600) * 0.04 : 0;
  return groq + (seconds / 3600) * LONG_COST.scan_usd_per_hour + ((soundS * LONG.sound_bps) / 1e9) * proxyUsdPerGb(env)
    + (LONG.heard_budget_seconds / 3600) * CLIP_COST.transcribe_usd_per_hour + LONG_COST.decide_usd + CLIP_COST.lookup_usd;
}
export const captionsPerClip = (env: Record<string, string | undefined>) => (leanOn(env) ? LEAN_RATES.captions_per_clip : CLIP_RATES.captions_per_clip);
export const CLIPS_SAFETY_MARGIN = { analysis: 0.35, clip: 0.5,
  // lean: a clip carries its own download now (most of its cost), so it takes the reading's floor
  lean_clip: 0.35 };
/** What the proxy charges per GB (0 without one: then YouTube refuses us and nothing is read through it). */
export const proxyUsdPerGb = (env: Record<string, string | undefined>) => (env.STUDIO_YT_PROXY ? (Number(env.STUDIO_YT_PROXY_USD_PER_GB) > 0 ? Number(env.STUDIO_YT_PROXY_USD_PER_GB) : 3) : 0);
/** What the proxy data a run used really cost us, for the books (studio_events youtube_proxy, the daily IPRoyal
 *  reconcile): STUDIO_YT_PROXY_PAID_USD_PER_GB when set, else the price rate above. Dec 3 2026: a prepaid 100 GB block
 *  (+20 % bonus) brought what we pay to ~$3.98/GB while the auto top-up still buys at $6.25. Prices stay on the top-up
 *  rate (what the next GB costs once the block is spent; at $3.98 the HD clip prices would fall under the 50 % floor on
 *  busy videos), the books on what was paid. */
export const proxyPaidUsdPerGb = (env: Record<string, string | undefined>) => (env.STUDIO_YT_PROXY && Number(env.STUDIO_YT_PROXY_PAID_USD_PER_GB) > 0 ? Number(env.STUDIO_YT_PROXY_PAID_USD_PER_GB) : proxyUsdPerGb(env));
/** About how many strong clips of a length a video holds: one per ~2 minutes (a 22-minute vlog held 7, a 14-minute talk
 *  10, Nov 1 2026), or per three clips' worth for long ones. */
export function likelyClips(seconds: number, length: ClipLength): number {
  return Math.max(1, Math.min(CLIP_LIMITS.max_clips, Math.round(seconds / Math.max(110, CLIP_LENGTHS[length].target * 3))));
}
/** The most clips a run will try for: one per clip-length of video (they never overlap), at most 50. */
export function countCap(seconds: number, length: ClipLength): number {
  return Math.max(1, Math.min(CLIP_LIMITS.max_clips, Math.floor(seconds / CLIP_LENGTHS[length].target)));
}
/** Reading the video, in dollars: the download through the proxy (YouTube), speech-to-text, the choosing. */
export function analysisUsd(p: { seconds: number; platform: "youtube" | "upload"; download: boolean; transcribe: boolean; choose: boolean; env: Record<string, string | undefined>; bytesPerSecond?: number }): number {
  const hours = p.seconds / 3600;
  let usd = 0;
  if (p.choose) usd += hours * CLIP_COST.choose_usd_per_hour;
  if (p.transcribe) usd += hours * CLIP_COST.transcribe_usd_per_hour;
  // (lean: the download is the sound alone, plus one call; each clip's stretch is in perClipUsd)
  const bps = p.bytesPerSecond ?? (leanOn(p.env) ? LEAN.sound_bytes_per_second : p.seconds > CLIP_COST.long_after_seconds ? CLIP_COST.full_bytes_per_second_long : CLIP_COST.full_bytes_per_second);
  if (p.platform === "youtube") usd += CLIP_COST.lookup_usd + (p.download ? ((p.seconds * bps + (leanOn(p.env) && p.bytesPerSecond == null ? LEAN.call_bytes : 0)) / 1e9) * proxyUsdPerGb(p.env) : 0);
  return usd;
}
/** One clip, in dollars: framing at its goal's upper end, rendering and storing. `hd`: a lean run cut from 1080 lines
 *  (its stretch is about twice the bytes, its render about twice the time). */
export const perClipUsd = (length: ClipLength, env: Record<string, string | undefined> = process.env, youtube = false, hd = false) => {
  const lean = youtube && leanOn(env), big = lean && hd;
  return frameUsdPerSecond(env) * CLIP_LENGTHS[length].high + CLIP_COST.render_usd_per_clip * (big ? LEAN.hd_render_factor : 1)
    // lean YouTube runs: the clip's own stretch through the proxy
    + (lean ? (((CLIP_LENGTHS[length].target + LEAN.stretch_extra_seconds) * (big ? LEAN.hd_stretch_bytes_per_second : LEAN.stretch_bytes_per_second) + LEAN.call_bytes) / 1e9) * proxyUsdPerGb(env) : 0);
};
const credits = (usd: number, floor: number, margin: number) => Math.ceil(usd / ((1 - margin) * floor) - 1e-9);
/** A run's price: `analysis` once (reading the video), `per_clip` for each clip made; `lite` is reading without the
 *  download (YouTube refused our servers: the moments are chosen from YouTube's captions and the file is asked for). */
export type ClipsPrice = { analysis: number; per_clip: number; lite: number };
export function clipsPrice(plans: PlanLike[], p: { seconds: number; platform: "youtube" | "upload"; length: ClipLength; env: Record<string, string | undefined>; download?: boolean; bytesPerSecond?: number;
  /** clips cut from 1080 lines (HD): each clip priced on its own bytes and render (lean runs) */ hd?: boolean }): ClipsPrice {
  const floor = creditValueFloor(plans), minutes = Math.max(1, Math.ceil(p.seconds / 60));
  const download = p.platform === "youtube" && p.download !== false;
  const transcribe = p.platform === "upload" || !!p.env.ELEVENLABS_API_KEY;
  const usd = analysisUsd({ seconds: p.seconds, platform: p.platform, download, transcribe: transcribe && (p.platform === "upload" || download), choose: true, env: p.env, bytesPerSecond: p.bytesPerSecond });
  const lite = analysisUsd({ seconds: p.seconds, platform: p.platform, download: false, transcribe: false, choose: true, env: p.env });
  const lean = p.platform === "youtube" && download && leanOn(p.env);
  const rate = p.platform === "youtube" && download ? (lean ? LEAN_RATES.youtube_per_minute : CLIP_RATES.youtube_per_minute) : p.platform === "youtube" ? CLIP_RATES.lite_per_minute : CLIP_RATES.upload_per_minute;
  // reading a YouTube video never costs more than 350 credits (owner, Dec 3 2026): by the minute up to 175 minutes, then
  // flat to 24 hours; a video over 3 hours is read the cheap way (longReadUsd), so its safety net is that cost
  const longRead = lean && p.seconds > LONG.after_seconds;
  const byMinute = lean && p.env.STUDIO_CLIPS_READ_CAP !== "off" ? Math.min(minutes * rate, LONG.read_cap_credits) : minutes * rate;
  return {
    analysis: Math.max(byMinute, credits(longRead ? longReadUsd(p.seconds, p.env) : usd, floor, CLIPS_SAFETY_MARGIN.analysis), CLIP_RATES.analysis_min),
    per_clip: Math.max(CLIP_RATES.per_clip[p.length], credits(perClipUsd(p.length, p.env, lean, lean && !!p.hd), floor, lean ? CLIPS_SAFETY_MARGIN.lean_clip : CLIPS_SAFETY_MARGIN.clip)),
    lite: Math.max(minutes * CLIP_RATES.lite_per_minute, credits(lite, floor, CLIPS_SAFETY_MARGIN.analysis), CLIP_RATES.lite_min),
  };
}
/** Reading a YouTube video, settled on its real size: the quote reserves at the busy-video rate (CLIP_COST), and when the
 *  run settles the reading is charged for the bytes the video really has, never more than was reserved (a talk at
 *  ~105 kB/s pays what it always did; a busy video at ~220 kB/s pays its cost). */
export function settledAnalysis(plans: PlanLike[], price: ClipsPrice, p: { seconds: number; length: ClipLength; env: Record<string, string | undefined>; videoBytes: number }): number {
  if (!(p.videoBytes > 0) || !(p.seconds > 0)) return price.analysis;
  const real = clipsPrice(plans, { seconds: p.seconds, platform: "youtube", length: p.length, env: p.env, bytesPerSecond: p.videoBytes / p.seconds }).analysis;
  return Math.min(price.analysis, real);
}
/** What a run is charged: reading once (unless it only cuts moments chosen earlier) and each clip made. */
export const clipsCharge = (price: ClipsPrice, made: number, o: { analysis?: boolean } = {}) => (o.analysis === false ? 0 : price.analysis) + price.per_clip * Math.max(0, made);

// ---------------------------------------------------------------------------------------------------
// How long a run takes: learned from the runs before it, so the page can say "ready in about 12 minutes"
// ---------------------------------------------------------------------------------------------------
/** Seconds per stage, as rates: fetching and listening scale with the video's length; choosing has a fixed part plus a
 *  part per second of video; cutting has a fixed part per clip plus a part per second of clip (framing, rendering). */
export type ClipTiming = { fetch_per_s: number; listen_per_s: number; choose_base: number; choose_per_s: number; cut_base: number; cut_per_s: number; runs: number;
  /** lean runs (STUDIO_CLIPS_LEAN): reading is the sound alone, and cutting includes each clip's stretch */ lean_fetch_per_s: number; lean_cut_per_s: number;
  /** lean HD runs (1080 lines at the source's own frame rate, often 60 fps): about three times a 720 run's cut */ lean_hd_cut_per_s: number;
  /** a clip on an extra machine (clip-cutter-remote.ts), from asking for it to the clip being back; several of a run side by side */ far_cut_per_s: number; far_hd_cut_per_s: number };
/** Before runs are measured, the two TED runs (844 s video, Oct 31-Nov 1 2026): the download took 60 s and 177 s
 *  through the proxy (its speed varies; kept between), hearing and choosing about 70 s, and each clip, cut one at a
 *  time, 45-118 s: 527 s for 270 s of clips, about 1.9 s per second of clip. */
export const DEFAULT_TIMING: ClipTiming = { fetch_per_s: 0.15, listen_per_s: 0.03, choose_base: 25, choose_per_s: 0.02, cut_base: 5, cut_per_s: 1.85, runs: 0,
  // the first clean lean run on Render (afd95664, Nov 16 2026: a 43-min video, 5 clips): the sound in 32 s (0.0125 s per
  // second of video, kept at 0.015) and each clip 1.0-1.5 s per second of clip with its stretch fetched ahead (median
  // 1.22, kept at 1.3). Whole-video timing had been applied to it: the page said 14 min 45 s for a 7 min 9 s run.
  lean_fetch_per_s: 0.015, lean_cut_per_s: 1.3,
  // HD, measured on Render Nov 8-22 2026 (s per second of clip, stretch included): 720 lines 0.68 (228 clips), 1080
  // at 30 fps 1.18 (210), 1080 at the source's rate ("sharp", every HD run since Nov 21) 2.08 (25). One rate for all
  // put a 53-min HD run (a43cb8fc) at 12.9 min; it took 28.5.
  lean_hd_cut_per_s: 2.0,
  // the extra machines, measured Dec 26 2026 on the owner's two runs (5 clips each, 4 side by side): 1.79 and 2.73
  far_cut_per_s: 1.8, far_hd_cut_per_s: 2.75 };
const median = (xs: number[]) => { const v = xs.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : NaN; };
/** The timing model from recorded runs (each run's own rates, the median of each); the default fills what is missing. */
export function timingFrom(runs: Array<Record<string, any>>): ClipTiming {
  const all = runs.map((r) => r?.timing).filter((x) => x && Number(x.video_s) > 0);
  if (!all.length) return DEFAULT_TIMING;
  const pick = (vals: number[], fallback: number) => { const m = median(vals); return Number.isFinite(m) ? m : fallback; };
  // lean runs fetch the sound, not the video, and cut from stretches: their own rates. A lean run that fell back to the
  // whole video mixes both, so it counts for neither's fetching and cutting (its hearing and choosing still count).
  const isLean = (x: any) => !!x.lean && !x.lean.fallback, mixed = (x: any) => !!x.lean && !!x.lean.fallback;
  const isHd = (x: any) => Number(x.lean?.height) === 1080 && !!x.lean?.sharp;
  const t = all.filter((x) => !isLean(x) && !mixed(x)), lt = all.filter((x) => isLean(x) && !isHd(x)), lhd = all.filter((x) => isLean(x) && isHd(x));
  const perClipOf = (rs: any[], base: number) => rs.flatMap((x) => (Array.isArray(x.cuts) ? x.cuts : [])).filter((c: any) => Array.isArray(c) && c[0] > 5 && c[1] > 0).map((c: number[]) => Math.max(0.3, (c[1] - base) / c[0]));
  const fetch = pick(t.filter((x) => x.fetch_s > 0).map((x) => x.fetch_s / x.video_s), DEFAULT_TIMING.fetch_per_s);
  const leanFetch = pick([...lt, ...lhd].filter((x) => x.fetch_s > 0).map((x) => x.fetch_s / x.video_s), DEFAULT_TIMING.lean_fetch_per_s);
  const leanHdCut = pick(perClipOf(lhd, DEFAULT_TIMING.cut_base), DEFAULT_TIMING.lean_hd_cut_per_s);
  const leanCut = pick(perClipOf(lt, DEFAULT_TIMING.cut_base), DEFAULT_TIMING.lean_cut_per_s);
  const farOf = (rs: any[]) => perClipOf(rs.map((x) => ({ cuts: x.remote?.cuts })), DEFAULT_TIMING.cut_base);
  const listen = pick(all.filter((x) => x.listen_s > 0).map((x) => x.listen_s / x.video_s), DEFAULT_TIMING.listen_per_s);
  // choosing: the fixed part stays at the default; the rest scales with the video
  const choose = pick(all.filter((x) => x.choose_s > 0).map((x) => Math.max(0, x.choose_s - DEFAULT_TIMING.choose_base) / x.video_s), DEFAULT_TIMING.choose_per_s);
  // cutting: per second of clip, after each clip's fixed part; each clip measured on its own when the run kept them
  const perClip = perClipOf(t, DEFAULT_TIMING.cut_base);
  const whole = t.filter((x) => !Array.isArray(x.cuts) && x.cut_s > 0 && x.clip_s > 0 && x.clips > 0).map((x) => Math.max(0.3, (x.cut_s - x.clips * DEFAULT_TIMING.cut_base) / x.clip_s));
  const cut = pick([...perClip, ...whole], DEFAULT_TIMING.cut_per_s);
  return { fetch_per_s: fetch, listen_per_s: listen, choose_base: DEFAULT_TIMING.choose_base, choose_per_s: choose, cut_base: DEFAULT_TIMING.cut_base, cut_per_s: cut, runs: all.length,
    lean_fetch_per_s: leanFetch, lean_cut_per_s: leanCut, lean_hd_cut_per_s: leanHdCut,
    far_cut_per_s: pick(farOf(lt), DEFAULT_TIMING.far_cut_per_s), far_hd_cut_per_s: pick(farOf(lhd), DEFAULT_TIMING.far_hd_cut_per_s) };
}
let timingCache: { at: number; timing: ClipTiming } | null = null;
/** The current model: the last 30 finished runs, read at most every 10 minutes. */
export async function clipsTiming(sb: SupabaseClient): Promise<ClipTiming> {
  if (timingCache && Date.now() - timingCache.at < 10 * 60_000) return timingCache.timing;
  const r = await sb.from("studio_events").select("props").eq("kind", "feature").eq("name", "clips_done").order("created_at", { ascending: false }).limit(30);
  const timing = r.error ? DEFAULT_TIMING : timingFrom(((r.data ?? []) as any[]).map((x) => x.props ?? {}));
  timingCache = { at: Date.now(), timing };
  return timing;
}
export const resetClipsTiming = () => { timingCache = null; };
type EtaJob = { options: any; progress?: any; status?: string; user_id?: string | null };
const isHdCut = (o: any) => qualityOf(o?.quality) === "1080" && formatOf(o?.format) !== "original";
/** Seconds per second of clip for this run: whole-video, lean, or lean HD (1080 lines, cut in a vertical shape). */
export function cutRateOf(o: any, timing: ClipTiming): number {
  if (!(o?.platform === "youtube" && !o?.plan_from && o?.lean === true)) return timing.cut_per_s;
  return isHdCut(o) ? timing.lean_hd_cut_per_s ?? timing.lean_cut_per_s : timing.lean_cut_per_s;
}
/** The time one clip takes to cut (a lean run's includes fetching its stretch). */
const clipSecondsEach = (o: any, timing: ClipTiming, length: ClipLength) => timing.cut_base + cutRateOf(o, timing) * CLIP_LENGTHS[length].target;
/** Seconds a run still needs, from where it is (a queued run needs all of it). Each stage's own clock (`stage_at`) takes
 *  off what has already passed; a cut in progress uses the clips already made when there are some. `helped`: extra
 *  machines may have made some of them side by side, so a pace quicker than this server's is not taken as its own
 *  (etaFor adds the machines' help itself, and would count it twice). */
export function remainingSeconds(job: EtaJob, timing: ClipTiming, now = Date.now(), helped = false): number {
  const o = job.options ?? {}, p = job.progress ?? {};
  const video = Math.max(60, Number(o.seconds) || Number(o.source?.seconds) || 600);
  const length = lengthOf(o.length);
  const youtube = o.platform === "youtube" && !o.plan_from;
  const planned = Math.max(1, Number(p.total) || Number(o.count ?? o.max_clips) || likelyClips(video, length));
  const lean = youtube && o.lean === true;
  const perClip = clipSecondsEach(o, timing, length);
  const stages: Array<[string, number]> = [
    ["reading", youtube ? (lean ? timing.lean_fetch_per_s : timing.fetch_per_s) * video : 3],
    ["transcribing", o.plan_from ? 0 : timing.listen_per_s * video + 5],
    ["choosing", o.plan_from ? 0 : timing.choose_base + timing.choose_per_s * video],
    ["cutting", planned * perClip],
  ];
  if (job.status === "queued" || !p.stage) return Math.round(stages.reduce((a, [, s]) => a + s, 0));
  const at = stages.findIndex(([name]) => name === p.stage);
  if (at < 0) return 0;
  const since = p.stage_at ? Math.max(0, (now - Date.parse(p.stage_at)) / 1000) : 0;
  let left = stages.slice(at + 1).reduce((a, [, s]) => a + s, 0);
  if (p.stage === "cutting") {
    const done = Number(p.done) || 0, total = Number(p.total) || planned;
    const sLeft = Number(p.clip_s_left), sAll = Number(p.clip_s_total);
    if (Number.isFinite(sLeft) && Number.isFinite(sAll) && sAll > 0) {
      // the chosen clips' own lengths are known: seconds of clip still to cut, at this run's measured pace once it has one
      const cutSoFar = sAll - sLeft;
      const usual = cutRateOf(o, timing) + timing.cut_base / Math.max(5, sAll / Math.max(1, total));
      const pace = cutSoFar > 0 && since > 0 ? Math.max(since / cutSoFar, helped ? usual : 0) : usual;
      left += sLeft * pace;
      const sinceClip = p.clip_at ? (now - Date.parse(p.clip_at)) / 1000 : since;
      left -= Math.min(Math.max(0, sinceClip), (sAll / Math.max(1, total)) * pace * 0.9);
    } else {
      // measured on this run once a clip is made: the time per clip so far
      const rate = done > 0 && since > 0 ? Math.max(since / done, helped ? perClip : 0) : perClip;
      left += Math.max(0, total - done) * rate - (done > 0 ? 0 : Math.min(since, perClip * 0.9));
      if (done > 0 && p.clip_at) left -= Math.min(rate * 0.9, Math.max(0, (now - Date.parse(p.clip_at)) / 1000));
    }
  } else left += Math.max(stages[at][1] * 0.1, stages[at][1] - since);
  return Math.max(10, Math.round(left));
}
/** Every clips run waiting or working, in the order the servers take them: running first, then queued, oldest first.
 *  studio_claim has taken jobs in arrival order, whatever the plan, since Dec 3 2026 (20261216000000). */
export async function clipsQueue(sb: SupabaseClient): Promise<Array<{ id: string; user_id?: string | null; status: string; created_at: string; options: any; progress: any }>> {
  const r = await sb.from("studio_jobs").select("id,user_id,status,created_at,options,progress").eq("tool", "clips").in("status", ["queued", "running"]).order("created_at", { ascending: true }).limit(200);
  if (r.error) throw r.error;
  const rows = (r.data ?? []) as any[];
  return [...rows.filter((x) => x.status === "running"), ...rows.filter((x) => x.status !== "running")];
}
/** What a run still needs before its cut (fetch, listen, choose: other servers' time, side by side with other runs)
 *  and of cutting (the shared cutter's time). */
export function remainingParts(job: EtaJob, timing: ClipTiming, now = Date.now(), helped = false): { pre: number; cut: number } {
  const total = remainingSeconds(job, timing, now, helped), p = job.progress ?? {};
  if (job.status !== "queued" && p.stage === "cutting") return { pre: 0, cut: total };
  const o = job.options ?? {};
  const video = Math.max(60, Number(o.seconds) || Number(o.source?.seconds) || 600), length = lengthOf(o.length);
  const planned = Math.max(1, Number(p.total) || Number(o.count ?? o.max_clips) || likelyClips(video, length));
  const cut = Math.min(total, planned * clipSecondsEach(o, timing, length));
  return { pre: Math.max(0, total - cut), cut };
}
/** The extra machines as the estimate sees them (clip-cutter-standby.ts). `covers`: whose runs they help. */
export type FarHelp = { covers: (userId?: string | null) => boolean; perRun: number; slots: number; always: boolean };
/** How long until a run is done (seconds) and how many runs it waits behind before it can start. Up to `cap.runs`
 *  runs are active at once (their fetching and choosing side by side); their cutting shares `cap.cutSlots` slots in
 *  turn. Worked out by stepping the queue forward in time. A number is read as that many servers (runs and slots).
 *  `cap.far`: the extra machines, by the rules the runs themselves follow (runClipsJob's workers): while runs wait or
 *  this server's cutter is full, a covered run also cuts there, up to `perRun` clips side by side and never more than it
 *  has left; its own first clip goes there only when this server has no place for it. Long streams do not use them. */
export function etaFor(target: { id?: string | null; user_id?: string | null; options: any; progress?: any; status?: string }, queue: Array<{ id: string; user_id?: string | null; status: string; options: any; progress: any }>, timing: ClipTiming, cap: (Pick<Capacity, "runs" | "cutSlots"> & { far?: FarHelp | null }) | number = 1, now = Date.now()): { seconds: number; ahead: number } {
  const c = typeof cap === "number" ? { runs: Math.max(1, cap), cutSlots: Math.max(1, cap), far: null } : cap;
  const far = c.far ?? null;
  const entry = (q: EtaJob & { id: string }) => {
    const o = q.options ?? {}, helped = !!far && !o.stream && far.covers(q.user_id), length = lengthOf(o.length);
    const each = clipSecondsEach(o, timing, length), farEach = timing.cut_base + (isHdCut(o) ? timing.far_hd_cut_per_s : timing.far_cut_per_s) * CLIP_LENGTHS[length].target;
    // `each`: one clip's time here; `gain`: what a machine does in a second, in this server's seconds
    return { id: q.id, running: q.status === "running", helped, each, gain: each / farEach, ...remainingParts(q, timing, now, helped) };
  };
  const list = queue.map(entry);
  let ti = target.id ? list.findIndex((x) => x.id === target.id) : -1;
  if (ti < 0) { list.push(entry({ ...target, id: "(new run)", status: target.status ?? "queued" })); ti = list.length - 1; }
  const runningNow = list.filter((x) => x.running).length;
  const waiting = list.map((_, i) => i).filter((i) => !list[i].running);
  const pos = waiting.indexOf(ti);
  const ahead = pos < 0 ? 0 : Math.max(0, pos - Math.max(0, c.runs - runningNow) + 1);
  let active = list.map((_, i) => i).filter((i) => list[i].running);
  let qi = 0, t = 0;
  const total = list.reduce((a, x) => a + x.pre + x.cut, 0);
  const dt = Math.max(5, total / 4000);
  while (t < 48 * 3600) {
    while (active.length < c.runs && qi < waiting.length) active.push(waiting[qi++]);
    const cutters = active.filter((i) => list[i].pre <= 0 && list[i].cut > 0);
    // a line: runs still waiting for a place, or no place free at this server's cutter
    const helped = far && (far.always || qi < waiting.length || cutters.length >= c.cutSlots) ? cutters.filter((i) => list[i].helped) : [];
    const away = new Set(far?.always ? helped : helped.slice(helped.length - Math.min(helped.length, Math.max(0, cutters.length - c.cutSlots))));
    const lanes = new Map(helped.map((i) => [i, Math.min(far!.perRun, Math.max(1, Math.ceil(list[i].cut / list[i].each))) - (away.has(i) ? 0 : 1)]));
    const asked = [...lanes.values()].reduce((a, n) => a + n, 0), farShare = asked > 0 ? Math.min(1, far!.slots / asked) : 0;
    const here = cutters.length - away.size, share = here ? Math.min(1, c.cutSlots / here) : 0;
    for (const i of active) { const j = list[i]; if (j.pre > 0) j.pre -= dt; else j.cut -= dt * ((away.has(i) ? 0 : share) + (lanes.get(i) ?? 0) * farShare * j.gain); }
    t += dt;
    if (list[ti].pre <= 0 && list[ti].cut <= 0) return { seconds: Math.round(t), ahead };
    active = active.filter((i) => list[i].pre > 0 || list[i].cut > 0);
  }
  return { seconds: Math.round(t), ahead };
}
/** How many runs this deployment takes on at once and how many cut at once (studio-capacity). */
export const clipsCapacity = (env: Record<string, string | undefined> = process.env) => { const c = capacity(env); return { runs: c.runs, cutSlots: c.cutSlots, far: farHelp(env) }; };
/** The extra machines, or null while nobody has them, they are paused after failures, or the day's safety limit is passed. */
const farHelp = (env: Record<string, string | undefined>): FarHelp | null =>
  !farSetUp(env) || remotePaused() || overDayLimit(env) ? null : { covers: (u) => remoteCutOn(env, u), perRun: remotePerRun(env), slots: remoteSlots(env), always: alwaysFar(env) };

export class ClipsError extends Error { constructor(public code: string, message: string, public status = 400, public retry = false) { super(message); } }

// ---------------------------------------------------------------------------------------------------
// YouTube through ScrapeCreators: listing, transcript, chapters, most replayed
// ---------------------------------------------------------------------------------------------------
export type YtMeta = { id: string | null; url: string; title: string | null; channel: string | null; description: string; seconds: number | null; thumbnail_url: string | null;
  chapters: Array<{ title: string; start: number }>; replay: Array<{ start: number; end: number; score: number }> };
export type Segment = { start: number; end: number; text: string };
export type ClipsDeps = {
  env?: Record<string, string | undefined>; fetch?: typeof fetch; log?: (l: string) => void; plans?: PlanLike[];
  /** whose quote this is (STUDIO_CLIPS_LEAN may name accounts) */ userId?: string | null;
  meta?: (url: string) => Promise<YtMeta>;
  /** yt-dlp's listing of a video (youtubeInfo), when ScrapeCreators cannot answer */
  info?: (url: string) => Promise<any>;
  transcript?: (url: string) => Promise<Segment[] | null>;
  /** speech-to-text: the words (with speakers), and the sounds that are not speech when the service gives them */
  words?: (audio: Buffer) => Promise<TimedWord[] | { words: TimedWord[]; events: AudioEvent[]; language?: string | null }>;
  loudness?: (audio: string, dir: string) => Promise<number[]>;
  extractAudio?: (input: SourceInput, target: string) => Promise<void>;
  choose?: (input: ChooseInput) => Promise<RawMoment[]>;
  cut?: (ctx: CutCtx, m: Moment) => Promise<CutResult>;
  /** the remote cutter's turn at a clip (tests) */ cutFar?: (ctx: CutCtx, m: Moment) => Promise<CutResult>;
  frame?: (input: TrackInput) => Promise<TrackRead[]>;
  download?: (url: string, target: string, maxHeight: number, signal?: AbortSignal, fresh?: boolean) => Promise<void>;
  /** the height in lines of a local video file (ffprobe) */
  lines?: (file: string) => Promise<number>;
  /** where downloaded YouTube videos are kept for reuse (default: a folder in the temp directory) */
  cacheDir?: string;
  /** whether this server can take on another run now (studio-capacity roomForAnother) */
  room?: (env: Record<string, string | undefined>) => Promise<{ ok: boolean; why?: string }>;
  ytAudio?: (url: string, target: string) => Promise<void>;
  /** lean runs (STUDIO_CLIPS_LEAN): the sound alone (resolves with the file), and one stretch of the picture */
  sound?: (url: string, target: string, language: string | null, signal?: AbortSignal, fresh?: boolean) => Promise<string>;
  stretch?: (url: string, start: number, end: number, target: string, o: { maxHeight: number; sharp: boolean; av1?: boolean; signal?: AbortSignal; fresh?: boolean }) => Promise<{ file: string; t0: number; av1?: boolean }>;
  /** whether the server can decode AV1 (tests) */ dav1d?: () => Promise<boolean>;
  /** long runs (studio-clips-long.ts): the sound cut into pieces, the sound heard of one piece, the temp folder's use */
  split?: (file: string, outDir: string, pieceSeconds: number) => Promise<Array<{ file: string; start: number; end: number }>>;
  tmpUsed?: () => Promise<number>;
  soundWaits?: number[];
};
const metaCache = new Map<string, { at: number; meta: YtMeta }>();
async function sc(deps: ClipsDeps, path: string): Promise<any> {
  const env = deps.env ?? process.env, key = env.SCRAPECREATORS_API_KEY;
  if (!key) throw new ClipsError("clips_unavailable", "Reading YouTube is not configured", 503);
  const r = await (deps.fetch ?? fetch)(`https://api.scrapecreators.com${path}`, { headers: { "x-api-key": key, accept: "application/json" }, signal: AbortSignal.timeout(90_000) }).catch(() => null);
  recordEvent({ kind: "vendor", name: "scrapecreators", usd: OVERHEAD.scrapecreators_usd_per_call, props: { path: path.split("?")[0], status: r?.status ?? 0, use: "clips" } });
  if (!r) throw new ClipsError("link_fetch_failed", "YouTube's listing could not be read; try again", 502, true);
  const body = await r.json().catch(() => null);
  noteScrapeCreators(r.status, body, { env, fetch: deps.fetch, where: `a Clips link read (${path.split("?")[0]})` });
  if (r.status === 403) throw new ClipsError("link_no_media", "That video cannot be read (age-restricted or private)", 400);
  if (r.status === 404) throw new ClipsError("link_no_media", "No video was found at that link", 400);
  if (!r.ok) throw new ClipsError("link_fetch_failed", `YouTube's listing could not be read (${r.status})`, 502, r.status >= 500 || r.status === 429);
  return body;
}
/** What a person sees when neither ScrapeCreators nor yt-dlp could read the link: ours, not theirs, and passing. */
export const LINK_READ_DOWN = "Reading YouTube links is briefly unavailable on our side; please try again in a few minutes";
/** ScrapeCreators failed for its own reasons (out of credits, key, its outage, no answer, not configured), not because
 *  of the video: 403 and 404 are about the video and stand. */
const vendorFailure = (e: any) => e instanceof ClipsError && (e.code === "link_fetch_failed" || e.code === "clips_unavailable");
/** yt-dlp's listing (youtubeInfo) in ScrapeCreators' shape, for parseMeta. A live or upcoming stream has no length. */
export function infoToSc(i: any): any {
  const live = i?.live_status === "is_live" || i?.live_status === "is_upcoming";
  return {
    title: i?.title ?? null, channel: { title: i?.channel ?? i?.uploader ?? null }, description: i?.description ?? "",
    lengthSeconds: live ? null : Number(i?.duration) || null, thumbnail: typeof i?.thumbnail === "string" ? i.thumbnail : null,
    chapters: (Array.isArray(i?.chapters) ? i.chapters : []).map((c: any) => ({ title: c?.title, startSeconds: Number(c?.start_time) })),
    // yt-dlp's heatmap is the same "most replayed" curve (0-1 per stretch)
    most_replayed: { markers: (Array.isArray(i?.heatmap) ? i.heatmap : []).map((h: any) => ({ startMillis: Number(h?.start_time) * 1000, durationMillis: (Number(h?.end_time) - Number(h?.start_time)) * 1000, intensityScoreNormalized: Number(h?.value) })) },
  };
}
/** Seconds from "1:02:03", "12:30" or "45". */
export const clockSeconds = (s: string): number => String(s ?? "").split(":").map(Number).reduce((a, b) => a * 60 + (Number.isFinite(b) ? b : 0), 0);
export function parseMeta(url: string, b: any): YtMeta {
  const ms = Number(b?.durationMs ?? (Number(b?.lengthSeconds) * 1000));
  const chapters = (Array.isArray(b?.chapters) ? b.chapters : []).map((c: any) => ({ title: String(c?.title ?? "").slice(0, 80), start: Number.isFinite(Number(c?.startSeconds)) ? Number(c.startSeconds) : clockSeconds(c?.timeDescription) })).filter((c: any) => c.title);
  const markers = Array.isArray(b?.most_replayed?.markers) ? b.most_replayed.markers : [];
  const replay = markers.map((m: any) => ({ start: Number(m?.startMillis) / 1000, end: (Number(m?.startMillis) + Number(m?.durationMillis)) / 1000, score: Number(m?.intensityScoreNormalized) }))
    .filter((m: any) => Number.isFinite(m.start) && Number.isFinite(m.end) && Number.isFinite(m.score));
  return {
    id: youtubeId(url), url, title: b?.title ? String(b.title).slice(0, 160) : null,
    channel: String(b?.channel?.title ?? b?.channel?.handle ?? b?.uploader ?? "").slice(0, 80) || null,
    description: String(b?.description ?? "").slice(0, 1200),
    seconds: ms > 0 ? Math.round(ms / 1000) : null,
    thumbnail_url: typeof b?.thumbnail === "string" ? b.thumbnail : null,
    chapters, replay,
  };
}
export async function youtubeMeta(deps: ClipsDeps, url: string): Promise<YtMeta> {
  const id = youtubeId(url) ?? url;
  const hit = metaCache.get(id);
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit.meta;
  let body: any;
  try { body = await sc(deps, `/v1/youtube/video?url=${encodeURIComponent(url)}&cache_max_age=1d`); }
  catch (e: any) {
    if (!vendorFailure(e)) throw e;
    // ScrapeCreators is out (credits, key, outage): yt-dlp reads the same listing through our proxy
    const log = deps.log ?? ((l: string) => console.log(l));
    log(`[clips] ScrapeCreators could not read ${id} (${String(e?.message ?? e).slice(0, 80)}); yt-dlp instead`);
    try { body = infoToSc(await (deps.info ?? ((x) => youtubeInfo(x, { env: deps.env, fetch: deps.fetch })))(url)); }
    catch (e2: any) {
      if (e2 instanceof LinkError && e2.code === "link_no_media") throw new ClipsError("link_no_media", e2.message, 400);
      log(`[clips] yt-dlp could not read ${id} either: ${String(e2?.message ?? e2).slice(0, 160)}`);
      throw new ClipsError("link_read_down", LINK_READ_DOWN, 503, true);
    }
  }
  const meta = parseMeta(url, body);
  metaCache.set(id, { at: Date.now(), meta });
  if (metaCache.size > 500) metaCache.delete(metaCache.keys().next().value as string);
  return meta;
}
export function parseTranscript(b: any): Segment[] | null {
  const t = Array.isArray(b?.transcript) ? b.transcript : null;
  if (!t || !t.length) return null;
  const segs = t.map((s: any) => ({ start: Number(s?.startMs) / 1000, end: Number(s?.endMs) / 1000, text: String(s?.text ?? "").replace(/\s+/g, " ").trim() }))
    .filter((s: Segment) => Number.isFinite(s.start) && s.text);
  return segs.length ? segs : null;
}
/** YouTube's own captions (only used when the video itself could not be fetched). ScrapeCreators being out counts as
 *  no captions, so the run goes on to fetch and hear the sound instead of failing. */
async function youtubeTranscript(deps: ClipsDeps, url: string): Promise<Segment[] | null> {
  try { return parseTranscript(await sc(deps, `/v1/youtube/video/transcript?url=${encodeURIComponent(url)}&cache_max_age=7d`)); }
  catch (e: any) { if (!vendorFailure(e)) throw e; (deps.log ?? console.log)(`[clips] captions not read (${String(e?.message ?? e).slice(0, 80)})`); return null; }
}

// ---------------------------------------------------------------------------------------------------
// The transcript as numbered lines (a sentence or a breath each), the unit Claude picks by
// ---------------------------------------------------------------------------------------------------
/** A line of the transcript. `opens`/`closes`: whether a clip may start or end on it (a thought starts or ends there). */
export type Line = { i: number; start: number; end: number; text: string; w0?: number; w1?: number; speaker?: string | null;
  opens?: boolean; closes?: boolean; events?: string[]; loud?: number };
const MAX_LINE_WORDS = 28;
const SENTENCE_END = /[.?!…]["')\]]?$/;
/** Caption segments (YouTube) into lines: joined until a sentence ends, a pause, or about 14 words. Auto-captions
 *  overlap in time, so a segment ends where the next begins. */
export function linesFromSegments(segs: Segment[], maxWords = 14): Line[] {
  const out: Line[] = [];
  let cur: { start: number; end: number; parts: string[]; words: number } | null = null;
  const flush = (gap: number) => {
    if (cur && cur.parts.length) {
      const text = cur.parts.join(" ");
      const prev = out[out.length - 1];
      out.push({ i: out.length, start: cur.start, end: cur.end, text, opens: !prev || !!prev.closes, closes: SENTENCE_END.test(text) || gap >= 1 });
    }
    cur = null;
  };
  for (let k = 0; k < segs.length; k++) {
    const s = segs[k], next = segs[k + 1];
    const end = next ? Math.max(s.start, Math.min(s.end || next.start, next.start)) : (s.end || s.start + 2);
    if (cur && s.start - cur.end > 1.5) flush(s.start - cur.end);
    if (!cur) cur = { start: s.start, end, parts: [], words: 0 };
    cur.parts.push(s.text); cur.end = end; cur.words += s.text.split(/\s+/).length;
    // automatic captions carry no punctuation: short lines keep the cut points close to where a thought turns
    if (SENTENCE_END.test(s.text) ? cur.words >= 6 : cur.words >= maxWords) flush(next ? next.start - end : 9);
  }
  flush(9);
  return out;
}
/** Timed words (speech-to-text) into lines, split at a sentence's end, a pause of 0.7 s, a new speaker, or 28 words.
 *  A line closes a thought when it ends a sentence with a breath (0.25 s) or a new speaker after it; it opens one when
 *  the line before closed one, after a long pause, or on a new speaker. */
export function linesFromWords(words: TimedWord[]): Line[] {
  const out: Line[] = [];
  let a = 0;
  for (let k = 0; k < words.length; k++) {
    const w = words[k], next = words[k + 1];
    const n = k - a + 1;
    const newSpeaker = !!(next && next.speaker && w.speaker && next.speaker !== w.speaker);
    const gap = next ? next.start - w.end : 9;
    const end = !next || SENTENCE_END.test(w.text) && n >= 4 || gap > 0.7 || newSpeaker || n >= MAX_LINE_WORDS;
    if (end) {
      const prev = out[out.length - 1];
      const prevGap = a > 0 ? words[a].start - words[a - 1].end : 9;
      const prevSpeaker = a > 0 ? words[a - 1].speaker : null;
      out.push({ i: out.length, start: words[a].start, end: w.end, text: words.slice(a, k + 1).map((x) => x.text).join(" ").replace(/\s+([,.?!…])/g, "$1"), w0: a, w1: k, speaker: w.speaker ?? null,
        opens: !prev || !!prev.closes || prevGap >= 0.9 || (!!prevSpeaker && !!words[a].speaker && prevSpeaker !== words[a].speaker),
        closes: !next || (SENTENCE_END.test(w.text) && (gap >= 0.25 || newSpeaker)) || gap >= 0.9 });
      a = k + 1;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------
// Signals: sounds that are not speech (laughter, applause) and loudness (shouting, hype, a crowd)
// ---------------------------------------------------------------------------------------------------
/** The loudness of every second (RMS dB), from the mono sound file: one ffmpeg pass, about a second per hour of audio. */
export async function loudnessTrack(audio: string, dir: string): Promise<number[]> {
  const out = join(dir, "loudness.txt");
  await ffmpeg(["-v", "error", "-nostdin", "-i", audio, "-af", `aresample=16000,asetnsamples=n=16000:p=0,astats=metadata=1:reset=1,ametadata=mode=print:key=lavfi.astats.Overall.RMS_level:file=${out}`, "-f", "null", "-"], { timeoutMs: 20 * 60_000 });
  return parseLoudness(await readFile(out, "utf8"));
}
export const parseLoudness = (text: string): number[] => [...text.matchAll(/RMS_level=(-?[0-9.]+|-inf|inf|nan)/gi)].map((m) => { const v = Number(m[1]); return Number.isFinite(v) ? Math.max(-90, v) : -90; });
/** How much louder each second is than the five minutes around it (dB, 0 for silence): mics, rooms and voices differ, so
 *  only the local jump means "something happened". */
export function loudnessExcess(rms: number[]): number[] {
  const n = rms.length, voiced = (v: number) => v > -55;
  const base: number[] = [];
  for (let c = 0; c < n; c += 10) {
    const w = rms.slice(Math.max(0, c - 150), Math.min(n, c + 150)).filter(voiced).sort((x, y) => x - y);
    base.push(w.length ? w[Math.floor(w.length / 2)] : -40);
  }
  return rms.map((v, i) => (voiced(v) ? Math.max(0, v - base[Math.min(base.length - 1, Math.round(i / 10))]) : 0));
}
/** The loudest stretches (8 s each, at least 4 dB over their surroundings), loudest first, never overlapping. */
export function loudPeaks(excess: number[], max = 40): Array<{ start: number; end: number; db: number }> {
  const span = 8, cands: Array<{ start: number; end: number; db: number }> = [];
  for (let s = 0; s + span <= excess.length; s += 2) {
    const db = excess.slice(s, s + span).reduce((a, b) => a + b, 0) / span;
    if (db >= 4) cands.push({ start: s, end: s + span, db: Math.round(db * 10) / 10 });
  }
  cands.sort((a, b) => b.db - a.db);
  const kept: typeof cands = [];
  for (const c of cands) { if (!kept.some((k) => c.start < k.end && k.start < c.end)) kept.push(c); if (kept.length >= max) break; }
  return kept;
}
/** Puts the signals on the lines: each sound event on the line it follows or overlaps, each line's loudness. */
export function annotateLines(lines: Line[], events: AudioEvent[], excess: number[] | null): Line[] {
  const out = lines.map((l) => ({ ...l, events: [] as string[] }));
  for (const e of events) {
    let k = out.findIndex((l, j) => e.start < (out[j + 1]?.start ?? Infinity));
    if (k < 0) k = out.length - 1;
    if (k >= 0 && out[k].events!.length < 3 && !out[k].events!.includes(e.text)) out[k].events!.push(e.text);
  }
  if (excess && excess.length) for (const l of out) {
    const a = Math.max(0, Math.floor(l.start)), b = Math.min(excess.length, Math.ceil(l.end));
    if (b > a) l.loud = Math.round(excess.slice(a, b).reduce((x, y) => x + y, 0) / (b - a));
  }
  return out;
}

const mmss = (s: number) => { const t = Math.max(0, Math.round(s)); const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), x = t % 60; return h ? `${h}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}` : `${m}:${String(x).padStart(2, "0")}`; };
/** Windows of about 40 minutes (with 90 s of overlap so a moment on a seam is seen whole), each one Claude call. */
export function windows(lines: Line[], span = 2400, overlap = 90): Line[][] {
  if (!lines.length) return [];
  const out: Line[][] = [];
  let from = lines[0].start;
  const last = lines[lines.length - 1].end;
  while (from < last) {
    // a short last stretch (under 10 minutes) joins this window rather than costing a call of its own
    const to = last - (from + span) < 600 ? last + 1 : from + span;
    const w = lines.filter((l) => l.end > from && l.start < to);
    if (w.length) out.push(w);
    if (to >= last) break;
    from = to - overlap;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------
// Choosing: Claude reads the transcript with its signals and returns the moments that stand out
// ---------------------------------------------------------------------------------------------------
export type ChooseInput = { lines: Line[]; meta: { title: string | null; channel: string | null; description: string; chapters: YtMeta["chapters"]; replay: YtMeta["replay"] };
  length: ClipLength; wanted: number; peaks?: Array<{ start: number; end: number; db: number }>;
  /** a second look at the stretches the first pass left out: the best of what is there, still only moments that work */ second?: boolean };
export type RawMoment = { start_line: number; end_line: number; title: string; hook: string; why: string; score: number; tags: string[] };
export const CHOOSE_SYSTEM = `You are the best short-form video editor alive. From a long video (a podcast, interview, talk, stream, vlog, lecture or show) you pull the moments that make a stranger stop scrolling on TikTok, Reels and Shorts. You are bold and picky: a feed is merciless, so a clip must be a highlight, never filler.

What stands out (look for these first):
- Peaks of reaction: the audience laughs, applauds, gasps, cheers, says "ooh" (marked in the transcript like [laughter] or [applause]); a speaker who suddenly gets loud (marked like ⟪+8 dB⟫); for streams and gaming, the hype, the shouting, a win, a fail, a clutch, a rage moment.
- Stretches viewers replayed most on YouTube (listed when known).
- A bold or controversial claim, a hot take, a confession, a surprising number or fact, a strong disagreement.
- A story with a turn and a punchline, a joke that lands, an emotional or vulnerable beat, a reveal, practical advice someone would save or share.

A moment qualifies only if ALL of these hold:
- It stands alone: someone who saw nothing else understands it. No "as I said", no "he" or "it" pointing at something earlier, no setup that happens outside the clip.
- Its first line hooks within 3 seconds: a claim, a question, a number, a conflict, a story's opening. It starts where a thought starts: never on filler ("so", "um", "yeah", "and", "but"), a greeting, or mid-sentence.
- It has a payoff (an answer, a punchline, a lesson, a reveal, an emotional beat) and it ENDS RIGHT AFTER IT: on the line where the payoff lands, plus the line with the laugh or applause it earned. Never end on a line after which the same speaker keeps going with the same thought; never end mid-thought. A clip that ends naturally feels finished.
- It is substantive: not small talk, ads, sponsor reads, housekeeping, intros or outros.

Score 0-100 for how likely it is to hold a stranger: hook 30%, payoff 25%, standout energy or reaction 20%, standalone clarity 15%, novelty 10%. Be strict: 90+ is exceptional, 75 strong, 60 usable. Never return anything under 60. Fewer great clips beat more average ones: return only moments that truly stand out, up to the number asked for.

Length: the goal range is given. It is a goal, not a rule: a great moment may run a little shorter or longer to start and end naturally, but always inside the absolute range. Moments must not overlap. Use the line numbers exactly as given (L12 is line 12); start_line is the clip's first line and end_line its last, inclusive.

For each moment write: title (a specific, curiosity-driven headline under 60 characters, in the video's language, no hashtags, no lies), hook (the first spoken line, quoted or tightened, under 100 characters), why (under 15 words: why it stands out), tags (1 to 3 lowercase topic words).`;
export const CHOOSE_SCHEMA = {
  type: "object", additionalProperties: false, required: ["clips"],
  properties: { clips: { type: "array", items: { type: "object", additionalProperties: false, required: ["start_line", "end_line", "title", "hook", "why", "score", "tags"],
    properties: { start_line: { type: "integer" }, end_line: { type: "integer" }, title: { type: "string" }, hook: { type: "string" }, why: { type: "string" }, score: { type: "integer" }, tags: { type: "array", items: { type: "string" } } } } } },
};
/** The length rule in words, for the chooser. */
export function lengthWords(length: ClipLength): string {
  const l = CLIP_LENGTHS[length];
  if (length === "minute") return `Every clip MUST run at least ${l.min} seconds: these are for TikTok's Creator Rewards, which pays only for videos over one minute. Aim for ${l.low} to ${l.high} seconds (as close to ${l.low} as the moment allows), never under ${l.min}, and at most ${l.max} only to finish the payoff. Pick moments that hold attention for a full minute: a story, an argument, a build-up and its payoff.`;
  return `Goal: ${l.low} to ${l.high} seconds (about ${l.target}). Absolute range: ${l.min} to ${l.max} seconds.`;
}
export function chooseMessage(input: ChooseInput): string {
  const from = input.lines[0]?.start ?? 0, to = input.lines[input.lines.length - 1]?.end ?? 0;
  const chapters = input.meta.chapters.filter((c) => c.start >= from - 1 && c.start < to);
  // the heatmap's first bucket is always hot (everyone starts at 0:00); peaks are what viewers went back to
  const replays = input.meta.replay.filter((r) => r.start > 0 && r.end > from && r.start < to && r.score >= 0.45).sort((a, b) => b.score - a.score).slice(0, 8);
  const loud = (input.peaks ?? []).filter((p) => p.end > from && p.start < to).slice(0, 12);
  const head = [
    input.meta.title ? `Video: ${input.meta.title}${input.meta.channel ? ` (${input.meta.channel})` : ""}` : null,
    input.meta.description ? `Description: ${input.meta.description.replace(/\s+/g, " ").slice(0, 600)}` : null,
    chapters.length ? `Chapters: ${chapters.map((c) => `${mmss(c.start)} ${c.title}`).join("; ")}` : null,
    replays.length ? `Viewers replayed these stretches most (a strong signal, not a rule): ${replays.map((p) => `${mmss(p.start)}-${mmss(p.end)}`).join(", ")}` : null,
    loud.length ? `Loudest stretches against their surroundings (shouting, cheering, big reactions; a signal, not a rule): ${loud.map((p) => `${mmss(p.start)} (+${Math.round(p.db)} dB)`).join(", ")}` : null,
    `Clip length. ${lengthWords(input.length)}`,
    input.second ? `This is a second look at the stretches a first pass left out (the strongest moments are already taken). Find the next strongest ${input.wanted} moments here that still meet every rule and score 60 or more; return fewer if fewer do.` : `This part runs ${mmss(from)} to ${mmss(to)}. Return up to ${input.wanted} moments, only ones that truly stand out.`,
  ].filter(Boolean).join("\n");
  const body = input.lines.map((l) => `L${l.i} [${mmss(l.start)}]${l.speaker ? ` ${l.speaker}:` : ""} ${l.text}${(l.events ?? []).map((e) => ` [${e}]`).join("")}${(l.loud ?? 0) >= 5 ? ` ⟪+${l.loud} dB⟫` : ""}`).join("\n");
  return `${head}\n\nTranscript (Lnn [time] speaker: words):\n${body}`;
}
/** One structured Claude call; 429 and 5xx are retried twice with a pause. */
export async function claudeJson(deps: ClipsDeps, body: Record<string, any>, feature: string, userId?: string): Promise<any> {
  const env = deps.env ?? process.env, key = env.ANTHROPIC_API_KEY;
  if (!key) throw new ClipsError("clips_unavailable", "Choosing clips is not configured", 503);
  for (let attempt = 0; ; attempt++) {
    const r = await (deps.fetch ?? fetch)("https://api.anthropic.com/v1/messages", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(600_000),
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: claudeBody(body),
    }).catch(() => null);
    if (r && r.ok) {
      const out: any = await r.json();
      logClaudeCost(deps.log, feature, String(out?.model ?? body.model), out?.usage, userId);
      if (out?.stop_reason === "refusal") throw new ClipsError("clips_refused", "The video could not be read for clips", 422);
      const text = (out?.content ?? []).filter((b: any) => b?.type === "text").map((b: any) => b.text).join("");
      try { return JSON.parse(text); } catch { throw new ClipsError("clips_choose_failed", "The clip list came back unreadable", 502, true); }
    }
    const status = r?.status ?? 0;
    if (attempt < 2 && (status === 0 || status === 429 || status >= 500)) { await new Promise((res) => setTimeout(res, 4000 * (attempt + 1))); continue; }
    const text = r ? await r.text().catch(() => "") : "no answer";
    throw new ClipsError("clips_choose_failed", `Claude ${status}: ${text.slice(0, 160)}`, 502, status === 0 || status === 429 || status >= 500);
  }
}
export async function chooseWithClaude(deps: ClipsDeps, input: ChooseInput, userId?: string): Promise<RawMoment[]> {
  const env = deps.env ?? process.env;
  const out = await claudeJson(deps, {
    model: env.STUDIO_CLIPS_MODEL || "claude-opus-5-5", max_tokens: 32000, system: CHOOSE_SYSTEM,
    output_config: { effort: env.STUDIO_CLIPS_EFFORT || "high", format: { type: "json_schema", schema: CHOOSE_SCHEMA } },
    messages: [{ role: "user", content: chooseMessage(input) }],
  }, "clips_choose", userId);
  return Array.isArray(out?.clips) ? out.clips : [];
}

// ---------------------------------------------------------------------------------------------------
// From Claude's picks to clean cuts: where thoughts start and end, inside the length range, no overlaps, best first
// ---------------------------------------------------------------------------------------------------
/** What was said in a clip, by whom and when (absolute seconds), for framing on the speaker. */
export type Speech = [start: number, end: number, speaker: string | null, text: string];
export type Moment = { rank: number; start: number; end: number; title: string; hook: string; why: string; score: number; tags: string[]; transcript: string; speech?: Speech[];
  /** Live Clips' verifier (studio-live-clips.ts): the words for the screen in the first two seconds, a caption to post with, the six grades, the loudest second (absolute) for the punch-in */
  hook_line?: string; caption?: string; grades?: Record<string, number>; punch?: number;
  /** every word with its time (absolute seconds), for captions; only when the words were heard (not YouTube's captions) */
  words?: Array<[string, number, number, string | null]> };
export function finalizeMoments(raw: RawMoment[], lines: Line[], words: TimedWord[] | null, length: ClipLength, cap: number, minScore = CLIP_LIMITS.min_score, events: AudioEvent[] = []): Moment[] {
  const len = CLIP_LENGTHS[length];
  const L = [...lines].sort((a, b) => a.i - b.i);
  const pos = new Map(L.map((l, k) => [l.i, k]));
  // without punctuation or pauses (some captions) every line may start or end a clip
  const marked = L.some((l) => l.closes);
  const opens = (k: number) => k === 0 || !marked || !!L[k].opens;
  const closes = (k: number) => k === L.length - 1 || !marked || !!L[k].closes;
  const span = (a: number, b: number) => L[b].end - L[a].start;
  /** The cut's times: just before the first word (never into the word before) to just after the last (never into the next),
   *  and on past a laugh or applause that follows the payoff. */
  const times = (s: number, e: number) => {
    let start = L[s].start, end = L[e].end, nextStart = L[e + 1]?.start ?? Infinity;
    if (words && L[s].w0 != null && L[e].w1 != null) {
      const w0 = L[s].w0!, w1 = L[e].w1!;
      const prevEnd = w0 > 0 ? words[w0 - 1].end : 0;
      nextStart = w1 + 1 < words.length ? words[w1 + 1].start : words[w1].end + 1.5;
      start = Math.max(prevEnd + 0.03, words[w0].start - 0.15);
      end = Math.max(words[w1].end, Math.min(nextStart - 0.06, words[w1].end + 0.45));
    } else end = Math.max(end, Math.min(end + 0.25, nextStart - 0.05));
    const last = words && L[e].w1 != null ? words[L[e].w1!].end : L[e].end;
    for (const ev of events) if (ev.start >= last - 0.6 && ev.start <= last + 1.2) end = Math.max(end, Math.min(ev.end + 0.35, nextStart - 0.06, start + len.max));
    return { start: Math.max(0, start), end };
  };
  const cand: Moment[] = [];
  for (const r of raw) {
    const score = Math.round(Number(r?.score));
    if (!(score >= minScore)) continue;
    let s = pos.get(Number(r?.start_line)), e = pos.get(Number(r?.end_line));
    if (s == null || e == null) continue;
    if (e < s) [s, e] = [e, s];
    // 1. start where a thought starts: back over at most two lines
    if (!opens(s)) for (let k = s - 1; k >= Math.max(0, s - 2); k--) if (opens(k) && span(k, e) <= len.max) { s = k; break; }
    // 2. end where a thought ends: on through at most three lines (the speaker finishing), else back to one
    if (!closes(e)) {
      let f = -1;
      for (let k = e + 1; k <= Math.min(L.length - 1, e + 3); k++) if (closes(k) && span(s, k) <= len.max) { f = k; break; }
      if (f < 0) for (let k = e - 1; k > s; k--) if (closes(k) && span(s, k) >= len.min) { f = k; break; }
      if (f >= 0) e = f;
    }
    // 3. the absolute range: too short grows to the next ends of thoughts (then earlier starts); too long is cut back
    while (span(s, e) < len.min) {
      let f = -1;
      for (let k = e + 1; k < L.length && span(s, k) <= len.max; k++) if (closes(k)) { f = k; break; }
      if (f < 0) break;
      e = f;
    }
    if (span(s, e) < len.min) for (let k = s - 1; k >= 0 && span(k, e) <= len.max; k--) if (opens(k) && span(k, e) >= len.min) { s = k; break; }
    if (span(s, e) > len.max) {
      let f = -1;
      for (let k = e - 1; k > s; k--) if (closes(k) && span(s, k) <= len.max && span(s, k) >= len.min) { f = k; break; }
      if (f >= 0) e = f;
      else for (let k = s + 1; k < e; k++) if (opens(k) && span(k, e) <= len.max && span(k, e) >= len.min) { s = k; break; }
    }
    let t = times(s, e);
    // the minute rule is absolute: a clip that would land under it grows to the next end of a thought, or is dropped
    while (t.end - t.start < len.min && length === "minute") {
      let f = -1;
      for (let k = e + 1; k < L.length && span(s, k) <= len.max; k++) if (closes(k)) { f = k; break; }
      if (f < 0) break;
      e = f; t = times(s, e);
    }
    const d = t.end - t.start;
    if (length === "minute" ? d < len.min || d > len.max + 2 : d < len.min - 3 || d > len.max + 3) continue;
    const text = L.slice(s, e + 1).map((l) => l.text).join(" ");
    const speech: Speech[] = words && L[s].w0 != null && L[e].w1 != null ? speechOf(words.slice(L[s].w0!, L[e].w1! + 1)) : L.slice(s, e + 1).map((l) => [round2(l.start), round2(l.end), l.speaker ?? null, l.text.slice(0, 200)]);
    cand.push({ rank: 0, start: round2(t.start), end: round2(t.end), title: clean(r.title, 80) || clean(text, 60), hook: clean(r.hook, 140), why: clean(r.why, 120), score: Math.min(100, score), tags: (Array.isArray(r.tags) ? r.tags : []).map((x) => clean(x, 24).toLowerCase()).filter(Boolean).slice(0, 3), transcript: text.slice(0, 2000), speech,
      ...(words && L[s].w0 != null && L[e].w1 != null ? { words: words.slice(L[s].w0!, L[e].w1! + 1).map((x) => [x.text, round2(x.start), round2(x.end), x.speaker ?? null] as [string, number, number, string | null]) } : {}) });
  }
  cand.sort((a, b) => b.score - a.score || a.start - b.start);
  const kept: Moment[] = [];
  for (const m of cand) {
    const clash = kept.some((k) => Math.min(k.end, m.end) - Math.max(k.start, m.start) > 0.25 * Math.min(k.end - k.start, m.end - m.start));
    if (!clash) kept.push(m);
    if (kept.length >= cap) break;
  }
  return kept.map((m, k) => ({ ...m, rank: k + 1 }));
}
/** Words into short runs of one speaker (up to 12 words), for the framing model. */
function speechOf(words: TimedWord[]): Speech[] {
  const out: Speech[] = [];
  for (const w of words) {
    const last = out[out.length - 1];
    if (last && last[2] === (w.speaker ?? null) && w.start - last[1] < 0.8 && last[3].split(" ").length < 12) { last[1] = round2(w.end); last[3] += ` ${w.text}`; }
    else out.push([round2(w.start), round2(w.end), w.speaker ?? null, w.text]);
  }
  return out;
}
const round2 = (x: number) => Math.round(x * 100) / 100;
const clean = (s: unknown, n: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

// ---------------------------------------------------------------------------------------------------
// Media: where the source is read from, and the commands
// ---------------------------------------------------------------------------------------------------
/** How ffmpeg reaches the source: one file (an upload's signed address) or YouTube's separate picture and sound. */
export type SourceInput = { video: string; audio: string | null; proxy: string | null; width: number; height: number; fps: number | null;
  /** the picture file starts this many seconds into the video (a stretch fetched on its own, STUDIO_CLIPS_LEAN): its
   *  seek is that much shorter; the sound (the whole track) seeks to the time itself */ offset?: number;
  /** the sound file starts this many seconds into the video (a long run's piece of the sound; an .ffconcat list when the
   *  clip crosses two pieces) */ audioOffset?: number;
  /** files made for this one clip, removed once it is cut */ cleanup?: string[] };
export function inputArgs(src: SourceInput, start: number | null, seconds: number | null): string[] {
  const seek = (s: number | null) => (s != null && s > 0 ? ["-ss", s.toFixed(3)] : []);
  const net = (u: string) => (/^https?:/.test(u) ? ["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5", "-rw_timeout", "30000000"] : []);
  const proxy = src.proxy && /^https?:\/\//.test(src.proxy) ? ["-http_proxy", src.proxy] : [];
  const args = [...seek(start != null ? start - (src.offset ?? 0) : null), ...net(src.video), ...proxy, "-i", src.video];
  if (src.audio) args.push(...seek(start != null ? start - (src.audioOffset ?? 0) : null), ...(src.audio.endsWith(".ffconcat") ? ["-f", "concat", "-safe", "0"] : [...net(src.audio), ...proxy]), "-i", src.audio);
  if (seconds != null) args.push("-t", seconds.toFixed(3));
  args.push("-map", "0:v:0", "-map", src.audio ? "1:a:0" : "0:a:0?");
  return args;
}
/** The clip's piece of the sound alone, from exactly `start` (what the remote cutter is handed). */
export function soundArgs(src: SourceInput, start: number, seconds: number): string[] {
  const at = start - (src.audioOffset ?? 0);
  return [...(at > 0 ? ["-ss", at.toFixed(3)] : []), ...(src.audio!.endsWith(".ffconcat") ? ["-f", "concat", "-safe", "0"] : []), "-i", src.audio!, "-t", seconds.toFixed(3), "-map", "0:a:0", "-vn"];
}
/** ffmpeg below the web server (nice 5 in the cutter, 15 otherwise: niceFor), with the tail of its complaints kept for the log. */
export function ffmpeg(args: string[], o: { timeoutMs?: number; proxy?: string | null; bin?: string } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const bin = o.bin ?? "ffmpeg";
    const nice = process.platform === "linux";
    const env = { ...process.env, ...(o.proxy && /^https?:\/\//.test(o.proxy) ? { http_proxy: o.proxy, https_proxy: o.proxy } : {}) };
    // (5 inside the cutter, 15 for everything else: niceFor, studio-capacity.ts)
    const child = nice ? spawn("nice", ["-n", String(niceFor()), bin, ...args], { stdio: ["ignore", "pipe", "pipe"], env }) : spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"], env });
    let err = "", killed = false;
    const timer = setTimeout(() => { killed = true; child.kill("SIGKILL"); }, o.timeoutMs ?? 300_000);
    child.stdout.on("data", () => undefined);
    child.stderr.on("data", (b) => { err += b.toString(); if (err.length > 200_000) err = err.slice(-100_000); });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (killed) reject(new ClipsError("clip_media_timeout", "the video took too long to read", 502, true));
      else if (code !== 0) reject(new ClipsError(/403|Forbidden/i.test(err) ? "clip_source_refused" : "clip_media_failed", err.replace(/\s+/g, " ").trim().slice(-300) || "ffmpeg failed", 502, true));
      else resolve(err);
    });
  });
}
export async function defaultExtractAudio(src: SourceInput, target: string) {
  // the sound only, mono 16 kHz at 32 kb/s: two hours is 29 MB, plenty for speech-to-text
  const args = ["-v", "error", "-nostdin", "-y", ...(src.audio ? ["-i", src.audio] : ["-i", src.video]), "-vn", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", "32k", target];
  await ffmpeg(args, { timeoutMs: 40 * 60_000, proxy: src.proxy });
}

// ---------------------------------------------------------------------------------------------------
// Framing: who is talking, where their face is, a still every second; the crop follows them
// ---------------------------------------------------------------------------------------------------
export type Layout = "person" | "screen" | "none";
export type TrackRead = { layout: Layout; x: number; speaker_visible: boolean };
export type TrackInput = { frames: Array<{ t: number; jpg: Buffer }>; speech: Speech[]; userId?: string; /** a paragraph added to the instructions (CutCtx.framingHint) */ hint?: string | null };
export const TRACK_SCHEMA = {
  type: "object", additionalProperties: false, required: ["frames"],
  properties: { frames: { type: "array", items: { type: "object", additionalProperties: false, required: ["n", "layout", "x", "speaker_visible"],
    properties: { n: { type: "integer" }, layout: { type: "string", enum: ["person", "screen", "none"] }, x: { type: "number" }, speaker_visible: { type: "boolean" } } } } },
};
export const TRACK_PROMPT = `You are framing a vertical 9:16 crop of a horizontal video. The crop shows about a third of the picture's width and its full height. Above are frames from one clip, a second or so apart, each with its time; below is what is said when, with speaker labels from the audio (S1, S2... are voices, not positions).

For every frame, decide what the crop shows:
- layout "person": centre on a person; x is the horizontal centre of that person's face, from 0 (left edge) to 1 (right edge). Choose the person who is SPEAKING at that frame's time. Work it out from the transcript's times and voices, mouths, gestures, and who the others look at; once you know which person a voice belongs to, keep it for the whole clip. Follow them as they move or walk across the picture: x must be where their face is in THAT frame. If the speaker is not in the frame (a cutaway to a listener or the audience), centre on the most prominent face and set speaker_visible false.
- layout "screen": slides, a screen recording, a game, a chart or text fill the frame and matter more than any face (a streamer's small facecam over gameplay counts as screen).
- layout "none": no person to centre on: an empty set, scenery, a logo, a black frame, or a crowd with no single subject.
Never centre on a wall, a background or empty space. Answer for every frame, in order, using its number.`;
export async function readTrack(deps: ClipsDeps, input: TrackInput): Promise<TrackRead[]> {
  if (!input.frames.length) return [];
  const env = deps.env ?? process.env;
  const said = input.speech.map(([a, b, who, text]) => `${a.toFixed(1)}-${b.toFixed(1)} s ${who ?? "?"}: ${text}`).join("\n").slice(0, 12_000);
  const out = await claudeJson(deps, {
    model: env.STUDIO_CLIPS_FRAME_MODEL || FRAME_MODEL, max_tokens: 8000,
    output_config: { effort: "low", format: { type: "json_schema", schema: TRACK_SCHEMA } },
    messages: [{ role: "user", content: [
      ...input.frames.flatMap((f, k) => [{ type: "text", text: `Frame ${k + 1} at ${f.t.toFixed(1)} s:` }, { type: "image", source: { type: "base64", media_type: "image/jpeg", data: f.jpg.toString("base64") } }]),
      { type: "text", text: `${TRACK_PROMPT}${input.hint ? `\n\n${input.hint}` : ""}\n\nWhat is said (seconds from the clip's start):\n${said || "(no speech)"}` },
    ] }],
  }, "clips_frame", input.userId);
  const list: any[] = Array.isArray(out?.frames) ? out.frames : [];
  return input.frames.map((_, k) => {
    const f = list.find((x) => Number(x?.n) === k + 1) ?? list[k];
    const layout: Layout = ["person", "screen", "none"].includes(f?.layout) ? f.layout : "none";
    const x = Number(f?.x);
    return { layout, x: Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0.5, speaker_visible: f?.speaker_visible !== false };
  });
}
/** Shots from cut times: short slivers (under 0.8 s) folded into a neighbour, at most `max` shots (the shortest merged). */
export function shotsFrom(cuts: number[], duration: number, max = 8): Array<{ start: number; end: number }> {
  const pts = [0, ...cuts.filter((c) => c > 0.05 && c < duration - 0.05).sort((a, b) => a - b), duration];
  let shots = pts.slice(0, -1).map((s, k) => ({ start: s, end: pts[k + 1] }));
  // a sliver joins the shot after it (it is usually that shot's first frames), or the one before at the end
  const merge = (k: number) => { const j = k + 1 < shots.length ? k + 1 : k - 1; const a = Math.min(k, j), b = Math.max(k, j); shots.splice(a, 2, { start: shots[a].start, end: shots[b].end }); };
  for (let k = 0; k < shots.length && shots.length > 1;) { if (shots[k].end - shots[k].start < 0.8) { merge(k); k = 0; } else k++; }
  while (shots.length > max) { let k = 0; shots.forEach((s, j) => { if (s.end - s.start < shots[k].end - shots[k].start) k = j; }); merge(k); }
  if (!shots.length) shots = [{ start: 0, end: duration }];
  return shots;
}
/** When to look: a still every second (fewer on long clips, at most ~90 in all), plus one just after every camera cut. */
export function sampleTimes(duration: number, cuts: number[], max = 90): number[] {
  const after = cuts.filter((c) => c > 0.1 && c < duration - 0.3).map((c) => c + 0.2);
  const step = Math.max(1, (duration - 0.4) / Math.max(1, max - after.length - 1));
  const regular: number[] = [];
  for (let t = 0.3; t < duration - 0.15; t += step) regular.push(t);
  const all = [...after, ...regular.filter((t) => !after.some((a) => Math.abs(a - t) < 0.4))].sort((a, b) => a - b);
  return all.slice(0, max).map(round2);
}
/** A stretch of the clip's framing: a crop whose centre moves from x0 to x1 (a fraction of the width), or the whole
 *  picture on a blurred fill. */
export type Seg = { start: number; end: number; mode: "crop" | "fit"; x0: number; x1: number };
/** The camera path from what was seen every second. Per shot: the person is followed (a held frame while they stay near
 *  the centre, a pan as they move, a cut when the crop jumps to another person: at the moment the voice changes when it
 *  does); a stretch with nobody to frame shows the whole picture; flickers under 1.5 s are smoothed away. */
export function trackPath(samples: Array<{ t: number } & TrackRead>, cuts: number[], duration: number, switches: number[] = []): Seg[] {
  if (!samples.length) return [{ start: 0, end: duration, mode: "fit", x0: 0.5, x1: 0.5 }];
  const shots = shotsFrom(cuts, duration, 60);
  const out: Seg[] = [];
  for (const shot of shots) {
    let pts = samples.filter((p) => p.t >= shot.start && p.t < shot.end).map((p) => ({ t: p.t, mode: (p.layout === "person" ? "crop" : "fit") as Seg["mode"], x: p.x }));
    if (!pts.length) {
      const near = samples.reduce((a, b) => (Math.abs(b.t - (shot.start + shot.end) / 2) < Math.abs(a.t - (shot.start + shot.end) / 2) ? b : a));
      pts = [{ t: (shot.start + shot.end) / 2, mode: near.layout === "person" ? "crop" : "fit", x: near.x }];
    }
    // a run of one mode shorter than 1.5 s between two runs of the other takes the other
    for (let k = 1; k < pts.length - 1; k++) {
      if (pts[k].mode === pts[k - 1].mode) continue;
      let j = k; while (j + 1 < pts.length && pts[j + 1].mode === pts[k].mode) j++;
      if (j + 1 < pts.length && pts[j + 1].mode === pts[k - 1].mode && pts[j + 1].t - pts[k].t < 1.5) for (let q = k; q <= j; q++) pts[q] = { ...pts[q], mode: pts[k - 1].mode, x: pts[k - 1].x };
    }
    // one odd reading (the wrong face for a second) is outvoted by its neighbours
    const xs = pts.map((p) => p.x);
    for (let k = 1; k < pts.length - 1; k++) if (pts[k - 1].mode === "crop" && pts[k].mode === "crop" && pts[k + 1].mode === "crop") pts[k].x = [xs[k - 1], xs[k], xs[k + 1]].sort((a, b) => a - b)[1];
    // hold still while the face stays near the centre; pan when it moves; cut when it jumps to someone else
    const jump: boolean[] = pts.map(() => false);
    let cam = pts[0].x;
    for (let k = 0; k < pts.length; k++) {
      if (pts[k].mode !== "crop") continue;
      const d = pts[k].x - cam;
      if (k > 0 && pts[k - 1].mode === "crop" && Math.abs(d) > 0.22) jump[k] = true;
      if (Math.abs(d) < 0.05 && k > 0 && pts[k - 1].mode === "crop") pts[k].x = cam; else cam = pts[k].x;
    }
    const hold = (a: number, b: number, p: { mode: Seg["mode"]; x: number }) => { if (b - a > 0.001) out.push({ start: a, end: b, mode: p.mode, x0: p.x, x1: p.x }); };
    hold(shot.start, pts[0].t, pts[0]);
    for (let k = 0; k + 1 < pts.length; k++) {
      const p = pts[k], q = pts[k + 1];
      if (p.mode === "crop" && q.mode === "crop" && !jump[k + 1]) { out.push({ start: p.t, end: q.t, mode: "crop", x0: p.x, x1: q.x }); continue; }
      // a change of person or of mode: at the moment the voice changes, if it does between the two looks
      const sw = switches.find((t) => t > p.t + 0.05 && t < q.t - 0.05);
      const at = sw ?? (p.t + q.t) / 2;
      hold(p.t, at, p); hold(at, q.t, q);
    }
    hold(pts[pts.length - 1].t, shot.end, pts[pts.length - 1]);
  }
  // join neighbours that are one held frame, and drop the points a straight pan passes through anyway
  const merged: Seg[] = [];
  for (const g of out) {
    const m = merged[merged.length - 1];
    const lineUp = m && m.mode === g.mode && Math.abs(m.x1 - g.x0) < 1e-6 && (g.mode === "fit" || Math.abs(((m.x1 - m.x0) / (m.end - m.start)) - ((g.x1 - g.x0) / (g.end - g.start))) < 0.01);
    if (lineUp && Math.abs(m.end - g.start) < 1e-6) { m.end = g.end; m.x1 = g.x1; } else merged.push({ ...g });
  }
  return merged.map((g) => ({ ...g, start: round3(g.start), end: round3(g.end), x0: round3(g.x0), x1: round3(g.x1) }));
}
const round3 = (x: number) => Math.round(x * 1000) / 1000;
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
/** An ffmpeg expression of t that picks segment k's value, as a balanced tree of ifs (ffmpeg allows ~100 levels of nesting). */
function pick(segs: Seg[], value: (g: Seg) => string, a = 0, b = segs.length - 1): string {
  if (a === b) return value(segs[a]);
  const m = Math.floor((a + b) / 2);
  return `if(lt(t,${segs[m].end.toFixed(3)}),${pick(segs, value, a, m)},${pick(segs, value, m + 1, b)})`;
}
/** The ffmpeg filter graph for one clip, from [0:v] to [v]. Vertical: 720x1280 by a moving crop, a blurred fill, or both
 *  by stretch. Original: the source's shape, at most 1280 on the long side. Frame rate capped at 30. */
export function buildClipFilter(p: { w: number; h: number; format: ClipFormat; segs: Seg[]; fps: number | null; /** the vertical frame rendered (720x1280 unless given) */ out?: { w: number; h: number } }): string {
  const fps = p.fps && p.fps > 30.5 ? ",fps=30" : "";
  const tail = `setsar=1${fps},format=yuv420p`;
  const W = p.out?.w ?? 720, H = p.out?.h ?? 1280;
  if (p.format === "original") return p.w >= p.h ? `[0:v]scale='min(1280,iw)':-2,${tail}[v]` : `[0:v]scale=-2:'min(1280,ih)',${tail}[v]`;
  if (p.h / p.w >= 1.7) return `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},${tail}[v]`;
  const cw = Math.min(even(p.w), even(p.h * 9 / 16));
  const px = (x: number) => Math.max(0, Math.min(p.w - cw, even(x * p.w - cw / 2)));
  const segs = p.segs.length ? p.segs : [{ start: 0, end: 1e6, mode: "crop" as const, x0: 0.5, x1: 0.5 }];
  const crops = segs.filter((g) => g.mode === "crop"), fits = segs.filter((g) => g.mode === "fit");
  // a fit stretch keeps the crop where its neighbour left it (it is covered anyway)
  let last = crops.length ? px(crops[0].x0) : even((p.w - cw) / 2);
  const xs = segs.map((g) => { if (g.mode === "crop") { const a = px(g.x0), b = px(g.x1); last = b; return [a, b] as const; } return [last, last] as const; });
  const value = (g: Seg) => { const [a, b] = xs[segs.indexOf(g)]; return a === b || g.end - g.start < 0.01 ? String(a) : `${a}+${b - a}*(t-${g.start.toFixed(3)})/${(g.end - g.start).toFixed(3)}`; };
  const expr = crops.length && new Set(xs.map(([a, b]) => `${a},${b}`)).size === 1 && xs[0][0] === xs[0][1] ? String(xs[0][0]) : pick(segs, value);
  const crop = (inp: string, out: string) => `${inp}crop=${cw}:${even(p.h)}:'${expr}':0,scale=${W}:${H}${out}`;
  const fit = (a: string, b: string, out: string) => `${a}scale=${W / 4}:${H / 4}:force_original_aspect_ratio=increase,crop=${W / 4}:${H / 4},boxblur=8:2,scale=${W}:${H},eq=brightness=-0.06[bg];${b}scale=${W}:-2[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2${out}`;
  if (!fits.length) return `${crop("[0:v]", "")},${tail}[v]`;
  if (!crops.length) return `[0:v]split=2[a][b];${fit("[a]", "[b]", "")},${tail}[v]`;
  const when = fits.map((g) => `between(t,${g.start.toFixed(3)},${(g.end - 0.001).toFixed(3)})`).join("+");
  return `[0:v]split=3[c][a][b];${crop("[c]", "[cv]")};${fit("[a]", "[b]", "[fv]")};[cv][fv]overlay=0:0:enable='${when}',${tail}[v]`;
}

// ---------------------------------------------------------------------------------------------------
// One clip: cut the stretch exactly, find its shots, follow the speaker, render it, store it
// ---------------------------------------------------------------------------------------------------
export type CutCtx = { sb: SupabaseClient; deps: ClipsDeps; u: string; dir: string; src: SourceInput; format: ClipFormat; collectionId: string; sourceTitle: string | null; jobId: string; length?: ClipLength;
  /** captions burned in, in this style (the Clips page's "Captions" switch) */ captions?: any | null;
  /** an ffmpeg filter appended after the captions (Live Clips burns the streamer's name in: studio-live-clips.ts attributionFilter) */ overlay?: string | null;
  /** the Clone8 watermark, for 20 % fewer credits (clip-mark.ts) */ mark?: boolean;
  /** the whole filter graph ([0:v] to [v]) in place of the usual crop or fit (Live Clips' stacked facecam-over-game framing); it may name its own frame size, which the captions are laid out for */ layout?: ((info: { w: number; h: number; fps: number | null }) => string | { graph: string; w: number; h: number } | null) | null;
  /** only these stretches of the clip are kept (seconds from the clip's start, ascending): pauses cut out before the layout, the words re-timed (Live Clips' format step) */ trim?: Array<[number, number]> | null;
  /** 1080x1920 out instead of 720x1280 (Live Clips: the platforms' native size; a portrait IRL source keeps every line) */ tall?: boolean;
  /** a peak limiter after the loudness pass (Live Clips: a clip peaked at +1.4 dBFS on Nov 19 2026) */ limiter?: boolean;
  /** a paragraph added to the framing model's instructions (Live Clips: hold both people when the speaker talks to someone in the picture) */ framingHint?: string | null;
  /** this clip's ffmpeg work goes to the remote cutter (clip-cutter-remote.ts); without it, everything runs here */ far?: RemoteClip | null;
  /** what the caller saw when it chose the layout, kept in the clip's project (editor thread: studio-projects.ts LiveSeen) */ edit?: import("./studio-projects.js").LiveSeen | null };
/** The time map of a trim: a clip-relative time to its time in the trimmed clip (a time inside a cut pause lands at the cut), and the kept total. */
export function trimRemap(segs: Array<[number, number]>): { map: (t: number) => number; total: number } {
  const s = [...segs].filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const total = s.reduce((acc, [a, b]) => acc + (b - a), 0);
  const map = (t: number) => { let kept = 0; for (const [a, b] of s) { if (t <= a) return kept; if (t <= b) return kept + (t - a); kept += b - a; } return kept; };
  return { map, total };
}
/** Where a clip's words leave a pause longer than `gap`, the kept stretches with `keep` seconds of air on each side (never
 *  the first or last word's own breath): what the format step cuts. Null when nothing is worth cutting. */
export function trimPlan(words: Array<{ start: number; end: number }>, dur: number, o: { gap?: number; keep?: number; min_cut?: number } = {}): Array<[number, number]> | null {
  const gap = o.gap ?? 0.6, keep = o.keep ?? 0.18, minCut = o.min_cut ?? 0.4;
  const ws = [...words].filter((w) => w.end > 0 && w.start < dur).sort((a, b) => a.start - b.start);
  if (ws.length < 4) return null;
  const segs: Array<[number, number]> = []; let from = 0; let cut = 0;
  for (let i = 1; i < ws.length; i++) {
    const prev = ws[i - 1].end, next = ws[i].start;
    if (next - prev >= gap && next - prev - 2 * keep >= minCut) { segs.push([from, Math.min(dur, prev + keep)]); from = Math.max(0, next - keep); cut += next - keep - (prev + keep); }
  }
  segs.push([from, dur]);
  return cut >= minCut ? segs.filter(([a, b]) => b - a > 0.05) : null;
}
/** One clip run and one captions run never render at once on a server (one CPU, 2 GB). */
export const busy = { clips: false, captions: false };
export type CutResult = { asset_id: string; bytes: number; seconds: number };
/** Where a file's picture really ends (its last video frame's time plus that frame's length), or null when unknown.
 *  A stretch copied with its own timestamps (-copyts) as webm reports its END time as its "duration" (Nov 27 2026: a
 *  stretch from 691.4 s said 745.0, so `start + duration` reached 1436 s and a stretch that stopped short passed the
 *  reach check; the cut then seeked past its picture and the clip came out as sound only). Packets are read, not decoded. */
export async function pictureEnd(file: string): Promise<number | null> {
  const raw = await new Promise<string>((resolve, reject) => {
    const c = spawn("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time,duration_time", "-of", "csv=p=0", file], { stdio: ["ignore", "pipe", "pipe"] });
    let o = ""; c.stdout.on("data", (b) => { o += b.toString(); }); c.on("error", reject); c.on("close", (code) => (code === 0 ? resolve(o) : reject(new Error(`ffprobe ${code}`))));
  });
  return lastPictureTime(raw);
}
/** The end of the last packet in ffprobe's "pts_time,duration_time" lines (packets can come out of order). */
export function lastPictureTime(csv: string): number | null {
  let end: number | null = null;
  for (const line of csv.split("\n")) {
    if (!line.trim()) continue;
    const [a, b] = line.split(",").map((x) => Number(x));
    if (!Number.isFinite(a)) continue;
    const e = a + (Number.isFinite(b) && b > 0 ? b : 0);
    if (end == null || e > end) end = e;
  }
  return end;
}
/** A stretch's start, size and how many seconds of picture it really holds (from its start to its last frame). */
export async function probeStretch(file: string): Promise<{ w: number; h: number; fps: number | null; seconds: number; start: number | null }> {
  const info = await probeLocal(file);
  const end = await pictureEnd(file).catch(() => null);
  return end != null && info.start != null ? { ...info, seconds: Math.max(0, end - info.start) } : info;
}
export async function probeLocal(file: string): Promise<{ w: number; h: number; fps: number | null; seconds: number; start: number | null; vSeconds?: number }> {
  const raw = await new Promise<string>((resolve, reject) => {
    const c = spawn("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height,avg_frame_rate,duration:format=duration,start_time", "-of", "json", file], { stdio: ["ignore", "pipe", "pipe"] });
    let o = ""; c.stdout.on("data", (b) => { o += b.toString(); }); c.on("error", reject); c.on("close", (code) => (code === 0 ? resolve(o) : reject(new ClipsError("clip_media_failed", "the stretch could not be read", 502, true))));
  });
  const j = JSON.parse(raw);
  const v = (j.streams ?? []).find((s: any) => s.codec_type === "video") ?? {};
  const [n, d] = String(v.avg_frame_rate ?? "0/1").split("/").map(Number);
  const st = Number(j.format?.start_time);
  return { w: Number(v.width) || 0, h: Number(v.height) || 0, fps: d ? n / d : null, seconds: Number(j.format?.duration) || 0, start: Number.isFinite(st) ? st : null, vSeconds: Number(v.duration) || 0 };
}
// The cutter's ffmpeg commands, each in one place: this server and the remote cutter (clip-cutter-worker.ts) run the same.
/** The stretch, cut exactly, near-lossless at up to 1080 lines. */
export const mezzArgs = (src: SourceInput, start: number, seconds: number, fps: number | null, mezz: string): string[] =>
  ["-v", "error", "-nostdin", "-y", ...inputArgs(src, start, seconds), "-vf", `scale='if(gt(iw,ih),-2,min(1080,iw))':'if(gt(iw,ih),min(1080,ih),-2)'${mezzFps(fps)}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "16", "-threads", "2", "-c:a", "aac", "-b:a", "192k", "-ac", "2", mezz];
/** The finished clip. Threads capped: on a 1-CPU server ffmpeg would start one per core it sees on the host, each holding
 *  frames (two clips at once with uncapped threads went past 2 GB and the server was killed, Oct 31 2026). */
export const renderArgs = (mezz: string, graph: string, audio: string, out: string): string[] =>
  ["-v", "error", "-nostdin", "-y", "-threads", "2", "-i", mezz, "-filter_complex_threads", "1", "-filter_complex", graph, "-map", "[v]", "-map", "0:a:0?", "-af", audio,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-threads", "2", "-rc-lookahead", "20", "-profile:v", "high", "-pix_fmt", "yuv420p", "-g", "60", "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2", "-movflags", "+faststart", out];
export const posterArgs = (out: string, at: number, still: string): string[] => ["-v", "error", "-nostdin", "-y", "-ss", at.toFixed(2), "-i", out, "-frames:v", "1", "-vf", "scale=540:-2", "-q:v", "4", still];
/** Whether a cut must be framed: only when a wide picture becomes a tall one. */
export const needsFraming = (w: number, h: number) => w / Math.max(1, h) > 0.75 && h / Math.max(1, w) < 1.7;
/** A small still at each time, four at once. */
export async function grabStills(mezz: string, times: number[], dir: string, tag: string | number): Promise<Array<{ t: number; jpg: Buffer }>> {
  const frames: Array<{ t: number; jpg: Buffer }> = new Array(times.length);
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < times.length) {
      const k = next++, f = join(dir, `f${tag}_${k}.jpg`);
      await ffmpeg(["-v", "error", "-nostdin", "-y", "-ss", times[k].toFixed(3), "-threads", "1", "-i", mezz, "-frames:v", "1", "-vf", "scale=512:-2", "-q:v", "5", f], { timeoutMs: 60_000 });
      frames[k] = { t: times[k], jpg: await readFile(f) };
      await rm(f, { force: true }).catch(() => undefined);
    }
  }));
  return frames;
}
export async function sceneCutsLocal(file: string): Promise<number[]> {
  const err = await ffmpeg(["-v", "info", "-nostdin", "-threads", "2", "-i", file, "-an", "-filter_threads", "1", "-vf", "scale=320:-2,select='gt(scene,0.3)',showinfo", "-f", "null", "-"], { timeoutMs: 120_000 });
  return [...err.matchAll(/pts_time:([0-9.]+)/g)].map((m) => Number(m[1])).filter((t) => Number.isFinite(t) && t > 0);
}
/** The camera path for one cut stretch: its shots, a still a second, who is talking in each, the path that follows them.
 *  Anything failing here shows the whole picture (never a crop on the wrong spot). */
async function frameClip(ctx: CutCtx, m: Moment, mezz: string, dur: number, seen?: { cuts: number[]; frames: Array<{ t: number; jpg: Buffer }> } | null): Promise<Seg[]> {
  const log = ctx.deps.log ?? (() => undefined);
  try {
    const cuts = seen ? seen.cuts : await sceneCutsLocal(mezz).catch(() => [] as number[]);
    const frames = seen ? seen.frames : await grabStills(mezz, sampleTimes(dur, cuts), ctx.dir, m.rank);
    const speech: Speech[] = (m.speech ?? []).map(([a, b, who, text]) => [round2(Math.max(0, a - m.start)), round2(Math.min(dur, b - m.start)), who, text] as Speech).filter((x) => x[1] > 0 && x[0] < dur);
    const reads = await (ctx.deps.frame ?? ((x) => readTrack(ctx.deps, x)))({ frames, speech, userId: ctx.u, hint: ctx.framingHint ?? null });
    const switches = speech.filter((x, k) => k > 0 && x[2] && speech[k - 1][2] && x[2] !== speech[k - 1][2]).map((x) => x[0]);
    return trackPath(frames.map((f, k) => ({ t: f.t, ...reads[k] })), cuts, dur, switches);
  } catch (e: any) {
    log(`[clips] framing of clip ${m.rank} fell back to the whole picture: ${String(e?.message ?? e).slice(0, 160)}`);
    noteProblem("framing_fallback", String(e?.message ?? e), { rank: m.rank });
    return [{ start: 0, end: dur, mode: "fit", x0: 0.5, x1: 0.5 }];
  }
}
/** The size buildClipFilter renders: 720x1280 for vertical (1080x1920 when `tall`), the source's shape up to 1280 on its long side otherwise. */
export function outputSize(w: number, h: number, format: ClipFormat, tall = false): { w: number; h: number } {
  if (format === "vertical") return tall ? { w: 1080, h: 1920 } : { w: 720, h: 1280 };
  if (w >= h) { const ow = Math.min(1280, w); return { w: even(ow), h: even((h * ow) / Math.max(1, w)) }; }
  const oh = Math.min(1280, h); return { w: even((w * oh) / Math.max(1, h)), h: even(oh) };
}
/** The first step's frame-rate cap: 30 when the source runs faster (the same rule buildClipFilter applies at the end). */
export const mezzFps = (fps: number | null | undefined) => (fps && fps > 30.5 ? ",fps=30" : "");
/** The picture's frame rate: as given, else read from the local file (a stretch, a whole download; milliseconds). A
 *  source read over the network (an upload's signed address) is not probed and keeps today's path: step 3 caps it. A
 *  file that cannot be read answers null, which also keeps today's path. */
export async function sourceFps(src: SourceInput, probe: (f: string) => Promise<{ fps: number | null }> = probeLocal): Promise<number | null> {
  if (src.fps) return src.fps;
  if (!src.video || /^https?:/i.test(src.video)) return null;
  return probe(src.video).then((x) => x.fps, () => null);
}
export async function cutClip(ctx: CutCtx, m: Moment): Promise<CutResult> {
  const { sb, u, dir } = ctx;
  const mezz = join(dir, `m${m.rank}.mp4`), out = join(dir, `c${m.rank}.mp4`), still = join(dir, `p${m.rank}.jpg`);
  const seconds = m.end - m.start;
  // 1. the stretch, cut exactly (decoded from just before it), kept near-lossless at up to 1080 lines; a source over 30
  // fps is brought to 30 here instead of in step 3 (the clip is 30 fps either way): half the frames to write, frame and
  // render. Measured Nov 22 2026 on 1080p60 stretches: this step 9.1 s -> 5.2 s, the clip identical against the best
  // source (SSIM 0.9722 both ways).
  const far = ctx.far ?? null;
  let seen: { cuts: number[]; frames: Array<{ t: number; jpg: Buffer }> } | null = null;
  let info: Awaited<ReturnType<typeof probeLocal>>;
  if (far) {
    await far.handOver(ctx.src, m.start, (f) => ffmpeg(["-v", "error", "-nostdin", "-y", ...soundArgs(ctx.src, m.start, seconds), "-c:a", "flac", f], { timeoutMs: 60_000 }));
    const l = await far.look(m.start, seconds, ctx.format === "vertical" && !ctx.layout);
    info = l.info; if (l.looked) seen = l;
  } else {
    await ffmpeg(mezzArgs(ctx.src, m.start, seconds, await sourceFps(ctx.src), mezz), { timeoutMs: 8 * 60_000, proxy: ctx.src.proxy });
    info = await probeLocal(mezz);
  }
  const dur = info.seconds || seconds;
  // the cut must hold its picture (Nov 27 2026: 3 clips of 2 runs came out as sound only, then failed in the framing
  // with "[0:v] matches no streams"; two were the runs' best clips): the worker fetches that stretch again
  if (!(info.w > 0 && info.h > 0) || (info.vSeconds && info.vSeconds < Math.min(seconds, dur) - 2)) {
    await rm(mezz, { force: true }).catch(() => undefined);
    throw new ClipsError("clip_no_picture", info.w > 0 ? `the clip's picture stops ${(Math.min(seconds, dur) - (info.vSeconds ?? 0)).toFixed(1)} s early` : "the clip's part of the video came without its picture", 502, true);
  }
  if (ctx.length === "minute" && dur < CLIP_LENGTHS.minute.min - 0.5) throw new ClipsError("clip_too_short", `the cut came out at ${dur.toFixed(1)} s, under a minute`, 502);
  // 2. framing: only needed when a wide picture becomes a tall one
  let segs: Seg[] = [{ start: 0, end: dur, mode: "crop", x0: 0.5, x1: 0.5 }];
  if (ctx.format === "vertical" && !ctx.layout && needsFraming(info.w, info.h)) segs = await frameClip(ctx, m, mezz, dur, seen);
  // 3. the clip: framed, 720x1280 (or the original shape), loudness evened out, soft edges on the sound
  const lay = ctx.layout ? ctx.layout({ w: info.w, h: info.h, fps: info.fps }) : null;
  const tallOut = ctx.tall ? outputSize(info.w, info.h, "vertical", true) : undefined;
  let graph = lay ? (typeof lay === "string" ? lay : lay.graph) : buildClipFilter({ w: info.w, h: info.h, format: ctx.format, segs, fps: info.fps, out: tallOut });
  const frame = lay && typeof lay !== "string" ? { w: lay.w, h: lay.h } : outputSize(info.w, info.h, ctx.format, !!ctx.tall);
  // the clip's own words, from its start: kept for Captions, and burned in now when the switch is on
  let rel = (m.words ?? []).map(([text, a, b, speaker]) => ({ text, start: Math.round((a - m.start) * 100) / 100, end: Math.round((b - m.start) * 100) / 100, speaker })).filter((w) => w.end > 0 && w.start < dur);
  // a trim: only the kept stretches reach the layout, the sound follows, and the words are re-timed to the trimmed clip
  let apre = "";
  const trim = ctx.trim && ctx.trim.length ? trimRemap(ctx.trim.map(([a, b]) => [Math.max(0, a), Math.min(dur, b)] as [number, number])) : null;
  if (trim && trim.total > 1 && trim.total < dur - 0.3) {
    const sel = ctx.trim!.map(([a, b]) => `between(t,${Math.max(0, a).toFixed(3)},${Math.min(dur, b).toFixed(3)})`).join("+");
    graph = `[0:v]select='${sel}',setpts=N/FRAME_RATE/TB[tv];${graph.replace("[0:v]", "[tv]")}`;
    apre = `aselect='${sel}',asetpts=N/SR/TB,`;
    rel = rel.map((w) => ({ ...w, start: Math.round(trim.map(w.start) * 100) / 100, end: Math.round(Math.max(trim.map(w.start) + 0.05, trim.map(w.end)) * 100) / 100 }));
  }
  const outDur = trim && trim.total > 1 && trim.total < dur - 0.3 ? trim.total : dur;
  let keys: number[] = [];
  const burned = !!ctx.captions && rel.length > 0;
  let ass: string | null = null;
  if (burned) {
    const cv = await import("./studio-caption-video.js");
    if (ctx.captions.keywords) keys = await cv.markKeywords(ctx.deps, rel, u).catch(() => []);
    const fr = frame;
    ass = cv.captionAss(rel.map((w, i) => ({ ...w, key: keys.includes(i) })), ctx.captions, fr, ctx.deps.env ?? process.env);
  }
  if (ctx.mark) ass = markAss(frame, outDur, ass);
  if (ass) {
    const cv = await import("./studio-caption-video.js"), assPath = join(dir, `c${m.rank}.ass`);
    if (!far) await writeFile(assPath, ass);
    graph = graph.replace(/\[v\]$/, `,${far ? `ass=${ASS_TOKEN}:fontsdir=${FONTS_TOKEN}` : cv.assFilter(assPath, ctx.deps.env ?? process.env)}[v]`);
  }
  if (ctx.overlay) graph = graph.replace(/\[v\]$/, `,${ctx.overlay}[v]`);
  const af = `${apre}afade=t=in:d=0.06,afade=t=out:st=${Math.max(0, outDur - 0.25).toFixed(3)}:d=0.25`;
  // (the limiter: loudnorm's single pass can still let a sample through over its true-peak ceiling)
  const loud = `loudnorm=I=-14:TP=-1.5:LRA=11,${ctx.limiter ? "alimiter=limit=0.891:level=false," : ""}${af}`, posterAt = Math.min(1, outDur / 3);
  if (far) await far.render({ start: m.start, seconds, graph, ass, af, loud, posterAt, out, still });
  else {
    const render = (audio: string) => ffmpeg(renderArgs(mezz, graph, audio, out), { timeoutMs: 8 * 60_000 });
    await render(loud).catch(() => render(af));
    await ffmpeg(posterArgs(out, posterAt, still), { timeoutMs: 60_000 });
  }
  const final = await probeLocal(out);
  if (ctx.length === "minute" && (final.seconds || dur) < CLIP_LENGTHS.minute.min - 0.5) throw new ClipsError("clip_too_short", "the clip came out under a minute", 502);
  const bytes = (await stat(out)).size;
  const limit = await checkUpload(sb, u, bytes);
  if (limit) throw new ClipsError(limit.code, limit.message, limit.status);
  // 4. stored as an ordinary library video in the run's collection
  const id = randomUUID(), key = `${u}/${id}.mp4`, posterKey = `${u}/assets/${id}.jpg`;
  const up = await sb.storage.from("studio-uploads").upload(key, await readFile(out), { contentType: "video/mp4", upsert: false });
  if (up.error) throw new ClipsError("clip_store_failed", String(up.error.message ?? up.error), 502, true);
  const pu = await sb.storage.from("studio-outputs").upload(posterKey, await readFile(still), { contentType: "image/jpeg", upsert: true });
  const cuts = segs.length > 1 ? segs.slice(1).filter((g, k) => g.mode !== segs[k].mode || Math.abs(g.x0 - segs[k].x1) > 1e-6).map((g) => round2(g.start)) : [];
  // the camera cuts in the finished clip's opening (opening-cut.ts): `cuts` above are the framing's changes and fold a
  // short first shot away, so a Viral Hook could be sold on a clip that opens on a sliver of another shot (Dec 15 2026)
  const openCut = await openingCuts(out, OPENING_CUT.within).then(firstOpeningCut).catch(() => undefined);
  const name = `${m.title.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 100) || `Clip ${m.rank}`}.mp4`;
  const ins = await sb.from("studio_assets").insert({
    id, user_id: u, kind: "video", name, object_key: key, bytes, status: "ready", collection_id: ctx.collectionId,
    probe: { duration: round2(final.seconds || dur), width: final.w, height: final.h, poster_key: pu.error ? undefined : posterKey, cuts, cuts_at: new Date().toISOString(), ...(openCut !== undefined ? { opening_cut: openCut, opening_cut_key: key, opening_cut_at: new Date().toISOString() } : {}),
      source: "clips", title: m.title, hook: m.hook, why: m.why, score: m.score, tags: m.tags, transcript: m.transcript, ...(m.hook_line ? { hook_line: m.hook_line } : {}), ...(m.caption ? { caption: m.caption } : {}), ...(m.grades ? { grades: m.grades } : {}),
      clip: { start: m.start, end: m.end, rank: m.rank, source_title: ctx.sourceTitle, job_id: ctx.jobId, length: ctx.length ?? null },
      // captions burned in by the switch: marked like a Captions copy, so the library, Publish and the run page know
      ...(burned ? { captions: { style: ctx.captions!.style.id, from: "clips", job_id: ctx.jobId } } : {}) },
  });
  if (ins.error) { await sb.storage.from("studio-uploads").remove([key]).catch(() => undefined); throw ins.error; }
  if (rel.length) await import("./studio-caption-video.js").then((cv) => cv.saveWords(sb, u, id, { words: rel.map((w) => [w.text, w.start, w.end, w.speaker ?? null] as [string, number, number, string | null]), keys, language: null, duration: round2(final.seconds || dur) })).catch(() => undefined);
  // the clip's project (editor thread): its edit file and the kept piece of recording; off unless STUDIO_EDITOR_ENABLED, never fails the clip
  await import("./studio-projects.js").then((pj) => pj.recordClipProject({ ctx, m, assetId: id, info: { ...info, seconds: dur }, segs, frame, burned, keys })).catch(() => undefined);
  // (the finished clip too, now it is stored: kept until the run ended, a 20-clip run held 610 MB of the temp folder's
  //  2 GB in clips already in the library, Dec 25 2026)
  for (const f of [mezz, out, still]) await rm(f, { force: true }).catch(() => undefined);
  return { asset_id: id, bytes, seconds: final.seconds || dur };
}

// ---------------------------------------------------------------------------------------------------
// Quotes
// ---------------------------------------------------------------------------------------------------
export type ClipsQuote = { tool: "clips"; credits: number; options: Record<string, any>; summary: string };
export const clipsEnabled = (env: Record<string, string | undefined> = process.env) =>
  env.STUDIO_CLIPS_ENABLED !== "false" && !!env.ANTHROPIC_API_KEY && (!!env.ELEVENLABS_API_KEY || !!env.SCRAPECREATORS_API_KEY);
export const lengthOf = (v: unknown): ClipLength => (v === "short" || v === "long" || v === "minute" ? v : "standard");
const formatOf = (v: unknown): ClipFormat => (v === "original" ? "original" : "vertical");
const youtubeUrl = (v: unknown): string | null => {
  try { const u = new URL(String(v ?? "").trim()); if (u.protocol !== "https:" && u.protocol !== "http:") return null; return /(^|\.)(youtube\.com|youtu\.be)$/i.test(u.hostname) && youtubeId(u.toString()) ? u.toString() : null; } catch { return null; }
};
const LENGTH_WORDS: Record<ClipLength, string> = { short: "short", standard: "30-second", long: "long", minute: "one-minute" };
/** Prices a run before it starts: reading the video, plus each clip asked for. The run is charged for the clips it makes. */
export async function quoteClips(deps: ClipsDeps & { /** a Studio admin */ admin?: boolean }, plans: PlanLike[], asset: { id: string; kind: string; name?: string | null; bytes?: number | null; probe?: any } | null, options: any): Promise<ClipsQuote> {
  let env = leanEnv(deps.env ?? process.env, deps.userId);
  const o = options && typeof options === "object" ? options : {};
  const length = lengthOf(o.length), format = formatOf(o.format);
  let platform: "youtube" | "upload", seconds: number, source: Record<string, any>, url: string | null = null;
  if (asset) {
    if (asset.kind !== "video") throw new ClipsError("clip_source_required", "Pick a video");
    seconds = Number(asset.probe?.duration);
    if (!(seconds > 0)) throw new ClipsError("asset_not_inspected", "The video is still being checked", 409);
    if (!env.ELEVENLABS_API_KEY) throw new ClipsError("clips_unavailable", "Clips from uploads are not switched on yet", 503);
    platform = "upload";
    source = { platform, url: null, asset_id: asset.id, title: String(asset.name ?? "").replace(/\.[a-z0-9]{2,4}$/i, "") || null, channel: null, seconds: Math.round(seconds), thumbnail_url: null };
  } else {
    url = youtubeUrl(o.url);
    if (!url) throw new ClipsError(o.url ? "unsupported_link" : "clip_source_required", o.url ? "Clips takes YouTube links (or an uploaded video)" : "Paste a YouTube link or pick a video");
    if (/\/shorts\//.test(url)) throw new ClipsError("clip_source_too_short", "That is a Short: use it as it is");
    const meta = await (deps.meta ?? ((x) => youtubeMeta(deps, x)))(url);
    if (!meta.seconds) throw new ClipsError("link_no_media", "That video's length could not be read (a live stream or a premiere?)");
    seconds = meta.seconds; platform = "youtube";
    source = { platform, url, asset_id: null, title: meta.title, channel: meta.channel, seconds, thumbnail_url: meta.thumbnail_url };
  }
  // whether our servers can read YouTube (a proxy or a signed-in cookie is set); without it the moments are still chosen
  // from YouTube's captions, then the person uploads the file to have them cut. The page says so before they start.
  const youtube_direct = platform !== "youtube" || !!env.STUDIO_YT_PROXY || !!env.STUDIO_YT_COOKIES;
  // A YouTube link over 3 hours takes the long path (studio-clips-long.ts: up to 24 hours, always lean); an upload, or a
  // link our servers cannot read (its file would have to be uploaded), stops at 3 hours as before.
  const opened = longClipsOn(env, deps.userId);
  const longOk = platform === "youtube" && youtube_direct && opened;
  const ceiling = longOk ? LONG.max_seconds : CLIP_LIMITS.max_source;
  const span = (s: number) => { const m = Math.round(s / 60); return m < 90 ? `${m} minutes` : m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} hours`; };
  // (an account the long path is not open to sees the message it always did)
  if (seconds > ceiling) throw new ClipsError("clip_source_too_long", !opened ? `That video is ${Math.round(seconds / 60)} minutes; Clips takes up to ${CLIP_LIMITS.max_source / 3600} hours`
    : platform === "upload" ? `That video is ${span(seconds)}; an uploaded video can be up to ${CLIP_LIMITS.max_source / 3600} hours (a YouTube link can be up to ${LONG.max_seconds / 3600})`
    : `That video is ${span(seconds)}; Clips takes up to ${ceiling / 3600} hours`);
  if (seconds < CLIP_LIMITS.min_source) throw new ClipsError("clip_source_too_short", "That video is under 2 minutes: use it as it is");
  // (testing on the live site: STUDIO_CLIPS_LONG_AFTER moves where the long path starts, for the listed accounts only,
  //  so the owner can run customers' own shorter links through it and compare with what they got)
  const longAfter = opened && env.STUDIO_CLIPS_LONG !== "on" && Number(env.STUDIO_CLIPS_LONG_AFTER) >= 600 ? Number(env.STUDIO_CLIPS_LONG_AFTER) : LONG.after_seconds;
  const longRun = longOk && seconds > longAfter;
  if (longRun) env = { ...env, STUDIO_CLIPS_LEAN: "on" }; // (a long run is always lean: its sound, and each clip's stretch)
  if (!opened) env = { ...env, STUDIO_CLIPS_READ_CAP: "off" }; // (the 350-credit reading cap comes with the long path)
  const minutes = Math.ceil(seconds / 60);
  const likely = likelyClips(seconds, length), cap = countCap(seconds, length);
  const asked = Math.round(Number(o.count));
  const count = Number.isFinite(asked) && asked >= 1 ? Math.min(asked, cap) : Math.min(likely, 10);
  // HD (1080 lines; never for clips in the video's own shape, the run cuts those at 720): each clip costs more to fetch
  // and render, so it is priced on its own (Nov 22 2026). The page asks again when the quality changes.
  const hd = platform === "youtube" && cutLines(qualityOf(o.quality), env) === 1080 && format !== "original";
  const price = clipsPrice(plans, { seconds, platform, length, env, download: youtube_direct, hd });
  // captions burned into every clip: the words are already heard, so a small add-on per clip
  const captions = o.captions && typeof o.captions === "object" ? o.captions : null;
  if (captions) price.per_clip += captionsPerClip(env);
  // the Clone8 watermark for 20 % off the run (clip-mark.ts); not when only the moments are chosen: no clip is cut then
  const offer = youtube_direct && clipMarkOpen(env, deps.admin), marked = offer && o.watermark === true;
  const full = youtube_direct ? clipsCharge(price, count) : price.lite, credits = clipRunCredits(full, marked);
  const what = LENGTH_WORDS[length];
  const warning = Number.isFinite(asked) && asked > cap
    ? `A ${minutes}-minute video fits at most ${cap} ${what} clips, so we'll aim for ${cap}. You're only charged for the clips we make.`
    : count > likely
      ? `A ${minutes}-minute video usually holds about ${likely} strong ${what} ${likely === 1 ? "clip" : "clips"}. We'll make as many as it really has, up to ${count}, and you're only charged for the clips we make.`
      : null;
  const language = typeof o.language === "string" && /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(o.language) ? o.language : "original";
  // a long video is skimmed from its original-language captions, so its clips keep the original voice track (a dubbed
  // track would put words under the cut that the skim never read)
  if (longRun && language !== "original") throw new ClipsError("clip_language_long", "A dubbed voice track can be used for videos up to 3 hours; over that, clips keep the video's own voice");
  // lean (the sound, then each clip's stretch) runs about twice as fast as the whole download: the estimate needs to know
  const lean = platform === "youtube" && youtube_direct && leanOn(env);
  return { tool: "clips", credits, options: { platform, url, format, length, count, likely, cap, max_clips: count, seconds: Math.round(seconds), minutes, source, youtube_direct, quality: platform === "youtube" ? qualityOf(o.quality) : "720", ...(lean ? { lean: true } : {}), ...(longRun ? { long: true } : {}), ...(offer ? { mark_offer: { ...CLIP_MARK, full } } : {}), ...(marked ? { watermark: true } : {}), price, warning, language, captions: captions ? (await import("./studio-caption-video.js")).cleanSettings(captions) : null },
    summary: `${minutes} min · up to ${count} ${count === 1 ? "clip" : "clips"}` };
}
/** The re-run that cuts moments already chosen, from an uploaded copy of the same video: each clip, no reading. */
export function quoteCut(plans: PlanLike[], clips: number, seconds: number, length: ClipLength = "standard"): { credits: number; price: ClipsPrice } {
  const p = clipsPrice(plans, { seconds, platform: "upload", length, env: {} });
  const price = { analysis: 0, per_clip: p.per_clip, lite: 0 };
  return { credits: clipsCharge(price, clips), price };
}

// ---------------------------------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------------------------------
type Job = { id: string; user_id: string; tool?: string; lease_token: string; asset_id: string | null; options: any; credits_reserved: number; progress: any; attempts: number; created_at?: string; marks?: Record<string, number>;
  /** fires when this run's lease is gone (another attempt has it): its download stops at once */
  signal?: AbortSignal };

// ---------------------------------------------------------------------------------------------------
// Downloaded YouTube videos, kept for reuse
// ---------------------------------------------------------------------------------------------------
// A download through the proxy is most of a YouTube run's cost (about $6 per GB: a 2.4 h video is 761 MB, $4.76). Live
// on Nov 6 2026 one person's run fetched the same 2.4 h video twice in one run (a second attempt started while the first
// was still downloading) and again in a second run 2.5 hours later. So a finished download is kept on this server for a
// day, under a size budget: a retry, a second attempt or a new run of the same video (same lines, same sound track) links
// to it instead of paying again, and two runs that want the same video at the same time share one download.
// The kept videos live in the temp folder, which Render caps at 2 GB per instance (STUDIO_TMP_LIMIT_GB): going over it
// evicts the whole server (Nov 7 2026, 22:30 UTC: two kept copies of a 211 MB video plus a 2.6 h download in progress
// went over, and the backend restarted). The disk's free space does not show that cap, so the budget is set against it:
// at most a quarter of the cap (default 0.5 GB), never a video bigger than that, trimmed oldest first, and trimmed
// further while the temp folder holds more than 60 % of the cap.
export const VIDEO_CACHE = { hours: 24, gb: 0.5, tmpGb: 2 };
const inFlight = new Map<string, Promise<string>>();
export const videoCacheKey = (url: string, height: number, language: string | null) => { const id = youtubeId(url); return id ? `${id}-${height}-${language ?? "orig"}` : null; };
export function cacheDirOf(deps: ClipsDeps): string { return deps.cacheDir ?? join(tmpdir(), "clone8-clips-cache"); }
/** The temp folder's cap in bytes (Render's 2 GB, STUDIO_TMP_LIMIT_GB). */
export const tmpLimit = (env: Record<string, string | undefined>) => (Number(env.STUDIO_TMP_LIMIT_GB) > 0 ? Number(env.STUDIO_TMP_LIMIT_GB) : VIDEO_CACHE.tmpGb) * 1e9;
/** The size budget in bytes (STUDIO_CLIPS_CACHE_GB, at most a quarter of the temp cap; 0 turns the reuse off). */
export const cacheBudget = (env: Record<string, string | undefined>) => { const v = env.STUDIO_CLIPS_CACHE_GB; const asked = (v !== undefined && v !== "" && Number(v) >= 0 ? Number(v) : VIDEO_CACHE.gb) * 1e9; return Math.min(asked, tmpLimit(env) / 4); };
/** What the temp folder holds, in bytes (a hard-linked file counted once). */
export async function tmpUsed(root = tmpdir()): Promise<number> {
  const seen = new Set<string>(); let total = 0;
  const walk = async (d: string, depth: number) => {
    if (depth > 6) return;
    const names = await readdir(d).catch(() => [] as string[]);
    for (const n of names) { const p = join(d, n); const s = await stat(p).catch(() => null); if (!s) continue;
      if (s.isDirectory()) await walk(p, depth + 1); else if (s.isFile()) { const id = `${s.dev}:${s.ino}`; if (!seen.has(id)) { seen.add(id); total += s.size; } } }
  };
  await walk(root, 0); return total;
}
/** The kept file for a key, if it is still fresh (its time is renewed when used, so a video in use is never the oldest). */
export async function cachedVideo(dir: string, key: string, now = Date.now()): Promise<string | null> {
  const f = join(dir, `${key}.mp4`);
  try { const s = await stat(f); if (s.size > 0 && now - s.mtimeMs < VIDEO_CACHE.hours * 3600_000) { await utimes(f, new Date(now), new Date(now)).catch(() => undefined); return f; } } catch { /* not kept */ }
  return null;
}
/** Keeps a finished download (a hard link: no copy) when it fits the budget, then trims the oldest until the kept videos
 *  fit it and the temp folder holds at most 60 % of its cap; anything older than a day goes. Returns whether it kept it. */
export async function keepVideo(dir: string, key: string, file: string, env: Record<string, string | undefined>, used: () => Promise<number | null> = () => tmpUsed(), now = Date.now()): Promise<boolean> {
  const budget = cacheBudget(env), size = (await stat(file)).size;
  if (!(budget > 0) || size > budget) return false; // (a video bigger than the whole budget is never kept)
  await mkdir(dir, { recursive: true });
  const f = join(dir, `${key}.mp4`);
  await rm(f, { force: true }); await link(file, f);
  const ceiling = tmpLimit(env) * 0.6;
  const files = (await Promise.all((await readdir(dir)).filter((n) => n.endsWith(".mp4")).map(async (n) => { const p = join(dir, n); const s = await stat(p).catch(() => null); return s ? { p, size: s.size, at: s.mtimeMs } : null; }))).filter(Boolean) as Array<{ p: string; size: number; at: number }>;
  files.sort((a, b) => a.at - b.at);
  let total = files.reduce((n, x) => n + x.size, 0);
  for (const x of files) {
    const u = await used();
    const old = now - x.at > VIDEO_CACHE.hours * 3600_000;
    if (!old && total <= budget && (u == null || u <= ceiling)) break;
    if (x.p === f && !old) continue; // never the one just kept (it shares its space with the run's own copy)
    await rm(x.p, { force: true }); total -= x.size;
  }
  return true;
}
/** What a video sounded like (speech-to-text with speakers and laughs, and its loudness), kept a week in storage by
 *  video and sound track: a second run of the same video does not pay to download and transcribe it again. */
export const HEARD_DAYS = 7;
export const heardKey = (url: string, language: unknown) => { const id = youtubeId(url); return id ? `cache/youtube/${id}-${language && language !== "original" ? String(language).replace(/[^A-Za-z-]/g, "") : "orig"}.json` : null; };
type Heard = { words: TimedWord[]; events: AudioEvent[]; language: string | null; excess: number[] | null };
export async function loadHeard(sb: SupabaseClient, key: string, now = Date.now()): Promise<Heard | null> {
  const r = await sb.storage.from("studio-outputs").download(key).catch(() => null);
  if (!r || r.error || !r.data) return null;
  try { const j = JSON.parse(Buffer.from(await r.data.arrayBuffer()).toString("utf8")); if (!Array.isArray(j.words) || !j.words.length || now - Number(j.at) > HEARD_DAYS * 86400_000) return null; return { words: j.words, events: Array.isArray(j.events) ? j.events : [], language: j.language ?? null, excess: Array.isArray(j.excess) ? j.excess : null }; } catch { return null; }
}
export async function saveHeard(sb: SupabaseClient, key: string, h: Heard): Promise<void> {
  const up = await sb.storage.from("studio-outputs").upload(key, Buffer.from(JSON.stringify({ at: Date.now(), ...h })), { contentType: "text/plain", upsert: true });
  if (up.error) throw up.error;
}
/** What sits in the run's folder from a download that did not finish (yt-dlp's parts), in bytes: the proxy carried it. */
async function partialBytes(dir: string): Promise<number> {
  try { const names = (await readdir(dir)).filter((n) => n.startsWith("youtube")); let n = 0; for (const x of names) n += (await stat(join(dir, x)).catch(() => ({ size: 0 }))).size; return n; } catch { return 0; }
}
const planKey = (u: string, collectionId: string) => `${u}/clips/${collectionId}/plan.txt`;
/** Saves where the run is. A new stage gets its own clock (`stage_at`, for the page's time left), and the moment it
 *  started is kept on the job (`marks`) to measure this run for the next estimates. */
async function renew(sb: SupabaseClient, job: Job, progress: Record<string, any>) {
  const next = { ...progress };
  if (next.stage && next.stage !== job.progress?.stage) {
    next.stage_at = new Date().toISOString();
    (job.marks ??= {})[next.stage] ??= Date.now();
  }
  const r = await sb.rpc("studio_renew", { p_job: job.id, p_token: job.lease_token, p_progress: { ...(job.progress ?? {}), ...next } });
  if (r.error) throw r.error;
  if (r.data !== true) throw new ClipsError("lease_lost", "lease lost");
  job.progress = { ...(job.progress ?? {}), ...next };
}
async function signedSource(sb: SupabaseClient, u: string, assetId: string): Promise<SourceInput> {
  const a = await sb.from("studio_assets").select("object_key,status,probe").eq("id", assetId).eq("user_id", u).maybeSingle();
  if (a.error) throw a.error;
  if (!a.data || a.data.status !== "ready") throw new ClipsError("source_missing", "The video is no longer in the library", 409);
  const s = await sb.storage.from("studio-uploads").createSignedUrl(a.data.object_key, 6 * 3600);
  if (s.error || !s.data?.signedUrl) throw new ClipsError("source_missing", "The video could not be read", 502, true);
  return { video: s.data.signedUrl, audio: null, proxy: null, width: Number(a.data.probe?.width) || 0, height: Number(a.data.probe?.height) || 0, fps: null };
}
type Plan = { moments: Moment[]; /** the next strongest moments, cut only when one of `moments` cannot be */ spares?: Moment[]; seconds: number; transcribed: boolean; title: string | null; downloaded?: boolean; language?: string | null;
  /** a long video without captions, over 8 hours: only its most-replayed parts and samples across it were heard */ sampled?: boolean };
const blockedByYouTube = (e: any) => e instanceof LinkError && (e.code === "link_blocked" || e.code === "link_fetch_failed");
/** The price a run settles on: the one quoted when it was started (kept in its options), or worked out again for a run
 *  started before prices were kept. */
function priceOf(o: any, plans: PlanLike[], env: Record<string, string | undefined>, seconds: number): ClipsPrice {
  const p = o?.price;
  if (p && Number.isFinite(Number(p.per_clip))) return { analysis: Number(p.analysis) || 0, per_clip: Number(p.per_clip), lite: Number(p.lite) || 0 };
  const hd = o?.platform === "youtube" && cutLines(qualityOf(o?.quality), env) === 1080 && formatOf(o?.format) !== "original";
  const fresh = clipsPrice(plans, { seconds: seconds || 600, platform: o?.platform === "youtube" ? "youtube" : "upload", length: lengthOf(o?.length), env, hd });
  return o?.plan_from ? { ...fresh, analysis: 0, lite: 0 } : fresh;
}
export async function runClipsJob(sb: SupabaseClient, deps: ClipsDeps, job: Job): Promise<string> {
  if (job.options?.stream) return (await import("./studio-live-clips.js")).runStreamClipsJob(sb, deps, job); // a past Twitch/Kick broadcast (Live Clips)
  const env = leanEnv(deps.env ?? process.env, job.user_id), log = deps.log ?? ((l: string) => console.log(l));
  const plans = deps.plans ?? [];
  const o = job.options ?? {}, u = job.user_id;
  const collectionId: string = o.collection_id;
  const length = lengthOf(o.length), format = formatOf(o.format);
  // HD: 1080 lines from a YouTube link when the person chose it (never for clips in the video's own shape: 720 is all
  // they keep)
  const hd = cutLines(qualityOf(o.quality), env) === 1080 && format !== "original";
  const setCollection = (f: Record<string, any>) => sb.from("studio_collections").update({ ...f, updated_at: new Date().toISOString() }).eq("id", collectionId).eq("user_id", u);
  let dir: string | null = null;
  let plan: Plan | null = null;
  const made: Array<{ rank: number; asset_id: string; seconds: number }> = Array.isArray(job.progress?.made) ? job.progress.made : [];
  const youtube = o.platform === "youtube" && !o.plan_from;
  // a YouTube video over 3 hours (studio-clips-long.ts): always lean, its sound kept in pieces, never the whole video
  const longRun = youtube && (o.long === true || isLongRun(Number(o.seconds) || 0));
  let ytFile: string | null = null;
  let fetched: { s: number; bytes: number } | null = null;
  const attemptAt = Date.now();
  const fetchYouTube = async (seconds: number) => {
    const file = join(dir!, "youtube.mp4");
    // 720 lines unless the person chose HD (Creator and up; studio-quality.ts). Clips in the video's own shape come out at
    // most 1280 wide, so 720 lines carry every pixel they keep.
    const height = hd ? 1080 : 720;
    void seconds;
    const language = o.language && o.language !== "original" ? String(o.language) : null;
    const key = cacheBudget(env) > 0 ? videoCacheKey(o.url, height, language) : null, cdir = cacheDirOf(deps);
    // kept from an earlier run or attempt on this server: linked, nothing comes through the proxy
    const reuse = async (): Promise<boolean> => { const kept = key ? await cachedVideo(cdir, key) : null; if (!kept) return false; await rm(file, { force: true }); await link(kept, file); return true; };
    if (await reuse()) { ytFile = file; fetched = { s: 0, bytes: 0 }; log(`[clips] reused ${JSON.stringify({ job: job.id, key })}`); return file; }
    // another run on this server is fetching the same video right now: wait for it instead of fetching it twice
    const other = key ? inFlight.get(key) : undefined;
    if (other) { log(`[clips] waiting for the download another run started ${JSON.stringify({ job: job.id, key })}`); await other.catch(() => undefined); if (await reuse()) { ytFile = file; fetched = { s: 0, bytes: 0 }; return file; } }
    const began = Date.now();
    const run = (async () => {
      try {
        // YouTube refuses a request now and then and lets the same one through seconds later (about 1 call in 8 through
        // the proxy, Nov 15 2026; 4 of the last 38 runs asked for the file after one refusal): three tries before
        // giving up. A download that came back without a picture (YouTube sent the sound only: two runs on Nov 12 2026
        // failed every clip after three attempts) counts as a refusal and is tried again too.
        for (let attempt = 1; ; attempt++) {
          try {
            await (deps.download ?? ((x, t, h, sig, fresh) => youtubeDownload(x, t, { env, fetch: deps.fetch, maxHeight: h, language, signal: sig, fresh })))(o.url, file, height, job.signal, attempt > 1);
            if ((await hasPicture(file, deps)) === false) { await rm(file, { force: true }); throw new LinkError("link_fetch_failed", "YouTube sent the sound without the picture"); }
            break;
          } catch (e: any) {
            const again = e instanceof LinkError && (e.code === "link_blocked" || e.code === "link_fetch_failed") && attempt < DOWNLOAD_TRIES.length + 1 && !job.signal?.aborted;
            if (!again) throw e;
            log(`[clips] download try ${attempt} of ${job.id} refused (${e.code}: ${String(e.message).slice(0, 80)}); trying again`);
            await new Promise((ok) => setTimeout(ok, DOWNLOAD_TRIES[attempt - 1]));
          }
        }
      }
      catch (e) {
        // a download that stopped part way still came through the proxy (and was not counted before Nov 7 2026)
        const part = await partialBytes(dir!);
        const usd = (part / 1e9) * proxyPaidUsdPerGb(env);
        if (usd > 0) recordEvent({ user_id: u, kind: "vendor", name: "youtube_proxy", usd, props: { job: job.id, bytes: part, seconds, partial: true } });
        throw e;
      }
      if (key) await keepVideo(cdir, key, file, env).catch((e: any) => log(`[clips] not kept ${job.id}: ${String(e?.message ?? e).slice(0, 120)}`));
      // a 1080 request that came back at 720 lines or fewer is the video's best: it is also what a 720 request gets
      // (Nov 7 2026: an "original" run of a 720p video downloaded the same 211 MB again under the other name)
      if (key && height > 720) { const lines = await (deps.lines ?? (async (f: string) => (await probeLocal(f)).h))(file).catch(() => 0); const low = videoCacheKey(o.url, 720, language);
        if (lines > 0 && lines <= 720 && low) await keepVideo(cdir, low, file, env).catch(() => undefined); }
      return file;
    })();
    if (key) inFlight.set(key, run);
    try { await run; } finally { if (key && inFlight.get(key) === run) inFlight.delete(key); }
    ytFile = file;
    // what came through the proxy, measured: the price assumes CLIP_COST.full_bytes_per_second
    const bytes = await stat(file).then((x) => x.size).catch(() => 0);
    fetched = { s: Math.round((Date.now() - began) / 1000), bytes };
    const usd = (bytes / 1e9) * proxyPaidUsdPerGb(env);
    log(`[clips] fetched ${JSON.stringify({ job: job.id, mb: Math.round(bytes / 1e5) / 10, seconds: Math.round((Date.now() - began) / 1000), bytes_per_video_second: seconds ? Math.round(bytes / seconds) : null, usd: Math.round(usd * 1000) / 1000 })}`);
    if (usd > 0) recordEvent({ user_id: u, kind: "vendor", name: "youtube_proxy", usd, props: { job: job.id, bytes, seconds } });
    return file;
  };
  // Lean (STUDIO_CLIPS_LEAN=on, Nov 15 2026): the sound alone first (a few MB: heard, chosen from, and laid under every
  // clip), then each clip's own stretch of the picture, a few clips ahead of the cutter. A stretch that fails switches
  // the rest of the run to the whole video (fetched once), so a refusal costs time, never a clip.
  // STUDIO_CLIPS_LEAN_SHARP=on fetches the most lines up to 1080 at any frame rate (a 60 fps video's 1080 lines, not its
  // 720 at 30 fps): sharper vertical crops, still far fewer bytes than the whole video.
  const lean = youtube && (env.STUDIO_CLIPS_LEAN === "on" || longRun);
  const sharp = env.STUDIO_CLIPS_LEAN_SHARP === "on" || hd;
  let soundFile: string | null = null;
  const leanStat = { bytes: 0, sound_bytes: 0, calls: 0, sound_s: 0, stretch_s: 0, wait_s: 0, fallback: false, av1: 0 };
  // the whole video in place of what failed: one at a time on the server and only when it fits the temp folder (Dec 26 2026)
  const wholeInstead = (seconds: number) => wholeVideoTurn(job.id, wholeVideoBytes(seconds, hd), () => fetchYouTube(seconds), { env, signal: job.signal });
  // lean: the sound could not be fetched after its tries; the run goes on the whole video (another route, its own tries)
  // rather than asking the person for the file
  let soundFailed = false;
  const soundOrWhole = async (seconds: number): Promise<string> => {
    try { return await fetchSound(); } catch (e: any) {
      if (!blockedByYouTube(e) || job.signal?.aborted) throw e;
      log(`[clips] lean sound of ${job.id} failed (${e.code}); the whole video instead`);
      await renew(sb, job, { message: "Fetching the video" });
      if (!(await wholeInstead(seconds))) {
        // too big to fetch whole: tried again later, and only the last attempt asks for the file
        log(`[clips] the whole video of ${job.id} does not fit the temp folder now`);
        if ((job.attempts ?? 1) < 3) throw new ClipsError("clips_sound_unavailable", "YouTube would not send this video's sound; trying again", 502, true);
        throw e;
      }
      soundFailed = true; leanStat.fallback = true;
      return ytFile!;
    }
  };
  const leanSpent = (bytes: number, part: "sound" | "stretch") => {
    leanStat.bytes += bytes + LEAN.call_bytes; leanStat.calls++;
    const usd = ((bytes + LEAN.call_bytes) / 1e9) * proxyPaidUsdPerGb(env);
    if (usd > 0) recordEvent({ user_id: u, kind: "vendor", name: "youtube_proxy", usd, props: { job: job.id, bytes: bytes + LEAN.call_bytes, seconds: Number(o.seconds) || 0, lean: part } });
  };
  const fetchSound = async (): Promise<string> => {
    const language = o.language && o.language !== "original" ? String(o.language) : null;
    const began = Date.now();
    // handed over by the server before this one with its sound: nothing comes through the proxy again (its size still
    // counts, so the run settles on the same price)
    if (job.progress?.sound_kept && handoverOn(env)) {
      const kept = await takeSound(sb, job.id);
      if (kept) {
        const f = join(dir!, "lean-sound-kept");
        await writeFile(f, kept);
        leanStat.sound_bytes += kept.length + LEAN.call_bytes;
        log(`[clips] sound handed over ${JSON.stringify({ job: job.id, mb: Math.round(kept.length / 1e5) / 10 })}`);
        return (soundFile = f);
      }
    }
    const once = (fresh = false) => (deps.sound ?? ((x, t, l, sig, f) => youtubeSound(x, t, { env, fetch: deps.fetch, language: l, signal: sig, fresh: f })))(o.url, join(dir!, "lean-sound"), language, job.signal, fresh);
    // (a retry asks the proxy for a fresh session: the one that failed may be a bad home connection)
    const again = (ms: number) => async (e: any) => { if (e?.code === "link_stopped" || job.signal?.aborted) throw e; await new Promise((ok) => setTimeout(ok, ms)); return once(true); };
    let tries = once(); for (const ms of soundRetryMs(env)) tries = tries.catch(again(ms));
    const file = await tries;
    const bytes = await stat(file).then((x) => x.size).catch(() => 0);
    leanSpent(bytes, "sound"); leanStat.sound_bytes += bytes + LEAN.call_bytes; leanStat.sound_s += (Date.now() - began) / 1000;
    log(`[clips] lean sound ${JSON.stringify({ job: job.id, mb: Math.round(bytes / 1e5) / 10, seconds: Math.round((Date.now() - began) / 1000) })}`);
    soundFile = file;
    return file;
  };
  try {
    if (!collectionId) throw new ClipsError("clips_invalid", "the run has no collection");
    dir = await mkdtemp(join(tmpdir(), "studio-clips-")); noteRunDir(job.id, dir);
    // a long run's sound: in pieces in storage (fetched once, by whichever attempt gets there first)
    let longPieces: Piece[] | null = null;
    const lc = (): LongCtx => ({ sb, deps: { ...deps, loudness: deps.loudness ?? loudnessTrack }, env, log, job, dir: dir!, url: o.url, language: o.language && o.language !== "original" ? String(o.language) : null,
      seconds: Number(o.seconds) || 0, renew: (pr) => renew(sb, job, pr), spent: (b) => { leanSpent(b, "sound"); leanStat.sound_bytes += b + LEAN.call_bytes; },
      tmpLimit: tmpLimit(env), tmpUsed: deps.tmpUsed ?? (() => tmpUsed()), ffmpeg: (deps as any).longFfmpeg ?? ((a: string[], x?: { timeoutMs?: number }) => ffmpeg(a, x)) });
    // (up to 8 hours: the whole sound in 30-minute pieces; over 8 hours: the sound of the regions heard, kept by the hearing)
    const piecesNow = async (): Promise<Piece[]> => (longPieces ??= (Number(o.seconds) || 0) > LONG.sound_max_seconds
      ? (await keptRegionSound(sb, job.id)) ?? (() => { throw new ClipsError("clips_sound_missing", "the sound heard for this video is gone; reading it again", 502, true); })()
      : (await longSound(lc())).pieces);
    // A. The plan: from an earlier attempt of this run, from the run this one finishes (plan_from), or made now.
    const fromId: string = o.plan_from ?? collectionId;
    const saved = await sb.storage.from("studio-outputs").download(planKey(u, fromId));
    if (!saved.error && saved.data) plan = JSON.parse(Buffer.from(await saved.data.arrayBuffer()).toString("utf8"));
    if (!plan) {
      if (o.plan_from) throw new ClipsError("clips_plan_missing", "The moments chosen earlier are gone; start a new run", 409);
      await renew(sb, job, { collection_id: collectionId, stage: "reading", done: 0, total: 0, message: "Reading the video" });
      let lines: Line[] = [], words: TimedWord[] | null = null, events: AudioEvent[] = [], excess: number[] | null = null, transcribed = false, blocked = false, heardLanguage: string | null = null, sampled = false;
      let meta: ChooseInput["meta"] = { title: o.source?.title ?? null, channel: o.source?.channel ?? null, description: "", chapters: [], replay: [] };
      let seconds = Number(o.seconds) || 0;
      // the sound: its loudness every second, then (with speech-to-text on) every word, speaker and laugh
      const listen = async (src: SourceInput): Promise<boolean> => {
        await renew(sb, job, { stage: "transcribing", message: "Listening to every word" });
        const mp3 = join(dir!, "sound.mp3");
        await (deps.extractAudio ?? defaultExtractAudio)(src, mp3);
        const rms = await (deps.loudness ?? loudnessTrack)(mp3, dir!).catch((e: any) => { log(`[clips] loudness skipped ${job.id}: ${String(e?.message ?? e).slice(0, 120)}`); return [] as number[]; });
        if (rms.length) excess = loudnessExcess(rms);
        if (!deps.words && !env.ELEVENLABS_API_KEY) return false;
        // through Scribe, or Groq when Scribe is out of credits or refuses (studio-stt.ts hearWords); the cost ledger
        // (audit Nov 24 2026: YouTube Clips' speech-to-text wrote no row) gets the seconds of sound sent under the door used
        const heard = await (deps.words ?? (async (audio) => { const r = await hearWords({ env, fetch: deps.fetch, log }, { audio, events: true, seconds: rms.length || seconds, use: "clips", userId: job.user_id ?? null, job: job.id }); if (r.door === "groq") log(`[clips] heard through the backup door ${job.id} (no speakers or laughs)`); return { words: r.words, events: r.events, language: r.language }; }))(await readFile(mp3));
        words = Array.isArray(heard) ? heard : heard.words;
        events = Array.isArray(heard) ? [] : heard.events ?? [];
        heardLanguage = Array.isArray(heard) ? null : heard.language ?? null;
        transcribed = true;
        lines = linesFromWords(words);
        return true;
      };
      if (o.platform === "youtube") {
        const m = await (deps.meta ?? ((x) => youtubeMeta(deps, x)))(o.url);
        meta = { title: m.title, channel: m.channel, description: m.description, chapters: m.chapters, replay: m.replay };
        seconds = m.seconds ?? seconds;
        if (longRun) {
          // (at most STUDIO_CLIPS_LONG_MAX_READS long runs read at once: their audio work runs outside the cutter)
          await longReadGate(env).run(async () => {
          // over 3 hours (studio-clips-long.ts; R&D docs/clips/LONG_VIDEO_COST_RND_2026-12-03.md): YouTube's captions are
          // skimmed by Haiku with the reaction tags, the heatmap and (up to 8 hours) the loudness; only the candidates'
          // stretches are heard by Scribe; Opus then decides on those below, as for any video. Never the captions-and-
          // upload route (a video this long cannot be uploaded instead)
          await renew(sb, job, { message: "Reading the captions" });
          let cap0: { words: TimedWord[]; events: AudioEvent[]; bytes: number };
          try { cap0 = await longCaptions(lc()); } catch (e: any) {
            // YouTube refused our servers its captions every try (Dec 3 2026, a Spanish show, nine refusals): the backup
            // source's transcript (a time a line) stands in; the sound and the clips still come from YouTube
            if (!(e instanceof LongError && e.code === "clips_youtube_refused")) throw e;
            const segs = await (deps.transcript ?? ((x: string) => youtubeTranscript(deps, x)))(o.url).catch(() => null);
            if (!segs?.length) throw e;
            log(`[clips-long] captions refused; the backup transcript instead ${JSON.stringify({ job: job.id, lines: segs.length })}`);
            cap0 = { words: wordsFromSegments(segs), events: [], bytes: 0 };
          }
          const withSound = seconds <= LONG.sound_max_seconds;
          // no captions: up to 8 hours its sound (fetched anyway) is written down by Groq instead; over 8 hours, only its
          // most-replayed parts and samples across it are heard (same price; the run says so)
          if (!cap0.words.length && !withSound) sampled = true;
          else if (!cap0.words.length) {
            if (!env.GROQ_API_KEY) throw new ClipsError("clips_no_captions", "This video has no captions, so Clips can only take up to 3 hours of it. Nothing was charged", 422);
            await renew(sb, job, { message: "Fetching the sound" });
            const t = await longTranscribe(lc(), await piecesNow());
            log(`[clips-long] no captions: transcribed ${JSON.stringify({ job: job.id, words: t.words.length, seconds: Math.round(t.seconds) })}`);
            cap0 = { words: t.words, events: [], bytes: 0 };
            if (!cap0.words.length) throw new ClipsError("clips_no_speech", "Nobody speaks in this video, so there is nothing to choose clips from", 422);
          }
          if (withSound) { await renew(sb, job, { message: "Fetching the sound" }); const rms = await longLoudness(lc(), await piecesNow()); excess = rms.some((v) => v > -90) ? loudnessExcess(rms) : null; }
          const want = Math.max(1, Math.min(Number(o.count ?? o.max_clips) || likelyClips(seconds, length), countCap(seconds || 600, length)));
          if (sampled) log(`[clips-long] no captions over 8 hours: sampling ${JSON.stringify({ job: job.id, video_s: Math.round(seconds), replay: meta.replay.length })}`);
          const loudAt = excess ? loudPeaks(excess, Math.max(40, Math.ceil(seconds / 3600) * 14)) : [];
          const clines = annotateLines(linesFromWords(cap0.words), cap0.events, excess);
          await renew(sb, job, { stage: "transcribing", message: sampled ? "Finding the parts to listen to" : "Skimming the whole video" });
          // the scan: kept as it goes (a restart pays for none of it again)
          const scanKey = `${u}/clips/${collectionId}/scan.json`;
          const cw = windows(clines), ctotal = clines.length ? Math.max(1, clines[clines.length - 1].end - clines[0].start) : 1;
          const scanned: Record<string, RawMoment[]> = await (async () => { const r = await sb.storage.from("studio-outputs").download(scanKey).catch(() => null); if (!r || r.error || !r.data) return {}; try { const j = JSON.parse(Buffer.from(await r.data.arrayBuffer()).toString("utf8")); return j?.n === cw.length && j.done ? j.done : {}; } catch { return {}; } })();
          const scanDeps: ClipsDeps = { ...deps, env: { ...env, STUDIO_CLIPS_MODEL: env.STUDIO_CLIPS_SCAN_MODEL || LONG.scan_model } };
          for (let k = 0; k < (sampled ? 0 : cw.length); k += LONG.choose_parallel) {
            await Promise.all(cw.slice(k, k + LONG.choose_parallel).map(async (w, j) => {
              if (Array.isArray(scanned[String(k + j)])) return;
              const share = (w[w.length - 1].end - w[0].start) / ctotal;
              scanned[String(k + j)] = await ((deps as any).scan ?? deps.choose ?? ((x: ChooseInput) => chooseWithClaude(scanDeps, x, u)))({ lines: w, meta, length, peaks: loudAt, wanted: Math.max(4, Math.ceil(want * LONG.scan_per_clip * share) + 2) });
            }));
            await sb.storage.from("studio-outputs").upload(scanKey, Buffer.from(JSON.stringify({ n: cw.length, done: scanned })), { contentType: "text/plain", upsert: true }).then(() => undefined, () => undefined);
          }
          const byLine = new Map(clines.map((l) => [l.i, l]));
          const cands: Cand[] = Object.values(scanned).flat().map((r) => ({ start: byLine.get(Number(r.start_line))?.start ?? -1, end: byLine.get(Number(r.end_line))?.end ?? -1, score: Number(r.score) || 0, from: "scan" as const })).filter((c) => c.start >= 0 && c.end > c.start);
          // free signals: reaction tags where several come together, the loudest stretches, the heatmap's peaks
          const reacts = cap0.events.filter((e) => /laugh|scream|cheer|applause|gasp|shout|yell/.test(e.text)).map((e) => e.start);
          const busyAt = reacts.map((t) => ({ t, n: reacts.filter((x) => Math.abs(x - t) <= 45).length })).sort((a, b) => b.n - a.n);
          for (const { t } of busyAt) { if (cands.filter((c) => c.from === "tag").length >= LONG.extra_tags) break; if (!cands.some((c) => c.from === "tag" && Math.abs(c.start + 45 - t) < 60)) cands.push({ start: Math.max(0, t - 45), end: t + 15, score: 0, from: "tag" }); }
          for (const pk of loudAt.slice(0, want * LONG.extra_loud_per_clip)) cands.push({ start: Math.max(0, pk.start - 30), end: pk.end + 15, score: 0, from: "loud" });
          for (const h of meta.replay.filter((r) => r.start > 0 && r.score >= 0.5).sort((a, b) => b.score - a.score).slice(0, LONG.extra_heat)) cands.push({ start: h.start, end: h.end, score: 0, from: "heat" });
          if (sampled) cands.push(...sampleCands(seconds, meta.replay));
          const regions = regionsFrom(cands, { budget: LONG.heard_budget_seconds, pad: LONG.region_pad, max: LONG.region_max, duration: seconds });
          // (hours of music or silence: the skim found nothing worth hearing; nothing else is fetched or paid for)
          if (!regions.length) throw new ClipsError("clips_none_found", "No moment in this video stands out enough to be a clip", 422);
          const h = await hearRegions(lc(), regions, withSound ? await piecesNow() : null);
          if (!withSound) longPieces = h.sound;
          words = h.words; events = h.events; heardLanguage = h.language; transcribed = true; lines = linesFromWords(h.words);
          log(`[clips-long] scan ${JSON.stringify({ job: job.id, video_s: Math.round(seconds), caption_words: cap0.words.length, windows: cw.length, cands: { scan: cands.filter((c) => c.from === "scan").length, tag: cands.filter((c) => c.from === "tag").length, loud: cands.filter((c) => c.from === "loud").length, heat: cands.filter((c) => c.from === "heat").length }, regions: regions.length, heard_s: h.heard_s, skipped: h.skipped, with_sound: withSound })}`);
          }, () => renew(sb, job, { message: "In the queue" }), { book: false });
        } else {
        // the whole video first: its sound is heard properly (every word, who says it, the laughs), and the clips are cut from it
        let heard = false;
        // heard before (the same video and sound track, in the last week): its words, speakers, laughs and loudness are
        // reused, and the video is only fetched (or reused) for cutting
        const hkey = heardKey(o.url, o.language);
        const kept = hkey ? await loadHeard(sb, hkey) : null;
        if (kept) {
          words = kept.words; events = kept.events; heardLanguage = kept.language; excess = kept.excess; transcribed = true; lines = linesFromWords(kept.words); heard = true;
          log(`[clips] heard before ${JSON.stringify({ job: job.id, key: hkey })}`);
        } else try {
          await renew(sb, job, { message: lean ? "Fetching the sound" : "Fetching the video" });
          if (lean) heard = await listen({ video: await soundOrWhole(seconds), audio: null, proxy: null, width: 0, height: 0, fps: null });
          else { await fetchYouTube(seconds); heard = await listen({ video: ytFile!, audio: null, proxy: null, width: 0, height: 0, fps: null }); }
          if (heard && hkey && words) await saveHeard(sb, hkey, { words, events, language: heardLanguage, excess }).catch((e: any) => log(`[clips] heard not kept ${job.id}: ${String(e?.message ?? e).slice(0, 120)}`));
        } catch (e: any) {
          if (!blockedByYouTube(e)) throw e;
          blocked = true;
          log(`[clips] YouTube refused the download of ${job.id} (${e.code}); choosing from its captions`);
        }
        if (!heard) {
          const segs = await (deps.transcript ?? ((x) => youtubeTranscript(deps, x)))(o.url);
          if (segs?.length) lines = linesFromSegments(segs);
          else if (blocked && env.ELEVENLABS_API_KEY) {
            const sound = join(dir!, "youtube-sound");
            await (deps.ytAudio ?? ((x, t) => youtubeAudio(x, t, { env, fetch: deps.fetch })))(o.url, sound);
            await listen({ video: sound, audio: null, proxy: null, width: 0, height: 0, fps: null });
          } else throw new ClipsError("clips_no_transcript", "That video has no captions to read; upload the file instead", 422);
        }
        }
      } else {
        await listen(await signedSource(sb, u, job.asset_id!));
      }
      if (!lines.length) throw new ClipsError("clips_no_speech", "Nobody speaks in this video, so there is nothing to choose clips from", 422);
      lines = annotateLines(lines, events, excess);
      // (a long video: about 14 loud stretches an hour, so every window has its own)
      const peaks = excess ? loudPeaks(excess, longRun ? Math.max(40, Math.ceil(seconds / 3600) * 14) : 40) : [];
      await renew(sb, job, { stage: "choosing", message: "Finding the moments that stand out" });
      const cap = Math.max(1, Math.min(Number(o.count ?? o.max_clips) || likelyClips(seconds, length), countCap(seconds || 600, length)));
      const parts = windows(lines);
      const total = Math.max(1, (lines[lines.length - 1].end - lines[0].start));
      const picks: RawMoment[] = [];
      // a long run keeps each window's picks as it goes (a restart re-reads none of them) and reads four windows at once
      const picksKey = `${u}/clips/${collectionId}/picks.json`;
      const savedPicks: Record<string, RawMoment[]> = longRun ? await (async () => {
        const r = await sb.storage.from("studio-outputs").download(picksKey).catch(() => null);
        if (!r || r.error || !r.data) return {};
        try { const j = JSON.parse(Buffer.from(await r.data.arrayBuffer()).toString("utf8")); return j?.n === parts.length && j.done && typeof j.done === "object" ? j.done : {}; } catch { return {}; }
      })() : {};
      const step = longRun ? LONG.choose_parallel : 3;
      for (let k = 0; k < parts.length; k += step) {
        const batch = await Promise.all(parts.slice(k, k + step).map((w, j) => {
          const saved = savedPicks[String(k + j)];
          if (Array.isArray(saved)) return Promise.resolve(saved);
          const share = (w[w.length - 1].end - w[0].start) / total;
          return (deps.choose ?? ((x) => chooseWithClaude(deps, x, u)))({ lines: w, meta, length, peaks, wanted: Math.max(3, Math.ceil(cap * share * 1.3) + 2) }).then((r) => { savedPicks[String(k + j)] = r; return r; });
        }));
        picks.push(...batch.flat());
        if (longRun) {
          await sb.storage.from("studio-outputs").upload(picksKey, Buffer.from(JSON.stringify({ n: parts.length, done: savedPicks })), { contentType: "text/plain", upsert: true }).then(() => undefined, () => undefined);
          if (k + step < parts.length) await renew(sb, job, { message: `Finding the moments that stand out (${k + step} of ${parts.length} parts read)` });
        }
      }
      // a few spares past the count, strongest first, for any clip that cannot be cut (Nov 27 2026: 5 of 17 runs came
      // out short while unused moments of 66-83 sat in the same run)
      const room = cap + spareCount(cap);
      let pool = finalizeMoments(picks, lines, words, length, room, CLIP_LIMITS.min_score, events);
      let moments = pool.slice(0, cap);
      // Fewer than asked: one more look at the stretches no pick covers, for the next strongest moments (still 60+).
      if (moments.length < cap && lines.length > 40) {
        const covered = (l: Line) => moments.some((m) => l.end > m.start - 2 && l.start < m.end + 2);
        const rest = lines.filter((l) => !covered(l));
        if (rest.length > 20) {
          await renew(sb, job, { message: `Found ${moments.length}; looking for ${cap - moments.length} more` });
          const more = (await Promise.all(windows(rest).slice(0, 3).map((w) => (deps.choose ?? ((x) => chooseWithClaude(deps, x, u)))({ lines: w, meta, length, peaks, wanted: cap - moments.length + 2, second: true })))).flat();
          if (more.length) { pool = finalizeMoments([...picks, ...more], lines, words, length, room, CLIP_LIMITS.min_score, events); moments = pool.slice(0, cap); }
        }
      }
      if (!moments.length) throw new ClipsError("clips_none_found", "No moment in this video stands out enough to be a clip", 422);
      // every moment Claude offered (kept or not), where it sits and its score: what the picker had to choose from, so a
      // run whose clips bunch in one part of the video can be checked (Nov 16 2026: 4 of 5 came from one 11-minute scene)
      { const at = new Map(lines.map((l) => [l.i, l.start]));
        log(`[clips] candidates ${JSON.stringify({ job: job.id, video_s: Math.round(seconds), kept: moments.map((m) => Math.round(m.start)), offered: picks.map((r) => [Math.round(at.get(Number(r.start_line)) ?? -1), Math.round(Number(r.score))]).sort((a, b) => a[0] - b[0]) })}`); }
      plan = { moments, spares: pool.slice(cap), seconds, transcribed, title: meta.title ?? o.source?.title ?? null, downloaded: !blocked, language: heardLanguage, ...(sampled ? { sampled: true } : {}) };
      if (heardLanguage) log(`[clips] language ${JSON.stringify({ job: job.id, heard: heardLanguage, asked: o.language ?? "original" })}`);
      const up = await sb.storage.from("studio-outputs").upload(planKey(u, collectionId), Buffer.from(JSON.stringify(plan)), { contentType: "text/plain", upsert: true });
      if (up.error) log(`[clips] plan not saved ${job.id}: ${up.error.message}`);
    }
    const p = plan!;
    const price = priceOf(o, plans, env, p.seconds);
    const todo = p.moments.filter((m) => !made.some((x) => x.rank === m.rank));
    // the spares not yet used (a retry keeps what an earlier attempt made from them); the run never makes more than asked
    const spares = (p.spares ?? []).filter((m) => !made.some((x) => x.rank === m.rank));
    const target = p.moments.length;
    // B. The source for cutting: the YouTube file (fetched above, or again on a retry), or the upload.
    let src: SourceInput;
    if (youtube) {
      try {
        if (longRun) { if (todo.length) await piecesNow(); }
        else if (lean && !soundFailed) { if (!soundFile && todo.length) { await renew(sb, job, { message: "Fetching the sound" }); await soundOrWhole(p.seconds); } }
        else if (!ytFile && todo.length) { await renew(sb, job, { message: "Fetching the video" }); await fetchYouTube(p.seconds); }
        src = lean && !soundFailed ? { video: "", audio: soundFile, proxy: null, width: 0, height: 0, fps: null } : { video: ytFile ?? join(dir, "youtube.mp4"), audio: null, proxy: null, width: 0, height: 0, fps: null };
      } catch (e: any) {
        if (!blockedByYouTube(e)) throw e;
        // (refused now is often let through a little later: the person is asked for the file only on the last attempt)
        if ((job.attempts ?? 1) < 3) throw new ClipsError("clips_youtube_refused", "YouTube refused the download; trying again", 502, true);
        // YouTube refused our servers: keep the chosen moments, charge for choosing only, ask for the file.
        const charged = Math.min(price.lite, job.credits_reserved);
        const note = `YouTube would not let our servers download this video. We picked ${p.moments.length} ${p.moments.length === 1 ? "moment" : "moments"}; upload the same video and we will cut them (choosing is already paid).`;
        await setCollection({ status: "needs_file", note });
        await renew(sb, job, { stage: "done", outcome: "needs_file", total: p.moments.length, charged }).catch(() => undefined);
        const done = await sb.rpc("studio_complete", { p_job: job.id, p_token: job.lease_token, p_outputs: [], p_credits_charged: charged });
        if (done.error) throw done.error;
        log(`[clips] needs_file ${job.id} ${e.code}`);
        return "needs_file";
      }
    } else src = await signedSource(sb, u, job.asset_id!);
    let sLeft = Math.round(todo.reduce((a, m) => a + (m.end - m.start), 0));
    await renew(sb, job, { collection_id: collectionId, stage: "cutting", done: made.length, total: p.moments.length, message: `Cutting clip ${Math.min(made.length + 1, p.moments.length)} of ${p.moments.length}`, made, clip_s_total: sLeft, clip_s_left: sLeft, stage_at: new Date().toISOString() }); // a fresh clock for this attempt's cutting
    // C. Cut: each clip through the server's cutter (cutGate), which several runs share clip by clip, first come first
    //    served. Two renders at once on one CPU are no faster, and ran it out of memory (Oct 31 2026).
    const ctx: CutCtx = { sb, deps, u, dir, src, format, collectionId, sourceTitle: p.title, jobId: job.id, length, ...(hd ? { tall: true } : {}), ...(o.watermark === true ? { mark: true } : {}), captions: o.captions ? (await import("./studio-caption-video.js")).cleanSettings(o.captions) : null };
    let full: ClipsError | null = null;
    const cutOne = async (m: Moment, from: SourceInput) => {
      for (let attempt = 0; ; attempt++) {
        try { return await (deps.cut ?? cutClip)(from === src ? ctx : { ...ctx, src: from }, m); } catch (e: any) {
          if (e instanceof ClipsError && (e.code === "storage_full" || e.code === "too_many_files" || e.code === "clip_too_short" || e.code === "clip_no_picture")) throw e;
          if (attempt >= 1) throw e;
        }
      }
    };
    // The remote cutter (clip-cutter-remote.ts; off unless STUDIO_REMOTE_CUT covers this account): the clip's ffmpeg work
    // on a machine of its own, a few clips of a run side by side. Null when it could not, and the clip is cut here.
    const remote = (!deps.cut || !!deps.cutFar) && remoteCutOn(env, u);
    const farTimes: Array<[number, number]> = []; let farBack = 0;
    // On standby (clip-cutter-standby.ts): used while there is a line, left alone otherwise, when failing, or past the
    // day's safety limit. STUDIO_REMOTE_CUT_MODE=always: every clip.
    const farOpen = () => remote && !remotePaused() && !overDayLimit(env);
    const farHelps = () => farOpen() && (alwaysFar(env) || lineNow(env));
    // a newer server is up (studio-leases.ts): it makes the clips still to come; those being cut are finished first
    const newer = () => { if (shouldHandOver(env)) throw new ClipsError("handed_over", "a newer server carries on", 503, true); };
    const cutFar = async (m: Moment, from: SourceInput): Promise<CutResult | null> => {
      if (!farOpen()) return null;
      const far = new RemoteClip({ env, fetch: deps.fetch, log, signal: job.signal }, sb, dir!, String(m.rank));
      try {
        const t0 = Date.now();
        const r = await remoteGate(env).run(async () => { newer(); return (deps.cutFar ?? cutClip)({ ...ctx, src: from, far }, m); }, undefined, { book: false, order: Date.parse(String((job as any).created_at ?? "")) || undefined });
        farTimes.push([Math.round(r.seconds * 10) / 10, Math.round((Date.now() - t0) / 100) / 10]);
        noteRemote(true); return r;
      } catch (e: any) {
        if (job.signal?.aborted) throw new ClipsError("lease_lost", "lease lost");
        if (e instanceof ClipsError && ["lease_lost", "handed_over", "storage_full", "too_many_files", "clip_too_short", "clip_no_picture"].includes(e.code)) throw e;
        farBack++; if (e?.counts !== false) noteRemote(false, log, Date.now(), env);
        log(`[clips] clip ${m.rank} of ${job.id} cut here instead of remotely: ${String(e?.message ?? e).slice(0, 200)}`);
        return null;
      } finally { await far.done().catch(() => undefined); }
    };
    // One at a time within the run, whatever is cut side by side: fetching a clip's part (the lean fallback counts
    // failures in order; two at once could send the run to the whole video), this server's own cutter (a run takes one
    // place in its line, as always), and saving the progress (an older save must not land on a newer one).
    const inLine = () => { let last: Promise<unknown> = Promise.resolve(); return <T>(f: () => Promise<T>): Promise<T> => { const p = last.then(f, f); last = p.catch(() => undefined); return p; }; };
    const fetchLine = inLine(), hereLine = inLine(), sayLine = inLine();
    const say = (progress: () => Record<string, any>) => sayLine(() => renew(sb, job, progress()));
    const queue = [...todo];
    // lean: each clip's stretch (a second either side), fetched a few clips ahead; null when it could not be fetched
    let leanOff = !lean || soundFailed;
    const stretchHeight = hd ? 1080 : 720;
    // (SD only, Dec 3 2026 live test: 720p AV1 came down every time, 13-27 % fewer bytes a clip-second, no slower; 1080p
    //  AV1 at 60 fps failed every try on 3 stretches, and decoding it starved the 2-CPU server shared with customers'
    //  runs: framing timed out on two clips. HD and sharp stretches keep today's track.)
    const av1 = !leanOff && !sharp && clipsAv1On(env, u) && await (deps.dav1d ?? dav1dReady)().catch(() => false);
    const stretches = new Map<number, Promise<{ file: string; t0: number } | null>>();
    // The video went private or was taken down while the run was going (Dec 27 2026, run 461848c9: the sound came at 2:37,
    // YouTube answered "Private video" from 2:40, and the person was told at 2:56, after every spare, a ten-minute wait
    // for room for the whole video and a second attempt). Said twice, the second time on a fresh session, it is true for
    // the whole run: what is already fetched is still cut, nothing more is asked for, and the run is not started again.
    let gone = false;
    const isGone = (e: any) => e instanceof LinkError && e.gone;
    const stretchOf = (m: Moment) => {
      let pr = stretches.get(m.rank);
      if (!pr) {
        pr = (async () => {
          if (gone) return null;
          const began = Date.now();
          let saidGone = 0;
          // (YouTube refuses a request now and then and lets the same one through seconds later: through the real proxy
          // on Nov 15 2026, 4 of ~30 calls were refused once and every retry went through; two more tries, 3 s and 8 s apart)
          const once = (fresh = false) => (deps.stretch ?? ((x, a, b, t, so) => youtubeStretch(x, a, b, t, { env, fetch: deps.fetch, ...so, probe: (f) => probeStretch(f).catch(() => null) })))(
            o.url, Math.max(0, m.start - 1), m.end + 1, join(dir!, `lean-${m.rank}`), { maxHeight: stretchHeight, sharp, av1, signal: job.signal, fresh });
          try {
            // (each retry on a fresh proxy session, Nov 15 2026: the first live run's session went bad and every retry on it
            //  failed; Nov 23 2026 run ff37f63e: the proxy was refusing for a few minutes, four stretches got through on a
            //  fresh session and one ran out of its three tries in 11 s, sending the run to a 194 MB whole download.
            //  Now two more tries, 20 s and 45 s later, before a stretch counts as failed)
            const again = (ms: number) => async (e: any) => { if (e?.code === "link_stopped" || job.signal?.aborted) throw e; if (isGone(e) && (gone || ++saidGone >= 2)) { gone = true; throw e; } await new Promise((ok) => setTimeout(ok, ms)); return once(true); };
            let tries = once();
            for (const ms of stretchRetryMs(env)) tries = tries.catch(again(ms));
            const r = await tries;
            leanSpent(await stat(r.file).then((x) => x.size).catch(() => 0), "stretch"); leanStat.stretch_s += (Date.now() - began) / 1000; if (r.av1) leanStat.av1++;
            return r;
          } catch (e: any) {
            if (e?.code === "link_stopped" || job.signal?.aborted) throw e;
            log(`[clips] lean stretch ${m.rank} of ${job.id} failed every try: ${String(e?.message ?? e).slice(0, 200)}`);
            if (!gone) noteProblem("stretch_failed", String(e?.message ?? e), { rank: m.rank });
            return null;
          }
        })();
        pr.catch(() => undefined);
        stretches.set(m.rank, pr);
      }
      return pr;
    };
    // one more try for a failed stretch, on a fresh proxy session (the lean rescue below)
    const rescue = (m: Moment) => {
      const pr = (async () => {
        const began = Date.now();
        try {
          const r = await (deps.stretch ?? ((x, a, b, t, so) => youtubeStretch(x, a, b, t, { env, fetch: deps.fetch, ...so, probe: (f) => probeStretch(f).catch(() => null) })))(
            o.url, Math.max(0, m.start - 1), m.end + 1, join(dir!, `lean-${m.rank}`), { maxHeight: stretchHeight, sharp, av1, signal: job.signal, fresh: true });
          leanSpent(await stat(r.file).then((x) => x.size).catch(() => 0), "stretch"); leanStat.stretch_s += (Date.now() - began) / 1000; if (r.av1) leanStat.av1++;
          return r;
        } catch (e: any) {
          if (e?.code === "link_stopped" || job.signal?.aborted) throw e;
          log(`[clips] lean stretch ${m.rank} of ${job.id} failed its rescue try too: ${String(e?.message ?? e).slice(0, 200)}`);
          return null;
        }
      })();
      pr.catch(() => undefined); stretches.set(m.rank, pr); return pr;
    };
    let rescued = false, wholeRefused = false;
    let whole: Promise<unknown> | null = null;
    // A stretch that fails all its tries costs only its own clip (skipped, its credits back); the whole video (a 30-min video
    // is ~200 MB through the proxy, ~25 stretches' worth) only when a second stretch fails too (the proxy is really down),
    // or when the run has a single clip (nothing else would come out). Stretches already fetched are always used.
    let stretchFails = 0;
    // clips set aside for a failed stretch: cut from the whole video if the run falls back to it, else skipped at the end
    const setAside: Moment[] = [];
    // the clip's picture is its stretch; its sound the whole track, or for a long run the piece(s) it falls in
    const withSound = async (m: Moment, st: { file: string; t0: number }): Promise<SourceInput> => {
      if (!longRun) return { video: st.file, audio: soundFile, proxy: null, width: 0, height: 0, fps: null, offset: st.t0 };
      const snd = await longClipSound({ sb, job }, await piecesNow(), m.start - 1, m.end + 1, dir!, String(m.rank));
      return { video: st.file, audio: snd.audio, audioOffset: snd.offset, cleanup: snd.files, proxy: null, width: 0, height: 0, fps: null, offset: st.t0 };
    };
    const sourceFor = async (m: Moment): Promise<SourceInput> => {
      const fetched = stretches.get(m.rank);
      if (!leanOff || fetched) {
        const began = Date.now();
        const st = await stretchOf(m);
        leanStat.wait_s += (Date.now() - began) / 1000;
        if (st) return withSound(m, st);
        if (gone) throw new ClipsError("clip_video_gone", VIDEO_GONE, 410);
        stretchFails++;
        if (!leanOff && stretchFails < 2 && p.moments.length > 1) throw new ClipsError("clip_stretch_failed", "this clip's part of the video could not be fetched", 502, true);
        // The lean rescue (Nov 29 2026): a second failed stretch is not proof the proxy is down. Run 81b563c4 (Nov 28, 29 min
        // at 1080p, 158 credits) had two stretches time out at the same second ("YouTube took too long to send the video"),
        // then fetched the whole video through the same proxy in 260 s: 228 MB, $1.43, for two clips; the run's margin at
        // the cheapest credit fell to 8 %. Now each failed stretch gets one more try on a fresh session after a pause; if one
        // comes through the trouble has passed and the run stays lean (a stretch that fails again costs its clip, as a single
        // failure always did); only if none comes through is the whole video fetched.
        if (!leanOff && !rescued && p.moments.length > 1) {
          rescued = true;
          const failed = [m, ...setAside];
          log(`[clips] lean rescue for ${job.id}: ${failed.length} failed stretch(es) tried once more in ${Math.round(stretchRescueMs(env) / 1000)} s`);
          await new Promise((ok) => setTimeout(ok, stretchRescueMs(env)));
          const back = await Promise.all(failed.map((x) => rescue(x)));
          if (gone && !back[0]) throw new ClipsError("clip_video_gone", VIDEO_GONE, 410);
          if (back.some(Boolean)) {
            stretchFails = back.filter((x) => !x).length;
            // the clips set aside whose stretch came through go back in line; one that failed again stays set aside (a spare
            // takes its place, or it is skipped with its credits back, as for any single failed stretch)
            const okAside = setAside.filter((_, i) => back[i + 1]), badAside = setAside.filter((_, i) => !back[i + 1]);
            setAside.splice(0, setAside.length, ...badAside); queue.push(...okAside);
            const mine = back[0];
            if (mine) return withSound(m, mine);
            if (stretchFails < 2) throw new ClipsError("clip_stretch_failed", "this clip's part of the video could not be fetched", 502, true);
          }
        }
        // a long run never fetches the whole video (24 hours is ~8 GB on a 2 GB temp disk): the clip is set aside, and a
        // spare takes its place as for any single failed stretch
        // (nor does one whose video is too big for the folder, or that found no room in time)
        if (!longRun && !ytFile && !wholeRefused && !(await wholeInstead(p.seconds))) { wholeRefused = true; log(`[clips] ${job.id} goes on without the whole video: no room for it in the temp folder`); }
        if (longRun || wholeRefused) throw new ClipsError("clip_stretch_failed", "this clip's part of the video could not be fetched", 502, true);
        leanOff = true; leanStat.fallback = true;
        queue.push(...setAside.splice(0)); // the clips set aside come from the whole video too
      }
      if (!ytFile) {
        if (gone) throw new ClipsError("clip_video_gone", VIDEO_GONE, 410);
        whole ??= fetchYouTube(p.seconds);
        try { await whole; } catch (e: any) { if (!isGone(e)) throw e; gone = true; throw new ClipsError("clip_video_gone", VIDEO_GONE, 410); }
      }
      return { video: ytFile!, audio: null, proxy: null, width: 0, height: 0, fps: null };
    };
    if (!leanOff) for (const m of queue.slice(0, LEAN.ahead + 1)) void stretchOf(m);
    const skipped: number[] = [];
    const replaced: Array<[number, number]> = [];
    const refetched = new Set<number>();
    // a clip that cannot be made: the next spare takes its place (its stretch fetched like any other)
    const replace = (m: Moment) => { if (gone) return; const s = spares.shift(); if (!s) return; replaced.push([m.rank, s.rank]); noteProblem("clip_replaced", `clip ${m.rank} replaced by spare ${s.rank}`, { rank: m.rank, spare: s.rank }); queue.push(s); if (!leanOff) void stretchOf(s); log(`[clips] clip ${m.rank} of ${job.id} replaced by spare ${s.rank} (${Math.round(s.start)} s, score ${s.score})`); };
    const madeNow: number[] = [];
    const clipTimes: Array<[number, number]> = [];
    let stopped = false;
    // `helper`: takes a clip only while the extra machines are to be used; the run's first worker always works, and cuts
    // here while this server has a place free
    const worker = async (helper = false) => {
      while (queue.length && !full && !stopped && made.length < target) {
        newer();
        if (helper && !farHelps()) { if (job.signal?.aborted) return; await new Promise((ok) => setTimeout(ok, STANDBY_LOOK_MS)); continue; }
        const m = queue.shift()!;
        if (!leanOff) for (const next of queue.slice(0, LEAN.ahead)) void stretchOf(next);
        try {
          const from = lean ? await fetchLine(() => sourceFor(m)) : src;
          const n = Math.min(made.length + 1, p.moments.length);
          let waited = false;
          const goFar = helper || alwaysFar(env) || (farHelps() && hereFull(env));
          const r = (goFar ? await cutFar(m, from) : null) ?? await hereLine(() => cutGate(env).run(async () => {
            newer(); // (its turn at the cutter came after the newer server did)
            if (waited) await say(() => ({ message: `Cutting clip ${n} of ${p.moments.length}` }));
            // timed inside the cutter: waiting for a turn is not cutting, and must not slow the next estimates
            const t0 = Date.now();
            const res = await cutOne(m, from);
            clipTimes.push([Math.round(res.seconds * 10) / 10, Math.round((Date.now() - t0) / 100) / 10]);
            return res;
          }, () => { waited = true; return say(() => ({ message: `Clip ${n} of ${p.moments.length} · in the queue` })); }, { order: Date.parse(String((job as any).created_at ?? "")) || undefined }));
          if (from.offset != null) await rm(from.video, { force: true }).catch(() => undefined);
          for (const f of from.cleanup ?? []) await rm(f, { force: true }).catch(() => undefined);
          sLeft = Math.max(0, sLeft - Math.round(m.end - m.start));
          made.push({ rank: m.rank, asset_id: r.asset_id, seconds: r.seconds });
          madeNow.push(r.seconds);
          await say(() => ({ clip_at: new Date().toISOString(), clip_s_left: sLeft, done: made.length, total: p.moments.length, message: made.length < p.moments.length ? `Cutting clip ${made.length + 1} of ${p.moments.length}` : "Finishing", made }));
        } catch (e: any) {
          // stopped (by the temp folder's guard, or its lease went to another attempt): the run ends here. Dec 26 2026: the
          // stop was taken for one more failed clip, a spare took its place, and the run the guard had picked went on
          // filling the folder until Render stopped the whole server.
          if (job.signal?.aborted || e?.code === "link_stopped") throw e;
          if (e instanceof ClipsError && (e.code === "storage_full" || e.code === "too_many_files")) { full = e; break; }
          if (e instanceof ClipsError && (e.code === "lease_lost" || e.code === "handed_over")) throw e;
          if (e instanceof ClipsError && e.code === "clip_stretch_failed") { setAside.push(m); log(`[clips] clip ${m.rank} of ${job.id} set aside: its stretch could not be fetched`); noteProblem("clip_set_aside", "its stretch could not be fetched", { rank: m.rank }); continue; }
          // a stretch whose picture did not reach the cut: fetched again once, on a fresh proxy session, then cut again
          if (e instanceof ClipsError && e.code === "clip_no_picture" && lean && !refetched.has(m.rank) && stretches.has(m.rank)) {
            refetched.add(m.rank); stretches.delete(m.rank); queue.unshift(m);
            log(`[clips] clip ${m.rank} of ${job.id} fetched again: ${e.message}`); continue;
          }
          skipped.push(m.rank);
          sLeft = Math.max(0, sLeft - Math.round(m.end - m.start));
          log(`[clips] clip ${m.rank} of ${job.id} skipped: ${String(e?.message ?? e).slice(0, 200)}`);
          replace(m);
        }
      }
    };
    const crew = async () => {
      // every clip under way ends before an error leaves: the run's folder is removed after it
      const ends = await Promise.allSettled(Array.from({ length: remote ? remotePerRun(env) : 1 }, (_, k) => worker(k > 0).catch((e) => { stopped = true; throw e; })));
      const bad = ends.find((x) => x.status === "rejected") as PromiseRejectedResult | undefined;
      if (bad) throw bad.reason;
    };
    await crew();
    // a single failed stretch: its clip is not made (the whole video for one clip would cost more than the run earns);
    // a spare takes its place, and a second failed stretch sends the rest to the whole video as before
    while (setAside.length && spares.length && !full && !gone && made.length < target) {
      for (const m of setAside.splice(0)) { skipped.push(m.rank); sLeft = Math.max(0, sLeft - Math.round(m.end - m.start)); log(`[clips] clip ${m.rank} of ${job.id} skipped: its stretch failed every try`); replace(m); }
      await crew();
    }
    for (const m of setAside.splice(0)) { skipped.push(m.rank); sLeft = Math.max(0, sLeft - Math.round(m.end - m.start)); log(`[clips] clip ${m.rank} of ${job.id} skipped: its stretch failed every try`); }
    if (gone) noteProblem("video_gone", `the video went private or was taken down; ${made.length} of ${p.moments.length} clips made`);
    if (!made.length && gone && !full) throw new ClipsError("link_no_media", VIDEO_GONE, 410);
    if (!made.length) throw new ClipsError(full ? (full as ClipsError).code : "clips_cut_failed", full ? (full as ClipsError).message : "None of the clips could be cut.", full ? 409 : 502, !full);
    // D. Settle on what was made: reading once (at the video's real size), and each clip made. What was reserved for
    //    clips not made, or for a bigger video than this one, goes back.
    // (lean: what came through the proxy, the sound and the stretches, plus the whole video if it had to be fetched)
    const wholeBytes = ytFile ? await stat(ytFile).then((x) => x.size).catch(() => 0) : 0;
    // (the stretches are priced in each clip, so the reading settles on the sound, plus the whole video if a fallback
    //  fetched it: never more than was reserved, so a fallback costs us, not the person)
    const settled = youtube && (ytFile || lean) && plans.length ? { ...price, analysis: settledAnalysis(plans, price, { seconds: p.seconds, length, env, videoBytes: lean ? leanStat.sound_bytes + wholeBytes : wholeBytes }) } : price;
    const charged = Math.min(job.credits_reserved, clipRunCredits(clipsCharge(settled, made.length, { analysis: !o.plan_from }), o.watermark));
    const asked = Number(o.count ?? o.max_clips) || p.moments.length;
    const word = (n: number) => `${n} ${n === 1 ? "clip" : "clips"}`;
    const note = full ? `${made.length} of ${p.moments.length} clips made: ${(full as ClipsError).message}. You were charged for the ${word(made.length)} made; the rest went back.`
      : gone && made.length < target ? `${word(made.length)} made before the channel took the video down or made it private. You were charged for the ${word(made.length)} made; the rest went back.`
      : made.length < target && skipped.length ? `${word(made.length)} made; ${target - made.length} could not be cut. You were charged for the ${word(made.length)} made; the rest went back.`
      : made.length < asked && !o.plan_from ? `This video had ${word(made.length)} strong enough to post, of the ${asked} you asked for. You were charged for ${word(made.length)}; the rest went back.`
      : null;
    // (a long video without captions: say plainly what was heard)
    const told = p.sampled ? ["This video has no captions, so we listened to its most-replayed parts and samples across it rather than every minute; a moment elsewhere may have been missed.", note].filter(Boolean).join(" ") : note;
    await setCollection({ status: "ready", note: told, ...(p.language ? { source: { ...(o.source ?? {}), format, length, language: p.language } } : {}) });
    // what this attempt measured, for the next estimates (a stage it did not run is left out)
    const mk = job.marks ?? {}, end = Date.now();
    const span = (a: string, b: string | null) => (mk[a] ? Math.round(((b && mk[b] ? mk[b] : end) - mk[a]) / 1000) : 0);
    // measured directly where it can be (the download, each clip), so a resumed run counts too
    const ff = fetched as { s: number; bytes: number } | null;
    const timing = { video_s: Math.round(p.seconds),
      // lean: the sound is what the run waits for before hearing; the stretches overlap the cutting (wait_s: how long
      // the cutter waited for one); fetch_mb is everything that came through the proxy
      ...(lean ? { fetch_s: Math.round(leanStat.sound_s), fetch_mb: Math.round((leanStat.bytes + wholeBytes) / 1e5) / 10, fetch_mb_s: 0,
        lean: { sharp, height: stretchHeight, calls: leanStat.calls, stretch_s: Math.round(leanStat.stretch_s), wait_s: Math.round(leanStat.wait_s), fallback: leanStat.fallback, av1: leanStat.av1 } }
        : { fetch_s: ff?.s ?? 0, fetch_mb: ff ? Math.round(ff.bytes / 1e5) / 10 : 0, fetch_mb_s: ff && ff.s ? Math.round((ff.bytes / 1e6 / ff.s) * 100) / 100 : 0 }),
      listen_s: span("transcribing", "choosing"), choose_s: span("choosing", "cutting"),
      cut_s: clipTimes.length ? Math.round(clipTimes.reduce((a, c) => a + c[1], 0)) : 0, clips: clipTimes.length, clip_s: Math.round(clipTimes.reduce((a, c) => a + c[0], 0)), cuts: clipTimes,
      // cut remotely: [seconds of clip, seconds it took], apart from `cuts`, which this server's estimates learn from
      ...(remote ? { remote: { cuts: farTimes, back: farBack } } : {}),
      // how this attempt went against what the person was told (the quote's estimate, made when they started)
      attempt: job.attempts ?? 1, run_s: Math.round((end - attemptAt) / 1000), eta_s: Number(o.eta_seconds) || null,
      total_s: (job.attempts ?? 1) === 1 && job.created_at ? Math.round((end - Date.parse(job.created_at)) / 1000) : null };
    log(`[clips] timing ${JSON.stringify({ job: job.id, length, ...timing, cuts: undefined, per_clip_s: timing.clips ? Math.round((timing.cut_s / timing.clips) * 10) / 10 : null, s_per_clip_second: timing.clip_s ? Math.round((timing.cut_s / timing.clip_s) * 100) / 100 : null, eta_off_s: timing.eta_s && timing.total_s ? timing.total_s - timing.eta_s : null })}`);
    await renew(sb, job, { stage: "done", outcome: made.length < asked && !o.plan_from ? "fewer" : "done", made_count: made.length, asked, charged }).catch(() => undefined);
    const done = await sb.rpc("studio_complete", { p_job: job.id, p_token: job.lease_token, p_outputs: [], p_credits_charged: charged });
    if (done.error) throw done.error;
    // AI hooks chosen with this run (studio-clip-hook-run.ts): their own job, started only now that the run is completed
    // and charged, and never awaited, so nothing there can change this run
    if (o.hooks) void import("./studio-clip-hook-run.js").then((m) => m.startRunHooks(sb, { env, log }, { job, made, collection_id: collectionId })).catch((e) => log(`[clips] hooks not started for ${job.id}: ${String(e?.message ?? e).slice(0, 160)}`));
    if (longRun) await dropLongSound(sb, job.id, log);
    recordEvent({ user_id: u, kind: "feature", name: "clips_done", props: { job: job.id, platform: o.platform, length, clips: made.length, asked, planned: p.moments.length, minutes: Math.round(p.seconds / 60), credits: charged, reserved: job.credits_reserved, timing } });
    // (a lean run that cut at least one clip from a stretch, or fell back: the safety switch counts it)
    if (lean && (leanStat.calls > 1 || leanStat.fallback)) noteLeanOutcome(leanStat.fallback, log);
    return "done";
  } catch (e: any) {
    if (e instanceof LongError) e = new ClipsError(e.code, e.message, e.status, e.retry);
    // (the audio service out of credits or refusing, with no backup door: a retry downloads the video again and fails
    // the same way, Dec 1 2026: three attempts, $0.76 of proxy; its own code so the alert names it)
    const audioDown = scribeDown(e);
    const code = e instanceof ClipsError ? e.code : e instanceof LinkError ? e.code : audioDown ? e.code : "clips_failed";
    // (a download stopped because the lease went to another attempt: that attempt carries on; this one leaves quietly)
    if (code === "lease_lost" || code === "link_stopped" || job.signal?.aborted) return "lease_lost";
    if (code === "handed_over") {
      // the plan and every clip made are saved; the sound goes along too, then the run is back in the queue at once
      const sound = soundFile && !longRun ? await stat(soundFile).then(async (x) => (x.size <= 100e6 ? readFile(soundFile!) : null)).catch(() => null) : null;
      if (sound && await keepSound(sb, job.id, sound)) await renew(sb, job, { sound_kept: true }).catch(() => undefined);
      return (await handBack(sb, job)) ? "handed over" : "lease_lost";
    }
    const retry = e instanceof ClipsError ? e.retry : !(e instanceof LinkError) && !audioDown;
    const last = !retry || (job.attempts ?? 1) >= 3;
    log(`[clips] ${code} ${JSON.stringify({ job: job.id, detail: String(e?.message ?? e).slice(0, 240) })}`);
    const said = String(e?.message ?? code).replace(/[.\s]+$/, "");
    if (last) await setCollection({ status: made.length ? "ready" : "failed", note: made.length ? `${made.length} clips made before it stopped: ${said.slice(0, 160)}. You were charged for those; the rest went back.` : `${said.slice(0, 240)}.` });
    // Some clips already in the library on a final failure: charge for those, refund the rest; otherwise fail (refund all).
    if (last && made.length) {
      const charged = Math.min(job.credits_reserved, clipRunCredits(clipsCharge(priceOf(o, plans, env, plan?.seconds ?? Number(o.seconds) ?? 0), made.length, { analysis: !o.plan_from }), o.watermark));
      await renew(sb, job, { stage: "done", outcome: "partial", made_count: made.length, charged }).catch(() => undefined);
      const done = await sb.rpc("studio_complete", { p_job: job.id, p_token: job.lease_token, p_outputs: [], p_credits_charged: charged });
      if (done.error) log(`[clips] could not settle ${job.id}: ${done.error.message}`);
      if (longRun) await dropLongSound(sb, job.id, log);
      return "partial";
    }
    const failed = await studioFail(sb, { p_job: job.id, p_token: job.lease_token, p_reason: code, p_retry: retry, p_detail: String(e?.message ?? e).slice(0, 4000) });
    if (failed.error) log(`[clips] could not record the failure of ${job.id}: ${failed.error.message}`);
    // (a long run's sound pieces stay for the next attempt; the last one clears them)
    if (longRun && last) await dropLongSound(sb, job.id, log);
    return code;
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** How often a run looks whether a line has formed. */
const STANDBY_LOOK_MS = 2_000;
/** One run at a time per server: cutting is CPU work on the web service (at a lower priority than requests). */
export function startClipsLoop(sbFn: () => SupabaseClient, deps: ClipsDeps = {}, intervalMs = 10_000): NodeJS.Timeout | null {
  const env = deps.env ?? process.env;
  if (!clipsEnabled(env)) return null;
  const log = deps.log ?? ((l: string) => console.log(l));
  // the lean safety switch remembers the last lean runs across restarts
  try { void loadLeanHistory(sbFn()).catch(() => undefined); } catch { /* no database configured */ }
  const worker = `clips-${randomUUID()}`;
  // several runs at once (capacity().runs); their cutting shares the cutter (cutGate), so the CPU is never asked for
  // more than it has. A new run is only taken on while memory and disk have room.
  const active = new Set<string>();
  let claiming = false, lastHeld = 0, lastSweep = Date.now() - 5.5 * 3600_000;
  const tick = async () => {
    if (claiming) return;
    claiming = true;
    try {
      const sb = sbFn();
      // a long run's sound pieces left behind by a run that died (studio-clips-long.ts), every 6 hours
      if (Date.now() - lastSweep > 6 * 3600_000) { lastSweep = Date.now(); void sweepLongSound(sb, log); void import("./studio-live-clips.js").then((m) => m.sweepHalf(sb, log)).catch(() => undefined); if (env.STUDIO_REMOTE_CUT_WORKFLOW) void sweepTemp(sb, log); }
      // one new run per tick at most: the next tick's memory reading then includes the run just started
      // (long runs waiting their turn to read hold no place: short runs keep starting)
      const placesFull = active.size - longReadGate(env).queued >= capacity(env).runs;
      if (placesFull) await readLine(sb, true, env);
      else {
        const room = await (deps.room ?? roomForAnother)(env);
        await readLine(sb, !room.ok, env);
        if (!room.ok) { if (Date.now() - lastHeld > 5 * 60_000) { lastHeld = Date.now(); log(`[clips] holding new runs: ${room.why} (${active.size} running)`); } return; }
        // (a server just started keeps places for the runs the one before it is about to hand over)
        const elsewhere = await heldElsewhere(sb, "clips", worker, { env });
        if (elsewhere && active.size - longReadGate(env).queued + elsewhere >= capacity(env).runs) return;
        const r = await claimJob(sb, "clips", worker);
        if (r.error) throw r.error;
        const job = r.data as Job | null;
        if (!job || !job.id) return;
        active.add(job.id); busy.clips = true;
        log(`[clips] started ${job.id} (${active.size} running)`);
        // the lease is 10 minutes; a long cut keeps it alive between clips, and this keeps it alive during one long
        // step or while the run waits its turn at the cutter
        // (a Supabase call only goes out when awaited or then-ed: this was a bare `void sb.rpc(...)` until Nov 7 2026, never
        // sent, so every run with a step over 10 minutes was taken again by a second attempt while the first went on)
        const lost = new AbortController(); job.signal = lost.signal;
        const keep = setInterval(() => { sb.rpc("studio_renew", { p_job: job.id, p_token: job.lease_token, p_progress: job.progress ?? {} }).then((r) => { if (!r.error && r.data !== true) lost.abort(); }, () => undefined); }, 4 * 60_000);
        // the temp folder's guard may stop this run (and hand it back) to keep the server under Render's 2 GB cap
        trackRun(job.id, { token: job.lease_token, booked: bookingFor(job.options), stop: () => lost.abort() });
        // every cost recorded while the run works carries its job (the cost ledger: studio-costs.ts withCostRun)
        const settled = withCostRun({ job_id: job.id, user_id: (job as any).user_id ?? null, tool: "clips" }, () => runClipsJob(sb, { ...deps, log }, job)).then((s) => { log(`[clips] ${s} ${job.id}`); if (s === "handed over") lost.abort(); /* stretches still being fetched stop */ }).catch((e) => log(`[clips] crashed ${job.id} ${e?.message ?? e}`))
          .finally(() => { clearInterval(keep); untrackRun(job.id); active.delete(job.id); busy.clips = active.size > 0; });
        runSettled(job.id, settled);
      }
    } catch (e: any) { log(`[clips] claim failed ${String(e?.message ?? e).slice(0, 200)}`); }
    finally { claiming = false; }
  };
  const t = setInterval(tick, intervalMs);
  setTimeout(tick, 17_000);
  return t;
}
