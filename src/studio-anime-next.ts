// What could happen next, for a finished film that becomes a show (owner, Dec 26 2026: "it's hard for a user on the spot
// to know exactly what they want; let's have options here that are better catered to the next steps"). Four ways on from
// this very film, with its people by name; the person taps one, or writes their own. Free to them. Asked once per film
// and kept for the day; "More ideas" asks for four others. When the writer does not answer, four plain ones made from
// the film's own names stand in, so the window never waits on it and is never empty.
import { askModel, ShortsError, type ShortsDeps } from "./studio-shorts.js";
import { screenAnimeText } from "./studio-anime.js";
import { chosen, type FilmFrom } from "./studio-anime-from-film.js";

export type NextIdea = { title: string; idea: string };
export const NEXT = { count: 4, per_hour: 20, keep_ms: 86400_000, attempt_ms: 20_000 } as const;
const say = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max).trim();
const SYSTEM = [
  "Someone made one short anime film and loved it. It becomes a series. They do not know what should happen next, so you offer four ways on, and they tap one.",
  "Each is one place the SERIES goes from the end of this film. Never retell the film. Four clearly different kinds: (1) the same rivalry or goal, pushed further with something new at stake; (2) someone or something bigger arrives and changes who is on whose side; (3) a secret in this film's own world comes out; (4) a turn nobody expects: funny, warm or strange, still about these people.",
  "Use the people's names exactly as given, and at least one thing really seen in the film (a place, an object, a power).",
  "`title`: 2 to 4 plain words, like the name of a chapter. `idea`: one or two short sentences, 12 to 24 words in all, that say who does what and what goes wrong. Concrete: you could film it. Everyday English, no dashes, no questions, nothing vague (no \"secrets of the past\", \"nothing will be the same\", \"must face\").",
  "No real people, nothing sexual, no gore, no child in danger. Bring in no famous character who is not already in the film.",
].join("\n");
const SCHEMA = { type: "object", additionalProperties: false, required: ["ideas"], properties: { ideas: { type: "array", items: { type: "object", additionalProperties: false, required: ["title", "idea"], properties: { title: { type: "string" }, idea: { type: "string" } } } } } };

/** Four that need no writer: the film's own names in turns every series can take. */
export function plainNext(names: string[], title: string): NextIdea[] {
  const a = names[0] ?? "The hero", b = names[1];
  return b ? [
    { title: "The rematch", idea: `${b} comes back stronger and picks the place this time. ${a} has one day to learn a new way to win.` },
    { title: "A bigger threat", idea: `Someone far stronger than both arrives. ${a} and ${b} have to fight side by side, and neither trusts the other.` },
    { title: "Who set it up", idea: `${a} finds out that "${title}" was planned by a third person who was watching, and goes looking for them with ${b}.` },
    { title: "Stuck together", idea: `${a} and ${b} wake up tied to the same job in the same small town, and nobody there may find out who they are.` },
  ] : [
    { title: "One step further", idea: `${a} tries it again somewhere harder, and this time the whole town comes to watch.` },
    { title: "A rival arrives", idea: `A stranger turns up who can do everything ${a} can, a little faster, and wants the same thing.` },
    { title: "Someone was watching", idea: `${a} finds out that "${title}" was seen by someone who now follows them everywhere and will not say why.` },
    { title: "An odd partner", idea: `${a} has to take along the last person they would pick, and it goes wrong in the first hour.` },
  ];
}
/** The writer's answer as ideas the page can show and the show can be made from; ones it could not make are left out. */
export function nextFrom(out: any, seen: string[] = []): NextIdea[] {
  const had = new Set(seen.map((x) => x.toLowerCase())), ideas: NextIdea[] = [];
  for (const x of Array.isArray(out?.ideas) ? out.ideas : []) {
    const title = say(x?.title, 40).replace(/[.!]+$/, ""), idea = say(x?.idea, 320).replace(/\s*[—–]\s*/g, ", ");
    if (title.length < 3 || idea.length < 30 || had.has(title.toLowerCase()) || screenAnimeText(`${title} ${idea}`, { written: true })) continue;
    had.add(title.toLowerCase()); ideas.push({ title, idea });
  }
  return ideas.slice(0, NEXT.count);
}

const kept = new Map<string, { at: number; ideas: Promise<NextIdea[]> }>(), asked = new Map<string, number[]>();
export function forgetNext() { kept.clear(); asked.clear(); }
/** `seen`: titles already shown ("More ideas"): four others. `cast`: who comes along, as in the window (someone left out
 *  is in no idea). `plain`: true when the writer did not answer. */
export async function nextIdeas(d: ShortsDeps, u: string, f: FilmFrom, raw: any = {}, now = Date.now()): Promise<{ ideas: NextIdea[]; plain?: true }> {
  const seen = (Array.isArray(raw?.seen) ? raw.seen : []).map((x: unknown) => say(x, 40)).filter(Boolean).slice(0, 24) as string[], people = chosen(f.people, raw?.cast), out = f.people.filter((p) => !people.some((x) => x.id === p.id)), names = people.map((p) => p.name), key = `${f.ep.id}:${people.map((p) => p.id).join(",")}`, log = d.log ?? (() => undefined);
  const stand = () => { const left = plainNext(names, f.ep.title).filter((x) => !seen.includes(x.title)); return { ideas: left.length ? left : plainNext(names, f.ep.title), plain: true as const }; };
  for (const [k, v] of kept) if (now - v.at > NEXT.keep_ms) kept.delete(k);
  const was = seen.length ? null : kept.get(key); if (was) try { return { ideas: await was.ideas }; } catch { /* asked again below */ }
  const mine = (asked.get(u) ?? []).filter((t) => now - t < 3600_000);
  if (mine.length >= NEXT.per_hour) { if (seen.length) throw new ShortsError("next_many", "That is a lot of ideas for one hour. Pick one, or write your own.", 429); return stand(); }
  asked.set(u, [...mine, now]);
  const o = f.ep.outline, p = o.plot;
  const user = [`THE FILM: "${f.ep.title}". ${say(f.ep.logline, 400)}`,
    p ? `What happens: ${[p.setup, p.development, p.turn, p.payoff].map((x) => say(x, 400)).filter(Boolean).join(" ")}` : null,
    o.screenplay?.world ? `Its world: ${say(o.screenplay.world, 400)}` : null,
    `Its people:\n${people.map((x) => `- ${x.name}: ${say(x.describe, 200)}`).join("\n") || "- nobody yet: say \"the hero\""}`,
    out.length ? `Not in the series, so in no idea: ${out.map((x) => x.name).join(", ")}.` : null,
    seen.length ? `Already offered, so give four others: ${seen.join("; ")}.` : null].filter(Boolean).join("\n\n");
  const ask = (async () => { const ideas = nextFrom(await askModel(d, { model: "claude-sonnet-5-5", max_tokens: 2500, output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } }, system: SYSTEM, messages: [{ role: "user", content: user }] }, "anime_next", u, { attempt_ms: NEXT.attempt_ms }), seen); if (ideas.length < 2) throw new Error("too few"); return ideas; })();
  if (!seen.length) kept.set(key, { at: now, ideas: ask });
  try { return { ideas: await ask }; }
  catch (e: any) { if (kept.get(key)?.ideas === ask) kept.delete(key); log(`[anime] next ideas: the plain ones stand in ${JSON.stringify({ film: f.ep.id, error: String(e?.message ?? e).slice(0, 120) })}`); return stand(); }
}
