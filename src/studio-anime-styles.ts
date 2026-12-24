// SEKAI 世界: the looks a show is made in (owner, Dec 19 2026: "show the different styles ... using the ones we made and
// worked on together ... and the addition of other styles ... the 8th ... input your own reference style ... drag and
// drop it in, it does what it needs to learn it and then uses it"). docs/anime/SEKAI_UX_PLAN_2026-12-19.md.
//
// A show picks ONE look when it is made. The look travels with the show: its character sheets are drawn in it, its
// places painted in it, and every film's generations get its description (kage-motion worker/anime-seq.ts takes it as
// `style_bible`). Five looks are the ones proven in R&D on our own films (docs/anime/FUNDAMENTAL_FINDING_2026-12-18.md);
// two are the looks trending on TikTok and Reels (painterly watercolor, 90s VHS cel). The 8th is the person's own: up to
// four pictures (a clip gives its poster frame), studied once by a vision model into the same kind of description.
// Descriptions name no show, studio, artist or character (owner rule: original work only).
import type { SupabaseClient } from "@supabase/supabase-js";
import { ShortsError } from "./studio-shorts.js";

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;
export type AnimeStyleId = "sakuga" | "ronin" | "dark" | "hero" | "moonlit" | "watercolor" | "retro90s" | "theatrical" | "street" | "own";
export type AnimeStyle = { id: Exclude<AnimeStyleId, "own">; jp: string; name: string; /** the story genre a show in this look starts with (the person can change it) */ genre: string;
  /** what every generation gets: line, colour, light, backgrounds, motion, effects, camera */ bible: string;
  /** how a character sheet is drawn in it */ sheet: string; /** how a still frame (a place, a keyframe) is painted in it */ frame: string };

