// Where the cuts of a finished anime film really are (Dec 29 2026; docs/anime/ADVANCED_MODE).
// The script says when every shot starts; the engine cuts there within a few frames, now and then half a second off, and a
// part that opened on a moment already shown had that shot left out and its others spread. An editor that cuts at the
// script's seconds leaves a sliver of the next shot on every piece, and a new take laid there flashes the old one.
// So a film opened for editing is measured once: the hard cut nearest to where each shot should start. Everything the
// person sees and picks is in the FILM's seconds from then on; toScript gives the film worker the script's.
import { spawn } from "node:child_process";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Screenplay, ScreenplayBeat } from "./studio-anime-screenplay.js";

/** One shot of the script (its place in `beats`, its seconds there) and where it is in the finished film. */
export type FilmCut = { i: number; s: number; e: number; from: number; to: number };
const r3 = (n: number) => Math.round(n * 1000) / 1000, r2 = (n: number) => Math.round(n * 100) / 100;
/** A frame's moment, kept a hair before it: the renderer takes every frame from the moment on, so a moment rounded up left
 *  the next shot's first picture at the end of the piece before it. */
const onFrame = (i: number, fps: number) => Math.floor((i / fps) * 100 + 1e-6) / 100;
export const CUTS = { w: 48, h: 27, around: 7, within: 0.6, flash: 14, wait_ms: 40_000, shortest: 0.25 };

/** Where each shot should start: by the film's kept work when it is there, else by the script. */
export function expectedCuts(sp: Pick<Screenplay, "beats">, kept: any, length: number): FilmCut[] {
  const beats = sp.beats, end = beats[beats.length - 1]?.to || length, plain = () => beats.map((b, i) => ({ i, s: b.from, e: b.to, from: (b.from * length) / end, to: (b.to * length) / end }));
  const every: any[] = Array.isArray(kept?.pieces) ? kept.pieces : [], cut = every.findIndex((_, k) => !kept.takes?.[`p${k + 1}`]?.done), pieces = cut < 0 ? every : every.slice(0, cut), secs = pieces.reduce((a, p) => a + Number(p.secs || 0), 0); if (!pieces.length || !(secs > 0)) return plain();
  const out: FilmCut[] = []; let start = 0;
  for (const [j, p] of pieces.entries()) {
    const gone: number[] = kept.takes[`p${j + 1}`]?.shown ?? [], mine = ((p.beats ?? []) as any[]).map((b, k) => ({ b, k })), left = mine.filter(({ k }) => !gone.includes(k + 1)), use = left.length ? left : mine.slice(-1), long = (Number(p.secs) * length) / secs, back = (p.to - p.from) / p.secs;
    // (a shot left out: the others fill the part)
    const total = use.reduce((a, { b }) => a + (b.to - b.from), 0) || 1; let t = 0;
    for (const { b } of use) { const script = p.from + b.from * back, i = beats.findIndex((x) => Math.abs(x.from - script) < 0.06), d = gone.length ? ((b.to - b.from) / total) * long : 0, from = start + (gone.length ? t : (b.from / p.secs) * long); t += d; if (i >= 0 && !out.some((x) => x.i === i)) out.push({ i, s: beats[i].from, e: beats[i].to, from, to: 0 }); }
    start += long;
  }
  if (!out.length) return plain(); out.sort((a, b) => a.from - b.from); out[0].from = 0; out.forEach((c, n) => { c.to = out[n + 1]?.from ?? length; }); return out;
}

/** The cuts found in the film's own frames (each CUTS.w × CUTS.h, rgb). A cut is where none of the frames just before is
 *  like any of the frames just after. The black-and-white flashes of a blow jump further than any cut, so they are looked
 *  past: what counts is the picture before them and the one after. A flash right at a cut stays with the blow it belongs to.
 *  Where no cut stands out (two shots the engine ran together), the expected moment stays. Tried on 44 of our
 *  own films, 891 cuts: one in three was where the script says to the frame. Tuned on 26 of them until the 54 hardest cuts,
 *  read by eye, were all right; of the other 18 films 68 cuts were looked at and none was wrong (Dec 29 2026). */
