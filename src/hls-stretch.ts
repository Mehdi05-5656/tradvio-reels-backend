// A stretch of an HLS recording read from its own segments, not by seeking the whole playlist (Nov 20 2026).
//
// Why: MPEG-TS timestamps are 33 bits at 90 kHz, so they wrap to zero every 95,443.7 s (26.5 hours). ffmpeg's HLS reader
// picks the right segment from the playlist, then throws packets away until their timestamp reaches the target; past the
// wrap the timestamps are small again, so it never gets there. It reads to the end of the recording or times out, and a
// long stream's whole second half cannot be heard, seen or cut. The first customer run on a 47-hour stream (IShowSpeed,
// Nov 20 2026) lost 35 of its moments, its second-best hour and the chat's four biggest peaks to it: 2 clips of 10 in
// 66 minutes. Taking only the segments that cover the stretch, joined into a short local file, sidesteps it: ffmpeg
// mends a wrap or a jump inside a continuous file, and seeks at most one segment into it. Measured on that recording:
// 150 s from hour 40.5 in 5 s (the playlist seek: nothing after 300 s); sound, copy and stills exact on both sides of
// the wrap.
//
// MPEG-TS playlists, and fragmented-MP4 ones (one init segment, #EXT-X-MAP): those are read the same way, the init
// segment first and then the covering fragments, joined into a short local .mp4. Twitch serves some recordings this way
// (a 16-hour one on Nov 20 2026); the old whole-playlist seek on Render's ffmpeg 5.1 came back empty on every window and
// hour of it, while the fragments read this way decode exactly. A broadcast that dropped and came back is listed in
// sections, each naming its own init segment (Dec 31 2026: a 5.7-hour one in three, refused here, timed out the old way on
// every window): a stretch is read this way when the init segments it touches hold the same bytes. Encryption or byte ranges return
// null, and the caller reads the playlist the old way.
import { open, rm } from "node:fs/promises";

export type Segment = { url: string; start: number; dur: number; /** a fragmented-MP4 segment's own init segment (#EXT-X-MAP), absolute */ init?: string };
export type MediaList = { segments: Segment[]; seconds: number };

/** A media playlist's segments with their start times (the sum of EXTINF before each), URLs made absolute against the
 *  playlist. null when it is neither plain MPEG-TS nor fragmented MP4 whose init segments are named by URI (a master list, encryption, byte ranges). */
export function parseMediaPlaylist(text: string, base: string): MediaList | null {
  if (!/^#EXTM3U/.test(text.trimStart())) return null;
  if (/#EXT-X-STREAM-INF|#EXT-X-BYTERANGE/i.test(text)) return null;
  if (/#EXT-X-KEY:(?![^\n]*METHOD=NONE)/i.test(text)) return null;
  const segments: Segment[] = []; let t = 0, dur: number | null = null, init: string | undefined;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("#EXTINF:")) { dur = Number(line.slice(8).split(",")[0]); if (!Number.isFinite(dur) || dur < 0) return null; continue; }
    if (/^#EXT-X-MAP:/i.test(line)) {
      // (each section's init segment holds until the next one is named)
      const uri = line.match(/URI="([^"]+)"/i)?.[1];
      if (!uri || /BYTERANGE=/i.test(line)) return null;
      try { init = new URL(uri, base).toString(); } catch { return null; }
      continue;
    }
    if (!line || line.startsWith("#")) continue;
    if (dur == null) return null;
    let url: string; try { url = new URL(line, base).toString(); } catch { return null; }
    segments.push({ url, start: t, dur, ...(init ? { init } : {}) }); t += dur; dur = null;
  }
  return segments.length ? { segments, seconds: t } : null;
}

/** The segments that cover [start, start + seconds) and how far into the first one the stretch begins. */
export function segmentsFor(list: MediaList, start: number, seconds: number): { segments: Segment[]; offset: number } {
  const from = Math.max(0, start), to = from + Math.max(0, seconds);
  const segs = list.segments.filter((s) => s.start + s.dur > from + 1e-6 && s.start < to - 1e-6);
  return { segments: segs, offset: segs.length ? Math.max(0, from - segs[0].start) : 0 };
}

type Fetch = typeof fetch;
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
// a run asks for the same playlist dozens of times (every window, still and cut): read it once (a 47-hour playlist is
// 17,000 lines); a list is kept 30 minutes, the eight most recent
const lists = new Map<string, { at: number; list: Promise<MediaList | null> }>();
const LIST_TTL_MS = 30 * 60_000, LIST_MAX = 8;

/** The playlist read once and kept (null when it cannot be read this way; the caller falls back). */
export function mediaList(url: string, f: Fetch = fetch): Promise<MediaList | null> {
  const now = Date.now();
  const had = lists.get(url);
  if (had && now - had.at < LIST_TTL_MS) return had.list;
  const list = (async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = await f(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20_000) }).catch(() => null);
      if (r && r.ok) return parseMediaPlaylist(await r.text().catch(() => ""), url);
      if (r && r.status >= 400 && r.status < 500) return null;
      await new Promise((ok) => setTimeout(ok, 1000 * (attempt + 1)));
    }
    return null;
  })();
  lists.set(url, { at: now, list });
  list.then((l) => { if (!l) lists.delete(url); }).catch(() => lists.delete(url));
  while (lists.size > LIST_MAX) lists.delete(lists.keys().next().value!);
  return list;
}
/** Where a broadcast dropped and came back (the init segment changes), in seconds of the recording. */
export async function sectionBreaks(url: string, f: Fetch = fetch): Promise<number[]> {
  const s = (await mediaList(url, f))?.segments ?? [];
  return s.filter((x, i) => i > 0 && x.init !== s[i - 1].init).map((x) => x.start);
}
export const forgetMediaLists = () => lists.clear();

