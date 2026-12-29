// The person's own things in SEKAI and UTSUSHI (owner, Dec 22 2026: photo to anime, "their own voice for their
// character", a Clone8 watermark for 20 % off): who has each one, and the watermark's price.
// Each is on for Studio admins only until its switch says open: STUDIO_ANIME_PHOTO, STUDIO_ANIME_OWN_VOICE,
// STUDIO_ANIME_WATERMARK (open/on/true = everyone, off = nobody, unset = admins).
import { animeScope } from "./studio-anime-scope.js";

type Env = Record<string, string | undefined>;
export type PeopleFeature = "photo" | "own_voice" | "watermark";
const SWITCH: Record<PeopleFeature, string> = { photo: "STUDIO_ANIME_PHOTO", own_voice: "STUDIO_ANIME_OWN_VOICE", watermark: "STUDIO_ANIME_WATERMARK" };
export function peopleOpen(what: PeopleFeature, env: Env = process.env, admin?: boolean): boolean {
  const v = String(env[SWITCH[what]] ?? "").trim().toLowerCase();
  if (/^(0|false|no|off)$/.test(v)) return false;
  return /^(1|true|yes|on|open|all)$/.test(v) || (admin ?? animeScope.getStore()?.admin ?? false);
}

/** A photo character is drawn from the photo itself and shown to the film engine (Dec 28 2026); off = from words alone, as before. */
export const faceFromPhoto = (env: Env = process.env) => !/^(0|false|no|off)$/.test(String(env.STUDIO_ANIME_PHOTO_FACE ?? "").trim().toLowerCase());

/** "Use 20% less of your credits when you add a Clone8 watermark" (owner, Dec 22 2026; approved as an exception to the
 *  50 % margin floor: "im okay with that"). */
export const WATERMARK_OFF = 0.2;
export const watermarkedCredits = (credits: number) => Math.ceil(credits * (1 - WATERMARK_OFF) - 1e-9);
/** The margin floor a watermarked film is held to: the same cost against 20 % less money. */
export const watermarkedFloor = (floor: number) => 1 - (1 - floor) / (1 - WATERMARK_OFF);
