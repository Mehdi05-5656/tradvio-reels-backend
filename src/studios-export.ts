// Editing Studios: Export (docs/editing-studios/PLAN.md). A composition becomes a new video in the person's library:
// every media file is fetched, the text layers and the captions are written as ASS files (libass draws them, the same
// renderer as the Captions tool), the clip's words are moved onto the timeline (for the captions and so music ducks
// under speech), studios-render.ts builds the ffmpeg command, and the result is saved as a NEW library video beside the
// original (an export never overwrites what it was made from). Free, with a daily cap; behind the Editing Studios gate.
import { noLinks, storedVideo } from "./storage-file.js";
import { keptMarked, markAss } from "./clip-mark.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mainTrack, refilmWords, resolveTakes, takeMedia, type CompositionDoc, type TextItem, type VideoItem } from "./composition.js";
import { compositionArgs, type MediaFacts } from "./studios-render.js";
import { cutsOnTimeline, projectShots } from "./studios-shots.js";
import { FONTS, type FontInfo } from "./caption-engine.js";
import { ffmpeg, probeLocal } from "./studio-clips.js";
import { cutGate } from "./studio-capacity.js";
import { recordEvent } from "./studio-events.js";

export const EXPORTS_PER_DAY = 25;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

// ---- text layers as ASS ---------------------------------------------------------------------------------------------

/** The four text looks (the page's TEXT_STYLES), as ASS: font, size (share of frame height), colours, box or outline. */
export const TEXT_ASS: Record<string, { font: FontInfo; size: number; fill: string; back: string | null; outline: string | null; upper: boolean }> = {
  hook: { font: FONTS.poppins_xbold, size: 0.042, fill: "#111111", back: "#FFFFFF", outline: null, upper: false },
  bold: { font: FONTS.montserrat_black, size: 0.05, fill: "#FFFFFF", back: null, outline: "#000000", upper: true },
  label: { font: FONTS.poppins_bold, size: 0.03, fill: "#111111", back: "#FFD84D", outline: null, upper: false },
  clean: { font: FONTS.poppins_semibold, size: 0.034, fill: "#FFFFFF", back: "#0000008C", outline: null, upper: false },
};
/** #RRGGBB or #RRGGBBAA (alpha 255 = solid) to ASS &HAABBGGRR (ASS alpha 00 = solid). */
export function assColor(hex: string): string {
  const h = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => h.slice(i, i + 2));
  const a = h.length >= 8 ? (255 - parseInt(h.slice(6, 8), 16)).toString(16).padStart(2, "0") : "00";
  return `&H${a}${b}${g}${r}`.toUpperCase();
}
const assTime = (s: number) => { const t = Math.max(0, s); const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), x = t % 60; return `${h}:${String(m).padStart(2, "0")}:${x.toFixed(2).padStart(5, "0")}`; };
const assText = (s: string) => s.replace(/\\/g, "\\\\").replace(/[{}]/g, "").replace(/\r?\n/g, " ");

/** Wrap a line to a pixel width using the font's real advance widths. */
export function wrapText(text: string, maxPx: number, measure: (s: string) => number): string[] {
  const lines: string[] = []; let cur = "";
  for (const w of text.split(/\s+/).filter(Boolean)) { const n = cur ? `${cur} ${w}` : w; if (cur && measure(n) > maxPx) { lines.push(cur); cur = w; } else cur = n; }
  if (cur) lines.push(cur);
  return lines;
}

