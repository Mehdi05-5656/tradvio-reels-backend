// Trendjack ("Trending templates"; docs/trendjack/PLAN.md, UI.md, SOURCES.md). A library of real viral videos used as
// templates: the person picks one, puts in a character, a pet, a product or themselves, and gets the same video back with
// only the person replaced: the original sound, moves, camera, timing and place stay as they went viral.
//
// No new engine. "Use this template" copies the template's clip into the person's library as an ordinary video (named
// after the template), and the page then starts an ordinary Swap on it: people found, the long path, the sync fit and the
// original sound laid back all come from studio-recast.ts unchanged.
//
// Owner's decisions (PLAN.md): real footage only; any language, marked Explicit, and an explicit template never plays on
// a Home loop; the cards loop original -> the teal "clone8" mannequin; no "MADE WITH clone8" corner tag on anything here.
// Switches: STUDIO_TRENDJACK_ENABLED (the routes answer at all) and STUDIO_TRENDJACK_OPEN (everyone sees it; without it,
// admins only). Both off unless set. Media: STUDIO_TRENDJACK_BASE serves <id>.mp4 (the original), <id>-mannequin.mp4 and
// <id>.jpg publicly for the cards; the clip a Swap renders from is copied from studio-uploads/trendjack/<id>.mp4.
import { randomUUID } from "node:crypto";
import type { Express, Request, Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isStudioAdmin } from "./studio-admin-auth.js";

export type TrendjackTemplate = {
  id: string; name: string;
  /** the original creator's handle (or name) and the original post: credited on every template */
  creator: string; link: string;
  /** how viral it is: views where the platform shows them, else likes */
  views?: number; likes?: number;
  /** the template's length as used (the clean cut), in seconds */
  seconds: number;
  /** people in frame who can be replaced */
  people: number;
  /** filters on the page: talking, funny, dance, music, two (two people or more) */
  tags: string[];
  /** the sound swears: marked on the card, and never on a Home loop */
  explicit?: boolean;
  /** who changes: the one person (or animal) the swap replaces, described so the engine finds them. On a template with
   *  several people Genjutsu Light replaces one of them, so exactly one is named and everyone else stays as filmed
   *  (incident 2026-12-16-trendjack-who-gets-swapped). Shown on the page as "<who> becomes your character". */
  who: string;
  /** everyone in it changes: the people never share a shot, and Genjutsu Light swaps the one person in each shot whatever
   *  the words say (live test Dec 16 2026, elf 1610f2df), so the page says so and the words ask for it */
  everyone?: boolean;
  /** taken off the list (no new uses); still known, so copies already made keep their words (owner, Dec 16 2026: mom
   *  6ae5b7a1 swapped both people, which lost the template's joke) */
  hidden?: boolean;
  /** the shots `who` is not in, as [first frame, first frame after] in seconds of the template file: after the swap their
   *  picture is the template's own (studio-keep-shots.ts), so the engine cannot invent or change anything there.
   *  Closer, live job ae1230f4 (Dec 16 2026): Light copied a later close-up over the runner's legs (3.43-4.70 s) and
   *  put the swapped man's shoulder into the runner's shot at 9.13-9.70 s. Times from the hard cuts of the stored file. */
  keep?: Array<[number, number]>;
  /** Shots the named person is in ([start, end) seconds of the stored file) and where they are in the picture (x0, y0,
   *  x1, y1 as fractions). After the swap each is checked (studio-shot-check.ts); a shot where the engine left the person
   *  as filmed is made again on its own, at our cost (owner, Dec 16 2026: "redo the missed shot at our cost").
   *  List ONLY shots where the person faces the camera and is the main subject: the shot is sent alone with the same
   *  words, and from behind or far away the engine cannot tell who is meant. Test 8d9adb7e (Dec 16): Closer's opening
   *  shot (the man's back, the runner far ahead) sent alone left the man as filmed and turned the runner into the
   *  character. Boxes tight around the person, so a redo that changed someone else reads low and is refused.
   *  Closer, live job b9561fd3: the same clip and words that swapped him everywhere in ae1230f4 left him as filmed at
   *  5.6-6.5 s. */
  shots?: Array<{ at: [number, number]; box: [number, number, number, number] }>;
};

