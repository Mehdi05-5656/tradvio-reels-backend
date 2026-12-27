// A finished one-off film or copy grown into a show of its own (owner, Dec 26 2026: "the CTA option to make their own
// show and have the characters they just made IN their show ... it should already have the reference ... and the
// characters should be in there automatically"). The film's people join the new show's cast before its series is
// written, so the series is written around them, and the show starts in the film's own look. Nothing is drawn or
// charged: every picture is one the film already has. A film-only character (UTSUSHI's New characters) becomes a full
// member. Someone the writer invented and nobody drew joins with the picture the film kept of them; with none, they are
// put to the series writer as a suggestion to draw.
// Also here: asking for more than 50 characters (the owner is emailed; nothing is lost when the email fails).
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { CARTOON_LIMITS, castMax, counted, readShow, type CastMember, type Show } from "./studio-cartoon.js";
import { ShortsError, type ShortsDeps } from "./studio-shorts.js";
import { animeStyleOf, OWN_STYLE, presetStyle, type ShowStyle } from "./studio-anime-styles.js";
import { filmJobs, readEpisode } from "./studio-anime-order.js";
import type { EpisodeRow } from "./studio-anime-episode.js";
import { sendMail, SUPPORT_EMAIL, type MailDeps } from "./studio-mail.js";
import { recordEvent } from "./studio-events.js";

const say = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max).trim();
/** Someone in a film. `how`: in the cast still; let go since (film-only ones past the newest six), their picture found
 *  through the film; a picture the film kept of someone nobody drew; or only words. */
export type FilmPerson = { id: string; name: string; describe: string; how: "cast" | "kept" | "picture" | "words"; member?: CastMember; asset_id?: string; key?: string; fan?: string; /** head and shoulders cut from the film, not a whole figure */ bust?: boolean };
export type FilmFrom = { show: Show; ep: EpisodeRow; job: any | null; people: FilmPerson[] };

