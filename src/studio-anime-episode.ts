// Anime Studio, phase D1 (docs/anime/PLAN.md, approved Dec 15 2026): the episode outline.
// The director writes an episode as a timed shot table before anything is filmed (reference 3: "edit your story in a
// table ($0) before touching 3D or video credits"): title, logline, "previously on", the cliffhanger, and scenes of
// shots, each with its place and camera, who is in it, what happens, its seconds, whether it is filmed (Kling) or a
// still with a camera move, and its narration or line. Episodes are mostly animated (owner, Dec 15: about 80 %).
// Kept in studio_episodes (migration 20261223000000_studio_anime.sql, not applied yet). Writing it is free; the episode
// is priced before it is made (studio-anime.ts animeEpisodeCredits) and Starter makes shorts only.
// Off until STUDIO_ANIME_ENABLED; admins only until STUDIO_ANIME_OPEN. NOT yet proven live (Dec 15 2026).
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Show } from "./studio-cartoon.js";
import { ANIME_EPISODE_MINUTES, ANIME_MOTION_PER_MIN, ANIME_RATING, animeEpisodeAllowed, animeEpisodeCredits, animeGenre, screenAnimeText, type AnimeMode, type AnimeTier } from "./studio-anime.js";
import { seriesOf } from "./studio-anime-show.js";
import { ShortsError, askModel, type ShortsDeps } from "./studio-shorts.js";
import type { PlanId } from "./studio.js";

const words = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
export const SHOT_KINDS = ["motion", "still"] as const;
export const SHOT_CAMERAS = ["wide", "mid", "reverse"] as const;
export type AnimeShot = { id: string; seconds: number; kind: "motion" | "still"; camera: (typeof SHOT_CAMERAS)[number]; cast: string[]; action: string; narration: string; line: { who: string; text: string } | null; impact: boolean };
export type AnimeScene = { id: string; place_id: string; summary: string; shots: AnimeShot[] };
export type AnimeOutline = { title: string; logline: string; previously: string; cliffhanger: string; scenes: AnimeScene[]; seconds: number; motion_seconds: number };
export type EpisodeRow = { id: string; user_id: string; show_id: string; number: number; title: string; logline: string; mode: AnimeMode; minutes: number; tier: AnimeTier; outline: AnimeOutline; state: string; credits_quoted: number | null; credits_charged: number; project_id: string | null; created_at: string; updated_at: string };
export const EPISODE_LIMITS = { per_hour: 10, note_max: 400, shot_min: 1, shot_motion_max: 15, shot_still_max: 8, scenes_max: 24, tolerance: 0.06 };

export const EPISODE_WRITER = (genre: string, mode: AnimeMode, minutes: number) => [
  "You are the director of an original anime series and you write the next episode as a timed shot table, before anything is drawn or filmed. Every row is cheap to change now and expensive to fix later.",
  `The genre: ${genre}. The episode runs ${minutes} minutes (${minutes * 60} seconds). Add up the shots exactly to that, within a few seconds.`,
  `It is mostly animated: about ${Math.round((ANIME_MOTION_PER_MIN[mode] / 60) * 100)} % of the seconds are \`motion\` shots (filmed: action, acting, reveals, anything that moves) and the rest are \`still\` shots (a held drawing with a camera move: an establishing shot of a place, a reaction hold, the beat after a hit). A motion shot is 2 to ${EPISODE_LIMITS.shot_motion_max} seconds; a still 1 to ${EPISODE_LIMITS.shot_still_max}. Fights cut fast (1 to 3 seconds a shot); calm scenes hold longer.`,
  mode === "narrated"
    ? "It is NARRATED: a first-person narrator (the hero) carries the story in `narration` on most shots, about 2.6 words a second of the shot's length at most; characters speak a `line` only at the big moments."
    : "It is ACTED: the characters speak to each other in `line` (who says it, and the words: about 2.2 words a second of the shot's length at most); `narration` stays empty except for a line or two at the start.",
  "Each scene happens in ONE of the show's places (by its exact name) and has 3 to 20 shots. Each shot: `seconds`, `kind`, `camera` (wide, mid or reverse: the place's three set cameras), `cast` (the exact names of who is in the picture, at most 3), `action` (what we see, one or two sentences, concrete and drawable), `narration`, `line` ({ who, text } or null), `impact` (true for the frame of a hit, which gets an ink impact frame).",
  "Also: `title`; `logline` (one sentence); `previously` (one or two sentences recalling the last episode, empty for episode 1); `cliffhanger` (how it ends, so the next episode is a must-watch). Use only the show's places and characters. Continue the story so far and the season arc; never repeat an earlier episode.",
  ANIME_RATING,
].join("\n");
const S = { type: "string" } as const;
export const EPISODE_SCHEMA = { type: "object", additionalProperties: false, required: ["title", "logline", "previously", "cliffhanger", "scenes"], properties: {
  title: S, logline: S, previously: S, cliffhanger: S,
  scenes: { type: "array", items: { type: "object", additionalProperties: false, required: ["place", "summary", "shots"], properties: { place: S, summary: S,
    shots: { type: "array", items: { type: "object", additionalProperties: false, required: ["seconds", "kind", "camera", "cast", "action", "narration", "line", "impact"], properties: {
      seconds: { type: "number" }, kind: { type: "string", enum: [...SHOT_KINDS] }, camera: { type: "string", enum: [...SHOT_CAMERAS] }, cast: { type: "array", items: S }, action: S, narration: S,
      line: { anyOf: [{ type: "null" }, { type: "object", additionalProperties: false, required: ["who", "text"], properties: { who: S, text: S } }] }, impact: { type: "boolean" } } } } } } } } } as const;