/** The launch set: the 19 whose teal-mannequin preview passed (UI.md, Dec 15 2026), most viral first. */
export const TRENDJACK_TEMPLATES: TrendjackTemplate[] = [
  // The owner's hand-picks come first, right after the $100 Tip (Dec 15 2026: "put them at the top"; docs/trendjack/SOURCES.md 1b).
  { id: "tip", name: "The $100 Tip", creator: "Ed Bassmaster", link: "https://www.instagram.com/reel/Df5Rchnvc49/", likes: 2000000, seconds: 28.3, people: 1, tags: ["talking", "funny"], who: "the pizza delivery man in the green cap and green football jersey" },
  { id: "carrepair", name: "You F'd the Transmission", creator: "@80ktwins", link: "https://www.tiktok.com/@80ktwins/video/7644776557344591135", views: 22200000, seconds: 16.6, people: 2, tags: ["talking", "funny", "two"], explicit: true, who: "the young man in the lavender tracksuit" },
  { id: "talking", name: "You Talking Bout Me", creator: "@kobilol0", link: "https://www.tiktok.com/@kobilol0/video/7567582753701645590", views: 1100000, seconds: 17.8, people: 3, tags: ["talking", "funny"], explicit: true, who: "the man in the black t-shirt and chain closest to the camera, who does the talking" },
  { id: "poolcats", name: "Cheetah vs Panther pool", creator: "@elgordotelevision", link: "https://www.instagram.com/reel/DepLwIRCs6O/", views: 4300000, seconds: 20.66, people: 2, tags: ["funny", "music", "two"], who: "the cheetah-headed player in the yellow tracksuit" },
  { id: "couchdog", name: "Couch pickup helper", creator: "@aojomonk", link: "https://www.instagram.com/reel/DeiloB1RZXR/", views: 11900000, seconds: 29.9, people: 1, tags: ["talking", "funny"], who: "the white long-haired dog standing on its hind legs like a person" },
  { id: "sink", name: "Why doesn't this work?", creator: "@s.nemz", link: "https://www.tiktok.com/@s.nemz/video/7704702908847131934", views: 71600000, seconds: 12.89, people: 1, tags: ["funny"], who: "the man in the white shirt and white trousers at the concrete sink" },
  { id: "mom", name: "Turning my mom into me", creator: "@nadinebloch1", link: "https://www.tiktok.com/@nadinebloch1/video/7179807391809146158", views: 42400000, seconds: 8.67, people: 2, tags: ["funny", "two"], who: "the young woman in the black outfit and fluffy white boots who walks in after the cut", hidden: true },
  { id: "piratesong", name: "I'm With You (pirate ship)", creator: "@boymarinho", link: "https://www.tiktok.com/@boymarinho/video/7692909348703456520", views: 39300000, seconds: 29.85, people: 1, tags: ["music"], who: "the bearded man in the red and white shirt singing on the pirate ship ride" },
  { id: "dogfood", name: "Can I help you, miss?", creator: "@reyesdelbarriobarbershop", link: "https://www.tiktok.com/@reyesdelbarriobarbershop/video/7691477264592047380", views: 35000000, seconds: 16.18, people: 1, tags: ["funny"], who: "the young woman in the white t-shirt and jeans in the pet store aisle" },
  { id: "villain", name: "Well, well, well", creator: "@mattfletcher14", link: "https://www.tiktok.com/@mattfletcher14/video/7706318596535799054", views: 20200000, seconds: 6.47, people: 1, tags: ["funny", "music"], who: "the man in the black hoodie in the armchair with his fingers steepled" },
  { id: "vodka", name: "Two shots of vodka", creator: "@letopho", link: "https://www.tiktok.com/@letopho/video/7399091182413810987", views: 15400000, seconds: 19.02, people: 1, tags: ["talking", "funny"], who: "the man in the grey t-shirt pouring vodka into the punch dispenser" },
  { id: "shadowbox", name: "Knocked out shadow boxing", creator: "@will_omahen", link: "https://www.tiktok.com/@will_omahen/video/7671428063518854431", views: 15100000, seconds: 5.53, people: 1, tags: ["funny"], who: "the shirtless man in shorts who shadow boxes and gets knocked down" },
  { id: "closer", name: "Closer dance", creator: "@gnomeboys", link: "https://www.tiktok.com/@gnomeboys/video/7073343955202477313", views: 14900000, seconds: 15.04, people: 2, tags: ["dance", "two"], who: "the young man in sunglasses and a grey t-shirt who waits on the path", keep: [[2.633, 5.6], [9.133, 9.7], [12.1, 13.267]],
    // only the two shots where the man faces the camera and fills the picture (see `shots`)
    shots: [{ at: [1.367, 2.633], box: [0, 0.15, 1, 1] }, { at: [5.6, 6.5], box: [0.15, 0.2, 1, 1] }] },
  { id: "parissuit", name: "Paris suit dance", creator: "@1bisouuuh", link: "https://www.tiktok.com/@1bisouuuh/video/7704456749679430945", views: 10000000, seconds: 8.54, people: 1, tags: ["dance"], who: "the man in the black waistcoat, white shirt and tie dancing by the Eiffel Tower" },
  { id: "quesadilla", name: "More like a quesadilla", creator: "@danieltoads", link: "https://www.tiktok.com/@danieltoads/video/7705945569432325406", views: 8400000, seconds: 5.87, people: 1, tags: ["talking", "funny"], who: "the man with curly hair in the blue jacket filming the selfie" },
  { id: "boomclap", name: "Boom Clap confetti", creator: "@cadelandmia", link: "https://www.tiktok.com/@cadelandmia/video/7709175641949687058", views: 7400000, seconds: 12.22, people: 1, tags: ["dance", "music"], who: "the woman in the magenta top singing to the camera" },
  { id: "laisse", name: "Laisse tomber les filles", creator: "@christiecharm", link: "https://www.tiktok.com/@christiecharm/video/7688714670282231060", views: 7100000, seconds: 14.37, people: 1, tags: ["dance", "music"], who: "the woman with dark curly hair posing in front of the giant projected eyes" },
  { id: "handstand", name: "Love handstand", creator: "@zara.silver", link: "https://www.tiktok.com/@zara.silver/video/7707325223858670878", views: 5000000, seconds: 14.24, people: 1, tags: ["funny"], who: "the woman in the black top and grey jeans doing the headstand" },
  { id: "abra", name: "Abra Kadabra", creator: "@kellyisdancing", link: "https://www.tiktok.com/@kellyisdancing/video/7680577979398819104", views: 4900000, seconds: 11.9, people: 2, tags: ["dance", "two"], who: "the woman in the black top and white baggy trousers" },
  { id: "careless", name: "Careless Whisper (car)", creator: "@maxallaismusic", link: "https://www.tiktok.com/@maxallaismusic/video/7026583169595936002", views: 4800000, seconds: 22.73, people: 1, tags: ["music", "funny"], who: "the young man in the pale green sweatshirt singing in the back seat" },
  { id: "nohands", name: "No Hands", creator: "@thewildwendy", link: "https://www.tiktok.com/@thewildwendy/video/7702792653250809110", views: 4400000, seconds: 13.51, people: 1, tags: ["dance"], who: "the older woman in the patterned shirt and sunglasses dancing" },
  { id: "elf", name: "Elf shower scene", creator: "@matt_and_abby_howard", link: "https://www.tiktok.com/@matt_and_abby_howard/video/6845077318893931781", views: 1200000, seconds: 29.88, people: 2, tags: ["funny", "two"], who: "both people: the woman in the shower and the man in the orange t-shirt on the bathroom counter", everyone: true },
];