async function segmentBytes(f: Fetch, s: Segment, k: number): Promise<Uint8Array> {
  let last = "no answer";
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await f(s.url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20_000) }).catch((e) => { last = String(e?.name ?? e); return null; });
    if (r && r.ok) { const b = new Uint8Array(await r.arrayBuffer()); if (b.length) return b; last = "empty"; }
    else if (r) { last = String(r.status); if (r.status === 404 || r.status === 410) break; }
    await new Promise((ok) => setTimeout(ok, 1000 * (attempt + 1)));
  }
  throw new Error(`segment ${k} of the recording could not be read (${last})`);
}

/** The init segment a stretch's fragments need: none for plain MPEG-TS, and undefined when they need different ones (one
 *  file cannot hold both, so the caller reads the playlist the old way). */
async function initFor(f: Fetch, segments: Segment[]): Promise<Uint8Array | null | undefined> {
  const urls = [...new Set(segments.map((s) => s.init))];
  if (urls.length === 1 && !urls[0]) return null;
  if (urls.some((u) => !u)) return undefined;
  const all = await Promise.all(urls.map((u) => segmentBytes(f, { url: u!, start: 0, dur: 0 }, -1)));
  return all.every((b) => Buffer.compare(b, all[0]) === 0) ? all[0] : undefined;
}

/** The segments covering the stretch, fetched a few at a time and written in order to `target` (a .ts file; at most
 *  `parallel` segments are held at once). Gives how far into the file the stretch begins; null when the playlist is not
 *  readable this way (the caller reads the playlist the old way). Throws when the stretch is past the end of the recording
 *  or a segment cannot be read. */
export async function gatherStretch(playlist: string, start: number, seconds: number, target: string, o: { fetch?: Fetch; parallel?: number } = {}): Promise<{ offset: number; segments: number } | null> {
  const f = o.fetch ?? fetch;
  const list = await mediaList(playlist, f);
  if (!list) return null;
  const { segments, offset } = segmentsFor(list, start, seconds);
  if (!segments.length) throw new Error(`the stretch at ${Math.round(start)} s is past the end of the recording (${Math.round(list.seconds)} s)`);
  const init = await initFor(f, segments);
  if (init === undefined) return null;
  const parallel = Math.max(1, o.parallel ?? 6);
  const pending: Array<Promise<Uint8Array> | undefined> = [];
  const begin = (k: number) => { if (k < segments.length && !pending[k]) { pending[k] = segmentBytes(f, segments[k], k); pending[k]!.catch(() => undefined); } };
  const fh = await open(target, "w");
  try {
    // a fragmented-MP4 recording: its init segment (the codecs and the timescale) goes first, then the fragments
    if (init) await fh.write(init);
    for (let k = 0; k < Math.min(parallel, segments.length); k++) begin(k);
    for (let k = 0; k < segments.length; k++) {
      const bytes = await pending[k]!;
      pending[k] = undefined;
      begin(k + parallel);
      await fh.write(bytes);
    }
  } catch (err) { await fh.close().catch(() => undefined); await rm(target, { force: true }).catch(() => undefined); throw err; }
  await fh.close();
  return { offset, segments: segments.length };
}

/** The segments covering the stretch, handed to `write` in order and never put on disk (Dec 31 2026: a stream with only
 *  its source rung is 2.7 GB an hour, and five hours of it fetched side by side for their sound filled the server's 2 GB
 *  temp folder in seconds; Render stopped the server). `begin` gets how far into the first segment the stretch starts, before
 *  any bytes. At most `parallel` segments are held at once: the next is asked for only when `write` has taken one.
 *  False when the playlist is not readable this way; throws as gatherStretch does, or when `signal` aborts. */
export async function streamStretch(playlist: string, start: number, seconds: number, begin: (offset: number, sections: number) => (bytes: Uint8Array) => Promise<void>, o: { fetch?: Fetch; parallel?: number; signal?: AbortSignal } = {}): Promise<boolean> {
  const f = o.fetch ?? fetch;
  const list = await mediaList(playlist, f);
  if (!list) return false;
  const { segments, offset } = segmentsFor(list, start, seconds);
  if (!segments.length) throw new Error(`the stretch at ${Math.round(start)} s is past the end of the recording (${Math.round(list.seconds)} s)`);
  const parallel = Math.max(1, o.parallel ?? 4);
  const pending: Array<Promise<Uint8Array> | undefined> = [];
  const ask = (k: number) => { if (k < segments.length && !pending[k]) { pending[k] = segmentBytes(f, segments[k], k); pending[k]!.catch(() => undefined); } };
  o.signal?.throwIfAborted();
  const init = await initFor(f, segments);
  if (init === undefined) return false;
  const write = begin(offset, new Set(segments.map((s) => s.init)).size);
  if (init) await write(init);
  for (let k = 0; k < Math.min(parallel, segments.length); k++) ask(k);
  for (let k = 0; k < segments.length; k++) {
    o.signal?.throwIfAborted();
    const bytes = await pending[k]!;
    pending[k] = undefined;
    await write(bytes);
    ask(k + parallel);
  }
  return true;
}