export const ANIME_STYLES: AnimeStyle[] = [
  { id: "sakuga", jp: "作画バトル", name: "Sakuga Battle", genre: "shonen_action",
    bible: "STYLE: hand-drawn Japanese TV anime in a modern shonen sakuga style. LINE ART: crisp black ink lines of varying weight with fine cross-hatching in the shadows; sharp expressive eyes with detailed irises and one bright highlight. COLOUR: warm saturated colours, golden-hour rim light, deep navy shadows, a cobalt sky full of painted cumulus clouds. MOTION: animated on twos with snappy key poses, anticipation before every move, smear frames on the fastest strikes. EFFECTS: hand-drawn fire and lightning, debris spikes, dust plumes, radial speed lines, shockwave rings, full-frame impact frames. CAMERA: low angles, dutch tilts, extreme close-ups of eyes and fists, fast push-ins, hard cuts. 2D cel animation only, never 3D.",
    sheet: "Character sheet in modern shonen sakuga TV anime style: crisp black ink lines with cross-hatched shadows, sharp expressive eyes, warm saturated cel colours with golden rim light",
    frame: "a frame from a modern shonen sakuga TV anime: crisp ink lines with cross-hatching, warm saturated colours, golden-hour rim light, painted sky and landscape" },
  { id: "ronin", jp: "浪人シネマ", name: "Ronin Cinema", genre: "shonen_action",
    bible: "STYLE: a cinematic hand-drawn Japanese anime film in a restrained palette. LINE ART: thin clean lines, detailed drawings of hands and faces, narrow grounded eyes. COLOUR: muted cream, deep red and night-navy, soft cel shading with one shadow tone, warm lantern light in falling snow. MOTION: quiet tension, then sudden brutal action with real weight; drawn with care, never floaty. EFFECTS: blade flashes, torn paper and embers, snow bursts. CAMERA: film-like composition, slow push-ins, hands and eyes in close-up, then fast hard cuts in the fight. 2D hand-drawn only, never 3D.",
    sheet: "Character sheet in a cinematic hand-drawn Japanese anime film style: thin clean lines, grounded adult faces, muted cream, deep red and navy palette, soft cel shading",
    frame: "a frame from a cinematic hand-drawn Japanese anime film: thin clean lines, muted cream, deep red and night-navy colours, soft cel shading, lantern light" },
  { id: "dark", jp: "闇バトル", name: "Dark Action", genre: "shonen_action",
    bible: "STYLE: a gritty modern Japanese TV anime action style. LINE ART: rough detailed line work, heavy black shadows, intense faces. COLOUR: desaturated warm sunset tones, rust and ash, with blood-red energy as the one bright colour. MOTION: heavy, fast and violent, heavy camera shake on impacts, extreme perspective, smear frames. EFFECTS: dust and debris everywhere, blood-red energy whips and spears, white ink-splatter impact frames, collapsing concrete. CAMERA: low angles, extreme close-ups of masks and hands, wide shots of ruins, hard cuts. 2D cel animation only, never 3D.",
    sheet: "Character sheet in a gritty modern TV anime action style: rough detailed line work, heavy black shadows, desaturated warm colours with one blood-red accent",
    frame: "a frame from a gritty modern TV anime: rough detailed lines, heavy shadows, desaturated sunset colours, dust in the air" },
  { id: "hero", jp: "ヒーロー", name: "Hero Comic", genre: "shonen_action",
    bible: "STYLE: a modern Western superhero animated series. LINE ART: bold uniform black outlines, small realistic eyes, defined adult faces and proportions. COLOUR: completely flat fills with exactly one hard-edged shadow tone, bold saturated primaries against a rainy night city with neon reflections. MOTION: fast heavy blows with real weight, bodies flung through glass and buildings, motion smears. EFFECTS: shockwaves of rain, shattering glass, debris, huge fiery explosions drawn flat. CAMERA: wide views of the city, extreme close-ups of faces, aerial chases, hard cuts. 2D only, never 3D, no gradients, no glow.",
    sheet: "Character sheet in a modern Western superhero animated series style: bold uniform black outlines, flat colour fills with one hard shadow tone, small realistic eyes, adult proportions",
    frame: "a frame from a modern Western superhero animated series: bold uniform outlines, flat colour with one hard shadow tone, a rainy night city with neon reflections" },
  { id: "moonlit", jp: "月夜", name: "Moonlit", genre: "slice_of_life",
    bible: "STYLE: 2D Japanese TV anime by a top modern studio, at night. LINE ART: clean confident line work, soft rounded shapes for friendly characters, sharp jagged shapes for frightening ones. COLOUR: deep moonlit blues, soft bloom from windows and lamps, deep blue shadows, one warm accent colour. MOTION: careful stillness and suspense, then fast snappy action. EFFECTS: sparks, ink-dark smoke, glowing eyes, hand-drawn impact frames. CAMERA: low angles at floor level, slow creeping push-ins, sudden hard cuts when the action starts. 2D cel animation only, never 3D.",
    sheet: "Character sheet in modern 2D Japanese TV anime style at night: clean confident line work, deep moonlit blue light, soft bloom, one warm accent colour",
    frame: "a frame from a modern 2D Japanese TV anime at night: clean line work, deep moonlit blues, soft bloom from the windows" },
  { id: "watercolor", jp: "水彩", name: "Watercolor Dream", genre: "slice_of_life",
    bible: "STYLE: painterly watercolor animation, like a hand-painted animated feature film. LINE ART: simple clean character lines, gentle rounded faces. COLOUR: soft watercolor backgrounds with visible paper grain and bleeding brush edges, towering summer clouds, warm gentle sunlight, soft cel colours on the characters. MOTION: smooth and gentle, wind in hair, clothes and leaves, small natural gestures. EFFECTS: drifting leaves, light on water, wind. CAMERA: tracking alongside, wide views opening onto the landscape, calm hard cuts. 2D hand-painted only, never 3D.",
    sheet: "Character sheet in painterly watercolor animation style: simple clean lines, gentle rounded faces, soft cel colours, a hand-painted watercolor feel",
    frame: "a frame from a painterly watercolor animated film: soft watercolor backgrounds with paper grain, summer clouds, warm gentle light" },
  { id: "retro90s", jp: "90年代", name: "Retro 90s", genre: "shonen_action",
    bible: "STYLE: 1990s TV anime cel animation. LINE ART: thick black outlines, sharp angular faces, long flowing hair. COLOUR: hand-painted cels in a slightly soft VHS palette of warm magenta, orange and teal, fine film grain and a faint VHS colour bleed, airbrushed highlights on hair and metal, dramatic sunset light. MOTION: dramatic poses, speed lines behind fast moves, held key frames. EFFECTS: speed lines, lens flares, neon reflections. CAMERA: low angles against huge suns and skylines, dramatic close-ups, hard cuts. 2D hand-drawn cels only, never 3D.",
    sheet: "Character sheet in 1990s TV anime cel style: thick black outlines, sharp angular faces, a soft VHS palette of magenta, orange and teal, airbrushed highlights",
    frame: "a frame from a 1990s TV anime: hand-painted cels, soft VHS magenta, orange and teal palette, film grain, sunset light" },
  // Dec 23 2026, the owner's: one drawn as close as we can to the reference he sent for real people turned into anime,
  // and the car clip's as a style of its own. Both are the wording films TOONSHIFT-20 to 22 were made with.
  { id: "theatrical", jp: "劇場版", name: "Theatrical", genre: "shonen_action",
    bible: "STYLE: Crisp 2D hand-drawn Japanese anime, feature-film quality: thin clean black ink outlines with tapered ends, two tones with hard edges plus a bright silver rim light, over richly painted backgrounds. LIGHT: high contrast but bright and readable: moonlight, sun or fire always reaches every face and garment clearly; deep cobalt shadows, warm orange firelight, one vivid accent colour. MOTION: held poses, then sudden fast action with real weight, on twos. EFFECTS: ink, ice, fire and sparks drawn by hand as bold flat shapes. CAMERA: film composition, slow push-ins, low angles, hard cuts. 2D hand-drawn only, never 3D.",
    sheet: "Character sheet in crisp feature-film Japanese anime style: thin clean black ink outlines with tapered ends, two hard-edged tones plus a bright silver rim light, grown-up faces with real proportions",
    frame: "a frame from a feature-film Japanese anime: thin clean ink outlines, two hard-edged tones and a silver rim light, richly painted backgrounds, deep cobalt and warm firelight" },
  { id: "street", jp: "街灯", name: "Street Night", genre: "slice_of_life",
    bible: "STYLE: Crisp 2D hand-drawn Japanese anime, feature-film quality: thin clean black ink outlines with tapered ends, two tones with hard edges plus a bright amber rim light, over richly painted backgrounds. LIGHT: hard amber street light against deep teal; very few lines inside a shape. FACES: grown-up faces with real proportions, big readable expressions, thick brows, skin in two flat tones. COLOUR: teal, amber and one neon accent, backgrounds soft and far away. MOTION: fast comic acting, sudden close-ups, held stares. EFFECTS: almost none: speed lines and a hard zoom for a joke. CAMERA: close on faces, straight-on two-shots, quick push-ins, hard cuts. 2D hand-drawn only, never 3D.",
    sheet: "Character sheet in crisp Japanese anime style: thin clean black ink outlines, skin and clothes in two flat hard-edged tones plus a bright amber rim light, thick brows, big readable expressions, grown-up faces with real proportions",
    frame: "a frame from a crisp Japanese anime at night: thin ink outlines, two flat tones and an amber rim light, hard street light against deep teal, soft far neon" },
];
export const OWN_STYLE = { id: "own" as const, jp: "自分のスタイル", name: "Your own look" };
/** A preset look's own frames (four views of it, Kling's own rendering of the look; served by the app): the film's
 *  openings and the lobby poses are drawn in them (Dec 19 2026: Kling keeps the look of the picture it starts on, and
 *  only a painter shown the look's frames draws in it). */
