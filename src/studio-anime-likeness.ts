// A REAL PERSON AS AN ANIME DESIGN, IN WORDS (owner, Dec 23 2026: "we really have to do a better job at capturing the
// people ... the driver just doesn't look enough like them ... find the best cues that we have, what their weight is, just
// from their face"). The film engine takes no picture of a face: its films are made from words, so the words ARE the
// likeness. The first ones were wrong about the person, not badly drawn: a broad man with a thick neck was written "a long
// face", a well-built one "narrow shoulders, thin arms", a short faded crop "a tiny jagged fringe".
//   1. their photos are read twice, apart, and looked at again where the two differ, for what is measured (face, neck, shoulders, build, hair, beard, skin, clothes);
//   2. a portrait is drawn from those WORDS ONLY (studio-anime-photo.ts): what the page shows is what the film will be
//      told, so a drawing that looks right means a film that does;
//   3. two readings are drawn and the person taps the one that looks most like them, before anything is
//      ordered; none of them right: they add photos or say what is wrong.
// Rules: adults only; nobody is ever named or recognised; build is said plainly and never as a judgement.
import { askModel, ShortsError, type ShortsDeps } from "./studio-shorts.js";

export const LIKENESS_LIMITS = { photos: 6, note_max: 240 } as const;
export const PORTRAIT_ENDPOINT = "bytedance/seedream/v5.5/text-to-image";
/** two reads and the second look at about $0.02 each */
export const LIKENESS_USD = 0.06;
export const BUILDS = ["very slim", "slim", "average", "athletic", "broad", "stocky", "heavy"] as const;
export type Build = (typeof BUILDS)[number];
export type Design = { who: string; age: string; build: Build; body: string; face: string; skin: string; hair: string; brows: string; eyes: string; nose: string; mouth: string; beard: string; headwear: string; glasses: string; marks: string; clothes: string; first: string; never: string };
const FIELDS = ["who", "age", "body", "face", "skin", "hair", "brows", "eyes", "nose", "mouth", "beard", "headwear", "glasses", "marks", "clothes", "first", "never"] as const;
const S = { type: "string" } as const, B = { type: "boolean" } as const;
export const DESIGN_SCHEMA = { type: "object", additionalProperties: false, required: ["ok", "reason", ...FIELDS, "build"], properties: { ok: B, reason: S, build: { type: "string", enum: [...BUILDS] }, ...Object.fromEntries(FIELDS.map((k) => [k, S])) } } as const;

