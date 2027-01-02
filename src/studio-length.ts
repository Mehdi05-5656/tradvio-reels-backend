// How long an uploaded video is, when the browser could not say.
// The browser measures a clip before it is sent, and its answer was the only one: a file it cannot play (an iPhone HEVC
// clip in a browser without HEVC, a .mov that arrives without a type, a computer too slow for the 8 seconds it gets) was
// kept with no length, and every tool answered "The video is still being checked" for good. Jan 1 2027: 323 of 27,927
// videos in 14 days, 218 people; none of the 263 uploads among them was ever used (3.8 % of the others were).
import { execFile } from "node:child_process";
import { promisify } from "node:util";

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
export async function measureVideo(url: string, log: (l: string) => void = () => undefined, format: "mov" | "matroska" = "mov"): Promise<Measured> {
  try {
    const r = await promisify(execFile)("ffprobe", ["-v", "error", "-f", format, "-select_streams", "v:0", "-show_entries", "stream=width,height,duration:stream_tags=rotate:stream_side_data=rotation:format=duration", "-of", "json", url], { timeout: 15_000 });
    return measured(r.stdout);
  } catch (e: any) { log(`[upload] no length: ${e?.killed ? "took over 15 s" : "the file could not be read"}`); return {}; }
}