/** An ASS file drawing every text layer of the composition on a W x H frame. `measure(text, font, px)` gives widths. */
export function textAss(doc: CompositionDoc, frame: { w: number; h: number }, measure: (text: string, f: FontInfo, em: number) => number): string | null {
  const items = doc.tracks.filter((t) => t.kind === "text").flatMap((t) => t.items as TextItem[]);
  if (!items.length) return null;
  const styles = Object.entries(TEXT_ASS).map(([id, s]) => {
    const px = Math.round(s.size * frame.h);
    // BorderStyle 3 = an opaque box behind the text (OutlineColour is the box); 1 = outline + shadow
    const boxed = !!s.back;
    return `Style: ${id},${s.font.name},${px},${assColor(s.fill)},${assColor(s.fill)},${assColor(boxed ? s.back! : s.outline ?? "#000000")},${assColor("#00000080")},0,0,0,0,100,100,0,0,${boxed ? 3 : 1},${boxed ? Math.round(px * 0.28) : Math.round(px * 0.12)},${boxed ? 0 : Math.round(px * 0.04)},5,0,0,0,1`;
  });
  const events = items.sort((a, b) => a.at - b.at).map((it) => {
    const s = TEXT_ASS[it.style] ?? TEXT_ASS.hook, px = Math.round(s.size * frame.h);
    const text = s.upper ? it.text.toUpperCase() : it.text;
    const lines = wrapText(assText(text), it.box.w * frame.w * 0.92, (x) => measure(x, s.font, px));
    const x = Math.round((it.box.x + it.box.w / 2) * frame.w), y = Math.round((it.box.y + it.box.h / 2) * frame.h);
    const anim = it.anim === "pop" ? "\\fscx70\\fscy70\\t(0,250,\\fscx100\\fscy100)\\fad(0,200)" : it.anim === "fade" || it.anim === "type" ? "\\fad(250,200)" : "";
    return `Dialogue: 0,${assTime(it.at)},${assTime(it.at + it.dur)},${TEXT_ASS[it.style] ? it.style : "hook"},,0,0,0,,{\\an5\\pos(${x},${y})${anim}}${lines.join("\\N")}`;
  });
  return ["[Script Info]", "ScriptType: v4.00+", `PlayResX: ${frame.w}`, `PlayResY: ${frame.h}`, "WrapStyle: 2", "ScaledBorderAndShadow: yes", "",
    "[V4+ Styles]", "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    ...styles, "", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text", ...events, ""].join("\n");
}

// ---- words onto the timeline ----------------------------------------------------------------------------------------

export type TWord = { text: string; start: number; end: number; speaker?: string | null; key?: boolean };
/** Words heard in a media file (its own seconds) placed on the output timeline through every main item that plays that
 *  file: a word cut by an edit is dropped, a word in a sped-up piece is squeezed with it. */
export function wordsOnTimeline(doc: CompositionDoc, media: string, words: TWord[]): TWord[] {
  const out: TWord[] = [];
  for (const it of mainTrack(doc)?.items ?? []) {
    if (it.media !== media) continue;
    for (const w of (it.type === "video" ? refilmWords(it) : null) ?? words) {
      const mid = (w.start + w.end) / 2;
      if (mid < it.in || mid >= it.out) continue;
      const a = Math.max(w.start, it.in), b = Math.min(w.end, it.out);
      out.push({ ...w, start: r3(it.at + (a - it.in) / it.speed), end: r3(it.at + (b - it.in) / it.speed) });
    }
  }
  return out.sort((x, y) => x.start - y.start);
}
/** Stretches with speech, merged across gaps under a third of a second (composition.ts speechOnTimeline's rule). */
export function speechFrom(words: TWord[]): Array<[number, number]> {
  const merged: Array<[number, number]> = [];
  for (const w of words) { const l = merged[merged.length - 1]; if (l && w.start - l[1] < 0.33) l[1] = Math.max(l[1], w.end); else merged.push([w.start, w.end]); }
  return merged;
}

/** The recording's words for a project built from a clip: saved relative to the AI's clip, so moved by its start. */
export function clipWordsInRecording(words: Array<[string, number, number, string | null]>, aiTrimIn: number, keys: number[] = [], fixes: Array<{ i: number; text: string }> = []): TWord[] {
  const fx = new Map(fixes.map((f) => [f.i, f.text]));
  return words.map(([text, a, b, speaker], i) => ({ text: fx.get(i) ?? text, start: r3(a + aiTrimIn), end: r3(b + aiTrimIn), speaker, key: keys.includes(i) })).filter((w) => w.text.trim());
}

// ---- the job --------------------------------------------------------------------------------------------------------

