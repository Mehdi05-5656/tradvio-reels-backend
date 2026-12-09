// Clone8 Studio: UGC Skills, the talking layout ("Clipping style 2", owner, Dec 8 2026).
//
// One take of a creator talking to the camera. The video follows THEM, not the other way round (owner: "match the
// words with what they say, instead of forcing them to match"):
//   - their words are heard once (word times); the take is cut to where they talk, long silences shortened;
//   - each "moment" of the template (a short screen clip: the site, the page, the button) appears above them when
//     they start talking about it, found in their own words, and stays until the next one;
//   - their words run under them as captions, two or three at a time;
//   - a line above them over the opening (their own), and the template's closing line when they get to it.
//
// The numbers are read from the example the owner shared (720 x 1280, 42.6 s; measured frame by frame, Dec 8 2026):
// the creator in a 720 x 440 box from y 400, clips 450 wide sitting on the box's top edge, the opening line centred
// at y 312, captions at y 930. Here at 1080 x 1920.
//
// This file is the pure part (the plan, the text layer, the one ffmpeg command). Plain ffmpeg and drawn text.
import { assSize, FONTS, type FontInfo, type Measure } from "./caption-engine.js";
import { cropFor, frameEdge, splitBalanced, UGC_FONTS, type Box, type Framing } from "./ugc-compose.js";
import type { Quiet } from "./ugc-quiet.js";

export const TALK = {
  size: { w: 1080, h: 1920 }, fps: 30,
  creator_box: { x: 0, y: 600, w: 1080, h: 660 } as Box,
  /** clips sit on the creator box's top edge, centred, this wide; never taller than max_h */
  clip: { w: 676, max_h: 440 },
  /** the line over the opening and the closing line: Geist SemiBold, centred here, inside the safe width */
  line: { cy: 470, em: 50, min_em: 38, pitch: 62, max_w: 900 },
  /** the running captions: DM Serif Display, small, under the creator */
  caption: { cy: 1396, em: 50, max_w: 900 },
  /** a silence longer than `gap` is cut down to `keep` (half before the next word, half after the last) */
  cut: { gap: 0.8, keep: 0.3, lead: 0.15, tail: 0.35 },
  /** a clip plays between these speeds to fit the time they talk about it, then holds its last frame */
  clip_speed: { min: 0.6, max: 1.6 }, clip_min_s: 0.5,
  /** a take may be long (they stop to read the next step); the finished video may not */
  limits: { take_max_s: 600, speech_min_s: 8, words_min: 15, video_max_s: 120 },
} as const;
/** The looks a talking template may put on the creator's own picture (the hook and the body; never the screen clips
 *  or the text). "night" is the example's (owner, Dec 9 2026: "the grainy / dark tint"), measured on its creator box:
 *  mean brightness 38 of 255, blue-violet (R 30, G 38, B 58), blacks lifted to about 13, corners 2.7 times darker than
 *  the middle, soft, a little grain. The grain is made at half size and scaled up: coarse like a webcam's in a dim
 *  room, and it does not blow up the file the way fine grain does (89 MB for 30 s in the first try). Tuned on three other takes (a lit desk, a bright room against a window, a
 *  kitchen) to land within a few points of those numbers. The darkening follows each take's own brightness, so a
 *  bright room and a dim one come out alike; a take that is already dark is lifted a little (the corners and the
 *  curve take some light away) instead of being crushed. */
export const TALK_LOOKS = {
  night: { blur: 1.0, sat: 0.5, r: 0.8, g: 0.95, b: 1.45, tint_luma: 0.96, target: 56, lift: 9, k_min: 0.22, k_max: 1.25, curve: [0.25, 0.58, 0.86], vignette: "PI/3.9", grain: 6, grain_scale: 0.5 },
} as const;
export type TalkLook = keyof typeof TALK_LOOKS;
export const talkLookOf = (v: unknown): TalkLook | null => (typeof v === "string" && v in TALK_LOOKS ? (v as TalkLook) : null);
/** How much a take is darkened for a look: from its own mean brightness (0-255; unknown counts as a lit room). */
export function lookGain(look: TalkLook, luma: number | null | undefined): number {
  const L = TALK_LOOKS[look], y = Number(luma) > 1 ? Number(luma) : 110;
  return Math.round(Math.max(L.k_min, Math.min(L.k_max, (L.target - L.lift) / (y * L.tint_luma))) * 1000) / 1000;
}
/** The ffmpeg filters that put a look on a take's picture (after it is cut to the creator's box). */
export function lookFilter(look: TalkLook | null | undefined, luma: number | null | undefined): string {
  if (!look) return "";
  const L = TALK_LOOKS[look], k = lookGain(look, luma);
  return `gblur=sigma=${L.blur},eq=saturation=${L.sat},colorchannelmixer=rr=${L.r}:gg=${L.g}:bb=${L.b},lutyuv=y='clip(16+${L.lift}+(val-16)*${k.toFixed(3)}\\,16\\,235)',curves=all='0/0 0.25/${L.curve[0]} 0.6/${L.curve[1]} 1/${L.curve[2]}',vignette=a=${L.vignette},scale=iw*${L.grain_scale}:ih*${L.grain_scale}:flags=bilinear,noise=alls=${L.grain}:allf=t,scale=iw/${L.grain_scale}:ih/${L.grain_scale}:flags=bilinear,format=yuv420p`;
}
/** The sounds a talking template may put on the creator's voice. "headset" is the example's (owner, Dec 9 2026: "it
 *  sounds like it's coming from a wired headphone mic ... slightly bad ... without changing the tone / putting AI in
 *  it"). Measured on the example's voice against two phone takes: about 10 dB less below 250 Hz than a phone gives
 *  (the body of a deep voice is still there), strong from 2 to 6 kHz (3 to 6 dB under the middle, where a phone's
 *  own mic is 12 to 19 under), nothing above about 6 kHz, a noise floor only 17 dB under the voice, a little
 *  clipping. Plain filters on the same voice, no model: the voice is levelled first (so a quiet take and a loud one
 *  clip the same), rumble out, a bass shelf down, two boosts, pushed into a soft clip, a little hiss, and the
 *  cut-off of a phone line. On two real phone takes (a deep voice, a high one) the result is within 3 dB of the
 *  example from 120 Hz to 4 kHz and 5 dB up to 6 kHz; a take that is boomy to begin with stays a little fuller.
 *  Measured, not judged by ear by us: the owner's ear decides. */
