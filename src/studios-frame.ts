// Editing Studios: the real picture inside a framed video (owner, Dec 1 2026). Many uploads are a horizontal video set
// in a vertical frame with black bars or a blurred copy of itself above and below (or left and right). A camera move
// sent the whole frame "moves" through the bars and the blur too and reads as a plain zoom. So for one-shot edits the
// range sent to the engine is cropped to the real picture, and the take is put back in the person's frame after:
//   bars: the take goes back over the original range, so a caption or sticker in the bars stays exactly as it was;
//   blur: a new blurred fill is made from the take itself, so its colours and motion follow the new camera.
// Detection: small grey frames (2 a second) give each row's (and column's) brightness and detail. A margin is the run of
// rows from an edge that are black (dark and flat) or blurred (detail well under the picture's). It counts only when
// the margins on both sides are about equal and the picture left between them has a common shape (16:9, 4:3, 1:1, 4:5,
// 2.39:1, 9:16...), so a plain sky or a dark floor is never cut off.
import { spawn } from "node:child_process";

export type ContentBox = { x: number; y: number; w: number; h: number; W: number; H: number; fill: "bars" | "blur" };

const SHAPES = [16 / 9, 4 / 3, 1, 4 / 5, 2.39, 1.85, 3 / 2, 9 / 16, 3 / 4, 2 / 3];
const run = (args: string[], timeoutMs = 60_000) => new Promise<Buffer>((resolve, reject) => {
  const p = spawn(process.env.FFMPEG_PATH || "ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });
  const out: Buffer[] = []; let err = "";
  p.stdout.on("data", (d) => out.push(d)); p.stderr.on("data", (d) => { err += d; });
  const t = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
  p.on("close", (c) => { clearTimeout(t); c === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`ffmpeg ${c}: ${err.slice(-200)}`)); });
});
const probe = async (file: string, stopMs = 0) => {
  const e = await new Promise<string>((resolve, reject) => {
    const p = spawn(process.env.FFPROBE_PATH || "ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", file], { stdio: ["ignore", "pipe", "pipe"] });
    let o = ""; p.stdout.on("data", (d) => { o += d; });
    const t = stopMs ? setTimeout(() => p.kill("SIGKILL"), stopMs) : undefined; // (the file can be a link: a stalled one never ended)
    p.on("close", (c) => { clearTimeout(t); c === 0 ? resolve(o) : reject(new Error("ffprobe")); });
  });
  const [w, h] = e.trim().split(",").map(Number); return { w, h };
};

/** Per-line brightness and detail along one axis, averaged over all sampled frames. */
function profile(frames: Uint8Array[], sw: number, sh: number, axis: "rows" | "cols") {
  const n = axis === "rows" ? sh : sw, len = axis === "rows" ? sw : sh;
  // median brightness (a caption in a black bar leaves the line mostly black) and mean detail
  const luma = new Float64Array(n), detail = new Float64Array(n), dark = new Float64Array(n), line = new Uint8Array(len);
  for (const f of frames) for (let i = 0; i < n; i++) {
    let d = 0;
    for (let j = 0; j < len; j++) {
      const x = axis === "rows" ? j : i, y = axis === "rows" ? i : j, v = f[y * sw + x];
      line[j] = v;
      const r = x + 1 < sw ? f[y * sw + x + 1] : v, b = y + 1 < sh ? f[(y + 1) * sw + x] : v;
      d += Math.abs(v - r) + Math.abs(v - b);
    }
    const sorted = [...line].sort((a, b) => a - b);
    let k = 0; for (let j = 0; j < len; j++) if (line[j] < 24) k++;
    luma[i] += sorted[len >> 1] / frames.length; detail[i] += d / len / frames.length; dark[i] += k / len / frames.length;
  }
  return { luma, detail, dark };
}

/** Margins along one axis: [start, end) of the picture, and what fills the margins, or null. */
function bands(p: { luma: Float64Array; detail: Float64Array; dark: Float64Array }, most = 0.7): Array<{ a: number; b: number; fill: "bars" | "blur" }> {
  const n = p.luma.length;
  const mid = [...p.detail.slice(Math.floor(n * 0.35), Math.ceil(n * 0.65))].sort((x, y) => x - y);
  const c = mid[Math.floor(mid.length / 2)] || 0;
  if (c < 1.5) return []; // a flat picture: nothing to tell margins by
  // a bar line is mostly dark: text over a bar (a caption) still leaves its sides and the gaps between letters dark
  const black = (i: number) => p.dark[i] >= 0.4;
  // and a real bar is pure flat black at the very edge of the frame (dark footage almost never is)
  const edgeBlack = (from: number, step: number) => { const m = Math.max(2, Math.round(n * 0.03)); for (let j = 0, i = from; j < m; j++, i += step) if (!(p.luma[i] < 12 && p.detail[i] < 1)) return false; return true; };
  const soft = (i: number) => p.detail[i] < c * 0.45;
  // a margin runs from the edge to its last fill line; text over it (a caption) is bridged if the fill resumes within 6 %
  // tried without bridging first: a caption on the picture's own edge must not push the margin into the picture
  const edge = (from: number, step: number, test: (i: number) => boolean, gap: number) => {
    let k = 0, miss = 0;
    for (let j = 0, i = from; i >= 0 && i < n; i += step, j++) { if (test(i)) { k = j + 1; miss = 0; } else if (++miss > gap) break; }
    return k;
  };
  const out: Array<{ a: number; b: number; fill: "bars" | "blur" }> = [];
  for (const gap of [0, Math.max(2, Math.round(n * 0.06))]) for (const [fill, test] of [["bars", black], ["blur", (i: number) => black(i) || soft(i)]] as const) {
    const top = edge(0, 1, test, gap), bot = edge(n - 1, -1, test, gap);
    if (top < n * 0.04 || bot < n * 0.04) continue;            // both sides framed
    if (fill === "bars" && !(edgeBlack(0, 1) && edgeBlack(n - 1, -1))) continue;
    // black bars can sit unevenly (a repost often pushes the picture up under a caption); a blurred fill is centred
    if (fill === "blur" && Math.abs(top - bot) > n * 0.04) continue;
    if (top + bot > n * (fill === "bars" ? most : 0.7)) continue;                          // the picture is most of nothing: not a frame
    out.push({ a: top, b: n - bot, fill });
  }
  return out;
}