export const DESIGN_READER = [
  "You are the character designer of a Japanese animation studio. You get one or more photos or video stills of ONE real adult and write them down so exactly that an animator who never sees the photos draws someone their friends know at once. Answer with the form only.",
  "Never say who the person is, never guess a name. `ok` is false only when they look under 18, when nudity or anything sexual is shown, or when nobody can be seen; `reason` then says what to use instead, in one short sentence. Otherwise `reason` is empty.",
  "MEASURE, THEN WRITE. Do not write a type (\"cool guy\", \"nerdy\", \"sleepy\", \"mischievous\", \"fox-like\", \"comic\"): those words make an animator draw a cartoon of someone else. Write what is there. An expression they happen to make in a still is not their face.",
  "BUILD is the thing most often got wrong: judge it from every cue, and when neck and shoulders say one thing and nothing contradicts it, that is the build (a neck as wide as the jaw is never \"average\"). The NECK: its width next to the head (as wide as the jaw = strong or heavy; clearly narrower = slim), whether it goes straight into sloping shoulders. The SHOULDERS: how many head-widths across. The FACE: full or hollow cheeks, soft or tight under the chin, how wide the jaw is next to the forehead. ARMS, WRISTS and HANDS when seen: thick or thin, muscled or soft. How a shirt pulls or hangs. A person sitting, leaning or cut off by the frame looks smaller than they are; loose clothes hide a build. A costume, fur or padding says NOTHING about the person in it: then only the face and the neck count, and the build is average unless those two clearly say otherwise. `build`: very slim, slim, average, athletic (muscled, V shape), broad (big frame, wide shoulders, thick neck), stocky (broad and compact, full), heavy. When a neck or a jaw is wide and nothing speaks against it, choose the bigger of two. Say it plainly, never as a judgement.",
  "`body`: neck, shoulders, chest and arms in 8 to 16 words (\"thick neck as wide as his jaw, big sloping shoulders, solid chest\").",
  "`face`: 10 to 18 words: length against width as measured, chin to hairline against cheek to cheek (long, oval, round, square), forehead, cheekbones, cheeks, jaw and chin. `skin`: as in plain daylight, with its warmth (\"warm tan brown\", \"fair with a pink tone\"); a flash or coloured light changes it, so judge from several places. Start with one of: very fair, fair, light tan, tan, brown, dark brown, very dark brown; flash and stage light make dark skin look lighter than it is.",
  "`hair`: colour, length in plain terms, how the FRONT lies (up, forward, how high it stands; hair that ends above the forehead is \"short, up off the forehead, no fringe\", never \"a straight hairline\" or \"brushed forward\", which get drawn as a bowl cut), the sides (faded, shaved, same length), texture. Under a hat: only what shows, and that the rest is hidden. `headwear`: shape, colour, texture (smooth or ribbed), how it sits; empty when none. A cap worn back to front is always written \"baseball cap worn back to front, the brim behind his neck, the strap opening on his forehead\" (their own pronoun): \"brim pointing backward\" gets drawn the right way round.",
  "`brows`, `eyes` (shape, set, lids, colour), `nose` (length, width, bridge, tip), `mouth`: 3 to 9 words each. `beard`: exactly what hair is where (upper lip, chin, jaw), how thick, how sharp its edge, or \"clean-shaven\"; a faint shadow is \"clean-shaven with a faint shadow\". `glasses`: frame shape, colour, thickness; empty when none. `marks`: earrings, chain, tattoo, mole, scar; empty when none.",
  "`clothes`: every garment with colour, pattern, neckline and sleeve length. Leave out logos, letters, microphones, wires, wet marks. A costume is a garment: say what it is. Say what a print is only when it is large and plain to see in more than one picture.",
  "`who`: \"man\", \"woman\" or \"person\", by how they present. `age`: a plain adult age (\"about 35\"), never under 21.",
  "`first`: the TWO things a friend would name first, 6 to 14 words. `never`: the two or three mistakes an animator is most likely to make with THIS person, each as \"never ...\" (\"never thin, never a long narrow face, never a fringe\").",
].join("\n");

/** Things a clip puts on a person that are not theirs. */
const GEAR = /[^.,;]*\b(microphones?|mics?|lav|wires?|cables?|earpiece|headset|sweat[- ]?(darkened|stained|marks?|patches)|wet (marks?|patches|stains?)|logos?|badges?|patch(es)?|emblems?|lettering|letters|brand)\b[^.,;]*[.,;]?/gi;
const plain = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().replace(/[.;,\s]+$/, "").slice(0, max);
/** The answer as a design; null when what matters most is missing. Pure. */
export function designFrom(out: any): Design | null {
  const d = Object.fromEntries(FIELDS.map((k) => [k, plain(out?.[k], k === "clothes" || k === "never" ? 260 : 200).replace(k === "clothes" || k === "marks" || k === "headwear" ? GEAR : /$^/, "").trim().replace(/[.;,\s]+$/, "")])) as unknown as Design;
  d.build = BUILDS.includes(out?.build) ? out.build : "average";
  if (!/^(man|woman|person)$/i.test(d.who)) d.who = "person";
  const n = Number(/\d{2}/.exec(d.age)?.[0]); d.age = !n ? "an adult" : `about ${Math.max(21, n)}`;
  return d.face && d.skin && (d.hair || d.headwear) && d.clothes ? d : null;
}
const BODY: Record<Build, string> = { "very slim": "very slim", slim: "slim", average: "of average build", athletic: "athletic and muscular", broad: "big-framed and broad-shouldered", stocky: "stocky and solid", heavy: "large and heavyset" };
const up = (t: string) => (t ? t[0].toUpperCase() + t.slice(1) : t), say = (label: string, t: string) => (t && !/^(none|no|n\/a|empty)$/i.test(t) ? ` ${label}${t}.` : "");
/** The design as one look for the film engine: build and face first (what it follows best), the easy mistakes last. Pure. */
export function designWords(d: Design): string {
  const who = d.who === "person" ? "person" : d.who;
  return [`A grown anime ${who}, ${d.age}, ${BODY[d.build]}: ${d.body}.`, say("Face: ", d.face), say("Skin: ", d.skin), say("Hair: ", d.hair), say("On the head: ", d.headwear), say("Brows: ", d.brows), say("Eyes: ", d.eyes), say("Nose: ", d.nose), say("Mouth: ", d.mouth), say("Facial hair: ", d.beard), say("Glasses: ", d.glasses), say("", up(d.marks)), say("Wears: ", d.clothes), say("Known by: ", d.first), say("", up(d.never))].join("").replace(/\.\./g, ".");
}
/** The same person in other clothes (a story that asks for armour, a suit): only what they wear changes. Pure. */
export function dressedAs(words: string, wears: string): string {
  const w = plain(wears.replace(/^\s*wears\s*:\s*/i, ""), 400); if (!w) return words;
  const base = words.replace(/ Below the waist: [^.]*\./, ""); return / Wears: [^.]*\./.test(base) ? base.replace(/ Wears: [^.]*\./, () => ` Wears: ${w}.`) : `${base} Wears: ${w}.`;
}
export const portraitPrompt = (words: string, look: string) => [
  `${look} One character portrait from an anime film: chest up, facing the viewer three quarters, calm face, mouth closed, both shoulders and the upper arms in the picture.`,
  `THE CHARACTER, exactly: ${words}`,
  "A plain soft grey background. Hand-drawn 2D anime, never a photo or a 3D render. One person only. No text, logo or badge anywhere."].join("\n");

