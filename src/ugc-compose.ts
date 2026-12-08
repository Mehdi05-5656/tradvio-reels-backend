// Clone8 Studio: UGC Skills, the renderer (docs/ugc-skills/PLAN.md section 4).
//
// One finished 9:16 video from a creator's own takes and a template: the hook (the creator close up, their line above
// it), then the body (the creator on top, the template's screen recording below, a stopwatch and step labels between),
// with the creator's own sound. Plain ffmpeg and drawn text: no AI model.
//
// This file is the pure part: where everything sits, the text layer (one .ass file for libass: hook line, step labels,
// stopwatch) and the one ffmpeg command. The job, the routes and the switches are in studio-ugc.ts.
//
// The method was first built by hand (ugc-lab/ugc-skills/phase1/tools/assemble.py) and checked frame by frame against
// a video the UGC thread built by hand; tests/studio-ugc.test.ts keeps this file in step with it.
import { assSize, type FontInfo, type Measure } from "./caption-engine.js";
import type { GuideTiming } from "./ugc-sync.js";

export type Box = { x: number; y: number; w: number; h: number };
export type Framing = { cx?: number; cy?: number; zoom?: number };
export type UgcTemplate = {
  id: string; title: string; line: string;
  size: { w: number; h: number }; fps: number;
  hook: { frames: { default: number; min: number; max: number }; video_box: Box; caption: { cy: number; pitch: number; em: number } };
  body: { frames: number; creator_box: Box; timer_box: Box | null; caption_band: { y: number; h: number }; screen_box: Box;
    /** frame (from the body's first) at which each step label starts; the last entry is the body's length */
    step_frames: number[]; captions: string[] };
  guide: GuideTiming;
};

// Geist (SIL Open Font License 1.1), bundled in assets/caption-fonts. Metrics as the caption engine wants them
// (unitsPerEm, OS/2 usWinAscent / usWinDescent, cap height); the test reads them back from the files.
export const UGC_FONTS: { label: FontInfo; timer: FontInfo } = {
  label: { file: "Geist-SemiBold.ttf", name: "Geist SemiBold", label: "Geist SemiBold", upem: 1000, asc: 1088, desc: 262, cap: 710 },
  timer: { file: "Geist-Thin.ttf", name: "Geist Thin", label: "Geist Thin", upem: 1000, asc: 1088, desc: 262, cap: 710 },
};
/** max_w is the safe width (owner, Dec 7 2026): TikTok and Instagram crop the sides a little and lay their buttons over
 *  the right edge, so no text runs wider than 900 of the 1080 px (90 px clear on each side). It was 1010. */
export const LABEL = { one_em: 73.5, two_em: 66, two_pitch: 68, max_w: 900, band_cy_one: 102, band_cy_two: 104 } as const;
/** The hook line: two lines at most, shrunk no further than this before it counts as too long to read. */
export const HOOK_TEXT = { min_em: 56, max_chars: 90 } as const;
/** Two lines from one, split at the space that makes the wider of the two narrowest (a balanced break). */
export function splitBalanced(text: string, width: (s: string) => number): [string, string] | null {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length < 2) return null;
  let best: [string, string] | null = null, bestW = Infinity;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(" "), b = words.slice(i).join(" "), w = Math.max(width(a), width(b));
    if (w < bestW) { bestW = w; best = [a, b]; }
  }
  return best;
}
export const TIMER = { em: 98, squeeze: 0.875, baseline: 0.89, colon_cell: 0.9 } as const;

const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
/** The part of a take that fills a slot of this shape: as much of the picture as the shape allows at zoom 1, centred
 *  where the framing says, never outside the picture. */
export function cropFor(src: { w: number; h: number }, slot: { w: number; h: number }, f: Framing = {}): Box {
  const zoom = clamp(Number(f.zoom) || 1, 1, 4), aspect = slot.w / slot.h;
  let h = src.h / zoom, w = h * aspect;
  if (w > src.w) { w = src.w / zoom; h = w / aspect; }
  const cw = even(w), ch = even(h);
  const x = clamp((f.cx ?? 0.5) * src.w - cw / 2, 0, src.w - cw), y = clamp((f.cy ?? 0.5) * src.h - ch / 2, 0, src.h - ch);
  return { x: Math.floor(x), y: Math.floor(y), w: cw, h: ch };
}

