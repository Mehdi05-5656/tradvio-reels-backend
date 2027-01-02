// What an uploaded file really is, from its first bytes and its list of parts; never the whole file.
// The website called every file it did not know an MP4, so WebP pictures (53 in 14 days, 44 people), a zip, a web page
// and half-arrived videos were kept as "videos": tools answered "still being checked" for good, and two Clips runs of one
// customer failed on files that were 11 % short (Jan 1 2027). Only a file that is certainly wrong is turned away; whatever
// cannot be read in time is kept, as before.
export type FileKind = "mp4" | "webm" | "picture" | "other" | "unknown";
export type FileLook = { kind: FileKind; /** bytes the file says it has and does not */ missing?: number; problem?: FileProblem };
export type FileProblem = "file_is_picture" | "file_not_video" | "file_incomplete" | "file_empty" | "file_no_picture";
export const FILE_WORDS: Record<FileProblem, string> = {
  file_is_picture: "This is a picture, not a video. Pick a video, or save the picture as JPG or PNG and upload that.",
  file_not_video: "This file is not a video we can open. Upload an MP4 or MOV.",
  file_incomplete: "Part of this video is missing, so it cannot be opened. Download or export it again, then upload the new file.",
  file_no_picture: "This file has sound but no picture. Pick the video itself, as an MP4 or MOV.",
  file_empty: "This file is empty. Download or export it again, then upload the new file.",
};
type Get = (offset: number, length: number) => Promise<Uint8Array>;
const text = (b: Uint8Array, a: number, z: number) => String.fromCharCode(...b.subarray(a, z));
const u32 = (b: Uint8Array, o: number) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
const PARTS = /^(ftyp|moov|mdat|free|skip|wide|uuid|moof|styp|sidx|pnot|meta|mfra|udta|emsg|prft)$/;
/** The first bytes only. */
export function kindOf(b: Uint8Array): FileKind {
  if (b.length < 12) return "other";
  const four = text(b, 0, 4), box = text(b, 4, 8), brand = text(b, 8, 12);
  if (box === "ftyp") return /^(heic|heix|heim|heis|hevc|hevx|mif1|msf1|avif|avis)$/.test(brand) ? "picture" : "mp4";
  if (PARTS.test(box)) return "mp4";
  if (u32(b, 0) === 0x1a45dfa3) return "webm";
  if ((four === "RIFF" && brand === "WEBP") || (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) || u32(b, 0) === 0x89504e47 || four === "GIF8" || four === "II*\0" || four === "MM\0*") return "picture";
  return "other";
}
/** Sound and no picture, by the file's own list of tracks; anything not understood is no. */
export function soundOnly(b: Uint8Array): boolean {
  const inside = (from: number, to: number, want: string) => { const out: Array<[number, number]> = []; for (let o = from; o + 8 <= to;) { const n = u32(b, o); if (n < 8 || o + n > to) break; if (text(b, o + 4, o + 8) === want) out.push([o + 8, o + n]); o += n; } return out; };
  const kinds = inside(0, b.length, "moov").flatMap(([a, z]) => inside(a, z, "trak")).map(([a, z]) => { const m = inside(a, z, "mdia")[0], h = m && inside(m[0], m[1], "hdlr")[0]; return h ? text(b, h[0] + 8, h[0] + 12) : "?"; });
  return kinds.includes("soun") && !kinds.some((k) => k === "vide" || k === "?");
}
/** An MP4 or MOV is a row of parts, each with its length: a part that runs past the end was cut off on its way here. */
export async function lookAtFile(size: number, get: Get): Promise<FileLook> {
  if (!(size > 0)) return { kind: "other", problem: "file_empty" };
  const head = await get(0, Math.min(size, 4_096)), kind = kindOf(head);
  if (kind === "picture") return { kind, problem: "file_is_picture" };
  if (kind === "other") return { kind, problem: "file_not_video" };
  if (kind !== "mp4") return { kind };
  let at = 0, index = false, whole = true;
  for (let i = 0; i < 40; i++) {
    if (at + 8 > size) break;
    const b = at + 16 <= head.length ? head.subarray(at, at + 16) : await get(at, Math.min(16, size - at));
    if (b.length < 8) { whole = false; break; }
    const name = text(b, 4, 8); let n = u32(b, 0);
    if (!PARTS.test(name)) { whole = false; break; } // something we do not know: no verdict from here on
    if (n === 1) { if (b.length < 16) { whole = false; break; } n = u32(b, 8) * 2 ** 32 + u32(b, 12); } else if (n === 0) n = size - at;
    if (n < 8) { whole = false; break; }
    if (name === "moov" || name === "moof") index = true;
    const missing = at + n - size;
    // a few bytes short still plays; more than 1 % gone, or an index that is not all there, does not
    if (missing > 0) return { kind, missing, ...(missing > (at + n) * 0.01 || name === "moov" || !index ? { problem: "file_incomplete" as const } : {}) };
    if (name === "moov" && n <= 1_500_000 && missing <= 0 && soundOnly(await get(at, n))) return { kind, problem: "file_no_picture" };
    at += n; if (i === 39) whole = false;
  }
  return { kind, ...(whole && !index ? { problem: "file_incomplete" as const } : {}) };
}
/** Parts of a file behind a signed link, `ms` at most for all of them together. */
export function linkReader(url: string, ms: number, fetchFn: typeof fetch = fetch): Get {
  const stop = AbortSignal.timeout(ms);
  return async (o, n) => {
    const r = await fetchFn(url, { headers: { range: `bytes=${o}-${o + n - 1}` }, signal: stop });
    if (r.status !== 206 && !(r.status === 200 && o === 0)) { await r.body?.cancel().catch(() => undefined); throw new Error(`storage answered ${r.status}`); }
    if (Number(r.headers.get("content-length")) > n) { await r.body?.cancel().catch(() => undefined); throw new Error("storage sent the whole file"); }
    return new Uint8Array(await r.arrayBuffer());
  };
}
/** The same over a signed link, 8 seconds at most; null when it could not be read. */
export async function lookAtLink(url: string, size: number, fetchFn: typeof fetch = fetch): Promise<FileLook | null> {
  try { return await lookAtFile(size, linkReader(url, 8_000, fetchFn)); } catch { return null; }
}
