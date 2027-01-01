// The people of a film stay the people the person chose (the owner, Dec 28 2026, of "Last Order": "it was a whole
// different person at the end of the video"). What happened: Gemini's script was cut off at its limit, so Astra wrote it.
// Astra will not write a famous character, and quietly put two people of its own in their place, one of them a woman
// with a blue scarf. We then set the right looks over the cast list, which hid it: the cast said one thing and the shots
// another, and the film changed person half way. Asked again with the same order: Astra 2 of 2 swapped, Gemini 0 of 3.
//   1. Gemini gets the room its scripts take now, so it is hardly ever cut off (screenplayRoom).
//   2. When Astra does write one, the people in it are held against the ones given, before our looks go over them
//      (castSwapped). Someone else there: that script is not used and it is written again.
import type { ScreenplayCastIn } from "./studio-anime-screenplay.js";

/** The most Gemini may write for a film of this many seconds, its thinking included. The writer's rules of Dec 27 2026
 *  made it think 1.6 times as long (same orders: 45 s took 32,900 tokens where 27,900 were allowed), and 14 of the first
 *  50 scripts were cut off, against 14 of the 435 before. Only what is written is paid for. */
export const screenplayRoom = (seconds: number) => Math.min(65_000, 30_000 + seconds * 270);

const SMALL = new Set("with that this from they them their there over under into onto wears wearing worn and the for has have his her him she grey gray very adult build face hair skin eyes both hands empty keep model body tall style anime cartoon character".split(" "));
const telling = (t: string) => new Set(t.toLowerCase().split(/[^\p{L}]+/u).filter((w) => w.length > 2 && !SMALL.has(w)));
const MAN = /\b(man|men|male|boy|gentleman|moustache|mustache|beard(?:ed)?|goatee|he|his|him)\b/i, WOMAN = /\b(woman|women|female|girl|lady|she|her|hers)\b/i;
const sex = (t: string) => (MAN.test(t) === WOMAN.test(t) ? null : MAN.test(t) ? "man" : "woman");
/** How much of a given look the writer's own words for that person kept, 0 to 1. */
export const keptOf = (given: string, wrote: string) => { const g = [...telling(given)], w = telling(wrote); return g.length ? g.filter((x) => w.has(x)).length / g.length : 1; };
/** Who in the script is not who was given: each with what they look like, for the next try. `out`: the writer's answer as
 *  it came. Only someone whose look is set and known: copied from a clip, or a famous one in the person's own picture. */
export function castSwapped(out: any, given: ScreenplayCastIn[]): string[] {
  const wrote = Array.isArray(out?.cast) ? out.cast : [];
  return given.filter((g) => g.copied || (g.own && g.fan)).flatMap((g) => {
    const c = wrote.find((x: any) => String(x?.id) === g.id); if (!c) return [];
    const text = `${c.label ?? ""}. ${c.look ?? ""}`, a = sex(g.describe), b = sex(text);
    return keptOf(g.describe, text) < 0.5 || (a && b && a !== b) ? [`${String(c.label ?? g.id).slice(0, 60)} is somebody else: this character looks like this, in the cast and in every beat: "${g.describe.slice(0, 260)}"`] : [];
  });
}
