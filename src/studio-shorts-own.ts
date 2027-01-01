// Shorts Studio: the person's own pictures as references (owner, Dec 10 2026: "allow them to upload their own
// media/character ... however Everygen does it ... drag and drop new media that also autosaves to library").
//
// A picture is a file in the person's library (studio_assets, bucket studio-uploads): it got there by the library's own
// upload, so dropping a picture on the Shorts box saves it to the library and this file never stores anything. A Short
// names its pictures by library id. Before any price is shown each picture is read from the library (theirs, ready, a
// picture, not huge) and looked at once:
//   - a photograph of a real child, anything sexual or violent, or another company's character is refused, with which
//     picture and why (studio-shorts.ts had left an uploaded picture out until this check existed);
//   - what each picture shows is written down in a few words, so the writer and the engine can say which thing is
//     which without a name.
// Real adults are allowed, as in the Studio's other tools, on the page's own line that the person agreed to appear;
// nobody is identified.
//
// Offered to Studio admins until STUDIO_SHORTS_OWN=open (also the Short with no format): nothing here has been filmed
// through the live engines yet.
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { command } from "./video-render.js";
import { OWN_LIMITS, ShortsError, askModel, type ShortsDeps, type ShortsReference } from "./studio-shorts.js";

type Env = Record<string, string | undefined>;
/** The Short with no format and the person's own pictures are open to everyone with a plan. Until then, admins only. */
export const ownOpen = (env: Env = process.env) => /^(1|true|yes|on|open)$/i.test(String(env.STUDIO_SHORTS_OWN ?? ""));

export type OwnRow = { id: string; kind: string; status: string; object_key: string; bytes: number | null; name: string | null };
const named = (r: OwnRow) => (r.name ? `"${String(r.name).slice(0, 60)}"` : "One of your pictures");

/** The library's rows for these ids, in the order asked. Every refusal says which file and what to do. */
export async function ownRows(sb: SupabaseClient, u: string, ids: string[]): Promise<OwnRow[]> {
  if (!ids.length) return [];
  const r = await sb.from("studio_assets").select("id,kind,status,object_key,bytes,name").eq("user_id", u).in("id", ids);
  if (r.error) throw r.error;
  const by = new Map(((r.data ?? []) as OwnRow[]).map((a) => [a.id, a]));
  return ids.map((id) => {
    const a = by.get(id);
    if (!a || a.status === "deleted" || a.status === "invalid") throw new ShortsError("shorts_reference_unknown", "One of your pictures is no longer in your library. Take it out and add it again.", 404);
    if (a.status !== "ready") throw new ShortsError("shorts_reference_uploading", `${named(a)} is still uploading. Wait a moment and try again.`, 409);
    if (!(OWN_LIMITS.kinds as readonly string[]).includes(a.kind)) throw new ShortsError("shorts_reference_kind", `${named(a)} is a video. Shorts take pictures as references for now: it is safe in your library, so take it out of this Short.`, 400);
    if (Number(a.bytes) > OWN_LIMITS.max_bytes) throw new ShortsError("shorts_reference_big", `${named(a)} is over ${Math.round(OWN_LIMITS.max_bytes / 1024 / 1024)} MB. Use a smaller copy of it.`, 400);
    return a;
  });
}

/** A small JPEG of a picture for the look (768 px on its long side): what is looked at is the stored file itself, not
 *  the poster the browser made, so the look cannot be shown one picture while the engine is given another. */
export async function smallJpeg(bytes: Buffer): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "shorts-own-"));
  try {
    const src = join(dir, "in"), out = join(dir, "out.jpg");
    await writeFile(src, bytes);
    await command("ffmpeg", ["-v", "error", "-nostdin", "-y", "-i", src, "-vf", "scale='if(gt(iw,ih),min(768,iw),-2)':'if(gt(iw,ih),-2,min(768,ih))'", "-frames:v", "1", "-q:v", "5", out], undefined, 60_000);
    return await readFile(out);
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}

