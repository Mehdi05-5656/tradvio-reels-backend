// What the film engine makes and what it refuses, counted from real takes (owner, Dec 23 2026: "we have to understand its
// limits ... it should be able to train itself"). The worker writes one row a try (kage-motion worker/anime-easier.ts):
// fixed tags for what the take's words draw, and whether it was made; never anyone's words. The film writer reads the
// counts, so it stops asking for what is refused and goes as far as is allowed. Migration: 2026_12_23_anime_engine_tries.sql.
import type { SupabaseClient } from "@supabase/supabase-js";

export type EngineTry = { made: boolean; tags: string[] };
const SAY: Record<string, string> = { blood: "drawn blood", wound: "wounds and bruises", bare_skin: "a bare chest", torn_clothes: "torn clothes", body_down: "a beaten body on the ground", blade_in_body: "a blade going through someone", head_strike: "blows to the head", weapon: "weapons", fire: "fire and explosions" };
/** With and without a famous design apart: that decides most of them. Fewer than 3 takes of a kind say nothing. Pure.
 *  (The same words as the worker's lessonsFrom.) */
export function lessonsFrom(rows: EngineTry[]): string {
  const ok = rows.filter((r) => Array.isArray(r?.tags)), own = ok.filter((r) => !r.tags.includes("famous_design")), fam = ok.filter((r) => r.tags.includes("famous_design")), made = (x: EngineTry[]) => x.filter((r) => r.made).length;
  const lines = Object.entries(SAY).flatMap(([t, say]) => { const w = own.filter((r) => r.tags.includes(t)); if (w.length < 3) return []; const p = made(w) / w.length;
    return [{ p, text: `- ${say}, original characters: made ${made(w)} of ${w.length} times${p >= 0.85 ? " (safe: use it freely)" : p >= 0.6 ? " (usually fine: once or twice a film, never lingering)" : " (often refused: show it another way)"}` }]; }).sort((a, b) => b.p - a.p);
  if (fam.length >= 3) lines.push({ p: 0, text: `- a famous character's design: made ${made(fam)} of ${fam.length} times, whatever happens in the shots` });
  return lines.map((x) => x.text).join("\n");
}
let kept: { at: number; text: string } | null = null;
export const forgetLessons = () => { kept = null; };
/** The newest 400 tries, read at most every 10 minutes; "" when there are none, or the table is not there yet. */
export async function engineLessons(sb: SupabaseClient, now = Date.now()): Promise<string> {
  if (kept && now - kept.at < 600_000) return kept.text;
  let text = ""; try { const r = await sb.from("anime_engine_tries").select("made,tags").order("created_at", { ascending: false }).limit(400); text = lessonsFrom((r.data ?? []) as EngineTry[]); } catch { /* the rules alone */ }
  kept = { at: now, text }; return text;
}
/** What the page says when the person's own words asked for gore. */
export const GORE_TONED = "Some moments in your words are gorier than Kling will film, so we kept every one of them and show the worst instant in shadow and ink instead. The story and who wins are unchanged.";
