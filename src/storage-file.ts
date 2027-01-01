// A stored file straight to disk, never held whole in memory (Dec 28 2026).
// WHY: Dec 27 22:18 PT the server stood still while a customer's 490 MB video was loaded whole, twice at once: once to
// find its camera changes, once to find its people.
import { createWriteStream } from "node:fs";
import { rm, stat, writeFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { SupabaseClient } from "@supabase/supabase-js";

export async function storageToFile(sb: SupabaseClient, bucket: string, key: string, target: string, o: { fetch?: typeof fetch; timeoutMs?: number } = {}): Promise<number> {
  const store: any = sb.storage.from(bucket);
  if (typeof store.createSignedUrl !== "function") { // (a stand-in store without links)
    const d = await store.download(key); if (d.error || !d.data) throw d.error ?? new Error("file not found");
    await writeFile(target, Buffer.from(await d.data.arrayBuffer())); return (await stat(target)).size;
  }
  const s = await store.createSignedUrl(key, 900); if (s.error || !s.data?.signedUrl) throw s.error ?? new Error("file not found");
  const r = await (o.fetch ?? fetch)(s.data.signedUrl, { signal: AbortSignal.timeout(o.timeoutMs ?? 300_000) });
  if (!r.ok || !r.body) { await r.body?.cancel().catch(() => undefined); throw new Error(`file read failed (${r.status})`); }
  try { await pipeline(Readable.fromWeb(r.body as any), createWriteStream(target)); } catch (e) { await rm(target, { force: true }).catch(() => undefined); throw e; }
  const size = (await stat(target)).size, want = Number(r.headers.get("content-length") ?? 0);
  if (want && !r.headers.get("content-encoding") && size !== want) { await rm(target, { force: true }); throw new Error("file came down short"); }
  return size;
}

/** The size from which a stored video is read where it is instead of being copied to this server. */
export const IN_PLACE_BYTES = 200e6;
/** What ffmpeg and ffprobe should open for a stored video: a small one is streamed to `target`; a big one is read in
 *  place through a short-lived link, so neither the memory nor the temp folder (Render stops the whole server past
 *  2 GB) ever holds it.
 *  WHY: Dec 29 2026 16:24 PT a 1,611 MB video opened in Editing Studios was loaded whole to make its preview: the server
 *  froze, its temp folder went over, and Render replaced it. */
export async function storedVideo(sb: SupabaseClient, bucket: string, key: string, target: string, o: { fetch?: typeof fetch; bigBytes?: number } = {}): Promise<string> {
  const store: any = sb.storage.from(bucket);
  if (typeof store.createSignedUrl === "function") {
    const s = await store.createSignedUrl(key, 6 * 3600); if (s.error || !s.data?.signedUrl) throw s.error ?? new Error("file not found");
    const r = await (o.fetch ?? fetch)(s.data.signedUrl, { headers: { range: "bytes=0-0" }, signal: AbortSignal.timeout(30_000) });
    await r.body?.cancel().catch(() => undefined);
    if (!r.ok) throw new Error(`file read failed (${r.status})`);
    const total = r.status === 206 ? Number(/\/(\d+)$/.exec(r.headers.get("content-range") ?? "")?.[1] ?? 0) : 0;
    if (total >= (o.bigBytes ?? IN_PLACE_BYTES)) return s.data.signedUrl;
  }
  await storageToFile(sb, bucket, key, target, { fetch: o.fetch });
  return target;
}
/** An error text without links: a link to a person's file is never logged, stored or shown. */
export const noLinks = (text: unknown): string => String(text).replace(/https?:\/\/\S+/g, "[link]");
