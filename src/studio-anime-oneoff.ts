// SEKAI v3 one-off films (owner, Dec 20 2026; docs/anime/SEKAI_V3_PLAN.md): a tab beside Shows where the person says
// what they want, picks or draws characters, adds a reference picture, picks shape and length, and their one-off videos
// sit in a library below. Kept as ONE hidden show per person (studio_shows, studio 'anime', bible.oneoff = true; no
// migration), made the first time the page is opened. It is left out of the person's shows and does not count toward
// their show limit. Its films are written and made through the same episode endpoints as any show's, on its id.
// Characters come into it drawn there (the usual cast job on its show id) or copied from another of the person's shows
// (POST /api/studio/anime/oneoff/cast: the same picture and voice).
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { CARTOON_LIMITS, counted, readShow, writeCast, type CastMember, type Show } from "./studio-cartoon.js";
import { ShortsError } from "./studio-shorts.js";

export const ONEOFF_NAME = "One-off films";
const COLS = "id,user_id,name,look,cast,created_at,updated_at,bible,studio";
export const isOneoff = (show: Pick<Show, "bible"> | null | undefined) => (show?.bible as any)?.oneoff === true;
/** The hidden show's bible: no series to keep to, an empty world the writer does not read. */
export const oneoffBible = () => ({ oneoff: true, logline: "", world: "", rules: [], tone: "", relationships: "", places: [], running_gags: [], banned: [], characters: [],
  anime: { genre: "shonen_action", idea: "", arc: [], places: [], proposed: [] } });

/** The person's one-off show, or null when it has not been made yet. The oldest wins if two were ever made at once. */
export async function readOneoff(sb: SupabaseClient, u: string): Promise<Show | null> {
  const r = await sb.from("studio_shows").select(COLS).eq("user_id", u).eq("state", "live").eq("studio", "anime").eq("bible->>oneoff", "true").order("created_at", { ascending: true }).limit(1).maybeSingle();
  if (r.error) throw r.error;
  const s = r.data as any; return s && isOneoff(s) ? ({ ...s, cast: Array.isArray(s.cast) ? s.cast : [] } as Show) : null;
}
/** The person's one-off show, made now if they have none. */
export async function ensureOneoff(sb: SupabaseClient, u: string): Promise<Show> {
  const had = await readOneoff(sb, u); if (had) return had;
  const ins = await sb.from("studio_shows").insert({ user_id: u, name: ONEOFF_NAME, look: "anime", studio: "anime", cast: [], bible: oneoffBible() }).select(COLS).maybeSingle();
  if (ins.error || !ins.data) throw ins.error ?? new Error("one-off show not made");
  return { ...(ins.data as any), cast: [] } as Show;
}

/** A character from another of the person's shows, copied into the one-off show: the same picture, voice, pose and (for
 *  a named character) its card; its part from that show's bible goes with it. One already there (the same picture) is
 *  not copied twice. `{ show_id, member_id }`. */
export async function copyIntoOneoff(sb: SupabaseClient, u: string, raw: any, now = new Date()): Promise<Show> {
  const from = await readShow(sb, u, raw?.show_id, "anime");
  if (isOneoff(from)) throw new ShortsError("oneoff_same", "That character is already in your one-off films.", 400);
  const m = from.cast.find((c) => c.id === String(raw?.member_id ?? ""));
  if (!m) throw new ShortsError("cast_unknown", "That character is not in that show any more.", 404);
  const to = await ensureOneoff(sb, u);
  if (to.cast.some((c) => c.asset_id === m.asset_id)) return to;
  if (counted(to.cast).length >= CARTOON_LIMITS.cast_max) throw new ShortsError("cast_full", `One-off films can have up to ${CARTOON_LIMITS.cast_max} characters ready. Take one out to add another.`, 400);
  const name = to.cast.some((c) => c.name.toLowerCase() === m.name.toLowerCase()) ? `${m.name} (${from.name})`.slice(0, CARTOON_LIMITS.member_name_max) : m.name;
  const copy: CastMember = { ...m, id: randomUUID(), name, added_at: now.toISOString() };
  const part = from.bible?.characters?.find((b) => b.id === m.id);
  const saved = await writeCast(sb, to, [...to.cast, copy]);
  if (part) {
    const bible = { ...(saved.bible ?? oneoffBible()), characters: [...((saved.bible as any)?.characters ?? []), { ...part, id: copy.id }] } as any;
    const r = await sb.from("studio_shows").update({ bible, updated_at: now.toISOString() }).eq("id", to.id).eq("user_id", u);
    if (r.error) throw r.error;
    return { ...saved, bible };
  }
  return saved;
}