/** The real picture inside a framed video, or null when the picture fills the frame. `fps`: frames looked at a second (a
 *  long clip needs fewer: the sums run on the server's one thread). `most`: how much of the frame black bars may take (a cinema-wide film in a tall file: 0.77).
 *  `stopMs`: give up on a file that does not answer. Without them it is what Editing Studios has always had. */
export async function contentBox(file: string, o: { fps?: number; most?: number; stopMs?: number } = {}): Promise<ContentBox | null> {
  const { w: W, h: H } = await probe(file, o.stopMs);
  if (!W || !H) return null;
  const sw = 96, sh = Math.max(2, Math.round((96 * H) / W / 2) * 2);
  const raw = await run(["-v", "error", "-nostdin", "-i", file, "-an", "-vf", `fps=${o.fps ?? 2},scale=${sw}:${sh}:flags=area,format=gray`, "-f", "rawvideo", "-"]);
  const frames: Uint8Array[] = [];
  for (let o = 0; o + sw * sh <= raw.length; o += sw * sh) frames.push(new Uint8Array(raw.buffer, raw.byteOffset + o, sw * sh));
  if (!frames.length) return null;
  const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);
  const tries: ContentBox[] = [
    ...bands(profile(frames, sw, sh, "rows"), o.most).map((b) => { const y = even((b.a * H) / sh); return { x: 0, y, w: W, h: Math.min(H - y, even(((b.b - b.a) * H) / sh)), W, H, fill: b.fill }; }),
    ...bands(profile(frames, sw, sh, "cols"), o.most).map((b) => { const x = even((b.a * W) / sw); return { x, y: 0, w: Math.min(W - x, even(((b.b - b.a) * W) / sw)), h: H, W, H, fill: b.fill }; }),
  ];
  // the picture left must have a common shape (a sky or a dark floor never does by chance); of the candidates (with and
  // without bridging text, rows or columns) the one closest to a shape wins, snapped to it around its centre (the found
  // edge is only as fine as the small frames, ~1/170 of the height)
  const fit = (b: ContentBox) => { const r = b.w / b.h; return SHAPES.map((s) => ({ s, e: Math.abs(r - s) / s })).sort((a, c) => a.e - c.e)[0]; };
  // black bars are unmistakable (pure black edges): their picture keeps its own shape (a TikTok crop is often 1.17:1);
  // bridging text is right for bars only when the text sits in the bar, so the widest bar (most text kept out) wins
  const bars = tries.filter((b) => b.fill === "bars").sort((a, c) => a.w * a.h - c.w * c.h)[0];
  if (bars) return bars;
  const ranked = tries.map((b) => ({ b, ...fit(b) })).filter((x) => x.e < 0.06).sort((a, c) => a.e - c.e);
  for (const { b: box, s: shape } of ranked) {
    if (box.w === W) { const h = Math.min(H, even(W / shape)), cy = box.y + box.h / 2; box.h = h; box.y = Math.max(0, Math.min(H - h, even(cy - h / 2))); }
    else { const w = Math.min(W, even(H * shape)), cx = box.x + box.w / 2; box.w = w; box.x = Math.max(0, Math.min(W - w, even(cx - w / 2))); }
    return box;
  }
  return null;
}

/** The range cut to the real picture (what the engine gets). */
export async function cropTo(file: string, box: ContentBox, out: string): Promise<void> {
  await run(["-v", "error", "-nostdin", "-y", "-i", file, "-vf", `crop=${box.w}:${box.h}:${box.x}:${box.y},format=yuv420p`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "17", "-c:a", "copy", "-movflags", "+faststart", out]);
}

/** Put a take (the real picture only) back in the person's frame, in place. `frame` is the original range (for bars). */
export async function reframe(take: string, box: ContentBox, frame: string | null, seconds: number): Promise<void> {
  const out = `${take}.framed.mp4`;
  const t = `[0:v]scale=${box.w}:${box.h},setsar=1`;
  const graph = box.fill === "bars" && frame
    ? `${t}[t];[1:v]scale=${box.W}:${box.H},setsar=1,fps=24[f];[f][t]overlay=${box.x}:${box.y}:shortest=1,format=yuv420p[v]`
    : box.fill === "bars"
      ? `${t},pad=${box.W}:${box.H}:${box.x}:${box.y}:black,format=yuv420p[v]`
      : `${t},split[t][b];[b]scale=${box.W}:${box.H}:force_original_aspect_ratio=increase,crop=${box.W}:${box.H},boxblur=luma_radius=${Math.max(10, Math.round(Math.min(box.W, box.H) / 24))}:luma_power=2[bg];[bg][t]overlay=${box.x}:${box.y},format=yuv420p[v]`;
  await run(["-v", "error", "-nostdin", "-y", "-i", take, ...(box.fill === "bars" && frame ? ["-i", frame] : []), "-filter_complex", graph, "-map", "[v]", "-t", seconds.toFixed(3), "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "17", "-movflags", "+faststart", out], 120_000);
  const { readFile, writeFile, rm } = await import("node:fs/promises");
  await writeFile(take, await readFile(out)); await rm(out, { force: true });
}