export async function measureCuts(d: Buffer, fps: number, want: FilmCut[], beats: Array<Pick<ScreenplayBeat, "hit">>, length: number): Promise<{ cuts: FilmCut[]; seen: number }> {
  const size = CUTS.w * CUTS.h * 3, got = Math.floor(d.length / size), L = CUTS.around, cuts = want.map((c) => ({ ...c })), had = new Map<number, number>(); let seen = 0;
  const colour = (x: number) => { const was = had.get(x); if (was !== undefined) return was; let t = 0, all = 1; for (let k = x * size; k < (x + 1) * size; k += 3) { const top = Math.max(d[k], d[k + 1], d[k + 2]); t += top - Math.min(d[k], d[k + 1], d[k + 2]); all += top; } had.set(x, t / all); return t / all; };
  for (let n = 1; n < cuts.length; n++) {
    const at = want[n].from, a0 = Math.max(1, Math.ceil((at - CUTS.within) * fps - 0.5)), a1 = Math.min(got - 1, Math.floor((at + CUTS.within) * fps + 0.5)), far = new Map<number, number>();
    const lo = Math.max(0, a0 - 30), hi = Math.min(got, a1 + 30), usual = Array.from({ length: Math.max(0, hi - lo) }, (_, k) => colour(lo + k)).sort((a, b) => a - b)[(hi - lo) >> 1] ?? 0, flash = (x: number) => usual > 0.08 && x >= 0 && x < got && colour(x) < Math.min(usual * 0.35, 0.04);
    const unlike = (a: number, b: number) => { const key = a * 64 + (b - a), was = far.get(key); if (was !== undefined) return was; let t = 0; for (let k = 0; k < size; k++) t += Math.abs(d[a * size + k] - d[b * size + k]); far.set(key, t / size); return t / size; };
    const near = (i: number, by: 1 | -1) => { const out: number[] = []; for (let x = i, k = 0; k < L + CUTS.flash && out.length < L && x >= 0 && x < got; x += by, k++) if (!flash(x)) out.push(x); return out; };
    let best = { i: -1, m: 0, score: 0 };
    for (let i = a0; i <= a1; i++) { const before = near(i - 1, -1), after = near(i, 1); if (!before.length || !after.length) continue; let m = 255; for (const a of before) for (const b of after) m = Math.min(m, unlike(a, b)); const score = m / (1 + Math.abs(i / fps - at) / 0.4); if (score > best.score) best = { i, m, score }; }
    if (best.i > 0 && best.m >= 6) {
      const later = !beats[want[n].i]?.hit || !!beats[want[n - 1].i]?.hit; let i = best.i; for (let k = 0; k < CUTS.flash && (later ? i < got - 1 && flash(i) : i > 1 && flash(i - 1)); k++) i += later ? 1 : -1;
      if (later ? flash(i) : flash(i - 1)) i = best.i; // (not a flash but a white or a night scene)
      cuts[n].from = onFrame(i, fps); seen++;
    } else cuts[n].from = onFrame(Math.round(at * fps), fps);
    await new Promise((r) => setImmediate(r)); // (a long film's cuts never hold the server)
  }
  // in order, each long enough to be seen; one that is not goes back to where it was expected
  for (let n = 1; n < cuts.length; n++) if (cuts[n].from < cuts[n - 1].from + CUTS.shortest) cuts[n].from = onFrame(Math.ceil(Math.max(cuts[n - 1].from + CUTS.shortest, want[n].from) * fps), fps);
  cuts[0].from = 0; cuts.forEach((c, n) => { c.to = cuts[n + 1]?.from ?? length; }); return { cuts, seen };
}