export const TALK_SOUNDS = {
  headset: { level: -20, rumble: 70, shelf: { f: 280, g: -13 }, presence: [{ f: 3300, w: 0.8, g: 9 }, { f: 5200, w: 1.4, g: 5 }], drive: 2.5, hiss: 0.025, band_hz: 11800 },
} as const;
export type TalkSound = keyof typeof TALK_SOUNDS;
export const talkSoundOf = (v: unknown): TalkSound | null => (typeof v === "string" && v in TALK_SOUNDS ? (v as TalkSound) : null);
/** The filters for a sound, in three parts: on the voice, the hiss to mix in (its level), and after the mix. */
export function soundFilter(sound: TalkSound | null | undefined): { voice: string; hiss: number; after: string } | null {
  if (!sound) return null;
  const S = TALK_SOUNDS[sound];
  return {
    voice: [`loudnorm=I=${S.level}:TP=-3:LRA=11`, "aresample=48000", `highpass=f=${S.rumble}`, `lowshelf=f=${S.shelf.f}:g=${S.shelf.g}`, ...S.presence.map((p) => `equalizer=f=${p.f}:t=q:w=${p.w}:g=${p.g}`), `volume=${S.drive}`].join(","),
    hiss: S.hiss,
    // the soft clip first, then the phone line's cut-off (so what the clip adds is cut off too). The cut-off is two
    // resamplers in a row, and the layout is NAMED between them: ffmpeg 5.1 (the server's) cannot decide a channel
    // layout for a link that has a resampler on both ends ("Cannot select channel layout for the link ..."), which
    // failed every video on live for 9 minutes on Dec 9 2026. Newer ffmpeg decides it by itself, so a render on a
    // Mac proves nothing here: check with /opt/homebrew/opt/ffmpeg@5.
    after: `asoftclip=type=tanh,aresample=${S.band_hz},aformat=channel_layouts=stereo,aresample=48000`,
  };
}
export const TALK_FONTS: { line: FontInfo; caption: FontInfo } = { line: UGC_FONTS.label, caption: FONTS.dm_serif };

/** One moment of the template. `keys`: what is usually said when it comes up (lower case, any of them); `say`: the
 *  point to make, shown in the walkthrough; `clip`: the screen clip (a file or URL) and its size and length. A moment
 *  without a clip only marks where the clip before it ends (the payoff) or where the closing line comes on (`end`). */
export type TalkBeat = { id: string; name: string; say: string; keys: string[]; clip?: { src: string; w: number; h: number; seconds: number } | null; end?: boolean; at?: number };
/** A word as heard. `k`: which take it is in (0 when there is one). Times count from that take's start. */
export type Word = { w: string; t0: number; t1: number; k?: number };
export type TalkVocab = Array<{ heard: string[]; write: string }>;

