// A shot seen from OUTSIDE a building, among shots inside it (the owner, Dec 28 2026, "What's in the Coat?": "at 25
// seconds he flew from inside the barn back to inside the barn"). The man had shut himself in; the next shot was the goose
// outside the shut doors. The script said so, but only in the camera's words ("Close exterior three-quarter angle"), and
// inside and outside were one place, "barn", described by its hay and packed earth: the engine drew the goose inside with
// the man. When a film goes to another place the engine is told "Now at the barn." and follows it. So this shot is told the
// same way: "Now outside the barn." Only a shot whose own camera says it is outside, next to one whose camera says it is
// inside the same place, a place with doors: 1 shot in 10,556 of 372 scripts, the goose's. Every other keeps every word.
import type { Screenplay } from "./studio-anime-screenplay.js";

const INSIDE = /\b(interior|inside)\b/i, NEAR = "(?:the\\s+)?(?:[\\p{L}'-]+\\s+){0,2}";
const SHELL = "doors?|doorway|gates?|walls?|windows?|building|house|entrance";
/** Whether the camera's own words put it outside this place (outside "the steel trusses" of a bridge is not that). */
export const seenFromOutside = (camera: string, place: string) => { if (INSIDE.test(camera)) return false; if (/\bexterior\b/i.test(camera)) return true;
  const last = place.trim().split(/\s+/).pop()!.replace(/[^\p{L}\p{N}]/gu, ""); return new RegExp(`\\boutside\\s+${NEAR}(?:${SHELL}${last ? `|${last}` : ""})\\b`, "iu").test(camera); };
/** Says in the shot itself that it is outside, where only its camera did. In place; returns the shots changed (from 1). */
export function sayOutside(sp: Pick<Screenplay, "beats" | "places">): number[] {
  // (a place people shut themselves in, by its own words; "inside" and "outside" of a car on a road are not the road's)
  const out: number[] = [], shuts = new Set((sp.places ?? []).filter((p) => /\b(doors?|doorway|entrance)\b/i.test(p.look) && !/\b(road|street|crossroads|highway|alley|field|car park|parking lot)$/i.test(p.id)).map((p) => p.id));
  sp.beats.forEach((b, i) => {
    if (!b.place || !shuts.has(b.place) || !seenFromOutside(b.camera, b.place) || /\boutside\b/i.test(b.what)) return;
    if (![sp.beats[i - 1], sp.beats[i + 1]].some((x) => x && x.place === b.place && INSIDE.test(x.camera))) return;
    const say = (t: string) => `Now outside the ${b.place!.replace(/^the\s+/i, "")}. ${t.charAt(0).toUpperCase()}${t.slice(1)}`;
    b.what = say(b.what); if (b.soft) b.soft = say(b.soft); out.push(i + 1);
  });
  return out;
}
