// A show that starts from what its maker already has (owner, Dec 30 2026: "starting a NEW show and having the option to drag
// and drop a folder"), and files dropped on the one-offs taken out into a show of their own (his whole series had gone in with
// every one-off film he makes). docs/anime/ADVANCED_MODE/PROJECTS.md. The show is there at once, empty, under the folder's
// name; its story, world, look, characters, places and episodes come from its files (studio-show-prepare.ts).
import type { SupabaseClient } from "@supabase/supabase-js";
import { CARTOON_LIMITS, readShow, showName, type Show } from "./studio-cartoon.js";
import { ShortsError } from "./studio-shorts.js";
import { ANIME_GENRES, screenAnimeText } from "./studio-anime.js";
import { isOneoff } from "./studio-anime-oneoff.js";
import { filesOf, line, notesOf, patchNote, type FileRow } from "./studio-show-room.js";

const COLS = "id,user_id,name,look,cast,created_at,updated_at,bible,studio";
/** "BREAKFALL_series bible v3.pdf" -> "BREAKFALL series bible v3"; a folder's name as it is. */
export const nameFrom = (raw: unknown): string => line(String(raw ?? "").replace(/^.*[/\\]/, "").replace(/\.[a-z0-9]{2,5}$/i, "").replace(/_+|(?<=\S)-+(?=\S)/g, " ").replace(/["“”<>{}\[\]]/g, ""), CARTOON_LIMITS.name_max).replace(/^\p{Ll}/u, (c) => c.toUpperCase());
/** The page of a show before its files are read. */
export const emptyBible = (named: boolean) => ({ logline: "", world: "", rules: [], tone: "", relationships: "", places: [], running_gags: [], banned: [], characters: [], anime: { genre: ANIME_GENRES[0].id, idea: "", arc: [], places: [], proposed: [], from: "files" as const, plan: [], ...(named ? { named: true } : {}) } });

/** `{ name?, typed? }`: `typed` = the person wrote the name, so the files never change it. */
export async function showFromFiles(sb: SupabaseClient, u: string, raw: any): Promise<Show> {
  const c = await sb.from("studio_shows").select("id,bible").eq("user_id", u).eq("state", "live").eq("studio", "anime").limit(CARTOON_LIMITS.shows_max + 5); if (c.error) throw c.error;
  if (((c.data ?? []) as any[]).filter((s) => !isOneoff(s)).length >= CARTOON_LIMITS.shows_max) throw new ShortsError("shows_full", `You can keep up to ${CARTOON_LIMITS.shows_max} shows. Delete one to start another.`, 400);
  const said = raw?.typed === true ? line(raw?.name, CARTOON_LIMITS.name_max) : nameFrom(raw?.name), ok = said.length >= CARTOON_LIMITS.name_min && !screenAnimeText(said);
  if (raw?.typed === true && said && !ok) throw new ShortsError("anime_refused", screenAnimeText(said) ?? "Give your show a name of two letters or more.", 422);
  const ins = await sb.from("studio_shows").insert({ user_id: u, name: ok ? showName(said) : "New series", look: "anime", studio: "anime", cast: [], bible: emptyBible(ok && raw?.typed === true) }).select(COLS).maybeSingle();
  if (ins.error || !ins.data) throw ins.error ?? new Error("show not made"); return { ...(ins.data as any), cast: [] } as Show;
}

/** Files taken out of a project into a new show of their own. They are read again there. What only they said leaves the
 *  old rulebook; what the person wrote or changed themself moves along when it is about these files alone, and stays
 *  otherwise. Nothing is erased: an entry that leaves is only marked removed. */
export async function ownSeries(sb: SupabaseClient, u: string, from: Show, raw: any): Promise<{ show: Show; files: number; left: number; moved: number }> {
  const ids = new Set((Array.isArray(raw?.files) ? raw.files : []).map(String)), files = (await filesOf(sb, u, from.id)).filter((f) => ids.has(f.id)); if (!files.length) throw new ShortsError("file_unknown", "Pick the files to take out first.", 400);
  if (files.some((f) => f.state === "waiting" && !f.error || f.state === "reading" || f.state === "uploading")) throw new ShortsError("file_busy", "Those files are still being read. Try again when they are done.", 409);
  const to = await showFromFiles(sb, u, { name: raw?.name ?? files.find((f) => f.kind !== "image")?.name ?? files[0].name, typed: raw?.name != null }), mine = new Set(files.map((f) => f.id)); let left = 0, moved = 0;
  try {
    for (const n of (await notesOf(sb, u, from.id, "all")).filter((x) => x.source.length > 0 && x.source.every((s) => mine.has(String(s.file_id))))) {
      if (n.by_whom === "file") { await patchNote(sb, n, { state: "removed" }); left++; continue; }
      const r = await sb.from("studio_show_notes").update({ show_id: to.id, scope: null, updated_at: new Date().toISOString() }).eq("id", n.id).eq("user_id", u).eq("updated_at", n.updated_at); if (r.error) throw r.error; moved++;
    }
    for (const f of files) await moveFile(sb, u, f, to.id);
  } catch (e) { // (half way: what has moved is whole in the new show, the rest is whole in the old one; the person can go on from either)
    if (!(await filesOf(sb, u, to.id)).length) await sb.from("studio_shows").update({ state: "removed", updated_at: new Date().toISOString() }).eq("id", to.id).eq("user_id", u); throw e; }
  return { show: await readShow(sb, u, to.id, "anime"), files: files.length, left, moved };
}
async function moveFile(sb: SupabaseClient, u: string, f: FileRow, to: string): Promise<void> {
  const p = await sb.from("studio_show_passages").delete().eq("file_id", f.id).eq("user_id", u); if (p.error) throw p.error;
  const r = await sb.from("studio_show_files").update({ show_id: to, scope: null, stage: null, state: "waiting", tries: 0, beat_at: null, error: null, pages_read: 0, found: 0, missed: [], scenes: [], updated_at: new Date().toISOString() }).eq("id", f.id).eq("user_id", u); if (r.error) throw r.error;
}