// ---------------------------------------------------------------------------------------------------
// The text layer
// ---------------------------------------------------------------------------------------------------
const assTime = (s: number) => { const cs = Math.max(0, Math.round(s * 100)); return `${Math.floor(cs / 360000)}:${String(Math.floor(cs / 6000) % 60).padStart(2, "0")}:${String(Math.floor(cs / 100) % 60).padStart(2, "0")}.${String(cs % 100).padStart(2, "0")}`; };
const assText = (t: string) => t.replace(/\\/g, "").replace(/[{}]/g, "").replace(/\s+/g, " ").trim();
const r1 = (n: number) => Math.round(n * 10) / 10;
/** The moment between two frames: an event that starts on the boundary before frame n and ends on the one before
 *  frame m is on screen for exactly frames n..m-1, whatever way the player rounds (ASS times are whole centiseconds,
 *  a frame is 3.33 of them). */
export const frameEdge = (n: number, fps: number) => Math.max(0, (n - 0.5) / fps);
/** \pos y that puts a line's capital letters centred on `capCy` (libass centres the font's whole line box with \an5). */
const posY = (f: FontInfo, em: number, capCy: number) => capCy + ((f.cap / 2 + (f.desc - f.asc) / 2) / f.upem) * em;

export type LabelLine = { text: string; em: number; cy: number };
/** A label's lines sized to fit: every line the same size, the widest no wider than the limit. `|` breaks a line. */
export function layLabel(text: string, measure: Measure, o: { em1: number; em2: number; pitch2: number; cy1: number; cy2: number; maxW?: number }): LabelLine[] {
  let lines = text.split("|").map(assText).filter(Boolean).slice(0, 3);
  if (!lines.length) return [];
  const f = UGC_FONTS.label, maxW = o.maxW ?? LABEL.max_w;
  // one line too wide for the safe width becomes two balanced lines before anything is shrunk
  // (a line only a little too wide is shrunk a little instead: up to 10 %)
  if (lines.length === 1 && measure(lines[0], f, o.em1) * 0.9 > maxW) { const two = splitBalanced(lines[0], (x) => measure(x, f, o.em2)); if (two) lines = two; }
  let em = lines.length === 1 ? o.em1 : o.em2, pitch = lines.length === 1 ? 0 : o.pitch2;
  const widest = Math.max(...lines.map((t) => measure(t, f, em)));
  if (widest > maxW) { pitch *= maxW / widest; em *= maxW / widest; }
  const cy = lines.length === 1 ? o.cy1 : o.cy2, top = cy - (pitch * (lines.length - 1)) / 2;
  return lines.map((t, i) => ({ text: t, em: r1(em), cy: r1(top + i * pitch) }));
}

export type UgcText = { hook_lines: string[]; ending?: string | null; hook_frames: number };
/** The hook line as it will be drawn: its lines (wrapped to two when one is too wide) and the size, or why it cannot be
 *  read on a phone (shrunk below HOOK_TEXT.min_em). */
export function hookLayout(tpl: UgcTemplate, lines: string[], measure: Measure): { lines: string[]; em: number; ok: boolean } {
  const hc = tpl.hook.caption, lay = (ls: string[]) => layLabel(ls.join("|"), measure, { em1: hc.em, em2: hc.em, pitch2: hc.pitch, cy1: hc.cy, cy2: hc.cy });
  let laid = lay(lines);
  // a break the person typed that forces the text small: the whole line re-wrapped in two balanced lines reads bigger
  if (lines.length > 1 && laid.length && laid[0].em < hc.em - 0.5) { const again = lay([lines.join(" ")]); if (again.length && again[0].em > laid[0].em) laid = again; }
  const em = laid.length ? laid[0].em : hc.em;
  return { lines: laid.map((l) => l.text), em, ok: laid.length <= 2 && em >= HOOK_TEXT.min_em };
}

/** The whole video's text as one ASS script: the hook line, each step's label in its window, the stopwatch.
 *  Times count from the video's first frame; the body starts after `hook_frames`. */