export function lookRefUrls(id: string, env: Record<string, string | undefined> = process.env): string[] {
  if (!ANIME_STYLES.some((x) => x.id === id)) return [];
  const app = String(env.STUDIO_APP_URL || "https://app.clone8.io").replace(/\/+$/, "");
  // four views of the look (Dec 21 2026): a close-up, by day, by night (public/anime/looks, painted from its own frames)
  // and one of its own film frames, so a painter sees its line, palette and light in more than one scene (a character
  // sheet takes the first two: the face and a full scene, studio-cartoon.ts)
  return [`${app}/anime/looks/${id}-close.jpg`, `${app}/anime/looks/${id}-day.jpg`, `${app}/anime/looks/${id}-night.jpg`, `${app}/anime/style-${id}-ref-1.jpg`];
}
export const OWN_REFS_MAX = 4;
export const animeStyleOf = (id: unknown): AnimeStyle | null => ANIME_STYLES.find((s) => s.id === id) ?? null;

/** The look a show keeps (bible.anime.style). `own` carries what was learned and the files it was learned from. */
export type ShowStyle = { id: AnimeStyleId; jp: string; name: string; bible: string; sheet: string; frame: string;
  /** own only: the person's uploads, in order (studio_assets ids and their studio-uploads keys) */ refs?: Array<{ id: string; key: string; kind: "image" | "video" }>; learned_at?: string };
export const STUDY_USD = 0.03;
export const STUDY_PROMPT = (n: number) => `These ${n} images show the look of an animation a person wants their own series drawn in. Write the STYLE DESCRIPTION a video engine needs to draw a new film in exactly this look (not this story, not these characters): LINE ART (outline weight and colour, hatching, how eyes and faces are drawn), COLOUR (palette, saturation, shadow tones, rim light), LIGHT, BACKGROUNDS (painted or rendered, detail, depth), MOTION (on twos or smooth, smears, weight), EFFECTS (how impacts, energy, dust, fire are drawn), CAMERA (angles, close-ups, how it cuts), and whether it is 2D drawn or 3D rendered. One dense paragraph of 120 to 200 words, labelled as above. Never name a show, studio, franchise, artist or character. Then a SHORT version of at most 14 words a person would recognise ("thin ink lines, muted slate blues, lantern-lit snow"). Answer with JSON: {"bible": "...", "short": "..."}.`;