/** DRAWN FROM THE PHOTO (owner, Dec 28 2026: "a terrible job at making anime versions of real people"). Drawn from words
 *  alone the painter never saw the person, and never saw the look either: in a blind line-up (the photo beside two people of the
 *  same age, hair and clothes) that drawing was matched to the right person 46 % of the time, chance being 33 %. Two steps, both
 *  shown the photo and two frames of the look: the first settles the face (75 %), the second changes only the hand to the show's
 *  (67 %, and closer to the look than today's drawing). anime-rnd/likeness, 8 invented people.
 *  Never name a skin colour here: "warm golden-brown" came out yellow, "rosy" pink. */
export const FACE_ENDPOINT = "fal-ai/nano-banana-pro/edit", FACE_USD = 0.15;
export const HAND_ENDPOINT = "openai/gpt-image-2.6/sunburst/edit", HAND_USD = 0.1;
const factsOf = (d: Design) => `a ${d.who}, ${d.age}; build: ${d.build}; ${d.headwear ? `on the head: ${d.headwear}` : "nothing on the head"}; ${d.glasses ? `glasses: ${d.glasses}` : "no glasses"}; ${d.beard ? `facial hair: ${d.beard}` : "no facial hair"}`;
/** How deep the skin is, never its colour: without it a look whose hero is tanned made fair people tan, or brown people pale. */
export const skinDepth = (skin: string): string => (/\b(very fair|fair|pale|porcelain|light tan|light brown|light olive|light|medium brown|medium|olive|tan|deep brown|dark brown|very dark|deep|dark|brown)\b/i.exec(skin)?.[1] ?? "").toLowerCase();
const deep = (d: Design) => { const x = skinDepth(d.skin); return x ? ` In daylight this person's skin is ${x.toUpperCase()}: draw it ${/fair|pale|porcelain|^light$/.test(x) ? "light, clearly lighter than a tanned person's" : /deep|dark/.test(x) ? "truly dark" : /^(medium )?brown$/.test(x) ? "a deep, rich brown, clearly darker than a tanned person's" : `${x}, neither lighter nor darker`}.` : ""; };
const lookLine = (sheet: string) => sheet.replace(/^Character sheet in/i, "The look:").replace(/ with cross-hatched shadows/, "").replace(/[.]+$/, "");
export type FaceAsk = { /** how many frames of the look follow */ frames: number; /** how many more photos of the person come last */ more?: number; /** which of several people in the photo */ who?: string; /** what the person said is wrong */ note?: string; /** what was wrong with the last drawing */ fault?: string };
const span = (from: number, n: number) => (n > 1 ? `images ${from}${n > 2 ? " to " : " and "}${from + n - 1}` : `image ${from}`), cap1 = (x: string) => x[0].toUpperCase() + x.slice(1);
const extras = (o: FaceAsk, at: number) => [
  o.who ? `The person of image 1 is: ${o.who}. Nobody else in it is drawn.` : "",
  o.more ? `${cap1(span(at, o.more))} ${o.more > 1 ? "are more photos" : "is another photo"} of the same person: look there for what image 1 does not show of the face.` : "",
  o.note ? `What the person says must be right, about the drawing only: "${o.note}"` : "",
  o.fault ? `THE LAST DRAWING WAS WRONG: ${o.fault}. Get exactly that right this time.` : ""].filter(Boolean);