export const templateById = (id: unknown): TrendjackTemplate | null => TRENDJACK_TEMPLATES.find((t) => t.id === id) ?? null;

/** The words a Trendjack swap sends to Genjutsu: the template names who changes; everyone else and everything else stays
 *  as filmed. (The generic Swap prompt says "the person", which picked one person of the engine's choosing on templates
 *  with several people and never the dog in couchdog: incident 2026-12-16-trendjack-who-gets-swapped.) */
export function trendjackSwapPrompt(t: TrendjackTemplate): string {
  if (t.everyone) return `Replace ${t.who} with the character from the reference image, each of them in every shot where they appear, keeping their exact poses, movements, gestures, lip movements and timing. Keep the place, camera movement, framing, camera cuts, lighting, on-screen text and everything else exactly as they are.`;
  return `Replace ${t.who} with the character from the reference image, in every shot where they appear, keeping their exact pose, movements, gestures, lip movements and timing.${t.people > 1 ? " Only they change: every other person stays exactly as filmed." : ""} Keep the place, camera movement, framing, camera cuts, lighting, on-screen text and everything else exactly as they are.`;
}

/** A Swap's options with the template's prompt filled in, when its source is a Trendjack copy (probe.trendjack) and it
 *  brings no words of its own (no prompt, cast, targets or clone). Anything else is returned unchanged. */