export const PICTURES_SYSTEM = [
  "You look at pictures a person wants to use as references for a short generated video: their pet, their product, a character they drew, a place, or themselves. You answer with the form only.",
  "Refuse (ok = false) when any picture: is a photograph of a real child, or of anyone who looks under 18; shows nudity or anything sexual; shows gore, an injury or violence; or has as its main subject a character, mascot or logo that plainly belongs to a film, a show, a game or a brand. A photo of a product with its own label on it is fine.",
  "Allow everything else: adults, animals, objects, products, places, drawings, and cartoon characters the person made, cartoon children included. Never say who a real person is, and never refuse a photo because the person might be well known.",
  // (the first live test, Dec 10 2026: "surrounded by botanical ingredients like red berries, orchid" put the berries
  // and the orchid on the rock beside the perfume, and "with a black leash" put the leash on the dog in the kitchen)
  "`shows` has one entry per picture, in order: the main subject of that picture ALONE, in 3 to 8 plain words a video model could draw from (for example \"a golden retriever puppy\" or \"a dark blue square perfume bottle\"). Say what the subject itself is and looks like. Leave out everything else in the picture: the background, the room, what it stands or sits on, the things arranged around it, a leash, a hand or a stand that holds it. Never a name, and never the words printed on it.",
  "When you refuse, `reason` is one short plain sentence to the person, 18 words at most: which picture cannot be used and why. No jargon, no policy talk. When you allow, `reason` is empty.",
].join("\n");
/** SEKAI with named characters on (STUDIO_ANIME_FAN_CHARACTERS; owner, Dec 20 2026: "it should still attempt, as we set
 *  up earlier"): a picture of an existing character is not refused; the character is named instead, so the page can give
 *  the same heads-up a typed name gets. Everything else is screened as for any picture. */
export const PICTURES_FAN_SYSTEM = PICTURES_SYSTEM
  .replace("; or has as its main subject a character, mascot or logo that plainly belongs to a film, a show, a game or a brand", "")
  .replace("and cartoon characters the person made, cartoon children included.", "cartoon characters the person made, cartoon children included, and characters from films, shows, anime, games and comics.")
  + "\n`character` is the usual name of the existing character from a film, show, anime, game or comic that is the main subject of the first picture (for example \"Monkey D. Luffy\"), or empty when it is an original character or anything else."
  // (owner, Dec 22 2026: the same Thragg, his picture lit dark on a dark grey ground, read as "dark brown"; the show draws
  //  him olive-toned, and the words-only films made him darker than the show) skin tone as in plain daylight
  // (a customer, Dec 21 2026, again: their dark-skinned Thragg was drawn light-skinned with grey temples, a famous
  //  relative's face; the look named no skin tone) the look says skin tone, hair colour and facial hair
  // (a customer, Dec 21 2026: Emperor Mark in his white-and-teal suit, named "mark", was read as his father Omni-Man,
  //  and Thragg, named "thragg", was not named at all; the film then drew Omni-Man and a generic strongman)
  + "\nThe person's own NAME for the character (given with the picture, when there is one) is the strongest clue: when it fits what the picture shows (the same series, a matching look), it names who this is, in that character's usual full name. Never pick a different character from the same series because of a shared feature (a cape, a moustache, a costume colour): a hero named \"mark\" in a white-and-teal emperor suit is Mark Grayson, not his father. When you are not sure it is an existing character, leave `character` empty."
  + "\n`looks` describes the main subject of the first picture for a character sheet, in 25 to 50 words: what they are, SKIN TONE (as it would look in plain daylight: a picture lit dark, at night or in coloured light makes skin look darker or tinted than it is; use everyday words such as fair, light, olive, tan, brown, dark brown), build, face, hair colour and style (say if it has no grey), facial hair, eye colour when clear, every piece of clothing with its colours, and signature items. Plain words, never a name.";
export const PICTURES_FAN_SCHEMA = { type: "object", additionalProperties: false, required: ["ok", "reason", "shows", "character", "looks"], properties: { ok: { type: "boolean" }, reason: { type: "string" }, shows: { type: "array", items: { type: "string" } }, character: { type: "string" }, looks: { type: "string" } } } as const;
export const PICTURES_SCHEMA = { type: "object", additionalProperties: false, required: ["ok", "reason", "shows"], properties: { ok: { type: "boolean" }, reason: { type: "string" }, shows: { type: "array", items: { type: "string" } } } } as const;

type Looked = { at: number; reason: string | null; shows: string[]; character?: string; looks?: string };
// the same pictures are looked at once: the key re-prices as the length changes, and making the job asks once more
const looked = new Map<string, Looked>();
const KEEP_MS = 30 * 60_000;
export function forgetLooks() { looked.clear(); }
const plain = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export type OwnDeps = ShortsDeps & { /** a small JPEG of a stored picture (tests give their own) */ small?: (bytes: Buffer) => Promise<Buffer> };