/** The director's answer, checked and cleaned against the show: places and people by their real ids, every shot within
 *  its limits, the total within a few seconds of the length asked. Throws with what went wrong. */
export function outlineFrom(out: any, show: Show, minutes: number): AnimeOutline {
  const s = seriesOf(show); if (!s) throw new Error("the show has no series yet");
  const placeId = (n: string) => s.places.find((p) => p.name.toLowerCase() === n.trim().toLowerCase())?.id ?? null;
  const memberId = (n: string) => show.cast.find((c) => c.name.toLowerCase() === n.trim().toLowerCase())?.id ?? null;
  const scenes: AnimeScene[] = [];
  for (const sc of (Array.isArray(out?.scenes) ? out.scenes : []).slice(0, EPISODE_LIMITS.scenes_max)) {
    const place_id = placeId(String(sc?.place ?? "")); if (!place_id) throw new Error(`unknown place "${String(sc?.place).slice(0, 40)}"`);
    const shots: AnimeShot[] = (Array.isArray(sc?.shots) ? sc.shots : []).map((x: any) => {
      const kind = x?.kind === "still" ? "still" : "motion", max = kind === "still" ? EPISODE_LIMITS.shot_still_max : EPISODE_LIMITS.shot_motion_max;
      const who = x?.line?.who ? memberId(String(x.line.who)) : null;
      return { id: randomUUID(), seconds: Math.round(Math.min(max, Math.max(EPISODE_LIMITS.shot_min, Number(x?.seconds) || 0)) * 10) / 10, kind,
        camera: (SHOT_CAMERAS as readonly string[]).includes(x?.camera) ? x.camera : "mid", cast: (Array.isArray(x?.cast) ? x.cast : []).map((n: any) => memberId(String(n))).filter(Boolean).slice(0, 3) as string[],
        action: words(x?.action, 400), narration: words(x?.narration, 300), line: who && words(x?.line?.text, 200) ? { who, text: words(x.line.text, 200) } : null, impact: x?.impact === true };
    }).filter((x: AnimeShot) => x.action);
    if (shots.length) scenes.push({ id: randomUUID(), place_id, summary: words(sc?.summary, 300), shots });
  }
  const all = scenes.flatMap((x) => x.shots), seconds = Math.round(all.reduce((a, x) => a + x.seconds, 0) * 10) / 10;
  if (!scenes.length) throw new Error("no scenes");
  if (Math.abs(seconds - minutes * 60) > minutes * 60 * EPISODE_LIMITS.tolerance) throw new Error(`the shots add up to ${seconds} s, not ${minutes * 60} s`);
  const text = [out?.title, out?.logline, ...all.map((x) => `${x.action} ${x.narration} ${x.line?.text ?? ""}`)].join(" ");
  const refused = screenAnimeText(text); if (refused) throw new Error("the outline broke the rating");
  return { title: words(out?.title, 120), logline: words(out?.logline, 600), previously: words(out?.previously, 600), cliffhanger: words(out?.cliffhanger, 400), scenes, seconds,
    motion_seconds: Math.round(all.filter((x) => x.kind === "motion").reduce((a, x) => a + x.seconds, 0) * 10) / 10 };
}

const asked = new Map<string, number[]>();
export function forgetEpisodes() { asked.clear(); }
/** The next episode's outline, written by the director and kept (state 'outline'). Free; refused before any model call
 *  when the plan does not make episodes (Starter: shorts only) or the show is not ready (no places, no cast). */