/** "the straw-hat boy" → "Straw-hat boy", cut at a word. */
export function nameOf(label: string): string {
  const t = say(label, 80).replace(/^(the|a|an)\s+/i, "").replace(/["“”<>{}\[\]]/g, ""), max = CARTOON_LIMITS.member_name_max;
  const cut = t.length <= max ? t : t.slice(0, max + 1).replace(/\s+\S*$/, "").slice(0, max);
  // (never left hanging on a small word: "Old fisherman with the")
  return (cut.replace(/(\s+(with|the|a|an|of|in|on|and|who|very|his|her|their))+$/i, "") || "Someone").replace(/^./, (c) => c.toUpperCase());
}

export async function readFilm(sb: SupabaseClient, u: string, raw: any): Promise<FilmFrom> {
  const show = await readShow(sb, u, raw?.show_id, "anime"), ep = await readEpisode(sb, u, show, raw?.episode_id);
  const sp = ep.outline?.screenplay; if (!sp) throw new ShortsError("film_no_people", "This film was made before films could grow into shows. Start a new show instead.", 400);
  const job = (await filmJobs(sb, u, show.id)).find((j) => j.options?.anime_episode?.episode_id === ep.id && j.status === "done") ?? null;
  if (!job) throw new ShortsError("film_not_made", "Make the film first, then grow it into a show.", 409);
  const sent = (job.options?.anime_episode?.cast ?? []) as any[], pics = (job.progress?.shown?.cast ?? []) as any[];
  const lost = sent.filter((c) => c?.sheet_key && !show.cast.some((m) => m.id === c.id)).map((c) => String(c.sheet_key));
  const rows = lost.length ? ((await sb.from("studio_assets").select("id,object_key,status").eq("user_id", u).in("object_key", lost)).data ?? []) as any[] : [];
  const people = sp.cast.map((c): FilmPerson => {
    const m = show.cast.find((x) => x.id === c.id);
    if (m) return { id: c.id, name: m.name, describe: m.describe, how: "cast", member: m };
    const s = sent.find((x) => x?.id === c.id), a = s ? rows.find((x) => x.object_key === s.sheet_key && x.status === "ready") : null;
    if (s && a) return { id: c.id, name: String(s.name), describe: say(s.describe, 900), how: "kept", asset_id: a.id, ...(s.fan ? { fan: String(s.fan) } : {}) };
    const base = { id: c.id, name: s?.name ? String(s.name) : nameOf(c.label), describe: say(c.look, 900) }, p = pics.find((x) => x?.id === c.id), key = String(p?.pic ?? "");
    // (only the person's own files)
    return key.startsWith(`${u}/`) && !key.includes("..") ? { ...base, how: "picture", key, ...(p.how === "filmed" ? { bust: true } : {}) } : { ...base, how: "words" };
  });
  return { show, ep, job, people };
}

/** Who comes along, as the page asked: `cast: [{ id, name? }]`; without it, everyone. */
export function chosen(people: FilmPerson[], raw: unknown): FilmPerson[] {
  if (!Array.isArray(raw)) return people;
  return people.flatMap((p) => { const r = (raw as any[]).find((x) => x?.id === p.id); if (!r) return []; const name = say(String(r.name ?? "").replace(/["“”<>{}\[\]]/g, ""), CARTOON_LIMITS.member_name_max); return [name ? { ...p, name } : p]; });
}

/** The film's people as members of a new show: new ids, the same pictures, voices and poses. */
export async function castFromFilm(sb: SupabaseClient, d: ShortsDeps, u: string, f: FilmFrom, people: FilmPerson[], now = new Date()): Promise<{ cast: CastMember[]; parts: any[]; undrawn: FilmPerson[] }> {
  const cast: CastMember[] = [], parts: any[] = [], undrawn: FilmPerson[] = [], at = now.toISOString(), log = d.log ?? (() => undefined);
  const free = (name: string) => { let n = name; for (let k = 2; cast.some((c) => c.name.toLowerCase() === n.toLowerCase()); k++) n = `${name.slice(0, CARTOON_LIMITS.member_name_max - 3)} ${k}`; return n; };
  for (const p of people) {
    if (cast.length >= CARTOON_LIMITS.anime_cast_max) break;
    if (p.how === "words") { undrawn.push(p); continue; }
    const id = randomUUID(), name = free(p.name);
    if (p.member) {
      // (a film-only character is theirs now: it counts, and is never let go; a famous one keeps the look it was drawn in)
      const { copied, ...m } = p.member as any, fresh = !!copied?.fresh;
      cast.push({ ...m, id, name, added_at: at, ...(copied && !fresh ? { copied } : {}), ...(fresh ? { whole: true, ...(m.fan ? { as_drawn: true } : {}) } : {}) });
      const part = f.show.bible?.characters?.find((b) => b.id === p.id); if (part) parts.push({ ...part, id });
      continue;
    }
    let asset_id = p.asset_id ?? null;
    if (!asset_id) try { asset_id = await (await import("./studio-assistant.js")).promoteOutput(sb, { env: d.env ?? process.env, log } as any, u, { id: f.job?.id, tool: "kage_motion", outputs: [{ key: p.key, kind: "image" }] }, name); }
      catch (e: any) { log(`[anime] a character's picture did not come along ${JSON.stringify({ film: f.ep.id, error: String(e?.message ?? e).slice(0, 160) })}`); undrawn.push({ ...p, name, how: "words" }); continue; }
    cast.push({ id, name, describe: p.describe, asset_id, drawn: true, job_id: null, added_at: at, ...(p.fan ? { fan: p.fan, as_drawn: true } : {}), ...(p.bust ? { bust: true } : { whole: true }) } as CastMember);
  }
  return { cast, parts, undrawn };
}

const cut = (t: string, max: number) => (t.length <= max ? t : `${t.slice(0, max).replace(/\s+\S*$/, "")}…`);
/** The look a show grown from a film starts in: the clip's own (a copy), the look the film was drawn in, or, for a film
 *  in SEKAI's own drawing, none (a show without a look is drawn the same way). */
export async function filmLook(sb: SupabaseClient, d: ShortsDeps, u: string, ep: EpisodeRow, read?: (id: string) => Promise<{ style: string }>): Promise<ShowStyle | undefined> {
  const id = ep.outline?.ref_ids?.[0];
  if (id) {
    const a = await sb.from("studio_assets").select("id,object_key,status,kind").eq("user_id", u).eq("id", id).maybeSingle(); if (a.error) throw a.error;
    const row = a.data as any;
    if (row?.object_key && row.status === "ready") {
      // (read when the film was written and kept on the upload: nothing is asked again)
      const r = await (read ?? (async (x: string) => (await import("./studio-anime-reference.js")).readAnimeReference(sb, d, u, x)))(id), style = say(r.style, 2000);
      if (style) return { ...OWN_STYLE, name: "Your film's look", bible: `STYLE (the person's own reference): ${style}`, sheet: `Character sheet drawn exactly in this look: ${cut(style, 220)}`, frame: `a frame in exactly this look: ${cut(style, 220)}`,
        refs: [{ id, key: String(row.object_key), kind: row.kind === "video" ? "video" as const : "image" as const }], learned_at: new Date().toISOString() };
    }
  }
  const p = animeStyleOf(ep.outline?.look_id); return p ? presetStyle(p) : undefined;
}

/** The kind of story, when the person did not say: a film with hits in it is action, one without is not. */
export const filmGenre = (ep: EpisodeRow) => { const sp = ep.outline?.screenplay; return sp?.tone !== "drama" && (sp?.beats ?? []).filter((b) => b.hit).length >= 2 ? "shonen_action" : "slice_of_life"; };
/** The film, as the series writer hears it. */
export function filmWords(ep: EpisodeRow, undrawn: FilmPerson[]): string {
  const o = ep.outline, p = o.plot;
  return [`THE FILM THIS SERIES GROWS FROM is already made; the person loved it and wants more of it: "${ep.title}". ${say(ep.logline, 400)}`,
    p ? `What happens in it: ${[p.setup, p.development, p.turn, p.payoff].map((x) => say(x, 300)).filter(Boolean).join(" ")}` : null,
    o.screenplay?.world ? `Its world: ${say(o.screenplay.world, 500)}` : null,
    "The series continues that world and those people: the person's idea is what happens NEXT, so the arc opens on it, AFTER the film, and never retells the film.",
    undrawn.length ? `These people are in the film but have no picture yet, so put them in the cast under these names, with these looks: ${undrawn.map((x) => `${x.name}: ${say(x.describe, 260)}`).join("; ")}.` : null].filter(Boolean).join("\n");
}

/** What the page shows before the show is made: who comes along, and the look. */
export async function filmForPage(sb: SupabaseClient, f: FilmFrom) {
  const sign = async (bucket: string, k?: string | null) => (k ? (await sb.storage.from(bucket).createSignedUrl(k, 7200)).data?.signedUrl ?? null : null);
  const ids = f.people.map((p) => p.member?.asset_id ?? p.asset_id).filter(Boolean) as string[];
  const rows = ids.length ? ((await sb.from("studio_assets").select("id,object_key,status").eq("user_id", f.show.user_id).in("id", ids)).data ?? []) as any[] : [];
  const people = await Promise.all(f.people.map(async (p) => ({ id: p.id, name: p.name, describe: cut(p.describe, 160), drawn: p.how !== "words", ...(p.bust ? { bust: true } : {}),
    picture: p.key ? await sign("studio-outputs", p.key) : await sign("studio-uploads", rows.find((r) => r.id === (p.member?.asset_id ?? p.asset_id) && r.status === "ready")?.object_key) })));
  const preset = animeStyleOf(f.ep.outline?.look_id), ref = f.ep.outline?.ref_ids?.[0];
  // (their clip is the show's look, as if they had picked Custom and added it; one deleted since cannot be read again)
  const clip = ref ? (await sb.from("studio_assets").select("id,object_key,status,kind,probe").eq("user_id", f.show.user_id).eq("id", ref).maybeSingle()).data as any : null, there = !!clip?.object_key && clip.status === "ready";
  return { episode_id: f.ep.id, title: f.ep.title, idea: say(f.ep.logline, 600), genre: filmGenre(f.ep), look: there ? { kind: "clip" as const, media: clip.kind === "video" ? "video" as const : "image" as const, url: await sign("studio-uploads", clip.object_key), poster: await sign("studio-outputs", clip.probe?.poster_key) } : preset ? { kind: "preset" as const, id: preset.id, name: preset.name } : { kind: "sekai" as const, ...(ref ? { clip_gone: true } : {}) }, people };
}

// ---------------------------------------------------------------------------------------------------
// More than 50 characters: asked for, and the owner is emailed
// ---------------------------------------------------------------------------------------------------
const DAY = 86400_000, asked = new Map<string, number>();
export function forgetMoreAsked() { asked.clear(); }
export async function askForMore(sb: SupabaseClient, d: MailDeps & { plan?: string | null; now?: () => number }, u: string, raw: any): Promise<{ sent: true; again?: true }> {
  const env = d.env ?? process.env, log = d.log ?? ((l: string) => console.log(l)), now = (d.now ?? Date.now)();
  const show = await readShow(sb, u, raw?.show_id, "anime"), have = counted(show.cast).length, max = castMax(show), key = `${u}:${show.id}`;
  const want = Math.round(Number(raw?.want)), why = String(raw?.message ?? "").replace(/\r\n?/g, "\n").trim().slice(0, 1000);
  if (!Number.isFinite(want) || want <= max || want > 1000) throw new ShortsError("more_want", `Say how many characters you need: more than ${max}, up to 1,000.`, 400);
  if (why.length < 10) throw new ShortsError("more_why", "Tell us in a sentence what the show needs them for.", 400);
  if (now - (asked.get(key) ?? 0) < DAY) return { sent: true, again: true };
  const email = await (async () => { try { return (await (sb as any).auth.admin.getUserById(u)).data?.user?.email ?? null; } catch { return null; } })();
  const subject = `More characters asked for: ${show.name}`.slice(0, 120);
  const text = [`Someone wants more than ${max} characters in an anime show.`, `Who: ${email ?? u}${d.plan ? ` (${d.plan} plan)` : " (no plan)"}\nShow: ${show.name}\nCharacters now: ${have} of ${max}\nThey want: ${want}`, `Why, in their words:\n${why}`, `Account: ${u}\nShow id: ${show.id}`].join("\n\n");
  recordEvent({ user_id: u, kind: "feature", name: "anime_more_characters", props: { show_id: show.id, have, want }, own: { message: why } });
  let mailed = false;
  try { mailed = !!(await sendMail({ to: env.STUDIO_ALERT_EMAIL || SUPPORT_EMAIL, subject, text, kind: "owner_alert", userId: u }, { ...d, env, log })); }
  catch (e: any) { log(`[anime] more characters: the email did not go ${JSON.stringify({ error: String(e?.message ?? e).slice(0, 120) })}`); }
  if (!mailed) {
    // (kept where the owner's own alerts look, so it still reaches them: anime-watch.ts reads studio_failures)
    const r = await sb.from("studio_failures").insert({ kind: "failed", tool: "anime", code: "anime_more_characters", stage: "more characters", user_id: u, detail: `Not a failure: a request that could not be emailed. ${show.name} has ${have} characters and they want ${want}. ${why}`.slice(0, 900) });
    if (r.error) throw new ShortsError("more_not_sent", `Your request did not go through. Try again, or write to ${SUPPORT_EMAIL}.`, 502, true);
  }
  asked.set(key, now); return { sent: true };
}