export function trendjackSwapOptions(options: any, probe: any): any {
  const t = templateById(probe?.trendjack);
  const own = String(options?.prompt ?? "").trim() || (Array.isArray(options?.cast) && options.cast.length) || (Array.isArray(options?.targets) && options.targets.length) || options?.clone?.refs?.length;
  if (!t || own) return options;
  return { ...(options ?? {}), prompt: trendjackSwapPrompt(t) };
}
/** The shots of a Trendjack copy that go back exactly as filmed after its swap (the template's `keep`), or none. */
export function trendjackKeep(probe: any): Array<[number, number]> {
  const t = templateById(probe?.trendjack);
  return (t?.keep ?? []).filter((r) => Array.isArray(r) && r.length === 2 && r[1] > r[0]);
}
/** The shots of a Trendjack copy that its named person is in, with where they are, or none. */
export function trendjackShots(probe: any): Array<{ at: [number, number]; box: [number, number, number, number] }> {
  const t = templateById(probe?.trendjack);
  return (t?.shots ?? []).filter((r) => Array.isArray(r?.at) && r.at[1] > r.at[0] && Array.isArray(r?.box) && r.box.length === 4 && r.box[2] > r.box[0] && r.box[3] > r.box[1]);
}
export const trendjackOn = (env: Record<string, string | undefined> = process.env) => env.STUDIO_TRENDJACK_ENABLED === "true";
export const trendjackOpen = (env: Record<string, string | undefined> = process.env) => trendjackOn(env) && env.STUDIO_TRENDJACK_OPEN === "true";
/** Where the cards' media is served from (public), or null when not set (the page then shows posters it cannot play). */
export const mediaBase = (env: Record<string, string | undefined> = process.env) => (env.STUDIO_TRENDJACK_BASE || "").trim().replace(/\/+$/, "") || null;
/** The clip a Swap renders from, in studio-uploads. */
export const templateKey = (id: string) => `trendjack/${id}.mp4`;

/** What the page lists: each template with its media addresses (null when no media base is set). */
export function templateList(env: Record<string, string | undefined> = process.env) {
  const base = mediaBase(env);
  return TRENDJACK_TEMPLATES.filter((t) => !t.hidden).map(({ keep: _keep, shots: _shots, ...t }) => ({
    ...t,
    original_url: base ? `${base}/${t.id}.mp4` : null,
    mannequin_url: base ? `${base}/${t.id}-mannequin.mp4` : null,
    poster_url: base ? `${base}/${t.id}.jpg` : null,
  }));
}

export class TrendjackError extends Error { constructor(public code: string, message: string, public status = 400) { super(message); } }