export async function writeEpisode(sb: SupabaseClient, d: ShortsDeps, u: string, show: Show, plan: PlanId | null, raw: { mode?: unknown; minutes?: unknown; tier?: unknown; note?: unknown }, floor: number, now = Date.now()): Promise<EpisodeRow> {
  const mode: AnimeMode = raw.mode === "acted" ? "acted" : "narrated", tier: AnimeTier = raw.tier === "best" ? "best" : "standard";
  const minutes = Number(raw.minutes); if (!(ANIME_EPISODE_MINUTES as readonly number[]).includes(minutes)) throw new ShortsError("episode_minutes", `An episode is ${ANIME_EPISODE_MINUTES.join(", ")} minutes.`, 400);
  const ok = animeEpisodeAllowed(plan, mode, minutes); if ("needs" in ok) throw new ShortsError("episode_plan", ok.why, 403);
  const s = seriesOf(show); if (!s || s.places.length < 1) throw new ShortsError("episode_series", "Write the series first.", 400);
  if (!show.cast.length) throw new ShortsError("episode_cast", "Draw at least one character first.", 400);
  const note = words(raw.note, EPISODE_LIMITS.note_max), refused = note ? screenAnimeText(note) : null; if (refused) throw new ShortsError("anime_refused", refused, 422);
  const recent = (asked.get(u) ?? []).filter((t) => now - t < 3600_000);
  if (recent.length >= EPISODE_LIMITS.per_hour) throw new ShortsError("episodes_many", "That is a lot of outlines for one hour. Try again a little later.", 429);
  asked.set(u, [...recent, now]);
  const past = ((await sb.from("studio_episodes").select("number,title,logline,outline").eq("show_id", show.id).eq("user_id", u).neq("state", "removed").order("number", { ascending: true })).data ?? []) as any[];
  const number = (past.at(-1)?.number ?? 0) + 1, last = past.at(-1);
  const genre = animeGenre(s.genre)?.name ?? "anime", env = d.env ?? process.env;
  const user = [`The series: ${show.bible?.logline ?? ""} ${show.bible?.world ?? ""}`, `Rules: ${(show.bible?.rules ?? []).join("; ")}.`, `The season arc: ${s.arc.map((b, i) => `${i + 1}. ${b}`).join(" ")}`,
    `The places: ${s.places.map((p) => `${p.name} (${p.describe})`).join("; ")}.`,
    `The characters: ${show.cast.map((c) => { const b = show.bible?.characters?.find((x) => x.id === c.id); return `${c.name}: ${c.describe}${c.personality ? `; acts: ${c.personality}` : ""}${b ? `; wants ${b.want}; flaw: ${b.flaw}; talks: ${b.voice.join(", ")}` : ""}`; }).join(" | ")}.`,
    past.length ? `Episodes so far: ${past.map((e) => `${e.number}. ${e.title}: ${e.logline}`).join(" ")}` : "This is episode 1.",
    last?.outline?.cliffhanger ? `Episode ${last.number} ended on: ${last.outline.cliffhanger}` : null,
    `Write episode ${number}.`, note ? `What the person wants in it: ${note}` : null].filter(Boolean).join("\n");
  let outline: AnimeOutline | null = null, why = "";
  for (let n = 0; n < 2 && !outline; n++) {
    const out = await askModel(d, { model: env.STUDIO_ANIME_DIRECTOR_MODEL || "claude-sonnet-5-5", max_tokens: 16000, system: EPISODE_WRITER(genre, mode, minutes), output_config: { format: { type: "json_schema", schema: EPISODE_SCHEMA } },
      messages: [{ role: "user", content: n ? `${user}\n\nYour last table was not usable: ${why}. Write it again.` : user }] }, "anime_episode", u, { attempt_ms: 240_000 });
    try { outline = outlineFrom(out, show, minutes); } catch (e: any) { why = String(e?.message ?? e).slice(0, 200); }
  }
  if (!outline) throw new ShortsError("episode_failed", "The episode did not come out right. Try again, or say a little more about what happens.", 502, true);
  const row = { user_id: u, show_id: show.id, number, title: outline.title, logline: outline.logline, mode, minutes, tier, outline, state: "outline", credits_quoted: animeEpisodeCredits(mode, tier, minutes, floor) };
  const ins = await sb.from("studio_episodes").insert(row).select("*").maybeSingle();
  if (ins.error || !ins.data) throw ins.error ?? new Error("episode not kept");
  return ins.data as EpisodeRow;
}