export function textAss(tpl: UgcTemplate, t: UgcText, measure: Measure): string {
  const { w: W, h: H } = tpl.size, fps = tpl.fps, L = UGC_FONTS.label, T = UGC_FONTS.timer, b = tpl.body, hn = t.hook_frames;
  const ev: string[] = [];
  const say = (style: string, n0: number, n1: number, x: number, y: number, tags: string, text: string) =>
    ev.push(`Dialogue: 0,${assTime(frameEdge(n0, fps))},${assTime(frameEdge(n1, fps))},${style},,0,0,0,,{\\an5\\pos(${r1(x)},${r1(y)})${tags}}${text}`);
  const label = (lines: LabelLine[], n0: number, n1: number) => { for (const l of lines) say("L", n0, n1, W / 2, posY(L, l.em, l.cy), `\\fs${r1(assSize(L, l.em))}`, l.text); };
  // the hook's line, above the creator
  const hc = tpl.hook.caption;
  label(layLabel(t.hook_lines.join("|"), measure, { em1: hc.em, em2: hc.em, pitch2: hc.pitch, cy1: hc.cy, cy2: hc.cy }), 0, hn);
  // the step labels (the last one is the ending line)
  const caps = [...b.captions]; if (t.ending && assText(t.ending.replace(/\|/g, " "))) caps[caps.length - 1] = t.ending;
  for (let i = 0; i + 1 < b.step_frames.length && i < caps.length; i++)
    label(layLabel(caps[i], measure, { em1: LABEL.one_em, em2: LABEL.two_em, pitch2: LABEL.two_pitch, cy1: b.caption_band.y + LABEL.band_cy_one, cy2: b.caption_band.y + LABEL.band_cy_two }), hn + b.step_frames[i], hn + b.step_frames[i + 1]);
  // the stopwatch: MM:SS.cc from the body's first frame, every character in its own fixed cell so nothing jitters;
  // a character that stays the same over several frames is one event
  if (b.timer_box) {
    const tb = b.timer_box, em = TIMER.em, sq = TIMER.squeeze;
    const digitW = Math.max(...Array.from("0123456789", (c) => measure(c, T, em))) * sq, punctW = measure(":", T, em) * sq * TIMER.colon_cell;
    const cells = [digitW, digitW, punctW, digitW, digitW, punctW, digitW, digitW], total = cells.reduce((a, c) => a + c, 0);
    const xs: number[] = []; let x = tb.x + (tb.w - total) / 2; for (const c of cells) { xs.push(x + c / 2); x += c; }
    const capCy = tb.y + tb.h * TIMER.baseline - ((T.cap / T.upem) * em) / 2, y = posY(T, em, capCy);
    const str = (n: number) => { const cs = Math.round((n / fps) * 100); return `${String(Math.floor(cs / 6000)).padStart(2, "0")}:${String(Math.floor(cs / 100) % 60).padStart(2, "0")}.${String(cs % 100).padStart(2, "0")}`; };
    for (let k = 0; k < 8; k++) {
      let from = 0, cur = str(0)[k];
      for (let n = 1; n <= b.frames; n++) {
        const c = n < b.frames ? str(n)[k] : "";
        if (c !== cur) { say("T", hn + from, hn + n, xs[k], y, `\\fscx${Math.round(sq * 100)}`, cur); from = n; cur = c; }
      }
    }
  }
  const style = (name: string, f: FontInfo, em: number) => `Style: ${name},${f.name},${r1(assSize(f, em))},&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1`;
  return [
    "[Script Info]", "ScriptType: v4.00+", `PlayResX: ${W}`, `PlayResY: ${H}`, "ScaledBorderAndShadow: yes", "WrapStyle: 2", "YCbCr Matrix: None", "",
    "[V4+ Styles]", "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    style("L", L, LABEL.one_em), style("T", T, TIMER.em), "",
    "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...ev, "",
  ].join("\n");
}

// ---------------------------------------------------------------------------------------------------
// The one ffmpeg command
// ---------------------------------------------------------------------------------------------------
export type Take = { file: string; size: { w: number; h: number }; fps: number; hasAudio: boolean; frame?: Framing };
export type UgcRender = {
  tpl: UgcTemplate;
  /** the hook: from `in` for `frames` frames of the template's rate */
  hook: Take & { in: number; frames: number };
  /** the body: from `start` (in the take), `rate` = the take's clock against the template's (1 for a free take) */
  body: Take & { start: number; rate: number };
  /** the template's screen recording, already cut to the body's length */
  screen: string;
  /** where the screen starts (seconds into it) and how fast it plays, when the body is fitted to the take (fitBody) */
  screenFrom?: number; screenSpeed?: number;
  /** the text layer's ass filter (studio-caption-video's assFilter for the file textAss wrote); null draws no text */
  assFilter: string | null;
  target: string;
};
const net = (file: string) => (/^https?:/.test(file) ? ["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5", "-rw_timeout", "30000000"] : []);
const f3 = (n: number) => n.toFixed(4);

/** Inputs: 0 the hook take, 1 the body take, 2 the screen recording, 3 silence (used where a take has no sound).
 *  Each take is opened half a source frame before its start: ffmpeg keeps the first frame AT or AFTER the start, so
 *  without that a start a few milliseconds late would skip a whole frame (found in the first dry run, Dec 7 2026). */