// ---------------------------------------------------------------------------------------------------
// The words
// ---------------------------------------------------------------------------------------------------
const norm = (s: string) => s.toLowerCase().replace(/[’`]/g, "'").replace(/[^a-z0-9'$.]+/g, " ").trim();
const plain = (s: string) => norm(s).replace(/[.']/g, "");
const tk = (w: Word) => w.k ?? 0;
/** The silence between two words next to each other; endless across two takes. */
const gapOf = (a: Word, b: Word) => (tk(a) !== tk(b) ? Infinity : b.t0 - a.t1);
/** Words as heard, tidied: pieces a transcriber splits off ("1" ",000", "clone8" ".io") joined back, brand names
 *  written the template's way. */
export function tidyWords(words: Word[], vocab: TalkVocab = []): Word[] {
  const out: Word[] = [];
  for (const x of words) {
    const w = String(x.w ?? "").trim(); if (!w) continue;
    const prev = out[out.length - 1];
    if (prev && tk(prev) === tk(x) && /^[.,][0-9a-z]/i.test(w) && x.t0 - prev.t1 < 0.35) { prev.w += w; prev.t1 = x.t1; continue; }
    out.push({ w, t0: x.t0, t1: Math.max(x.t1, x.t0 + 0.01), k: tk(x) });
  }
  for (const v of vocab) {
    const heard = v.heard.map(plain).filter(Boolean);
    for (const o of out) {
      const m = /^([^a-z0-9$]*)(.*?)([^a-z0-9]*)$/i.exec(o.w); if (!m) continue;
      const core = plain(m[2]);
      for (const h of heard) { if (core === h) { o.w = `${m[1]}${v.write}${m[3]}`; break; } if (core.startsWith(h) && /^(io|s)$/.test(core.slice(h.length))) { o.w = `${m[1]}${v.write}${core.slice(h.length) === "io" ? ".io" : "'s"}${m[3]}`; break; } }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------
// Where each moment starts, in their own words
// ---------------------------------------------------------------------------------------------------
const CLAUSE_END = /[.,!?;:]$/;
const JOINERS = new Set(["and", "then", "or", "so", "next", "now", "first", "after", "once", "from", "finally", "also"]);
/** `retakes`: stretches of words (first, one past last) that were a false start of this moment, said again after a
 *  stop; they are cut out (owner, Dec 8 2026: they "make cuts in between describing each thing"). */
export type BeatHit = { id: string; word: number | null; at: number | null; by: "words" | "ai" | null; retakes?: Array<[number, number]> };
/** The first word of the clause the key is in: back to the word after a comma or full stop, a pause, the start of a
 *  take, or a joining word ("and", "then", "from there"), never before `floor`. */
function clauseStart(words: Word[], i: number, floor: number): number {
  let k = i;
  while (k > floor) {
    const prev = words[k - 1];
    if (CLAUSE_END.test(prev.w) || gapOf(prev, words[k]) > 0.3) break;
    if (JOINERS.has(plain(words[k].w)) && i - k >= 1) break;
    if (i - k >= 7) break;
    k--;
  }
  // a short lead-in before it that opens the sentence ("First,", "From there,", "Once that's done,") belongs to it
  if (k > floor && /,$/.test(words[k - 1].w) && gapOf(words[k - 1], words[k]) <= 0.3) {
    let j = k - 1;
    while (j > floor && k - j < 4 && !/[.!?,]$/.test(words[j - 1].w) && gapOf(words[j - 1], words[j]) <= 0.3) j--;
    if (j === 0 || /[.!?]$/.test(words[j - 1].w) || gapOf(words[j - 1], words[j]) > 0.3) k = j;
  }
  // "and ... Clone8 is gonna": a joining word left hanging before a breath is the end of the thought before
  if (k < i && JOINERS.has(plain(words[k].w)) && tk(words[k]) === tk(words[k + 1]) && (words[k + 1].t0 - words[k].t1 >= 0.2 || words[k + 1].t0 - words[k].t0 >= 0.45)) k++;
  return k;
}
const RETAKE_GAP = 0.6;
// Telling a redo from someone simply saying more (owner, Dec 9 2026: a wrong cut "removes good content, which is worse
// than leaving a mistake in"). Found in the audit that day: "open the clipping section. [pause] In the clipping
// section you'll see ..." lost its first sentence, because the step's key word came twice around a pause.
/** Words a sentence does not end on: a try that stops on one was left hanging. */
const HANGING = new Set(["the", "a", "an", "to", "and", "of", "in", "on", "at", "for", "with", "your", "my", "this", "that", "is", "are", "or", "so", "then", "but", "it", "you", "um", "uh"]);
/** Said by someone who is about to say it again. */
const REDO_WORDS = new Set(["wait", "sorry", "redo", "oops", "whoops", "scratch", "again"]);
/** Words that only point at a thing ("in the clipping section, ..."): a sentence that opens with them and the key
 *  is talking ABOUT the step, not doing it again. */
const POINTING = new Set(["the", "a", "an", "in", "on", "at", "of", "for", "with", "then", "and", "so", "now", "that", "this", "your", "my", "from", "once", "after", "inside", "there", "here"]);
const FILL = new Set([...HANGING, ...POINTING, "i", "we", "they", "will", "can", "just", "go", "do"]);
const content = (ws: Word[]) => new Set(ws.map((w) => plain(w.w)).filter((t) => t && !FILL.has(t)));
/** Each moment found by its usual words, in order (a moment is looked for only after the one before it), from word
 *  `from` on (the body: the hook's words are not searched). A moment started, stopped and said again before the next
 *  one is taken from where it was last started and the false start is marked to be cut, but only on a sign that it
 *  was one (see below): saying more about a step after a pause is not a redo. */
export function findBeats(words: Word[], beats: TalkBeat[], from = 0): BeatHit[] {
  const toks = words.map((w) => plain(w.w));
  const match = (b: TalkBeat, at: number): { i: number; n: number } | null => {
    let best: { i: number; n: number } | null = null;
    for (const key of b.keys) {
      const kt = plain(key).split(" ").filter(Boolean); if (!kt.length) continue;
      for (let i = at; i + kt.length <= toks.length; i++) {
        if (kt.every((t, j) => toks[i + j] === t || (t.length > 4 && toks[i + j].startsWith(t)))) { if (!best || i < best.i) best = { i, n: kt.length }; break; }
      }
    }
    return best;
  };
  const stopBetween = (a: number, b: number) => { for (let i = a + 1; i <= b; i++) if (gapOf(words[i - 1], words[i]) > RETAKE_GAP) return true; return false; };
  const hits: BeatHit[] = [], matched: number[] = []; let at = Math.max(0, from);
  beats.forEach((b, bi) => {
    let best = match(b, at);
    if (!best) { hits.push({ id: b.id, word: null, at: null, by: null }); return; }
    let start = clauseStart(words, best.i, at);
    // said again after a stop, before the next moment comes up: the earlier try was a false start
    const retakes: Array<[number, number]> = [];
    for (let guard = 0; guard < 6; guard++) {
      const again = match(b, best.i + best.n); if (!again) break;
      const next = beats.slice(bi + 1, bi + 3).map((n) => match(n, best!.i + best!.n)?.i ?? Infinity).reduce((m, x) => Math.min(m, x), Infinity);
      if (again.i >= next || !stopBetween(best.i, again.i)) break;
      const s2 = clauseStart(words, again.i, best.i + best.n);
      if (s2 <= start) break;
      // Is the earlier try really a false start? Cut it only on a sign of one:
      const first = words.slice(start, s2), tail = plain(first[first.length - 1]?.w ?? "");
      //   it was left hanging (no end to the sentence, or it stops on a word no sentence ends on);
      const hanging = !/[.!?]$/.test(first[first.length - 1]?.w ?? "") || HANGING.has(tail);
      //   they said so ("wait", "sorry", "let me redo that");
      const said = words.slice(Math.max(start, s2 - 8), Math.min(words.length, s2 + 4)).some((w) => REDO_WORDS.has(plain(w.w)));
      //   the second try says nearly the same thing;
      const a1 = content(first), a2 = content(words.slice(s2, s2 + first.length + 3)), both = [...a1].filter((t) => a2.has(t)).length, alike = a1.size > 0 && both / (a1.size + a2.size - both) >= 0.5;
      //   or the step opens its sentence both times and the second is not just pointing back at it ("in the clipping
      //   section you'll see ..."): they did the step again, in other words.
      let sent = best.i; while (sent > 0 && !/[.!?]$/.test(words[sent - 1].w) && gapOf(words[sent - 1], words[sent]) <= RETAKE_GAP) sent--;
      const opens = !matched.some((m) => m >= sent && m < best.i);
      let sent2 = again.i; while (sent2 > 0 && !/[.!?]$/.test(words[sent2 - 1].w) && gapOf(words[sent2 - 1], words[sent2]) <= RETAKE_GAP) sent2--;
      const pointing = words.slice(sent2, again.i).every((w) => POINTING.has(plain(w.w)));
      if (!(hanging || said || alike || (opens && !pointing))) break;
      retakes.push([start, s2]); start = s2; best = again;
    }
    hits.push({ id: b.id, word: start, at: words[start].t0, by: "words", ...(retakes.length ? { retakes } : {}) });
    matched.push(best.i); at = best.i + best.n;
  });
  return hits;
}
/** What to ask a model when some moments were not found by their words: the numbered words and the missing moments.
 *  The answer is, for each, the number of the first word where they start on it, or null. */
export function beatQuestion(words: Word[], beats: TalkBeat[], hits: BeatHit[], from = 0): { system: string; user: string; schema: any; missing: string[] } {
  const missing = hits.filter((h) => h.word == null).map((h) => h.id);
  const list = beats.map((b) => { const h = hits.find((x) => x.id === b.id)!; return `- ${b.id}: ${b.name}. ${b.say}${h.word != null ? ` (found at word ${h.word})` : " (NOT FOUND)"}`; }).join("\n");
  return {
    missing,
    system: "A creator recorded themselves talking through a short how-to. You get their words, numbered, and the moments the video shows in order. For each moment marked NOT FOUND, give the number of the first word of the sentence or clause where they start talking about it, or null if they never do. Moments come in the order listed; an answer must lie between the found moments around it. They use their own words, so match the meaning, not the wording.",
    user: `MOMENTS, in order:\n${list}\n\nWORDS${from > 0 ? ` (their opening, before word ${from}, is not part of the steps)` : ""}:\n${words.map((w, i) => `${i}:${w.w}`).slice(from).join(" ")}`,
    schema: { type: "object", additionalProperties: false, required: ["moments"], properties: { moments: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "word"], properties: { id: { type: "string" }, word: { type: ["integer", "null"] } } } } } },
  };
}
/** A model's answers put in, kept only when they are in order with what is around them (and inside the body). */
export function mergeBeatAnswers(words: Word[], beats: TalkBeat[], hits: BeatHit[], answers: Array<{ id: string; word: number | null }>, from = 0): BeatHit[] {
  const out = hits.map((h) => ({ ...h }));
  for (const a of answers ?? []) {
    const k = out.findIndex((h) => h.id === a.id); if (k < 0 || out[k].word != null) continue;
    const i = Number(a.word); if (a.word == null || !Number.isInteger(i) || i < from || i >= words.length) continue;
    const before = out.slice(0, k).reverse().find((h) => h.word != null)?.word ?? -1, after = out.slice(k + 1).find((h) => h.word != null)?.word ?? words.length;
    if (i <= before || i >= after) continue;
    out[k] = { id: a.id, word: i, at: words[i].t0, by: "ai" };
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------
// The plan: what is kept of the takes, when each clip shows, the captions
// ---------------------------------------------------------------------------------------------------
/** A kept stretch of take `k`. */
export type Seg = { k: number; from: number; to: number };
export type TalkClip = { id: string; src: string; w: number; h: number; at: number; until: number; speed: number; box: Box };
export type TalkCaption = { text: string; at: number; until: number };
/** One point of the template as the creator covered it (or did not): what the page ticks off. */
export type TalkPoint = { id: string; name: string; ok: boolean; said: string; at: number | null };
export type TalkPlan = {
  segs: Seg[]; seconds: number; frames: number;
  clips: TalkClip[]; captions: TalkCaption[];
  /** the opening line shows until here (the hook: the talking before the first step); the closing line from here (null: not shown) */
  open_until: number; close_from: number | null;
  /** the hook's length: the talking before the first step (0: they went straight into the steps) */
  hook_s: number;
  found: number; of: number; missing: string[]; points: TalkPoint[];
  /** seconds left out (silences, false starts, stray ums); how many false starts and ums; how many cuts inside the takes */ cut_s: number; retakes: number; ums: number; cuts: number;
};
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const r4 = (n: number) => Math.round(n * 10000) / 10000;
/** How many frames a kept stretch is (it is always a whole number of them, see keepSegs). */
export const segFrames = (s: Seg) => Math.round((s.to - s.from) * TALK.fps);
/** Sounds people make while they think, cut when they stand alone: "um" with a pause on either side; "okay", "so",
 *  "right" only with a pause on both. */
const UMS = new Set(["um", "uh", "uhm", "umm", "uhh", "erm", "er", "hmm", "hm", "mm", "mhm", "ah"]);
const MUTTERS = new Set(["okay", "ok", "so", "alright", "right", "yeah", "yep", "and"]);
export function strayWords(words: Word[], dropped: Set<number> = new Set()): number[] {
  const out: number[] = [];
  for (let i = 0; i < words.length; i++) {
    if (dropped.has(i)) continue;
    const t = plain(words[i].w), before = i === 0 ? Infinity : gapOf(words[i - 1], words[i]), after = i === words.length - 1 ? Infinity : gapOf(words[i], words[i + 1]);
    if ((UMS.has(t) && (before >= 0.3 || after >= 0.3)) || (MUTTERS.has(t) && before >= 0.5 && after >= 0.5)) out.push(i);
  }
  return out;
}
/** Sentences started, dropped and started again (owner, Dec 8 2026: one take, "plan and pause and then resume"):
 *  after a stop, when the next words say again what the try before the stop said (all of it when it read as a whole
 *  sentence; give or take a word in four when it was left hanging), that earlier try is cut. "Pick a campaign." then "Pick a style." is not a restart: the first was whole and
 *  the second goes elsewhere. Returns stretches of words (first, one past last). */
export function restarts(words: Word[], dropped: Set<number> = new Set()): Array<[number, number]> {
  const live = words.map((w, i) => ({ w, i })).filter((x) => !dropped.has(x.i)), out: Array<[number, number]> = [];
  const stop = (n: number) => n > 0 && (live[n].i - live[n - 1].i > 1 || gapOf(live[n - 1].w, live[n].w) > RETAKE_GAP);
  for (let n = 1; n < live.length; n++) {
    if (!stop(n)) continue;
    // the try before the stop: back to the start of its sentence (or the stop before it)
    let a = n - 1; while (a > 0 && !stop(a) && !/[.!?]$/.test(live[a - 1].w.w)) a--;
    const first = live.slice(a, n).map((x) => plain(x.w.w)).filter(Boolean); if (first.length < 3) continue;
    const again = live.slice(n, n + first.length + 1).map((x) => plain(x.w.w));
    let same = 0; for (let k = 0; k < first.length; k++) if (again[k] === first[k] || again[k + 1] === first[k] || (k > 0 && again[k - 1] === first[k])) same++;
    // a try that reads as a whole sentence must be said again whole; one left hanging may differ by a word in four
    const whole = /[.!?]$/.test(live[n - 1].w.w);
    if (same >= 3 && same / first.length >= (whole ? 1 : 0.75) && again[0] === first[0]) out.push([live[a].i, live[n].i]);
  }
  return out;
}
/** The stretches that are kept, take by take in order: from just before a take's first word to just after its last,
 *  every silence longer than TALK.cut.gap shortened to TALK.cut.keep, every dropped word (a false start, a stray
 *  "um") cut out. `quiet`: each take's quiet stretches from its sound (ugc-quiet.ts). With them a cut is placed
 *  inside the real silence, and dead space the word times hide (a word's end stretched over a pause) is still found. */
export function keepSegs(words: Word[], takes: number | number[], dropped: Set<number> = new Set(), quiet: Array<Quiet[] | null | undefined> = []): Seg[] {
  const len = Array.isArray(takes) ? takes : [takes], c = TALK.cut, segs: Seg[] = [];
  const kept = words.map((w, i) => ({ w, i })).filter((x) => !dropped.has(x.i));
  const end = (k: number) => (len[k] > 0 ? len[k] : Infinity);
  /** the longest quiet stretch of take k between where word a starts and where word b ends (it may run under a
   *  stretched word end), not counting one that swallows either word */
  const between = (k: number, a: Word | null, b: Word | null): Quiet | null => {
    let best: Quiet | null = null;
    for (const q of quiet[k] ?? []) {
      if (a && q.from < a.t0 + 0.06) continue; if (b && q.to > b.t1 - 0.06) continue;
      if (a && q.to < a.t1 - 0.3) continue; if (b && q.from > b.t0 + 0.3) continue;
      if (a && !b && q.from > a.t1 + 0.4) continue; if (b && !a && q.to < b.t0 - 0.4) continue;
      if (!best || q.to - q.from > best.to - best.from) best = q;
    }
    return best;
  };
  let from = 0, open = false;
  const close = (last: Word) => { const k = tk(last), q = between(k, last, null); segs.push({ k, from, to: Math.min(end(k), (q ? Math.max(q.from, last.t0 + 0.08) : last.t1) + c.tail) }); };
  kept.forEach((x, n) => {
    const prev = kept[n - 1], k = tk(x.w);
    if (!prev || tk(prev.w) !== k) {
      if (prev && open) close(prev.w);
      const q = between(k, null, x.w);
      from = Math.max(0, (q ? Math.min(q.to, x.w.t1 - 0.08) : x.w.t0) - c.lead); open = true; return;
    }
    const skipped = x.i - prev.i > 1; // words between them were dropped
    const q = skipped ? null : between(k, prev.w, x.w);
    if (skipped || x.w.t0 - prev.w.t1 > c.gap || (q && q.to - q.from > c.gap)) {
      const firstDropped = skipped ? words[prev.i + 1] : null, lastDropped = skipped ? words[x.i - 1] : null;
      const qa = skipped ? between(k, prev.w, firstDropped && tk(firstDropped) === k ? firstDropped : null) : q, qb = skipped ? between(k, lastDropped && tk(lastDropped) === k ? lastDropped : null, x.w) : q;
      let to = (qa ? Math.max(qa.from, prev.w.t0 + 0.08) : prev.w.t1) + c.keep / 2;
      if (firstDropped && tk(firstDropped) === k) to = Math.min(to, Math.max(prev.w.t1 + 0.02, firstDropped.t0 - 0.02));
      if (qa) to = Math.min(to, qa.to);
      segs.push({ k, from, to });
      from = (qb ? Math.min(qb.to, x.w.t1 - 0.08) : x.w.t0) - c.keep / 2;
      if (lastDropped && tk(lastDropped) === k) from = Math.max(from, Math.min(x.w.t0 - 0.02, lastDropped.t1 + 0.02));
      if (qb) from = Math.max(from, qb.from);
      from = Math.max(from, to + 0.01);
    }
  });
  const last = kept[kept.length - 1];
  if (last && open) close(last.w);
  // Each stretch is made a whole number of frames, counted from its take's first kept moment. The picture can only be
  // cut on frames while the sound is cut exactly: left as they fall, every cut adds a little picture and the lips
  // run later and later behind the voice (measured Dec 9 2026: 83 to 100 ms after 11 cuts).
  const fps = TALK.fps, out: Seg[] = []; let base = 0, lastK = -1, lastEnd = 0;
  for (const g of segs.filter((x) => x.to - x.from > 0.05)) {
    if (g.k !== lastK) { base = g.from; lastK = g.k; lastEnd = 0; }
    const n0 = Math.max(lastEnd, Math.round((g.from - base) * fps)), n1 = Math.max(n0 + 1, Math.round((g.to - base) * fps));
    out.push({ k: g.k, from: r4(base + n0 / fps), to: r4(base + n1 / fps) }); lastEnd = n1;
  }
  return out;
}
/** A moment of take `k` on the finished video's clock. (One take: onVideo(segs, t).) */
export function onVideo(segs: Seg[], a: number, b?: number): number {
  const k = b == null ? 0 : a, t = b == null ? a : b;
  let at = 0;
  for (const s of segs) {
    if (s.k < k) { at += s.to - s.from; continue; }
    if (s.k > k || t <= s.from) return at;
    if (t < s.to) return at + (t - s.from);
    at += s.to - s.from;
  }
  return at;
}
const CAP_KEEP = new Set(["i", "i'm", "i'll", "i've", "i'd"]);
/** The running captions: two or three words at a time (about 14 letters), broken at a pause, a cut or the end of a
 *  sentence; lower case as these videos write them, names kept. */
export function captionGroups(words: Word[], segs: Seg[], vocab: TalkVocab = [], dropped: Set<number> = new Set()): TalkCaption[] {
  const names = new Set(vocab.map((v) => v.write.toLowerCase()));
  const show = (w: string) => { const core = w.replace(/^[^\w$]+|[^\w%]+$/g, ""); const low = core.toLowerCase(); const base = low.replace(/(\.io|'s)$/, "");
    return names.has(base) ? vocab.find((v) => v.write.toLowerCase() === base)!.write + low.slice(base.length) : CAP_KEEP.has(low) ? core[0].toUpperCase() + core.slice(1).toLowerCase() : /^[A-Z][a-z]+[A-Z]/.test(core) ? core : low; };
  const out: TalkCaption[] = []; let cur: Word[] = [], lastI = -1;
  const flush = () => { if (!cur.length) return; out.push({ text: cur.map((w) => show(w.w)).filter(Boolean).join(" "), at: onVideo(segs, tk(cur[0]), cur[0].t0), until: onVideo(segs, tk(cur[cur.length - 1]), cur[cur.length - 1].t1) }); cur = []; };
  for (let i = 0; i < words.length; i++) {
    if (dropped.has(i)) continue;
    const w = words[i], len = cur.reduce((n, x) => n + show(x.w).length + 1, 0) + show(w.w).length;
    if (cur.length && (cur.length >= 3 || len > 14 || gapOf(cur[cur.length - 1], w) > 0.35 || i - lastI > 1)) flush();
    cur.push(w); lastI = i;
    if (/[.!?]$/.test(w.w)) flush();
  }
  flush();
  // each stays until the next comes on (never longer than 0.9 s after its last word)
  for (let i = 0; i < out.length; i++) { const next = out[i + 1]?.at ?? Infinity; out[i].until = r3(Math.min(next, out[i].until + 0.9)); out[i].at = r3(out[i].at); }
  return out.filter((c) => c.text && c.until > c.at);
}
/** The whole plan. `takes`: each take's length in order (the hook's take first when it is its own); one number for one take. */
export function talkPlan(words: Word[], beats: TalkBeat[], hits: BeatHit[], o: { takeSeconds?: number; takes?: number[]; vocab?: TalkVocab; /** each take's quiet stretches (ugc-quiet.ts) */ quiet?: Array<Quiet[] | null | undefined> }): TalkPlan {
  const fps = TALK.fps, takes = o.takes ?? [o.takeSeconds ?? 0];
  const dropped = new Set<number>(); let retakes = 0;
  for (const h of hits) for (const [a, b] of h.retakes ?? []) { retakes++; for (let i = a; i < b; i++) dropped.add(i); }
  const ums = strayWords(words, dropped); for (const i of ums) dropped.add(i);
  for (const [a, b] of restarts(words, dropped)) { retakes++; for (let i = a; i < b; i++) dropped.add(i); }
  const liveFrom = (i: number) => { let k = i; while (k < words.length && dropped.has(k)) k++; return k < words.length ? k : i; };
  const segs = keepSegs(words, takes, dropped, o.quiet ?? []), frames = segs.reduce((n, s) => n + segFrames(s), 0), seconds = frames / fps;
  const at = (h: BeatHit | undefined) => { if (!h || h.word == null || !words[h.word]) return null; const w = words[liveFrom(h.word)]; return onVideo(segs, tk(w), Math.max(0, w.t0 - 0.05)); };
  const starts = beats.map((b) => at(hits.find((h) => h.id === b.id)));
  const clips: TalkClip[] = [];
  beats.forEach((b, i) => {
    const t0 = starts[i]; if (t0 == null || !b.clip) return;
    const next = starts.slice(i + 1).find((x) => x != null);
    // until the next moment; with none after it, for as long as the clip plays at its slowest, to the video's end at most
    const until = Math.min(seconds, next ?? t0 + b.clip.seconds / TALK.clip_speed.min);
    if (until - t0 < TALK.clip_min_s) return;
    const speed = Math.min(TALK.clip_speed.max, Math.max(TALK.clip_speed.min, b.clip.seconds / (until - t0)));
    const w = TALK.clip.w, h = Math.min(TALK.clip.max_h, Math.round((w * b.clip.h) / b.clip.w / 2) * 2), cb = TALK.creator_box;
    clips.push({ id: b.id, src: b.clip.src, w: b.clip.w, h: b.clip.h, at: r3(t0), until: r3(until), speed: Math.round(speed * 1000) / 1000, box: { x: Math.round((TALK.size.w - w) / 2), y: cb.y - h, w, h } });
  });
  const endBeat = beats.findIndex((b) => b.end), closeFrom = endBeat >= 0 ? starts[endBeat] : null;
  const firstStep = starts.find((x) => x != null) ?? null, firstShown = clips.length ? clips[0].at : firstStep ?? Math.min(seconds, 12);
  const points: TalkPoint[] = beats.map((b, i) => { const h = hits.find((x) => x.id === b.id);
    return { id: b.id, name: b.name, ok: starts[i] != null, at: starts[i] == null ? null : r3(starts[i]!), said: h && h.word != null ? words.map((w, k) => ({ w, k })).slice(liveFrom(h.word)).filter((x) => !dropped.has(x.k)).slice(0, 7).map((x) => x.w.w).join(" ") : "" }; });
  const total = takes.reduce((n, x) => n + (x > 0 ? x : 0), 0);
  return { segs, seconds: r3(seconds), frames, clips, captions: captionGroups(words, segs, o.vocab, dropped), open_until: r3(firstShown), close_from: closeFrom == null ? null : r3(closeFrom),
    hook_s: firstStep == null ? 0 : r3(firstStep), found: points.filter((p) => p.ok).length, of: beats.length, missing: points.filter((p) => !p.ok).map((p) => p.name), points,
    cut_s: r3(Math.max(0, total - seconds)), retakes, ums: ums.length, cuts: Math.max(0, segs.length - takes.filter((x) => x > 0).length) };
}

// ---------------------------------------------------------------------------------------------------
// The text layer
// ---------------------------------------------------------------------------------------------------
const assTime = (s: number) => { const cs = Math.max(0, Math.round(s * 100)); return `${Math.floor(cs / 360000)}:${String(Math.floor(cs / 6000) % 60).padStart(2, "0")}:${String(Math.floor(cs / 100) % 60).padStart(2, "0")}.${String(cs % 100).padStart(2, "0")}`; };
const assText = (t: string) => t.replace(/\\/g, "").replace(/[{}]/g, "").replace(/\s+/g, " ").trim();
const r1 = (n: number) => Math.round(n * 10) / 10;
const posY = (f: FontInfo, em: number, capCy: number) => capCy + ((f.cap / 2 + (f.desc - f.asc) / 2) / f.upem) * em;
/** A line above the creator as it will be drawn: one line, or two balanced ones inside the safe width; `ok` false
 *  when it cannot be read even so. Exclamation marks at its end are drawn red, as the example's are. */
export function talkLine(text: string, measure: Measure): { lines: string[]; em: number; ok: boolean } {
  const L = TALK.line, f = TALK_FONTS.line, t = assText(String(text ?? "").replace(/[‼️]/g, "!!").replace(/\|/g, " "));
  if (!t) return { lines: [], em: L.em, ok: true };
  let lines = [t];
  if (measure(t, f, L.em) * 0.9 > L.max_w) { const two = splitBalanced(t, (x) => measure(x, f, L.em)); if (two) lines = two; }
  const widest = Math.max(...lines.map((x) => measure(x, f, L.em))), em = widest > L.max_w ? (L.em * L.max_w) / widest : L.em;
  return { lines, em: r1(em), ok: em >= L.min_em };
}
const redMarks = (t: string) => t.replace(/(!+)$/, "{\\c&H3B30FF&}$1");
export function talkAss(plan: TalkPlan, t: { open: string; close: string }, measure: Measure): string {
  const { w: W, h: H } = TALK.size, fps = TALK.fps, LF = TALK_FONTS.line, CF = TALK_FONTS.caption, ev: string[] = [];
  const fr = (s: number) => Math.round(s * fps);
  const say = (style: string, n0: number, n1: number, y: number, tags: string, text: string) => { if (n1 > n0) ev.push(`Dialogue: 0,${assTime(frameEdge(n0, fps))},${assTime(frameEdge(n1, fps))},${style},,0,0,0,,{\\an5\\pos(${W / 2},${r1(y)})${tags}}${text}`); };
  const line = (text: string, n0: number, n1: number) => { const l = talkLine(text, measure), top = TALK.line.cy - (TALK.line.pitch * (l.em / TALK.line.em) * (l.lines.length - 1)) / 2;
    l.lines.forEach((x, i) => say("L", n0, n1, posY(LF, l.em, top + i * TALK.line.pitch * (l.em / TALK.line.em)), `\\fs${r1(assSize(LF, l.em))}`, i === l.lines.length - 1 ? redMarks(x) : x)); };
  if (t.open) line(t.open, 0, fr(plan.open_until));
  if (t.close && plan.close_from != null) line(t.close, Math.max(fr(plan.close_from), fr(plan.clips.length ? plan.clips[plan.clips.length - 1].until : 0)), plan.frames);
  for (const c of plan.captions) {
    const text = assText(c.text), C = TALK.caption, wide = measure(text, CF, C.em), em = wide > C.max_w ? (C.em * C.max_w) / wide : C.em;
    say("C", fr(c.at), Math.min(plan.frames, fr(c.until)), posY(CF, em, C.cy), `\\fs${r1(assSize(CF, em))}`, text);
  }
  const style = (name: string, f: FontInfo, em: number) => `Style: ${name},${f.name},${r1(assSize(f, em))},&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1`;
  return [
    "[Script Info]", "ScriptType: v4.00+", `PlayResX: ${W}`, `PlayResY: ${H}`, "ScaledBorderAndShadow: yes", "WrapStyle: 2", "YCbCr Matrix: None", "",
    "[V4+ Styles]", "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    style("L", LF, TALK.line.em), style("C", CF, TALK.caption.em), "",
    "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...ev, "",
  ].join("\n");
}

// ---------------------------------------------------------------------------------------------------
// The one ffmpeg command
// ---------------------------------------------------------------------------------------------------
export type TalkTake = { file: string; size: { w: number; h: number }; fps: number; hasAudio: boolean; frame?: Framing; /** its mean brightness, 0-255 (for the look) */ luma?: number | null };
export type TalkRender = { takes: TalkTake[]; plan: TalkPlan; assFilter: string | null; target: string; /** the look on the creator's picture; none when absent */ look?: TalkLook | null; /** the sound on their voice; none when absent */ sound?: TalkSound | null };
const net = (file: string) => (/^https?:/.test(file) ? ["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5", "-rw_timeout", "30000000"] : []);
const f3 = (n: number) => n.toFixed(4);
/** The takes that have something kept, in order, each with its kept stretches. */
const usedTakes = (r: TalkRender) => r.takes.map((t, k) => ({ t, k, segs: r.plan.segs.filter((s) => s.k === k) })).filter((x) => x.segs.length);
/** Where a take is opened: half a source frame before its first kept moment (see ugc-compose.ts composeGraph). */
export const talkSeek = (_t: TalkTake, segs: Seg[]) => Math.max(0, (segs[0]?.from ?? 0) - 0.5 / TALK.fps);
/** Each kept stretch of a take as frames of the picture after it is opened at talkSeek and set to TALK.fps: the first
 *  frame's number and how many. The sound is cut at the very same moments, so both are the same length. */
export function takeCuts(t: TalkTake, segs: Seg[]): Array<{ first: number; count: number }> {
  const base = segs[0]?.from ?? 0, off = (base - talkSeek(t, segs)) * TALK.fps;
  return segs.map((s) => ({ first: Math.ceil(Math.round((s.from - base) * TALK.fps) + off - 1e-6), count: segFrames(s) }));
}
/** Inputs: the takes that are used, in order (each opened at its talkSeek), then the clips in plan order, last: silence.
 *  The sound is cut in pieces of 1 ms (asetnsamples): the filter that picks the kept stretches takes or leaves whole
 *  blocks, and a decoder's blocks are about 21 ms, which moved each cut by up to that much (measured Dec 9 2026 with
 *  flashes and beeps: up to 65 ms between picture and sound across 11 cuts; after, see the test below).
 *  Each take is cut to its kept stretches, framed, and the takes are joined end to end (the hook, then the body). */
export function talkGraph(r: TalkRender): string {
  const { plan } = r, fps = TALK.fps, { w: W, h: H } = TALK.size, cb = TALK.creator_box, n = plan.frames, d = n / fps;
  const used = usedTakes(r), T = used.length, si = T + plan.clips.length, g: string[] = [];
  used.forEach((u, i) => {
    const cuts = takeCuts(u.t, u.segs), c = cropFor(u.t.size, cb, u.t.frame);
    const keep = cuts.map((x) => `between(n,${x.first},${x.first + x.count - 1})`).join("+");
    const hear = cuts.map((x) => `gte(t,${f3(x.first / fps)})*lt(t,${f3((x.first + x.count) / fps)})`).join("+");
    const len = cuts.reduce((a, x) => a + x.count, 0) / fps;
    g.push(`[${i}:v]setpts=PTS-STARTPTS,fps=${fps},select='${keep}',setpts=N/${fps}/TB,crop=${c.w}:${c.h}:${c.x}:${c.y},scale=${cb.w}:${cb.h}:flags=lanczos,setsar=1${r.look ? `,${lookFilter(r.look, u.t.luma)}` : ""}[tv${i}]`);
    g.push(u.t.hasAudio ? `[${i}:a]asetpts=PTS-STARTPTS,aresample=48000,asetnsamples=n=48:p=0,aselect='${hear}',asetpts=N/SR/TB,afade=t=in:d=0.01,apad=whole_dur=${f3(len)},atrim=end=${f3(len)}[ta${i}]` : `[${si}:a]atrim=end=${f3(len)},asetpts=PTS-STARTPTS[ta${i}]`);
  });
  g.push(`${used.map((_, i) => `[tv${i}]`).join("")}concat=n=${T}:v=1:a=0,tpad=stop_mode=clone:stop_duration=1,trim=end_frame=${n},setpts=PTS-STARTPTS[cr]`);
  g.push(`color=black:s=${W}x${H}:r=${fps}:d=${f3(d)}[bg];[bg][cr]overlay=${cb.x}:${cb.y}[v0]`);
  plan.clips.forEach((k, i) => {
    const dur = k.until - k.at;
    g.push(`[${T + i}:v]setpts=(PTS-STARTPTS)/${k.speed.toFixed(3)},fps=${fps},scale=${k.box.w}:${k.box.h}:flags=lanczos,setsar=1,tpad=stop_mode=clone:stop_duration=${f3(dur + 1)},trim=duration=${f3(dur)},setpts=PTS-STARTPTS+${f3(k.at)}/TB[k${i}]`);
    g.push(`[v${i}][k${i}]overlay=${k.box.x}:${k.box.y}:eof_action=pass:enable='between(t,${f3(k.at)},${f3(k.until)})'[v${i + 1}]`);
  });
  g.push(`[v${plan.clips.length}]${r.assFilter ? `${r.assFilter},` : ""}trim=end_frame=${n},setpts=PTS-STARTPTS,format=yuv420p[v]`);
  const fx = soundFilter(r.sound), joined = `${used.map((_, i) => `[ta${i}]`).join("")}concat=n=${T}:v=0:a=1,atrim=end=${f3(d)},apad=whole_dur=${f3(d)}`;
  if (fx) g.push(`${joined},${fx.voice}[vx];anoisesrc=color=pink:sample_rate=48000:amplitude=${fx.hiss}:duration=${f3(d)}[hs];[vx][hs]amix=inputs=2:normalize=0:duration=first,${fx.after},loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[a]`);
  else g.push(`${joined},loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[a]`);
  return g.join(";");
}
export function talkArgs(r: TalkRender): string[] {
  const { plan } = r, d = plan.frames / TALK.fps, used = usedTakes(r);
  return [
    "-v", "error", "-nostdin", "-y",
    ...used.flatMap((u) => { const seek = talkSeek(u.t, u.segs); return [...net(u.t.file), "-ss", f3(seek), "-t", f3(u.segs[u.segs.length - 1].to - seek + 1), "-i", u.t.file]; }),
    ...plan.clips.flatMap((k) => [...net(k.src), "-i", k.src]),
    "-f", "lavfi", "-t", f3(d + 1), "-i", "anullsrc=r=48000:cl=stereo",
    "-filter_complex", talkGraph(r), "-map", "[v]", "-map", "[a]",
    "-frames:v", String(plan.frames), "-fps_mode", "cfr",
    // (the cap keeps a grainy picture from making a huge file; a clean one never reaches it)
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-maxrate", "5M", "-bufsize", "10M", "-pix_fmt", "yuv420p", "-threads", "2",
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-shortest", "-movflags", "+faststart", r.target,
  ];
}