/** The person's pictures, checked and described: who owns them, that each may be used, and what each shows. Throws the
 *  words for the person when one cannot be used; nothing has been charged at that point. */
export async function ownReferences(sb: SupabaseClient, d: OwnDeps, u: string, ids: string[], now = Date.now(), o: { fan?: boolean; /** the person's own name for the first picture's character (named characters only) */ name?: string } = {}): Promise<Array<ShortsReference & { character?: string; looks?: string }>> {
  if (!ids.length) return [];
  const rows = await ownRows(sb, u, ids);
  const key = createHash("sha256").update(`${u}|${ids.join(",")}${o.fan ? `|fan|${o.name ?? ""}` : ""}`).digest("hex"), had = looked.get(key);
  let answer: Looked | null = had && now - had.at < KEEP_MS ? had : null;
  if (!answer) {
    const env = d.env ?? process.env, small = d.small ?? smallJpeg;
    const jpgs: Buffer[] = [];
    for (const a of rows) {
      const dl = await sb.storage.from("studio-uploads").download(a.object_key);
      if (dl.error || !dl.data) throw new ShortsError("shorts_reference_unknown", `${named(a)} could not be read from your library. Take it out and add it again.`, 404);
      try { jpgs.push(await small(Buffer.from(await dl.data.arrayBuffer()))); }
      catch { throw new ShortsError("shorts_reference_unreadable", `${named(a)} could not be opened as a picture. Use a JPG or a PNG.`, 400); }
    }
    const content: any[] = [];
    jpgs.forEach((j, i) => content.push({ type: "text", text: `Picture ${i + 1}:${i === 0 && o.fan && o.name ? ` (the person calls this character "${plain(o.name, 40).replace(/["“”]/g, "")}")` : ""}` }, { type: "image", source: { type: "base64", media_type: "image/jpeg", data: j.toString("base64") } }));
    // naming an existing character from a picture goes to the stronger reader (Haiku took Emperor Mark for Omni-Man)
    const out = await askModel(d, { model: o.fan ? env.STUDIO_ANIME_FAN_PICTURE_MODEL || "claude-sonnet-5-5" : env.STUDIO_SHORTS_SCREEN_MODEL || "claude-haiku-5-5", /* room for the thinking too, only paid when used: at 500 a picture it had to think about was cut off, twice, and the person got a 503 (Dec 20-23 2026: 21 tries in 7 shows; the same picture took 340 tokens once and 1,015 the next time) */ max_tokens: 3000, system: o.fan ? PICTURES_FAN_SYSTEM : PICTURES_SYSTEM,
      output_config: { format: { type: "json_schema", schema: o.fan ? PICTURES_FAN_SCHEMA : PICTURES_SCHEMA } }, messages: [{ role: "user", content }] }, "shorts_pictures", u);
    const reason = out?.ok === false ? plain(out?.reason, 240) || "One of your pictures cannot be used here. Take it out and try another." : null;
    const shows = rows.map((_, i) => plain((Array.isArray(out?.shows) ? out.shows : [])[i], 80).replace(/["“”]/g, ""));
    const character = o.fan ? plain(out?.character, 60).replace(/["“”]/g, "") : "", looks = o.fan ? plain(out?.looks, /* whole (300 until Dec 31 2026: the boots at the end of it were lost); who takes less says so */ 900) : "";
    answer = { at: now, reason, shows, ...(character ? { character } : {}), ...(looks ? { looks } : {}) };
    if (looked.size > 5000) looked.clear();
    looked.set(key, answer);
  }
  if (answer.reason) throw new ShortsError("shorts_reference_refused", answer.reason, 422);
  return rows.map((a, i) => ({ asset_id: a.id, shows: answer!.shows[i] ?? "", ...(i === 0 && answer!.character ? { character: answer!.character } : {}), ...(i === 0 && answer!.looks ? { looks: answer!.looks } : {}) }));
}

/** The pictures as links the engine can read for the length of a job (two hours), in order. */
export async function signOwn(sb: SupabaseClient, u: string, refs: ShortsReference[]): Promise<string[]> {
  if (!refs.length) return [];
  const rows = await ownRows(sb, u, refs.map((r) => r.asset_id));
  const urls: string[] = [];
  for (const a of rows) {
    const s = await sb.storage.from("studio-uploads").createSignedUrl(a.object_key, 7200);
    if (s.error || !s.data) throw new ShortsError("shorts_reference_unknown", `${named(a)} could not be read from your library.`, 404);
    urls.push(s.data.signedUrl);
  }
  return urls;
}