/** The person's own look: their uploads checked (theirs, ready, a picture or a video; a video's poster frame stands for
 *  it), then studied once into a description. Refused before anything is spent when an upload is not usable. */
export async function learnOwnStyle(sb: SupabaseClient, u: string, ids: unknown, d: { env: Env; fetch?: Fetch; log?: (l: string) => void }): Promise<ShowStyle & { short: string; usd: number }> {
  const list = Array.isArray(ids) ? [...new Set(ids.map((x) => String(x ?? "")).filter(Boolean))] : [];
  if (!list.length) throw new ShortsError("style_refs_none", "Drop in a picture or a clip of the look you want.", 400);
  if (list.length > OWN_REFS_MAX) throw new ShortsError("style_refs_too_many", `At most ${OWN_REFS_MAX} pictures or clips.`, 400);
  const gone = () => new ShortsError("style_ref_unknown", "A picture or clip is missing or still uploading. Add it again.", 400);
  if (!list.every((id) => /^[0-9a-f-]{36}$/i.test(id))) throw gone();
  const r = await sb.from("studio_assets").select("id,object_key,status,kind,probe").eq("user_id", u).in("id", list);
  if (r.error) throw r.error;
  const rows = (r.data ?? []) as any[];
  const refs = list.map((id) => { const a = rows.find((x) => x.id === id); if (!a?.object_key || a.status !== "ready" || !["image", "video"].includes(String(a.kind))) throw gone(); return { id, key: String(a.object_key), kind: a.kind as "image" | "video", poster: a.probe?.poster_key ? String(a.probe.poster_key) : null }; });
  // what the model looks at: each picture, and each clip's poster frame (studio-outputs)
  const urls: string[] = [];
  for (const x of refs) {
    const s = x.kind === "image" ? await sb.storage.from("studio-uploads").createSignedUrl(x.key, 900) : x.poster ? await sb.storage.from("studio-outputs").createSignedUrl(x.poster, 900) : null;
    if (s?.data?.signedUrl) urls.push(s.data.signedUrl);
  }
  if (!urls.length) throw new ShortsError("style_ref_unreadable", "Those files could not be read. Try a picture (JPG or PNG).", 400);
  const key = d.env.FAL_KEY; if (!key) throw new ShortsError("anime_not_set_up", "Learning a look is not set up yet.", 503);
  const schema = { type: "object", additionalProperties: false, required: ["bible", "short"], properties: { bible: { type: "string" }, short: { type: "string" } } };
  const body = { model: "google/gemini-4-hydrogen", messages: [{ role: "user", content: [{ type: "text", text: STUDY_PROMPT(urls.length) }, ...urls.map((url) => ({ type: "image_url", image_url: { url } }))] }], max_tokens: 8000, temperature: 0.2, response_format: { type: "json_schema", json_schema: { name: "r", strict: true, schema } } };
  // (8000 tokens, Dec 21 2026: Gemini thinks first; at 3000 it spent them all thinking on three pictures and answered
  // nothing, finish 'length', twice, so the person was told their look could not be learned. 2,223 used at 8000.)
  const fx = d.fetch ?? fetch;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fx("https://fal.run/openrouter/router/openai/v1/chat/completions", { method: "POST", headers: { authorization: `Key ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    const j: any = await res.json().catch(() => null);
    try { const x = JSON.parse(j.choices[0].message.content); const bible = String(x.bible ?? "").trim(), short = String(x.short ?? "").trim();
      if (bible.length > 80) return { ...OWN_STYLE, bible: `STYLE (the person's own reference): ${bible.slice(0, 2000)}`, sheet: `Character sheet drawn exactly in this look: ${short || bible.slice(0, 200)}`, frame: `a frame in exactly this look: ${short || bible.slice(0, 200)}`,
        refs: refs.map(({ id, key: k, kind }) => ({ id, key: k, kind })), learned_at: new Date().toISOString(), short: short.slice(0, 140), usd: Number(j?.usage?.cost) || STUDY_USD }; } catch { /* asked again */ }
    d.log?.(`[anime] own look not learned on try ${attempt + 1}`);
  }
  throw new ShortsError("style_not_learned", "Your look could not be learned from those files. Try clearer pictures of the style.", 502, true);
}
/** A preset look as the show keeps it. */
export const presetStyle = (s: AnimeStyle): ShowStyle => ({ id: s.id, jp: s.jp, name: s.name, bible: s.bible, sheet: s.sheet, frame: s.frame });
/** What the page is shown of the looks (the media are the page's own, by id). */
export const stylesForPage = () => [...ANIME_STYLES.map(({ id, jp, name, genre }) => ({ id, jp, name, genre })), { ...OWN_STYLE, genre: null, max: OWN_REFS_MAX }];