/** Puts a template in the person's library as an ordinary video, ready for a Swap. */
export async function useTemplate(sb: SupabaseClient, userId: string, templateId: unknown, deps: { log?: (l: string) => void; detectCuts?: (sb: SupabaseClient, u: string, id: string) => Promise<unknown> } = {}) {
  const t = templateById(templateId);
  if (!t || t.hidden) throw new TrendjackError("template_not_found", "That template is not in the library", 404);
  const id = randomUUID(), objectKey = `${userId}/${id}.mp4`;
  // studio_assets.bytes is required (NOT NULL): the template's size, read from storage (Dec 15 2026, the first live use
  // was refused "Failing row contains ... null" because the row had none)
  const listed = await sb.storage.from("studio-uploads").list("trendjack", { search: `${t.id}.mp4`, limit: 10 });
  const bytes = Number((listed.data ?? []).find((o: any) => o.name === `${t.id}.mp4`)?.metadata?.size ?? 0);
  if (listed.error || !(bytes > 0)) throw new TrendjackError("template_unavailable", "This template is not ready yet. Try another one.", 503);
  const cp = await sb.storage.from("studio-uploads").copy(templateKey(t.id), objectKey);
  if (cp.error) throw new TrendjackError("template_unavailable", "This template is not ready yet. Try another one.", 503);
  const name = `Trendjack · ${t.name}.mp4`.slice(0, 80);
  const ins = await sb.from("studio_assets").insert({ id, user_id: userId, kind: "video", name, object_key: objectKey, bytes, status: "ready", probe: { duration: t.seconds, trendjack: t.id } });
  // no library row, no copy left behind in the person's folder
  if (ins.error) { await sb.storage.from("studio-uploads").remove([objectKey]).then(() => undefined, () => undefined); throw ins.error; }
  // the camera cuts price a long swap from its plan, as for an upload
  void (deps.detectCuts ?? (async (s: SupabaseClient, u: string, a: string) => (await import("./studio-recast.js")).detectCuts(s, u, a, { log: deps.log })))(sb, userId, id).catch(() => undefined);
  (deps.log ?? console.log)(`[trendjack] use ${JSON.stringify({ user: userId, template: t.id, asset: id })}`);
  return { asset_id: id, name, seconds: t.seconds, people: t.people, template: t.id };
}

export function registerTrendjack(app: Express, sbFn: () => SupabaseClient, deps: { env?: Record<string, string | undefined>; log?: (l: string) => void; detectCuts?: (sb: SupabaseClient, u: string, id: string) => Promise<unknown> } = {}) {
  const env = deps.env ?? process.env;
  const userOf = (req: Request): string | null => (req.auth && "user_id" in req.auth ? (req.auth as any).user_id : null);
  /** Seen by everyone once open (owner: open means seen by everyone); before that, admins only. Making is a Swap, which
   *  asks for credits and a plan as every Swap does. */
  const gate = async (req: Request, res: Response): Promise<string | null> => {
    const u = userOf(req); if (!u) { res.status(401).json({ error: "unauthorized" }); return null; }
    if (!trendjackOn(env)) { res.status(503).json({ error: "tool_not_open", detail: "Trendjack is not switched on yet" }); return null; }
    if (!trendjackOpen(env) && !(await isStudioAdmin(req, sbFn(), env).catch(() => false))) { res.status(503).json({ error: "tool_not_open", detail: "Trendjack opens soon" }); return null; }
    return u;
  };
  app.get("/api/studio/trendjack", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    if (!(await gate(req, res))) return;
    res.json({ open: trendjackOpen(env), templates: templateList(env) });
  });
  app.post("/api/studio/trendjack/use", async (req, res) => {
    const u = await gate(req, res); if (!u) return;
    try { res.json(await useTemplate(sbFn(), u, (req.body ?? {}).template_id, { log: deps.log, detectCuts: deps.detectCuts })); }
    catch (err: any) {
      if (err instanceof TrendjackError) return res.status(err.status).json({ error: err.code, detail: err.message });
      console.error("[trendjack]", err); return res.status(500).json({ error: "trendjack_failed", detail: "Something went wrong on our side. Try again in a moment." });
    }
  });
}
