// How long an uploaded video is, when the browser could not say.
// The browser measures a clip before it is sent, and its answer was the only one: a file it cannot play (an iPhone HEVC
// clip in a browser without HEVC, a .mov that arrives without a type, a computer too slow for the 8 seconds it gets) was
// kept with no length, and every tool answered "The video is still being checked" for good. Jan 1 2027: 323 of 27,927
// videos in 14 days, 218 people; none of the 263 uploads among them was ever used (3.8 % of the others were).
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { linkReader } from "./studio-file-check.js";

export type Measured = { duration?: number; width?: number; height?: number };
/** What ffprobe said, as the browser would have: the picture's size the way it is shown, a phone's sideways file turned. */
export function measured(json: string): Measured {
  let j: any; try { j = JSON.parse(json); } catch { return {}; }
  const v = (Array.isArray(j?.streams) ? j.streams : [])[0]; if (!v) return {};
  const n = (x: unknown) => { const y = Number(x); return Number.isFinite(y) && y > 0 && y < 1e6 ? Math.round(y * 1000) / 1000 : undefined; };
  const turn = Number((v.side_data_list ?? []).find((s: any) => s?.rotation != null)?.rotation ?? v.tags?.rotate ?? 0), side = Math.abs(turn) % 180 === 90;
  const out: Measured = { duration: n(j.format?.duration) ?? n(v.duration), width: n(side ? v.height : v.width), height: n(side ? v.width : v.height) };
  for (const k of Object.keys(out) as Array<keyof Measured>) if (out[k] == null) delete out[k];
  return out;
}
/** Reads the head of the file only, and only as the MP4, MOV or WebM it was found to be (a playlist in disguise would make the
 *  server fetch other addresses); nothing when it cannot be read (the upload is kept either way). */
export async function measureVideo(url: string, log: (l: string) => void = () => undefined, format: "mov" | "matroska" = "mov", size = 0): Promise<Measured> {
  if (format === "mov" && size) { const p = await piecesLength(size, linkReader(url, 12_000)).catch(() => ({} as Measured)); if (p.duration) return p; }
  try {
    const r = await promisify(execFile)("ffprobe", ["-v", "error", "-f", format, "-select_streams", "v:0", "-show_entries", "stream=width,height,duration:stream_tags=rotate:stream_side_data=rotation:format=duration", "-of", "json", url], { timeout: 15_000 });
    return measured(r.stdout);
  } catch (e: any) { log(`[upload] no length: ${e?.killed ? "took over 15 s" : "the file could not be read"}`); return {}; }
}

// A video saved in small pieces (screen recorders, some download sites) has no length in its index: it is the last piece's
// start plus that piece. ffprobe walks every piece over the network, over a minute for a real one (21ab106b), so its head
// and its tail are read instead.
type Get = (offset: number, length: number) => Promise<Uint8Array>;
const u32 = (b: Uint8Array, o: number) => b[o] * 2 ** 24 + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
const name = (b: Uint8Array, o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
type Box = { name: string; at: number; end: number };
/** The boxes between two places; stops at the first that does not fit. */
function boxes(b: Uint8Array, from: number, to: number): Box[] {
  const out: Box[] = [];
  for (let o = from; o + 8 <= to;) { const n = u32(b, o); if (n < 8 || o + n > to) break; out.push({ name: name(b, o + 4), at: o + 8, end: o + n }); o += n; }
  return out;
}
const inside = (b: Uint8Array, x: Box | undefined, n: string) => (x ? boxes(b, x.at, x.end).filter((y) => y.name === n) : []);
/** Length and size of a video in pieces; empty for any other file, or when its pieces cannot be read. */
export async function piecesLength(size: number, get: Get): Promise<Measured> {
  const head = await get(0, Math.min(size, 65_536)), moov = boxes(head, 0, head.length).find((x) => x.name === "moov");
  if (!moov || !inside(head, moov, "mvex").length) return {};
  // the picture's track: its number, its clock, its size, how long a frame lasts when a piece does not say
  let id = 0, clock = 0, width = 0, height = 0, each = 0;
  for (const t of inside(head, moov, "trak")) {
    const mdia = inside(head, t, "mdia")[0], hdlr = inside(head, mdia, "hdlr")[0], tk = inside(head, t, "tkhd")[0], md = inside(head, mdia, "mdhd")[0];
    if (!hdlr || !tk || !md || name(head, hdlr.at + 8) !== "vide") continue;
    id = u32(head, tk.at + (head[tk.at] === 1 ? 20 : 12)); clock = u32(head, md.at + (head[md.at] === 1 ? 20 : 12));
    width = u32(head, tk.end - 8) / 65536; height = u32(head, tk.end - 4) / 65536;
    if (u32(head, tk.end - 44) === 0) [width, height] = [height, width]; // filmed sideways, shown turned
  }
  if (!id || !clock) return {};
  for (const x of inside(head, inside(head, moov, "mvex")[0], "trex")) if (u32(head, x.at + 4) === id) each = u32(head, x.at + 12);
  // the last piece with a picture in it: looked for in the last 2 MB, then in the last 12
  for (const back of [2_000_000, 12_000_000]) {
    const n = Math.min(size, back), b = await get(size - n, n); let last = 0;
    for (let o = 0; o + 8 < b.length; o++) {
      if (b[o + 4] !== 0x6d || name(b, o + 4) !== "moof" || u32(b, o) > 4_000_000 || o + u32(b, o) > b.length) continue;
      for (const t of inside(b, { name: "moof", at: o + 8, end: o + u32(b, o) }, "traf")) {
        const hd = inside(b, t, "tfhd")[0], dt = inside(b, t, "tfdt")[0]; if (!hd || !dt || u32(b, hd.at + 4) !== id) continue;
        const f = u32(b, hd.at) & 0xffffff, own = f & 8 ? u32(b, hd.at + 8 + (f & 1 ? 8 : 0) + (f & 2 ? 4 : 0)) : each;
        let end = b[dt.at] === 1 ? u32(b, dt.at + 4) * 2 ** 32 + u32(b, dt.at + 8) : u32(b, dt.at + 4);
        for (const r of inside(b, t, "trun")) {
          const g = u32(b, r.at) & 0xffffff, count = u32(b, r.at + 4), row = [0x100, 0x200, 0x400, 0x800].filter((v) => g & v).length * 4; let p = r.at + 8 + (g & 1 ? 4 : 0) + (g & 4 ? 4 : 0);
          if (!(g & 0x100)) end += count * own; else for (let i = 0; i < count && p + 4 <= r.end; i++, p += row) end += u32(b, p);
        }
        last = Math.max(last, end / clock);
      }
    }
    if (last > 0 && last < 1e6) return { duration: Math.round(last * 1000) / 1000, ...(width && height ? { width: Math.round(width), height: Math.round(height) } : {}) };
    if (n === size) break;
  }
  return {};
}