export const hasAudio = (file: string) => new Promise<boolean>((resolve) => {
  const c = spawn("ffprobe", ["-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", file], { stdio: ["ignore", "pipe", "ignore"] });
  let o = ""; c.stdout.on("data", (b) => { o += b.toString(); }); c.on("error", () => resolve(false)); c.on("close", () => resolve(o.trim().length > 0));
});

/** How long one export render may take: 15 minutes, or 2.5 s for every second of video when that is longer. Timed Dec 15
 *  2026 (Anime Studio): a 10-minute 1080p timeline of 40 clips took 66 s with ffmpeg 5.1 on a 12-core Mac; the web
 *  service has 2 CPUs (plan 2c-4g), so expect several times that, more on detailed anime frames. A 15-minute Anime
 *  episode gets 37.5 minutes before it is stopped. */
export const exportTimeoutMs = (seconds: number) => Math.max(15 * 60_000, Math.ceil(seconds * 2500));
export type ExportDeps = { env?: Record<string, string | undefined>; log?: (l: string) => void; run?: (args: string[], timeoutMs?: number) => Promise<unknown>;
  /** "split": Final and Before together in one video (a restart picks a queued split up again as a plain final) */
  mode?: "final" | "split" };
const running = new Set<string>();

/** Render a project's composition and save it as a new library video. Returns the new asset id, or null on failure
 *  (the project's export_state says why). */
/** The Before picture of a split-view export: the same cuts, speed, camera and look, with every AI edit taken out
 *  (no stacked layers, every piece back on its original recording). Text and captions stay on the Final half only. */
export function beforeDoc(comp: CompositionDoc): CompositionDoc {
  const tracks = comp.tracks.map((tr) => (tr.kind === "video" || tr.kind === "overlay"
    ? { ...tr, items: (tr.items as any[]).map((it) => (it.type === "video" && it.gen?.take ? { ...it, gen: { ...it.gen, take: undefined } } : it)) }
    : tr)) as CompositionDoc["tracks"];
  return { ...comp, tracks, layers: [] };
}

/** ffmpeg arguments that put Final and Before together: Final over Before for a wide video, side by side for a tall
 *  one (like the editor's compare view), each half labelled by its place, the sound from Final. */
export function splitArgs(finalPath: string, beforePath: string, out: string, frame: { w: number; h: number }): string[] {
  const wide = frame.w >= frame.h;
  // even sizes for x264; a tall pair keeps the height, a wide pair keeps the width
  const fc = wide
    ? `[0:v]scale=${frame.w - (frame.w % 2)}:-2,setsar=1[a];[1:v]scale=${frame.w - (frame.w % 2)}:-2,setsar=1[b];[a][b]vstack=inputs=2[v]`
    : `[0:v]scale=-2:${frame.h - (frame.h % 2)},setsar=1[a];[1:v]scale=-2:${frame.h - (frame.h % 2)},setsar=1[b];[a][b]hstack=inputs=2[v]`;
  return ["-v", "error", "-nostdin", "-y", "-i", finalPath, "-i", beforePath, "-filter_complex", fc, "-map", "[v]", "-map", "0:a?", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "copy", "-movflags", "+faststart", "-shortest", out];
}

