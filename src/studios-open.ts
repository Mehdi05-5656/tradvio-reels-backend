// Editing Studios: opening any video in the library, and adding library files to a project (docs/editing-studios/PLAN.md).
// A video made by a Clone8 tool already has a project (its clip, with layout and captions). Any other library video
// (an upload, an import, a tool's output with no project) gets one the first time it is opened here: the file is read
// in place (never copied), the frame follows its shape (portrait 9:16, landscape 16:9, square 1:1), and the browser
// gets its light preview copy as the editor's do. Files added from the library become server-owned media (lib_<id>),
// so a person's save can never point a project at a file that is not theirs.
import type { SupabaseClient } from "@supabase/supabase-js";
import { fromUpload, libMedia, type CompositionDoc, type Media } from "./composition.js";
import type { EditDoc } from "./studio-projects.js";

export class OpenError extends Error { constructor(public code: string, msg: string, public status = 400) { super(msg); } }
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Asset = { id: string; user_id: string; kind: string; status: string; object_key: string | null; name: string | null; probe: any };

/** The media entry for a library video. */
export function mediaOf(a: Asset): Media {
  const p = a.probe ?? {};
  return { key: a.object_key, bucket: "studio-uploads", seconds: r3(Number(p.duration) || 0), width: Number(p.width) || 0, height: Number(p.height) || 0, fps: Number(p.fps) || null, has_audio: p.has_audio !== false };
}

/** The frame a video opens in: its own shape, at the size people post. */
export function formatFor(w: number, h: number): CompositionDoc["canvas"]["format"] {
  if (!w || !h) return "9:16";
  const r = w / h;
  return r < 0.9 ? "9:16" : r > 1.1 ? "16:9" : "1:1";
}

/** The single-clip edit file a library video's project also carries (the old editor and the learning tables read it). */
export function uploadDoc(a: Asset): EditDoc {
  const m = mediaOf(a), p = a.probe ?? {};
  return {
    v: 1, engine: "studios-1", kind: "clip", made_by: { tool: "editor" as any, auto_edit: "studios-1", job_id: "", rank: 0 },
    source: { key: a.object_key, seconds: m.seconds, width: m.width, height: m.height, fps: m.fps, origin_at: 0, origin: null, expires: null, bucket: "studio-uploads" },
    setting: { label: null, by: "ai", sure: null }, trim: { in: 0, out: m.seconds, keep: null },
    canvas: { w: m.width || 1080, h: m.height || 1920, fps: m.fps, format: "original", keep: true },
    layout: { type: "original", divider: null, panes: [], path: [] },
    captions: { on: false, style: null, keywords: true, fillers: true, censor: false, words: null, keys: [], fixes: [] },
    extras: { title: null, punch_in: null, pause_trim: false, bottom_loop: null },
    sound: { level: -14, limiter: false, muted: [], raw: true },
    meta: { title: String(p.title ?? a.name ?? "Your video").replace(/\.[a-z0-9]{2,4}$/i, "").slice(0, 200), hook: null, hook_line: null, score: null },
  } as EditDoc;
}

/** How long a project may be and how many files it may use. Anime Studio projects (auto_edit "anime-1") get about 15
 *  minutes and 200 files (owner, Dec 14 2026: "Yes, about 15 minutes"; docs/anime/PLAN.md section 5), so a 10-minute
 *  episode fits with its opening and ending; every other project keeps 10 minutes and 40 files. */
export const ANIME_EDIT = "anime-1";
export const editorLimits = (autoEdit?: string | null): { seconds: number; files: number } => (autoEdit === ANIME_EDIT ? { seconds: 900, files: 200 } : { seconds: 600, files: 40 });
async function readAsset(sb: SupabaseClient, u: string, assetId: string, limits = editorLimits()): Promise<Asset> {
  if (!UUID.test(assetId)) throw new OpenError("asset_not_found", "That file is not in your library", 404);
  const r = await sb.from("studio_assets").select("id,user_id,kind,status,object_key,name,probe").eq("id", assetId).eq("user_id", u).maybeSingle();
  if (r.error) throw r.error;
  const a = r.data as Asset | null;
  if (!a || a.status === "deleted") throw new OpenError("asset_not_found", "That file is not in your library", 404);
  if (a.kind !== "video") throw new OpenError("not_a_video", "Only videos open in Editing Studios");
  if (a.status !== "ready" || !a.object_key) throw new OpenError("asset_not_ready", "That video is still being prepared");
  if (!(Number(a.probe?.duration) > 0)) throw new OpenError("asset_not_ready", "That video could not be read");
  if (Number(a.probe.duration) > limits.seconds) throw new OpenError("too_long", `Videos up to ${limits.seconds / 60} minutes open in Editing Studios`);
  return a;
}

/** The project for a library video: the one it has, or a new one. Returns the project id. */
export async function openForAsset(sb: SupabaseClient, u: string, assetId: string, o: { anime?: boolean; /** what the project, and what is exported from it, is called (absent: the file's own name) */ title?: string } = {}): Promise<string> {
  const have = await sb.from("studio_projects").select("id").eq("asset_id", assetId).eq("user_id", u).maybeSingle();
  if (have.data?.id) return have.data.id;
  const autoEdit = o.anime ? ANIME_EDIT : "studios-1";
  const a = await readAsset(sb, u, assetId, editorLimits(autoEdit));
  const m = mediaOf(a);
  const comp = fromUpload(m, formatFor(m.width, m.height));
  const doc = uploadDoc(o.title ? { ...a, probe: { ...(a.probe ?? {}), title: o.title } } as Asset : a);
  const ins = await sb.from("studio_projects").insert({ user_id: u, asset_id: a.id, tool: "editor", auto_edit: autoEdit, ai_doc: doc, doc, rev: 1, rendered_rev: 1,
    source_key: a.object_key, composition: comp, composition_rev: 0 }).select("id").maybeSingle();
  if (ins.error) {
    // opened twice at once: the other request made it
    const again = await sb.from("studio_projects").select("id").eq("asset_id", assetId).eq("user_id", u).maybeSingle();
    if (again.data?.id) return again.data.id;
    throw ins.error;
  }
  return (ins.data as any).id;
}

/** A library file added to a project: its media entry (server-owned), returned with its id. The person's next op
 *  places it (add_video on the main track, add_audio for its sound). */
export async function addLibraryMedia(sb: SupabaseClient, u: string, comp: CompositionDoc, assetId: string, limits = editorLimits()): Promise<{ comp: CompositionDoc; media_id: string }> {
  const a = await readAsset(sb, u, assetId, limits);
  const id = libMedia(a.id);
  if (comp.media[id]) return { comp, media_id: id };
  if (Object.keys(comp.media).length >= limits.files) throw new OpenError("too_many_files", `A project can use up to ${limits.files} files`);
  return { comp: { ...comp, media: { ...comp.media, [id]: mediaOf(a) } }, media_id: id };
}