/** A film's frames, very small, read straight from its address. Null when they cannot be read in time. */
export function smallFrames(url: string, fps: number, o: { ffmpeg?: string; wait_ms?: number } = {}): Promise<Buffer | null> {
  return new Promise((done) => {
    const p = spawn(o.ffmpeg ?? process.env.FFMPEG_PATH ?? "ffmpeg", ["-v", "error", "-nostdin", "-threads", "2", "-i", url, "-an", "-sn", "-vf", `fps=${fps},scale=${CUTS.w}:${CUTS.h}:flags=area`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { stdio: ["ignore", "pipe", "ignore"] }), parts: Buffer[] = []; let over = false;
    const end = (b: Buffer | null) => { if (over) return; over = true; clearTimeout(late); done(b); }, late = setTimeout(() => { p.kill("SIGKILL"); end(null); }, o.wait_ms ?? CUTS.wait_ms);
    p.stdout.on("data", (b: Buffer) => { parts.push(b); }); p.on("error", () => end(null)); p.on("close", (code) => end(code === 0 && parts.length ? Buffer.concat(parts) : null));
  });
}

/** The cut map of a finished film: measured the first time it is opened, kept on its file, the same ever after (the pieces
 *  on the timeline and every new take are laid by it). Never stops the film from opening. */
export async function filmCuts(sb: SupabaseClient, u: string, job: any, out: any, assetId: string, sp: Screenplay, o: { log?: (l: string) => void; frames?: typeof smallFrames } = {}): Promise<FilmCut[]> {
  const log = o.log ?? console.log, read = async () => { const r = await sb.from("studio_assets").select("probe").eq("id", assetId).eq("user_id", u).maybeSingle(); if (r.error) throw r.error; return r.data as any; };
  const kept0 = (row: any): FilmCut[] | null => { const had = row?.probe?.anime_cuts; return had?.job === job.id && Array.isArray(had.cuts) && had.cuts.length ? had.cuts : null; }, row = await read(), had = kept0(row); if (had) return had;
  const length = r3(Number(out.duration) || Number(row?.probe?.duration) || sp.beats[sp.beats.length - 1].to), fps = Number(out.fps) > 0 ? Number(out.fps) : 24, t0 = Date.now(); let kept: any = null;
  try { const r = await sb.storage.from("studio-outputs").download(`${u}/${job.id}/work/anime/screenplay/screenplay.json`); if (r.data) kept = JSON.parse(await r.data.text()); } catch { /* the script's own seconds then */ }
  const want = expectedCuts(sp, kept, length); let cuts = want.map((c) => ({ ...c, from: onFrame(Math.round(c.from * fps), fps) })), seen = 0; cuts.forEach((c, n) => { c.to = cuts[n + 1]?.from ?? length; });
  try {
    let d: Buffer | null = null; for (let n = 0; n < 2 && !d && Date.now() - t0 < 15_000; n++) { const s = await sb.storage.from("studio-outputs").createSignedUrl(String(out.key), 900); if (s.data?.signedUrl) d = await (o.frames ?? smallFrames)(s.data.signedUrl, fps); }
    if (d) ({ cuts, seen } = await measureCuts(d, fps, want, sp.beats, length));
  } catch (e: any) { log(`[anime] a film's cuts were not measured ${JSON.stringify({ job: job.id, error: String(e?.message ?? e).slice(0, 160) })}`); }
  log(`[anime] ${seen || cuts.length < 2 ? "" : "ALERT no cut was found: "}a film's cuts ${JSON.stringify({ job: job.id, shots: cuts.length, of: sp.beats.length, measured: seen, kept: !!kept, ms: Date.now() - t0 })}`);
  // (opened twice at once: the first map stands, the pieces may be cut by it already)
  const now = await read(), first = kept0(now); if (first) return first;
  const w = await sb.from("studio_assets").update({ probe: { ...(now?.probe ?? {}), anime_cuts: { job: job.id, cuts } } }).eq("id", assetId).eq("user_id", u); if (w.error) throw w.error;
  return cuts;
}

/** The film's shots in the film's own seconds (a shot that was left out of it is not there). */
export const inFilm = (sp: Screenplay, cuts: FilmCut[]): Screenplay => ({ ...sp, beats: cuts.filter((c) => sp.beats[c.i]).map((c) => ({ ...sp.beats[c.i], from: r2(c.from), to: r2(c.to) })) });
/** The whole script again, in the script's own seconds, for the film worker: the shots as they now stand (the film's
 *  seconds), those of `range` spread over exactly the script's stretch, and the shots that were left out of the film. */
export function inScript(sp: Screenplay, cuts: FilmCut[], now: ScreenplayBeat[], range: { from: number; to: number }): { from: number; to: number; beats: ScreenplayBeat[] } {
  const at = (t: number, side: "from" | "to") => { const on = cuts.find((c) => Math.abs((side === "from" ? c.from : c.to) - t) < 0.03); if (on) return side === "from" ? on.s : on.e; const c = cuts.find((x) => t >= x.from - 0.03 && t < x.to) ?? cuts[cuts.length - 1]; return c.s + ((Math.min(t, c.to) - c.from) / Math.max(0.01, c.to - c.from)) * (c.e - c.s); };
  const from = r2(at(range.from, "from")), to = r2(at(range.to, "to")), k = (to - from) / Math.max(0.01, range.to - range.from), inside = (b: ScreenplayBeat) => b.from >= range.from - 0.05 && b.to <= range.to + 0.05;
  const beats = now.map((b) => (inside(b) ? { ...b, from: r2(from + (b.from - range.from) * k), to: r2(Math.min(to, from + (b.to - range.from) * k)) } : { ...b, from: r2(at(b.from, "from")), to: r2(at(b.to, "to")) }));
  const mine = beats.filter((_, i) => inside(now[i])); mine.forEach((b, i) => { if (i) b.from = mine[i - 1].to; }); if (mine.length) mine[mine.length - 1].to = to;
  const out = sp.beats.filter((b, i) => !cuts.some((c) => c.i === i) && (b.to <= from + 0.05 || b.from >= to - 0.05) && !beats.some((x) => x.from < b.to - 0.05 && x.to > b.from + 0.05)); return { from, to, beats: [...beats, ...out].sort((a, b) => a.from - b.from) };
}