export async function exportProject(sb: SupabaseClient, id: string, deps: ExportDeps = {}): Promise<string | null> {
  if (running.has(id)) return null;
  running.add(id);
  const env = deps.env ?? process.env, log = deps.log ?? ((l: string) => console.log(l));
  const run = deps.run ?? ((args: string[], timeoutMs = 15 * 60_000) => ffmpeg(args, { timeoutMs }));
  let dir: string | null = null;
  try {
    return await cutGate(env).run(async () => {
      const t0 = Date.now();
      const r = await sb.from("studio_projects").select("id,user_id,asset_id,doc,ai_doc,source_key,composition,composition_rev").eq("id", id).maybeSingle();
      const p: any = r.data;
      if (!p) throw new Error("project gone");
      const { compositionOf } = await import("./studio-studios.js");
      const comp: CompositionDoc = compositionOf(p);
      await sb.from("studio_projects").update({ export_state: "rendering" }).eq("id", id);
      dir = await mkdtemp(join(tmpdir(), "studios-"));

      // every file the timeline plays, fetched once
      const used = new Set<string>([...(mainTrack(comp)?.items ?? []).map((i) => i.media), ...(mainTrack(resolveTakes(comp))?.items ?? []).map((i) => i.media), ...comp.tracks.filter((t) => t.kind === "audio").flatMap((t) => (t.items as any[]).map((a) => a.media)),
        // the AI layers' picked takes
        ...(comp.layers ?? []).filter((l) => !l.hidden && l.gen.take && comp.media[takeMedia(l.gen.take)]).map((l) => takeMedia(l.gen.take!))]);
      const media: Record<string, MediaFacts> = {};
      for (const mid of used) {
        const m = comp.media[mid];
        // a clip project's recording is the project's kept source (the composition's m1 names the same file)
        const key = mid === "m1" && p.source_key ? p.source_key : m?.key;
        const bucket = mid === "m1" && p.source_key ? (p.doc?.source?.bucket === "studio-uploads" ? "studio-uploads" : "studio-outputs") : m?.bucket === "studio-uploads" ? "studio-uploads" : "studio-outputs";
        if (!key) throw new Error(`no file for ${mid}`);
        if (!key.startsWith(`${p.user_id}/`) && !(mid === "m1" && key === p.source_key)) throw new Error(`file for ${mid} is not the person's`);
        const target = join(dir!, `${mid.replace(/[^a-z0-9_-]/gi, "_")}${/\.(m4a|mp3|wav|aac)$/i.test(key) ? ".m4a" : ".mp4"}`);
        const file = await storedVideo(sb, bucket, key, target).catch(() => { throw new Error(`could not read the file for ${mid}`); });
        const info = await probeLocal(file);
        media[mid] = { path: file, w: info.w, h: info.h, fps: info.fps, has_audio: await hasAudio(file) };
      }

      // the clip's words, onto the timeline: captions, and the music's dips under speech
      let tw: TWord[] = [];
      const clipItem = (mainTrack(comp)?.items ?? []).find((i) => i.clip) as VideoItem | undefined;
      if (clipItem?.clip && p.asset_id) {
        const { projectWords } = await import("./studio-editor.js");
        const wd = await projectWords(sb, p.user_id, p.id, p.asset_id).catch(() => null);
        const ai = p.ai_doc ?? clipItem.clip;
        if (wd) tw = wordsOnTimeline(comp, clipItem.media, clipWordsInRecording(wd.words, ai.trim.in, wd.keys, (clipItem.clip.captions.fixes ?? []) as any));
      }
      // a library video opened here: the words the Captions tool heard in it, if it has been heard
      if (!clipItem && p.asset_id) {
        const wd = await (await import("./studio-caption-video.js")).readWords(sb, p.user_id, p.asset_id).catch(() => null);
        // (a shot filmed again says its own new line, so it is asked for also when nobody has listened to the film)
        tw = wordsOnTimeline(comp, "m1", wd ? clipWordsInRecording(wd.words as any, 0, wd.keys ?? []) : []);
      }
      const frame = { w: comp.canvas.w, h: comp.canvas.h };
      const cv = await import("./studio-caption-video.js");
      const filters: string[] = [];
      const capTrack: any = comp.tracks.find((t) => t.kind === "captions");
      if (capTrack?.on && capTrack.style && tw.length) {
        const f = join(dir!, "captions.ass");
        await writeFile(f, cv.captionAss(tw as any, cv.cleanSettings({ style: capTrack.style, keywords: true, fillers: true, censor: !!capTrack.censor }), frame, env));
        filters.push(cv.assFilter(f, env));
      }
      const txt = textAss(comp, frame, cv.serverMeasure(env));
      if (txt) { const f = join(dir!, "text.ass"); await writeFile(f, txt); filters.push(cv.assFilter(f, env)); }

      const out = join(dir!, "out.mp4"), still = join(dir!, "poster.jpg");
      // the cuts in the footage (cached when the editor opened it): an AI edit's edge on one switches cleanly
      // (a clip whose run was cheaper for carrying the Clone8 watermark keeps it: clip-mark.ts)
      if (keptMarked(p.source_key)) { const f = join(dir!, "mark.ass"); await writeFile(f, markAss(frame, compositionArgs(comp, media, out).seconds)); filters.push(cv.assFilter(f, env)); }
      const cuts = cutsOnTimeline(comp, await projectShots(sb, p, comp, { cachedOnly: true }).catch(() => ({})));
      const plan = compositionArgs(comp, media, out, { speech: speechFrom(tw), assFilter: filters.length ? filters.join(",") : null, cuts });
      await run(plan.args, exportTimeoutMs(plan.seconds));
      const split = deps.mode === "split";
      let shipped = out;
      if (split) {
        const beforeOut = join(dir!, "before.mp4"), pair = join(dir!, "split.mp4");
        await run(compositionArgs(beforeDoc(comp), media, beforeOut, { speech: speechFrom(tw), assFilter: null, cuts }).args, exportTimeoutMs(plan.seconds));
        await run(splitArgs(out, beforeOut, pair, frame));
        shipped = pair;
      }
      await run(["-v", "error", "-nostdin", "-y", "-ss", Math.min(1, plan.seconds / 3).toFixed(2), "-i", shipped, "-frames:v", "1", "-vf", "scale=540:-2", "-q:v", "4", still]);
      const fin = await probeLocal(shipped);
      const bytes = (await stat(shipped)).size;

      // a new library video beside the original
      const assetId = randomUUID(), key = `${p.user_id}/${assetId}.mp4`, posterKey = `${p.user_id}/assets/${assetId}.jpg`;
      const up = await sb.storage.from("studio-uploads").upload(key, await readFile(shipped), { contentType: "video/mp4", upsert: false });
      if (up.error) throw up.error;
      const pu = await sb.storage.from("studio-outputs").upload(posterKey, await readFile(still), { contentType: "image/jpeg", upsert: true });
      const title = clipItem?.clip?.meta?.title || p.doc?.meta?.title || "Edited video"; // a library video's project keeps its name in doc.meta
      const ins = await sb.from("studio_assets").insert({ id: assetId, user_id: p.user_id, kind: "video", name: `${String(title).slice(0, 90)} (${split ? "before and after" : "edited"}).mp4`, object_key: key, bytes, status: "ready",
        probe: { duration: r3(fin.seconds || plan.seconds), width: fin.w, height: fin.h, poster_key: pu.error ? undefined : posterKey, edited_from: { project_id: p.id, rev: p.composition_rev, asset_id: p.asset_id } } });
      if (ins.error) { await sb.storage.from("studio-uploads").remove([key]).catch(() => undefined); throw ins.error; }
      await sb.from("studio_projects").update({ export_state: "done", export_error: null, exported_at: new Date().toISOString(), exported_rev: p.composition_rev, export_asset_id: assetId }).eq("id", id);
      recordEvent({ user_id: p.user_id, kind: "feature", name: "studios_export", props: { project_id: id, asset_id: assetId, rev: p.composition_rev, mode: split ? "split" : "final", seconds: r3(plan.seconds), ms: Date.now() - t0, texts: txt ? 1 : 0 } });
      log(`[studios] exported ${JSON.stringify({ project: id, asset: assetId, seconds: r3(plan.seconds), ms: Date.now() - t0 })}`);
      return assetId;
    });
  } catch (e: any) {
    log(`[studios] export of ${id} failed: ${noLinks(e?.message ?? e).slice(0, 200)}`);
    await sb.from("studio_projects").update({ export_state: "failed", export_error: noLinks(e?.message ?? e).slice(0, 200) }).eq("id", id);
    return null;
  } finally {
    running.delete(id);
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Exports left queued by a restart, picked up again (oldest first). */
export async function resumeExports(sb: SupabaseClient, deps: ExportDeps = {}) {
  const stale = new Date(Date.now() - 10 * 60_000).toISOString();
  const r = await sb.from("studio_projects").select("id").in("export_state", ["queued", "rendering"]).lt("export_requested_at", stale).order("export_requested_at").limit(3);
  for (const row of (r.data ?? []) as Array<{ id: string }>) await exportProject(sb, row.id, deps);
}
