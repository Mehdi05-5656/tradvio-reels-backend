// Editing Studios: the shots in a project's videos (owner, Dec 1 2026: "build it"). A camera move films one continuous
// shot; the server refuses a range that crosses a cut before charging (studios-gen-run.ts), but the editor only learned
// about cuts inside a person's own footage at Generate (the owner's TikTok had jump cuts at 1.55 s and 3.6 s). Now the
// shots are found once per file (ffmpeg scene score, the same detector the Generate guard uses), cached beside the
// project, and the editor draws them on the filmstrip, keeps camera ranges inside one, and offers Fit buttons.
// Free: no engine, a low-resolution decode of the file over a signed link.
import type { SupabaseClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { mainTrack, type CompositionDoc } from "./composition.js";
import { fileOf, sceneCuts } from "./studios-gen-run.js";

export type ShotDeps = { /** only read what is cached (the export: never a new decode) */ cachedOnly?: boolean; sceneCuts?: (input: string, seconds: number, threshold?: number, opts?: { width?: number; timeoutMs?: number }) => Promise<number[]>; log?: (l: string) => void };
const BUCKET = "studio-outputs";

/** Where a media file's shots are kept: tied to its storage key, so a different file never reuses another's cuts. */
export const shotsKey = (userId: string, projectId: string, mediaId: string, fileKey: string) =>
  `${userId}/studios/${projectId}/shots-${mediaId}-${createHash("sha1").update(fileKey).digest("hex").slice(0, 12)}.json`;

/** The cut times (the file's own seconds) of every video file on the main track: cached, else found and cached. */
export async function projectShots(sb: SupabaseClient, p: { id: string; user_id: string; source_key: string | null; doc: any }, comp: CompositionDoc, deps: ShotDeps = {}): Promise<Record<string, number[]>> {
  const ids = [...new Set((mainTrack(comp)?.items ?? []).filter((i) => i.type === "video").map((i) => (i as any).media as string))];
  const out: Record<string, number[]> = {};
  for (const mid of ids) {
    const m = comp.media[mid]; if (!m) continue;
    let f: { bucket: string; key: string };
    try { f = fileOf(p, comp, mid); } catch { continue; }
    const key = shotsKey(p.user_id, p.id, mid, f.key);
    const hit = await sb.storage.from(BUCKET).download(key);
    if (!hit.error && hit.data) { try { const j = JSON.parse(await hit.data.text()); if (Array.isArray(j.cuts)) { out[mid] = j.cuts.map(Number); continue; } } catch { /* found again below */ } }
    if (deps.cachedOnly) continue;
    const signed = await sb.storage.from(f.bucket).createSignedUrl(f.key, 600);
    if (signed.error || !signed.data?.signedUrl) continue;
    const seconds = Number(m.seconds) || 600;
    const cuts = await (deps.sceneCuts ?? sceneCuts)(signed.data.signedUrl, seconds, 0.4, { width: 480, timeoutMs: 240_000 }).catch((e) => { (deps.log ?? (() => undefined))(`[studios] shots failed for ${p.id}/${mid}: ${String(e?.message ?? e).slice(0, 160)}`); return null; });
    if (!cuts) continue;
    out[mid] = cuts.map((t) => Math.round(t * 1000) / 1000);
    await sb.storage.from(BUCKET).upload(key, Buffer.from(JSON.stringify({ cuts: out[mid], seconds, at: new Date().toISOString() })), { contentType: "application/json", upsert: true });
  }
  return out;
}

/** A project's cut times (each file's own seconds) placed on the timeline through the main track's pieces (the
 *  editor's shotsOnTimeline): the export switches an AI edit in cleanly on these. */
export function cutsOnTimeline(comp: CompositionDoc, byMedia: Record<string, number[]>): number[] {
  const out: number[] = [];
  for (const it of (mainTrack(comp)?.items ?? []) as any[]) {
    if (it.type !== "video") continue;
    for (const s of byMedia[it.media] ?? []) if (s > it.in + 0.05 && s < it.out - 0.05) out.push(it.at + (s - it.in) / (it.speed || 1));
  }
  return out.sort((a, b) => a - b);
}