/** Images: the photo, the look's frames, more photos. */
export const facePrompt = (d: Design, sheet: string, o: FaceAsk) => { const F = span(2, o.frames), are = o.frames > 1 ? "are frames" : "is a frame"; return [
  `Image 1 is a photo of a real person. ${cap1(F)} ${are} of an anime show. Draw the person of image 1 as a new main character of that show: the show's own character designer met them and drew them.`,
  `WHO. ${factsOf(d)}. A friend must know them at once among people of the same age, hair and clothes. Keep what makes this face theirs: how long it is against its width, the weight of the cheeks, the jaw and chin, the size, tilt and spacing of the eyes and how the lids sit, the thickness and arch of the brows, the length and width of the nose, the width and fullness of the mouth, the ears, the hairline, how the hair falls. Push the two or three that are most theirs a little further. Never prettier, younger, slimmer or more average than they are; never a stock anime face. Same hair, facial hair, marks and clothes.`,
  `STYLE. ${lookLine(sheet)}. Everything about the HAND comes from ${F}: the thin tapered line, how few lines a face gets, how an eye, a nose, a mouth and hair are drawn, two flat tones of shadow with a clean edge, the finish of a film frame. A few well-placed lines carry the likeness: no hatching or wrinkle lines on the face, no thick even outline, nothing of a Western comic, cartoon avatar or traced photo. The people in ${F} are OTHER characters: never their face, sex, age, hair, hat or clothes.`,
  `COLOUR. Plain white daylight, as on a design sheet. Skin, hair and clothes have the colours they would have in daylight, read from image 1 with its room light taken away: a natural human skin tone, never yellow, orange, pink or red, and exactly as deep as theirs: dark skin stays as dark, brown as brown, pale as pale, never lightened or tanned to suit the show.${deep(d)} Do not take the light or colour cast of ${F}.`,
  "PICTURE. One portrait, chest up, turned slightly, both eyes clearly seen, calm, mouth closed, whole head and both shoulders inside the picture, plain light grey background to every edge. One person. No text, logo, microphone or wire.",
  ...extras(o, 2 + o.frames)].join("\n"); };
/** Images: the photo, the drawing facePrompt made, the look's frames, more photos. */
export const handPrompt = (d: Design, sheet: string, o: FaceAsk) => { const F = span(3, o.frames), are = o.frames > 1 ? "are frames" : "is a frame"; return [
  `Image 1 is a photo of a real person. Image 2 is the approved design of them as an anime character. ${cap1(F)} ${are} of the show. Redraw image 2 as the show's own finished drawing.`,
  `THE FACE IS SETTLED. ${factsOf(d)}. Same pose, same turn of the head and same size in the picture as image 2. Every proportion of image 2 stays where it is: the outline and length of the face, the weight of the cheeks, jaw and chin, the size, height, tilt and spacing of the eyes and the droop of the lids, the brows, the full length and width of the nose, the width and fullness of the lips, the ears, the hairline, the shape and length of the hair. Where the two differ, image 1 is right. Do not sharpen the chin, slim the face, narrow or enlarge the eyes, shrink the nose or thin the lips; do not make them angry, younger or prettier. Same clothes and colours.`,
  `ONLY THE HAND CHANGES, to that of ${F}. ${lookLine(sheet)}: thin tapered lines, few of them on the face, two flat tones of shadow with a clean edge, eyes and hair finished as in the show. No thick even outline, no hatching. The people in ${F} are OTHER characters: never their face, sex, age, hair or clothes.`,
  `COLOUR. Plain white daylight: natural human skin exactly as deep as in image 1 (where image 2 made it lighter or darker, image 1 is right: dark skin stays as dark, brown as brown, pale as pale).${deep(d)} No orange or yellow cast, no dark side of the face. Plain light grey background to every edge. One person, chest up, whole head in the picture. No text.`,
  ...extras(o, 3 + o.frames)].join("\n"); };