export function composeGraph(r: UgcRender): string {
  const { tpl, hook, body } = r, fps = tpl.fps, { w: W, h: H } = tpl.size, b = tpl.body, hv = tpl.hook.video_box, cb = b.creator_box, sb = b.screen_box;
  const hn = hook.frames, bn = b.frames, hd = hn / fps, bd = bn / fps;
  const part = (c: Box, to: Box) => `crop=${c.w}:${c.h}:${c.x}:${c.y},scale=${to.w}:${to.h}:flags=lanczos,setsar=1`;
  const g: string[] = [];
  g.push(`[0:v]setpts=PTS-STARTPTS,fps=${fps},${part(cropFor(hook.size, hv, hook.frame), hv)},tpad=stop_mode=clone:stop_duration=1,trim=end_frame=${hn},setpts=PTS-STARTPTS[hk]`);
  g.push(`color=black:s=${W}x${H}:r=${fps}:d=${f3(hd)}[bgh];[bgh][hk]overlay=${hv.x}:${hv.y}[h1];[h1]trim=end_frame=${hn},setpts=PTS-STARTPTS[hookv]`);
  g.push(`[1:v]setpts=(PTS-STARTPTS)/${body.rate},fps=${fps},${part(cropFor(body.size, cb, body.frame), cb)},tpad=stop_mode=clone:stop_duration=1,trim=end_frame=${bn},setpts=PTS-STARTPTS[cr]`);
  g.push(`[2:v]setpts=(PTS-STARTPTS)/${(r.screenSpeed ?? 1).toFixed(4)},fps=${fps},scale=${sb.w}:${sb.h}:flags=lanczos,setsar=1,tpad=stop_mode=clone:stop_duration=1,trim=end_frame=${bn},setpts=PTS-STARTPTS[sc]`);
  const timer = b.timer_box ? `,drawbox=x=${b.timer_box.x}:y=${b.timer_box.y}:w=${b.timer_box.w}:h=${b.timer_box.h}:color=black:t=fill` : "";
  g.push(`color=black:s=${W}x${H}:r=${fps}:d=${f3(bd)}[bgb];[bgb][cr]overlay=${cb.x}:${cb.y}[b1];[b1][sc]overlay=${sb.x}:${sb.y}${timer}[b2];[b2]trim=end_frame=${bn},setpts=PTS-STARTPTS[bodyv]`);
  g.push(`[hookv][bodyv]concat=n=2:v=1:a=0[cat];[cat]${r.assFilter ? `${r.assFilter},` : ""}format=yuv420p[v]`);
  // sound: the creator's own, hook then body; the guide's sounds sit outside the body, so none is in it
  const quiet = (label: string, d: number) => `[3:a]atrim=end=${f3(d)},asetpts=PTS-STARTPTS[${label}]`;
  g.push(hook.hasAudio ? `[0:a]asetpts=PTS-STARTPTS,aresample=48000,atrim=end=${f3(hd)},afade=t=in:d=0.008,afade=t=out:st=${f3(Math.max(0, hd - 0.012))}:d=0.012,apad=whole_dur=${f3(hd)}[ha]` : quiet("ha", hd));
  g.push(body.hasAudio ? `[1:a]asetpts=PTS-STARTPTS,aresample=48000,asetrate=${(48000 * body.rate).toFixed(3)},aresample=48000,atrim=end=${f3(bd)},afade=t=in:d=0.012,afade=t=out:st=${f3(Math.max(0, bd - 0.02))}:d=0.02,apad=whole_dur=${f3(bd)}[ba]` : quiet("ba", bd));
  g.push("[ha][ba]concat=n=2:v=0:a=1,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[a]");
  return g.join(";");
}

/** The whole ffmpeg command after `ffmpeg`. Each take is read only where it is used (a 4 GB upload is not downloaded). */
export function composeArgs(r: UgcRender): string[] {
  const { tpl, hook, body } = r, fps = tpl.fps, hd = hook.frames / fps, bd = tpl.body.frames / fps;
  const from = (t: Take, at: number) => Math.max(0, at - 0.5 / (t.fps > 0 ? t.fps : fps));
  return [
    "-v", "error", "-nostdin", "-y",
    ...net(hook.file), "-ss", f3(from(hook, hook.in)), "-t", f3(hd + 1), "-i", hook.file,
    ...net(body.file), "-ss", f3(from(body, body.start)), "-t", f3(bd * body.rate + 1), "-i", body.file,
    ...net(r.screen), ...((r.screenFrom ?? 0) > 0 ? ["-ss", f3(r.screenFrom!)] : []), "-i", r.screen,
    "-f", "lavfi", "-t", f3(hd + bd + 1), "-i", "anullsrc=r=48000:cl=stereo",
    "-filter_complex", composeGraph(r), "-map", "[v]", "-map", "[a]",
    "-frames:v", String(hook.frames + tpl.body.frames), "-fps_mode", "cfr",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p", "-threads", "2",
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-shortest", "-movflags", "+faststart", r.target,
  ];
}