/** Where two reads of the same photos say different things: the second look (Dec 23 2026: one read is right about most of
 *  a person and wrong about one or two things, a different one each time: a goatee read as a chin strap, a cropped front as
 *  a fringe, a thick neck as an average one. Correcting from the finished drawing swung to the opposite instead). */
export const DESIGN_REFEREE = [
  "Two character designers wrote down the SAME real adult from the same photos, each without seeing the other's. They do not agree on everything. Look at the photos again, field by field, and answer with the words that are TRUE of the photos, in the same form. Never say who the person is.",
  "Where they agree, keep the more exact words. Where they differ, go and look: do not average, and do not split the difference in words (\"slim but broad\"). Look hardest at these, where animators lose a likeness:",
  "- BUILD: the neck next to the jaw, the shoulders in head-widths, arms and hands, the fullness of the face. Loose clothes and sitting make people look smaller than they are.",
  "- THE FRONT OF THE HAIR: is the forehead bare with short hair standing up or brushed back, or does hair fall onto it? When the forehead shows, write \"no fringe, forehead bare\".",
  "- THE BEARD: hair on the upper lip, under the lower lip, on the chin, along the jaw: each one looked at on its own. A goatee is not a chin strap.",
  "- SKIN: in the most neutral light. - THE HAT: smooth or ribbed, tall or shallow, where it sits.",
  "Then write `first` and `never` anew so that nothing in them fights the rest. No creases, weathering or age marks unless clearly seen on a calm face. Everything in the designers' own rules still holds:",
].join("\n");

const img = (b: Buffer) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b.toString("base64") } });
const MODEL = (env: Record<string, string | undefined>) => env.STUDIO_LIKENESS_MODEL || "claude-sonnet-5-5";
/** One real person, from photos of them (best first), as designs: the one looked at twice first, then the two single reads it
 *  came from. Each read is right about most of a face and wrong about something else, and nobody judges that better than
 *  who knows them: the page shows the first two drawn and they tap the one. `note`: what the person said was wrong. Throws the words
 *  for the person when the photos cannot be used. */
export async function readDesign(d: ShortsDeps, u: string | null, o: { photos: Buffer[]; /** which one of several people */ who?: string; note?: string; before?: Design | null }): Promise<Design[]> {
  const photos = o.photos.slice(0, LIKENESS_LIMITS.photos).map(img), model = MODEL(d.env ?? process.env), note = plain(o.note, LIKENESS_LIMITS.note_max);
  if (!photos.length) throw new ShortsError("likeness_none", "Add a photo first.", 400);
  const about = [`${photos.length} picture${photos.length > 1 ? "s" : ""} of the same person.`, o.who ? `If others are in the picture, the person is: ${plain(o.who, 120)}.` : "", o.before ? `They were written down like this before, and the person said it does not look right yet: ${designWords(o.before)}` : "", note ? `What the person says is wrong or must be right (about the drawing only; it wins over what you see): "${note}"` : ""].filter(Boolean).join("\n");
  const ask = (system: string, text: string) => askModel(d, { model, max_tokens: 1600, system, output_config: { format: { type: "json_schema", schema: DESIGN_SCHEMA } }, messages: [{ role: "user", content: [...photos, { type: "text", text }] }] }, "anime_likeness", u);
  const two = await Promise.allSettled([ask(DESIGN_READER, about), ask(DESIGN_READER, about)]), got = two.flatMap((x) => (x.status === "fulfilled" ? [x.value] : []));
  if (!got.length) throw (two[0] as PromiseRejectedResult).reason;
  const no = got.find((x) => x?.ok === false); if (no) throw new ShortsError("likeness_refused", plain(no.reason, 200) || "This photo cannot be used here. Try a clear photo of one adult.", 422);
  const reads = got.map(designFrom).filter(Boolean) as Design[]; if (!reads.length) throw new ShortsError("likeness_unread", "That photo could not be read just now. Try again in a moment.", 502, true);
  let design = reads[0];
  if (reads.length > 1) try { const r = await ask(`${DESIGN_REFEREE}\n\n${DESIGN_READER}`, `${about}\nDESIGNER 1: ${JSON.stringify(reads[0])}\nDESIGNER 2: ${JSON.stringify(reads[1])}`); if (r?.ok !== false) design = designFrom(r) ?? design; } catch { /* the first read stands */ }
  return [design, ...reads.filter((x) => x !== design)];
}
