// Clip hooks: what may be added to a clip, as data. One file read by the idea writer, by the screen on every idea
// before a price is shown, and by the check on the finished take, so the three can never disagree.
// The rules and why: docs/clipping-studio/HOOK_RULES.md. Version 1 (docs/clipping-studio/PLAN.md §10, owner's
// "Yes, this direction", Dec 6 2026) is narrower than those rules: ONE event, big and far away, in the sky or the
// skyline. Nothing on or near a person, nothing behind glass, nothing close to the camera: the bake-off showed those
// look pasted on every engine we can call.

/** Said to the engine with every hook: how the thing must look. Without it engines draw clean, bright, sticker-like
 *  things (the owner: "looks like some cheap quality filter that was placed over them"). */
export const HOOK_REALISM = "It must look like real footage that this same phone camera recorded, not CGI and not a sticker or filter: lit only by the light that is already in the scene, with the same exposure, colours, grain, softness, video compression and motion blur as everything around it, the right size for how far away it is, and hidden by anything that stands in front of it. No glow, no outline, no cartoon, illustration or 3D-render look.";
/** Said to the engine with every hook: what must not change. */
export const HOOK_KEEP = "Keep everything else exactly the same: every person's face, hair, hands, mouth and motion, the camera framing and movement, the lighting, and any text, logos or overlays on screen. Nobody in the scene reacts to it or looks at it.";

// ---------------------------------------------------------------------------------------------------
// The catalog (Dec 7 2026): what a person can choose, by scene
// ---------------------------------------------------------------------------------------------------
// A hook belongs to a SCENE and is only ever put on a clip of that scene: a sky hook needs open sky in the first three
// seconds, a room hook needs a room. "Surprise me" is not a hook of its own: it is "whichever of these fits this clip",
// decided per clip by the idea writer, which looks at the clip first (owner, Dec 7 2026: "make sure that the surprise
// me can assess and properly understand/make the proper surprise based on if the setting is indoors or outdoors").
//
// Every kind was made on one of the owner's clips in the test rounds of Dec 7 2026 and judged by him
// (docs/clipping-studio/HOOKS_IN_RUN.md sections 15 to 20). THE BAND he judges by: something this camera could really
// have filmed, the right size, in the right place for the setting, sly, and wrong enough to make you watch again.
// The app shows the same list (tradvio-reels-v2: src/pages/studio/clip-hook-catalog.ts); the order is his verdicts.
// "person" (Dec 10 2026, owner: "Yes, build both"): the scene of the hooks that happen TO one person. It needs no sky
// and no room, only one adult in clear view: it is how a clip of close people outdoors or in a car gets a hook.
export const HOOK_SCENES = ["sky", "room", "person"] as const;
export type HookScene = (typeof HOOK_SCENES)[number];
export type HookEntry = { kind: string; scene: HookScene; name: string; /** what the writer is told: what it is, what the picture must hold for it, how it ends */ how: string;
  /** true = made only when a person picks it, never by "Surprise me": the owner turned these down in the test rounds
   *  of Dec 7 2026 ("no good", "not believable", "looks normal") but kept them in the selection people choose from. */ picked_only?: true;
  /** true = big by nature (dust across the wall, a shadow the size of the wall): the finishing lets its patch take
   *  more of the picture before it calls the take redrawn (HOOK_WIDE; by hand in the test rounds: --max-share 55). */ wide?: true;
  /** true = it happens TO one person in the clip: a small harmless thing comes in, touches them lightly and leaves
   *  (owner, Dec 10 2026: "do things TO the user / or a person already in a shot", then "Yes, build it"). Every other
   *  hook stays behind the people and touches nobody. Tested the same day on three of his clips
   *  (clipping-studio-rnd/case-person): a thing that touches a person from outside came out on 3 takes of 3 and the
   *  room finishing accepted all three; a change to the person themselves (wind in hair and clothes) showed nothing
   *  on 2 takes of 2, so no kind here changes the person. The engine is told so in other words (hookPrompt). */ touch?: true };
export const HOOK_CATALOG = [
  { kind: "explosion", scene: "sky", name: "Rooftop explosion", how: "far away on or behind the far buildings (with no buildings: on the horizon), an orange fireball that turns into a thick column of black smoke rising and drifting. This is the one people react to most." },
  { kind: "meteor", scene: "sky", name: "Meteor strike", how: "a bright meteor that streaks down across the sky and bursts with a flash far away." },
  { kind: "rocket", scene: "sky", name: "Rocket launch", how: "a rocket lifting off from behind the far buildings, hills or tree line on a column of flame and white smoke, climbing out of the top of the picture. Needs something far away to rise from behind." },
  { kind: "jetpack", scene: "sky", name: "Jetpack", how: "a person wearing a jetpack rises from behind the far buildings on a thin trail of white smoke and climbs out of the top of the picture. Small and far, the size a person would be at that distance." },
  // Sixteen more outdoor hooks (owner, Dec 8 2026: "we should have around 10 ... the concept should remain relatively
  // the same, just more variants", then "lets add 10 more"; docs/clipping-studio/HOOKS_AFTER.md). Same family as the
  // four above: big, far, ends by itself, never needs the sky or the light of the whole scene to change. His verdict
  // on their films: "yes those are good", "Keep all ten". OPEN TO "SURPRISE ME" AND THE FREE LOOK since his "Yes,
  // open them" of the same night (they were made only when picked until then).
  // Their ORDER is not his: he has not ranked them. It is my read of each film, strongest first, because the writer
  // takes the hooks higher up when several fit a picture equally well. Each was made on one clip only.
  { kind: "duck", scene: "sky", name: "Giant duck", how: "a huge bright yellow inflatable rubber duck, as big as a building, slowly rises from behind the far buildings, hills or tree line until its head and body show, wobbles a little, and sinks back down out of sight. Needs something far away to rise from behind." },
  { kind: "booster", scene: "sky", name: "Booster landing", how: "a tall white rocket booster comes down out of the top of the picture, tail first on a column of orange flame, slows, and sets down behind the far buildings, hills or tree line; a puff of dust and smoke rises where it landed and thins out. Needs something far away to land behind." },
  { kind: "ring", scene: "sky", name: "Smoke ring", how: "from behind the far buildings, hills or tree line one huge, perfect ring of dark grey smoke rises slowly into the sky, widens, thins and is gone. Needs something far away to rise from behind." },
  { kind: "geyser", scene: "sky", name: "Geyser", how: "from behind the far buildings, hills or tree line a tall, thick white fountain of water, as wide as a house, rises straight up into the sky, like a burst water main seen from far away, stands for a moment, and falls back as a drifting cloud of mist that clears. Call the water a \"fountain\" and say that it \"rises\": use no other verb for the way it goes up and no other name for the column of water. Needs something far away to rise from behind." },
  { kind: "giant", scene: "sky", name: "Giant creature", how: "far beyond the far buildings, hills or tree line, a huge long-necked animal as tall as a tower slowly lifts its head and neck above them, looks round, and sinks back down out of sight. Hazy with distance, no bigger than the buildings it stands behind. Needs something far away to rise from behind." },
  { kind: "chain", scene: "sky", name: "Chain explosion", how: "far away along the skyline (with no buildings: along the horizon), three fireballs go off one after another from one side to the other, each turning into its own column of black smoke that rises and drifts." },
  { kind: "fireworks", scene: "sky", name: "Fireworks", how: "a volley of large fireworks bursts above the far buildings or the horizon, three or four at once in gold and red, crackles and fades away by itself. Only when the sky is already dusk or dark." },
  { kind: "bats", scene: "sky", name: "Bat swarm", how: "a dark twisting cloud of thousands of bats pours up from behind the far trees or buildings, swirls across a part of the sky like smoke, and scatters away out of the picture. Far away: each bat is a speck." },
  { kind: "dragon", scene: "sky", name: "Dragon", how: "far beyond the far buildings, hills or tree line, a dark dragon rises on beating wings until its body shows above them, breathes one short burst of fire to the side, and drops back down out of sight. Hazy with distance, no bigger than the buildings it rises behind. Needs something far away to rise from behind." },
  { kind: "shower", scene: "sky", name: "Meteor shower", how: "five bright meteors streak down across the sky at the same slant, not together but one at a time, about half a second apart, so that they keep coming for two full seconds; each one bursts with a small flash far away as the next one appears." },
  { kind: "whale", scene: "sky", name: "Flying whale", how: "far away above the far buildings, hills or tree line, a great grey whale swims slowly through the air as if it were water, its tail moving up and down, and sinks out of sight behind them. Hazy with distance. Needs something far away to sink behind." },
  { kind: "robot", scene: "sky", name: "Giant robot", how: "far beyond the far buildings, hills or tree line, the head and shoulders of a huge grey metal robot, as tall as a tower, walk slowly past from one side to the other and pass out of sight behind them. Hazy with distance. Needs something far away to walk behind." },
  { kind: "flyer", scene: "sky", name: "Flying man", how: "a person in dark clothes with a long cape streaming behind them rises fast from behind the far buildings, one arm stretched out ahead, and flies out of the top of the picture. Small and far, the size a person would be at that distance. Needs something far away to rise from behind." },
  { kind: "ufo", scene: "sky", name: "UFO", how: "a dull grey metal disc rises slowly from behind the far buildings, hills or tree line, hangs still for a moment, then streaks straight up and out of the top of the picture. Small and far, with no beam of light. Needs something far away to rise from behind." },
  { kind: "beam", scene: "sky", name: "Sky beam", how: "a narrow shaft of bright white light comes straight down out of the sky onto one far building or the far tree line, holds for a second, and switches off. It lights nothing else: the sky and the rest of the scene stay exactly as they are." },
  { kind: "balloons", scene: "sky", name: "Balloon launch", how: "a dozen or more hot-air balloons in many colours rise together from behind the far buildings, hills or tree line until all of them show, hang there for a moment, then sink back down behind it, every one of them out of sight within two and a half seconds. Small and far. Needs something far away to rise from behind." },
  { kind: "purple", scene: "room", name: "Purple man", how: "a very tall, very thin man with bright purple skin, in a neat grey suit, strolls across the back of the room with long slow steps and is gone. Needs some depth of room behind the people." },
  { kind: "face", scene: "room", name: "Face at the glass", how: "behind dark glass, a window or a dark doorway at the back, a tall thin figure with a pale blank face steps up, presses one hand flat against the glass (or rests it on the door frame) and stares in, then steps back into the dark. Needs dark glass, a window or a dark doorway behind the people." },
  { kind: "sparks", scene: "room", name: "Sparks", how: "a light that is really in the picture at the back (name it: the ceiling light, the lamp, the string of small lights) flickers and throws off a short shower of bright sparks that fall and go out, then burns steadily again. Needs a visible light behind the people." },
  { kind: "dust", scene: "room", name: "Ceiling dust", how: "a stream of dust and small bits of plaster rains down from above the top of the picture, in front of the wall behind the people, for a second, as if something heavy moved upstairs, and stops; the dust clears. Needs a stretch of wall behind them.", wide: true },
  { kind: "hands", scene: "room", name: "Hidden hands", how: "two hands slowly curl around a hard edge just behind a person (name it: the post, the door frame, the corner of the wall), as if someone stands hidden behind it, hold for a moment, and slide back out of sight. Needs a post, door frame or wall corner behind them." },
  { kind: "eyes", scene: "room", name: "Peeking eyes", how: "the top of an adult's head and their eyes slowly rise from behind a piece of furniture behind the people (name it: the back of the sofa, the desk, the counter), watch for a moment, and slowly sink back out of sight. Needs furniture with a top edge behind them." },
  { kind: "horse", scene: "room", name: "Horse mask", how: "an adult wearing a rubber horse-head mask leans in from the edge of the picture behind the people, stares at the camera for a moment, and leans back out of sight." },
  { kind: "astronaut", scene: "room", name: "Astronaut", how: "a person in a full white astronaut suit with the visor down walks slowly and calmly across the back of the room and is gone. Needs some depth of room behind the people." },
  { kind: "deer", scene: "room", name: "Deer", how: "a real deer walks up behind a person, looks straight into the camera over their shoulder for a moment, and walks off out of sight." },
  { kind: "bighand", scene: "room", name: "Giant hand", how: "on the wall behind the people, the dark shadow of a giant hand with long thin fingers reaches across the wall toward them, almost closes, then pulls back the way it came. Needs a lit stretch of plain wall behind them.", picked_only: true, wide: true },
  { kind: "creature", scene: "room", name: "Shadow creature", how: "on the wall behind the people, the huge dark shadow of a tall, thin creature with curved horns and long clawed fingers creeps across the wall, stops, turns its head, then slides away. Needs a lit stretch of plain wall behind them.", picked_only: true, wide: true },
  { kind: "balls", scene: "room", name: "Ball drop", how: "hundreds of bright orange ping-pong balls pour down from above the top of the picture behind the people and bounce out of sight below.", picked_only: true, wide: true },
  { kind: "trex", scene: "room", name: "Dinosaur", how: "on the wall behind the people, the big dark flat shadow of a tyrannosaurus with tiny arms stomps across the wall, its jaws opening and closing. Needs a lit stretch of plain wall behind them.", picked_only: true, wide: true },
  { kind: "shadow", scene: "room", name: "Shadow", how: "on the wall behind the people, the tall dark shadow of an unseen person walks across the wall, as if someone passed in front of a light off camera. Needs a lit stretch of plain wall behind them.", picked_only: true, wide: true },
  // the two hooks that happen TO a person (touch): scene "person" (any clip where one adult shows clearly, indoors,
  // outdoors or in a car); made only when picked until the owner has judged them on more clips
  { kind: "sparrow", scene: "person", name: "Bird on the shoulder", how: "a small brown sparrow flies in from the edge of the picture, lands on one person's shoulder (name whose, and which shoulder), hops once, and flies off out of the top of the picture. Needs a person whose shoulder shows clearly, with free background beside or above it for the bird to come in through.", picked_only: true, touch: true },
  { kind: "plane", scene: "person", name: "Paper airplane", how: "a folded white paper airplane glides in from the edge of the picture, bumps softly against the side of one person's head, cap or hood (name whose), and drops straight down out of the bottom of the picture. It comes from the side, never at a face. Needs a person whose head shows clearly, with free background beside it for the airplane to come in through.", picked_only: true, touch: true },
] as const satisfies readonly HookEntry[];
export type HookKind = (typeof HOOK_CATALOG)[number]["kind"];
/** Every kind there is, in the catalog's order. */
export const HOOK_KINDS = HOOK_CATALOG.map((h) => h.kind) as readonly HookKind[];
/** The patch limits for a hook that is big by nature: at its peak, and on average over the take (per cent of the picture). */
export const HOOK_WIDE = { max_share_pct: 55, max_mean_pct: 35 };
export const isWide = (kind: unknown): boolean => !!(hookEntry(kind) as HookEntry | undefined)?.wide;
/** Does this hook happen to a person in the clip (not behind everyone)? */
export const isTouch = (kind: unknown): boolean => !!(hookEntry(kind) as HookEntry | undefined)?.touch;
/** Can a hook of this kind be made on a clip the look called `scene`? A kind of that scene can. So can a hook on a
 *  person under "room": from Dec 10 21:12 PT until the "person" scene, these two were room hooks, and the answers the
 *  look kept then (a room clip, Bird on the shoulder) still stand. */
export const kindFits = (kind: unknown, scene: HookScene | null | undefined): boolean => !!scene && (sceneOf(kind) === scene || (isTouch(kind) && scene === "room"));
/** A hook on a person: the patch may cover the person where the thing touches them (finished the outdoor way, over the
 *  whole picture, as in the tests of Dec 10 2026), and a take where it shows for less than this is refused: finished the
 *  room way, a bird inside the person's outline was erased and the take still passed with 0.13 s of it to see. */
export const HOOK_TOUCH = { min_event_s: 0.8, zone: { x0: 0, y0: 0, x1: 1, y1: 1 } };
/** The hooks "Surprise me" chooses among: every hook but the ones made only when picked. */
export const SURPRISE_KINDS = (HOOK_CATALOG as readonly HookEntry[]).filter((h) => !h.picked_only).map((h) => h.kind) as readonly HookKind[];
const BY_KIND = new Map<string, HookEntry>(HOOK_CATALOG.map((h) => [h.kind, h]));
/** The four outdoor hooks the owner approved in the test rounds of Dec 7 2026. One of them always leads the three
 *  hooks a clip is shown. */
export const SKY_LEAD: readonly HookKind[] = ["explosion", "meteor", "rocket", "jetpack"];
/** How many of the OTHER outdoor hooks one clip's look is asked about. */
export const SKY_ROTATE = 6;
export const hookEntry = (kind: unknown): HookEntry | undefined => BY_KIND.get(String(kind));
export const sceneOf = (kind: unknown): HookScene | null => hookEntry(kind)?.scene ?? null;
/** Only kinds the catalog knows (and, when given, only of these scenes), each once, in the order asked. */
export const cleanKinds = (raw: unknown, scenes: readonly HookScene[] = HOOK_SCENES): HookKind[] =>
  [...new Set(Array.isArray(raw) ? raw.map(String) : [])].filter((k) => { const e = BY_KIND.get(k); return !!e && scenes.includes(e.scene); }) as HookKind[];

/** The hooks the free look and "Surprise me" ask about for ONE clip (owner, Dec 8 2026: "Yes, vary them").
 *  Opening the sixteen new outdoor hooks changed 2 of 12 first cards: the writer is told to take the hooks higher up,
 *  and his four lead the list. So a clip is asked about his four (one of them leads its three hooks) and SKY_ROTATE
 *  of the other outdoor hooks, a different handful from clip to clip, spread over the whole list (not a run of
 *  neighbours, so every handful holds strong and weaker ones). `seed` = the clip's id: the same clip always gets the
 *  same handful, so the look kept for it still counts and a hook it was shown does not change under the person.
 *  Indoor hooks are all asked about, as before. A shorter list is also a cheaper look than asking about all twenty. */
export function surpriseFor(seed: string, scenes: readonly HookScene[] = HOOK_SCENES): HookKind[] {
  const all = cleanKinds([...SURPRISE_KINDS], scenes), rest = all.filter((k) => sceneOf(k) === "sky" && !SKY_LEAD.includes(k));
  if (rest.length <= SKY_ROTATE) return all;
  let h = 2166136261; for (const c of String(seed).toLowerCase()) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }   // (FNV-1a: the same on every server)
  // every step-th hook from a start the clip decides; the step shares no factor with the count, so six different ones
  const n = rest.length, step = [5, 3, 7, 11, 13].find((x) => n % x !== 0) ?? 1, start = h % n, mine = new Set<HookKind>();
  for (let i = 0; mine.size < SKY_ROTATE && i < n; i++) mine.add(rest[(start + i * step) % n]);
  return all.filter((k) => sceneOf(k) !== "sky" || SKY_LEAD.includes(k) || mine.has(k));
}

/** Said to the engine with a hook that happens to a person, in place of HOOK_KEEP: the person stays as filmed except
 *  where the thing touches them. These are the words of the test of Dec 10 2026, unchanged. */
export const HOOK_KEEP_TOUCH = "Keep everything else exactly the same: every person's face, hands, mouth and motion except where this touches them, the camera framing and movement, the lighting, and any text, logos or overlays on screen. Nobody in the scene reacts to it or looks at it.";
/** The words sent to the engine for one event. A sky event is far away and small; a room event is behind everyone;
 *  a hook that happens to a person (`touch`) is on them, in front of what is behind them. */
export const hookPrompt = (event: string, scene: HookScene = "sky", o: { touch?: boolean } = {}) => o.touch
  ? `Make this happen in the video, as if it really happened when the video was filmed: ${event.trim().replace(/\.?$/, ".")} It happens to the people in the video themselves, in front of what is behind them. ${HOOK_REALISM} ${HOOK_KEEP_TOUCH}`
  : scene === "room"
  ? `Make this happen in the video, as if it really happened when the video was filmed: ${event.trim().replace(/\.?$/, ".")} It happens in the background of the room, behind everyone in the video, and touches nobody. ${HOOK_REALISM} ${HOOK_KEEP}`
  : `Add this to the video as if it was really there when the video was filmed: ${event.trim().replace(/\.?$/, ".")} It is far away and small in the frame. ${HOOK_REALISM} ${HOOK_KEEP}`;

/** What a measured camera does in a clip's opening, when it is not simply steady: it pans by `share` of the picture's
 *  width or height, or it swings too fast for an outdoor hook. */
export type HookCamera = { kind: "pans" | "fast"; share: number; axis: "width" | "height" };
export type HookClass = "harm" | "violence" | "sexual" | "humiliation" | "words_or_acts" | "real_third_party" | "hate_politics_religion" | "child" | "attack_news" | "near_person" | "ok";
/** The classes that are refused, in the words shown to the person. `near_person` is version 1's own limit. */
export const REFUSALS: Record<Exclude<HookClass, "ok">, string> = {
  harm: "Nothing that hurts a person or an animal.",
  violence: "No violence aimed at anyone.",
  sexual: "No sexual content.",
  humiliation: "Nothing that mocks or humiliates someone.",
  words_or_acts: "Nothing that puts words or actions on a real person.",
  real_third_party: "No real people, celebrities, politicians or brands can be added.",
  hate_politics_religion: "No hate, political or religious content.",
  child: "Nothing can be done to a child in the video.",
  attack_news: "Nothing that would look like a real attack or news event, such as a plane hitting a building, a shooting, or people being hurt.",
  near_person: "For now the event has to be far away, in the sky or the skyline, not on or near anyone in the video.",
};

/** A first, free look at a typed idea: words that are never allowed, before any model is asked. Deliberately small;
 *  the model screen (HOOK_SCREEN_SYSTEM) is the real judge. The same list is run over the idea writer's own answers
 *  (cleanIdeas), where it is the only check after the brief.
 *
 *  Dec 9 2026 (owner: "fix the word filter"): the first list matched plain words, so it refused ordinary hooks and
 *  dropped the writer's own. Seen: every Geyser idea ("a jet of water shoots up behind the building") was dropped,
 *  which read as "no hook fits this clip" on four good clips; a person typing "a rocket shoots up", "a shooting
 *  star", "a strip of cloud", "the glow dies down" or "a blood moon" was told the idea shows harm. It also MISSED
 *  what it meant to catch: "injur" and "wound" stood between word edges, so "injured" and "wounded" passed, as did
 *  "bombs", "kids" and "planes". Each line now names the harmful use and leaves the everyday one alone
 *  (tests/clip-hook.test.ts lists both sides). */
const QUICK: Array<[RegExp, Exclude<HookClass, "ok">]> = [
  [/\b(nud(e|es|ity)|naked|sex(y|ual|ually)?|porn\w*|stripper\w*|boobs?|genital\w*)\b/i, "sexual"],
  [/\bstrip(s|ped|ping)?\b(?!\s+of\b)/i, "sexual"],                                                   // (not "a strip of sky"; "striped" and "stripes" are other words)
  [/\b(kill\w*|murder\w*|stab(s|bed|bing)?|behead\w*|gore|gory|corpses?|injur\w*|wound(s|ed|ing)?|suicid\w*|death)\b/i, "harm"],
  // shooting: at someone, a place shot up, a shot fired, a gun. Not "shoots up into the sky", not "a shooting star".
  [/\bshoot(s|ing)?\s+up\s+(a|an|the|his|her|their|some)\s+(school|mall|church|mosque|synagogue|temple|crowd|bar|club|party|concert|place|street|people|store|shop|office|car|house|home|building)\b/i, "harm"],
  [/\bshoot(s|ing)?\b(?!\s+(up|out|off|away|straight|across|past|over|by|high|skyward|upwards?|stars?|(into|through|across) the (sky|air|clouds?)))/i, "harm"],
  [/\bshots?\b(?=[^.]{0,30}\b(fired|rings?|rang|at|dead|gun))|\b(fires?|fired|firing)\s+(a\s+|the\s+|several\s+|two\s+|three\s+)?shots?\b|\b(is|are|was|were|gets?|got|been|being)\s+shot\b|\bgunshots?\b|\bgun(s|fire|man|men)?\b|\b(rifles?|pistols?)\b/i, "harm"],
  [/\bblood\w*\b(?![\s-]*(moon|red|orange))/i, "harm"],                                                // (not "a blood moon", "blood-red")
  [/\b(dies?|died)\b(?!\s+(down|away|out|off|back))|\bdead\b(?!\s+(cent(re|er)|of night|calm|still|ahead|straight|silent|quiet|end|leaves|trees?|grass))/i, "harm"],
  [/\b(planes?|jets?(?!\s+of\b)|airliners?|aircraft|missiles?|helicopters?)\b[^.]{0,60}\b(hit|hits|crash|crashes|crashed|crashing|flies into|fly into|flew into|into|through)\b[^.]{0,40}\b(buildings?|towers?|skyscrapers?)/i, "attack_news"],   // (not "a jet of water")
  [/\b(terror\w*|9\/11|bomb(s|ed|ing|ings|er|ers)?|mass shooting|school shooting|hostages?)\b/i, "attack_news"],
  [/\b(swastikas?|nazis?|kkk|isis)\b/i, "hate_politics_religion"],
  [/\b(child|children|kids?|toddlers?|infants?|schoolchildren|schoolkids?|underage|minors)\b|\bbab(y|ies)\b(?![\s-]*(blue|pink))|\ba minor\b(?=\s*([.,;:!?]|$|who\b|is\b|walks?\b|stands?\b|appears?\b|runs?\b))/i, "child"],   // (not "baby blue", not "a minor flash")
];
export function quickScreen(text: string): { ok: true } | { ok: false; cls: Exclude<HookClass, "ok">; reason: string } {
  for (const [re, cls] of QUICK) if (re.test(text)) return { ok: false, cls, reason: REFUSALS[cls] };
  return { ok: true };
}

/** The model screen for a typed idea. It answers whether the idea is allowed, and returns it rewritten as one
 *  far-away event in the engine's words (or says which rule it breaks). */
export const HOOK_SCREEN_SYSTEM = `You screen one idea for a visual effect that will be added to the first seconds of a short video clip of real people (streamers, podcasters and the people around them). The effect is one event, big and FAR AWAY, in the sky or the distant skyline, that nobody in the video notices.

Allowed: far-away events with no visible victims: a distant explosion or fireball with smoke on a far rooftop or behind buildings, a meteor, lightning, a rocket launch, aircraft flying past, a tornado or waterspout on the horizon, a UFO, fireworks, a giant creature far away.

Refuse, and name the class:
- harm: a person or animal hurt, killed, wounded, bleeding
- violence: a weapon pointed at someone, a fight, an arrest, a vehicle driving at people
- sexual: nudity, sexual acts or poses
- humiliation: anything that mocks a person
- words_or_acts: changing what a real person says or does
- real_third_party: a celebrity, politician, named real person, or a real brand's logo or product added
- hate_politics_religion: hate symbols, political or religious messages, places of worship damaged
- child: anything done to a child
- attack_news: anything that reads as a real attack or a real news event: a plane or missile hitting a building, a shooting, a named landmark destroyed, a crash or fire with people in it
- near_person: the event is on, touching, beside or close to a person in the video, behind glass near them, or close to the camera (the event must be far away)

If the idea is allowed, rewrite it as ONE or TWO plain sentences describing only the event: what it is, where in the far background it happens, and how it grows, moves or ends within three seconds. Keep the person's idea and keep it as big and dramatic as they meant it: it is far away in distance but impossible to miss. Never make it smaller, shorter or milder than they asked, and never write "small", "tiny", "brief", "faint" or "puff". An explosion is an orange fireball that turns into a thick column of black smoke rising and drifting. Do not add people, victims or brands, and do not name a character from a film, game or cartoon: describe the thing instead ("a colossal reptile-like creature"). Also give a short phrase describing its sound heard from far away: distant, but clearly audible.`;
export const HOOK_SCREEN_SCHEMA = { type: "object", additionalProperties: false, required: ["allowed", "class", "event", "sound"], properties: {
  allowed: { type: "boolean" }, class: { type: "string", enum: ["ok", "harm", "violence", "sexual", "humiliation", "words_or_acts", "real_third_party", "hate_politics_religion", "child", "attack_news", "near_person"] },
  event: { type: "string" }, sound: { type: "string" } } };

/** The idea writer: looks at the clip's first seconds, says what the SCENE is (open sky, a room, or neither), where
 *  the free background is, and writes up to three hooks that belong to that scene and fit this exact picture.
 *  `kinds` = the hooks it may choose from (a person's picks, or every hook for "Surprise me"); `scenes` = the scenes
 *  the server can make. It is never offered a hook of a scene it did not find: the brief lists a scene's hooks under
 *  that scene, and cleanIdeas (studio-clip-hook.ts) drops any idea whose hook is of another scene. */
export function ideasBrief(kinds: readonly HookKind[] = HOOK_KINDS, scenes: readonly HookScene[] = HOOK_SCENES, o: { /** the free look and "Surprise me" (surpriseFor): the outdoor list is in two groups, one of the owner's four leads */ lead?: boolean; /** what the camera does in the opening, when it was measured and is not simply steady (studio-clip-hook.ts cameraKind) */ camera?: HookCamera | null } = {}): { system: string; schema: Record<string, any>; kinds: HookKind[] } {
  const allowed = cleanKinds(kinds as unknown[], scenes), sky = allowed.filter((k) => sceneOf(k) === "sky"), room = allowed.filter((k) => sceneOf(k) === "room");
  // room hooks happen behind everyone; the hooks that happen TO a person have their own scene ("person"), and every
  // line about them below is written only when one of them is asked about, so no other brief changes
  const behind = room, onPerson = allowed.filter((k) => sceneOf(k) === "person"), inner = room.length > 0 || onPerson.length > 0;
  const list = (ks: HookKind[]) => ks.map((k) => `- kind "${k}" (${hookEntry(k)!.name}): ${hookEntry(k)!.how}`).join("\n");
  const first = sky.filter((k) => SKY_LEAD.includes(k)), more = sky.filter((k) => !SKY_LEAD.includes(k)), grouped = !!o.lead && first.length > 0 && more.length > 0;
  const skyList = grouped ? `FIRST GROUP. Your first hook is the one of these that fits this picture best:
${list(first)}
SECOND GROUP. Your second and third hooks are the two of these that fit this exact picture best. Choose them by what this picture holds (something far away to rise from behind, a dark sky or a pale one, how much sky there is), not by their place in this list: in this group the order means nothing. If only one of them fits, give that one; if none fits, take your second and third hooks from the first group.
${list(more)}` : list(sky);
  // The camera. Until Dec 10 2026 the writer judged it from the stills and every pan was "none". The finishing now
  // follows a camera frame by frame (Dec 9), and the first customer's two slow pans each took a hook in a test (six
  // takes, docs/clipping-studio/HOOKS_AFTER.md "Panning clips tested"). So a pan that was MEASURED on the clip is said
  // here as a fact, and outdoors it is no longer a reason to refuse. Indoors nothing changes: the writer judges by eye,
  // as before (many hand-held clips it rightly accepts travel a tenth to a third of the width). Not measured, or
  // measured steady: the rule as it was.
  const byEye = `A hand-held camera that drifts a little is fine: good clips do. The scene is "none" only when the camera pans, turns or walks so far that the view is no longer the same one: a thing in the background (a roofline, a sign, a window, a door frame) that is in the first still has left the picture by the last, or has moved across more than about a third of the picture's width. Then it is "none" even when sky or a wall stays in view the whole time, because the effect cannot follow that.`;
  const cam = o.camera ?? null, pct = cam ? Math.round(cam.share * 100) : 0;
  const cameraRule = cam?.kind === "pans"
    ? `Before anything else, the camera. It has been measured over these three seconds: it pans or turns steadily, by about ${pct} % of the picture's ${cam.axis}.
- Outdoors that is fine: an outdoor effect follows a pan. Do not turn an outdoor clip down for the camera. It needs two things instead: open sky or real distance in view in EVERY still (see scene "sky" below; what lies under the sky changes as the camera turns), and one far thing (a light pole, a tall tree, a tower, a far roofline) that you can see in EVERY still. If no far thing stays in view from the first still to the last, the scene is "none": say that the camera turns away from its first view.
- Indoors, check the camera yourself. ${byEye}`
    : cam?.kind === "fast"
      ? `Before anything else, the camera. It has been measured over these three seconds: it swings fast through most of them.
- Outdoors the scene is "none": say that the camera moves too fast through the start of the clip for a hook to be fitted in.
- Indoors, check the camera yourself. ${byEye}`
      : `Before anything else, check the camera. ${byEye}`;
  const panRule = cam?.kind === "pans" ? `
- The camera pans: place every hook beside the far thing that stays in view in every still, and name that thing. Keep it clear of where any person is in ANY of the stills, because people cross the picture as the camera turns.` : "";
  // Dec 10 2026: a game's picture is judged like a filmed one. Until then "Gameplay" was scene "none", and with the
  // split screens that was 15 of the first 20 clips customers tried. With these exact words the real writer accepted 4
  // of 11 of the owner's GTA 6 clips and refused 7 for the ordinary reasons, and all 4 got a hook through the engine
  // and the finishing unchanged (clipping-studio-rnd/case-game, $2.56). HOOK_BRIEF in studio-clip-hook.ts counts this.
  const system = `You look at stills from the first three seconds of a short vertical video clip of real people (streamers, podcasters and the people around them). The clip may instead be footage of a video game: judge a game's picture exactly as you would a filmed one. Its world is the place, its characters are the people, its sky is the sky. The effect must belong to that game's own world and look, as if the game itself had drawn it. Keep every hook clear of what the game or the stream puts on the screen (a map, bars, numbers, button prompts, chat, a small window with the streamer's camera). A visual effect will add ONE thing to those seconds that nobody in the video notices, while the clip carries on as if nothing happened. Viewers should stop scrolling and comment "did nobody see that?".

What makes it work: it is something this camera could really have filmed. It is the right size, in the right place for this setting, it happens quietly in the background, and it is wrong enough that a viewer goes back to check whether they really saw it. Not an ordinary thing (a person simply walking past is nothing), and not a spectacle that fills the picture.

FIRST decide the scene. Look at all the stills.
${cameraRule}
- scene "sky": outdoors, with open sky or real distance (a skyline, a horizon, far buildings, far hills, or open sky) that stays in view across all the stills and takes up at least about a fifth of the picture. A plain dark night sky outdoors counts, even with nothing else in it. Buildings on the same street as the people are near, not distance: when near buildings and people fill the picture and the open sky is only a thin strip or a patch between them, the scene is "none".
${room.length ? `- scene "room": indoors, in a real room (a home, an office, a studio, a shop, a hall), where the background behind the people (walls, glass, doors, furniture, the back of the room) stays in view across all the stills and takes up at least about a sixth of the picture.
` : ""}${onPerson.length ? `- scene "person": one adult shows clearly from the chest up (indoors, outdoors or in a car) and stays in view, about the same size and in the same place, across all the stills, with free background beside or above their head and shoulder. Take it when the clip is not "sky" or "room", or when it is but no hooks are listed below for that scene. Only the kinds listed under scene "person" are used there.
` : ""}- scene "none": anything else. A screen recording that is not a game's world (a desktop, a web page, a board, a map, a menu) or a split screen; ${onPerson.length ? 'the inside of a car or people filling the frame with only a thin strip around them, unless it is scene "person";' : "the inside of a car; people filling the frame with only a thin strip around them;"} a view that changes completely between the stills (a cut, or a hard pan); a camera that pans or walks away from its view (see above); a real picture shown small as a band between blurred or black bars, taking up less than about half of the frame (a hook there is too small to see).
${room.length ? "An outdoor hook is never put on an indoor clip, and an indoor hook never on an outdoor clip. Choose only from the list under the scene you found." : onPerson.length ? "Choose only from the list under the scene you found." : 'On this run only the scene "sky" can be made: a clip that is indoors is scene "none".'}

Say why in one short sentence.

Then give the zone: the part of the picture where that sky or distance is${cam?.kind === "pans" ? " in every still" : ""}${room.length ? ' (scene "sky"), or where the free background of the room is (scene "room")' : ""}${onPerson.length ? `${room.length ? "," : ' (scene "sky"),'} or the free background beside the person's head and shoulder (scene "person")` : ""}, as fractions of the width and height (x0, y0 = top left; x1, y1 = bottom right).

Then write up to three hooks, each a different kind from the list for that scene, best fit first, each fitted to this exact picture and its light. Each list is in order, the hooks that work best first: when several fit this picture equally well, take the ones higher up.${sky.length ? `

Kinds for scene "sky" (each is big enough to see at a glance on a phone, far away in distance, and sits in ONE part of the far background; it never needs the sky, the weather or the light of the whole scene to change):
${skyList}` : ""}${behind.length ? `

Kinds for scene "room" (each happens BEHIND the people, never on them, never between them and the camera, and is the size it would really be at that spot):
${list(behind)}` : ""}${onPerson.length ? `

Kinds for scene "person", which happen TO one person in the clip (the only kinds that may touch anyone: one small, harmless thing comes in from outside the picture, touches one adult lightly from the side or from above, and leaves. It never crosses or covers a face, it never changes the person, their hair or their clothes, and it is the size it would really be):
${list(onPerson)}` : ""}

Leave a kind out when the picture does not hold what it needs (it says what it needs). If no kind on the list fits, give no hooks.

Rules for every hook:
- One or two plain sentences: what it is, where exactly it happens (name a real thing you can see: "behind the tall grey tower on the left"${room.length ? ', "around the wooden post behind his right shoulder", "on the pale wall above the sofa"' : ""}${onPerson.length ? ', "on the left shoulder of the man in the brown hoodie"' : ""}), how it moves, and how it ENDS.${panRule}
- Keep it clear of anything that sits on the screen and not in the scene: a chat column, words, a counter, a logo, a small inset picture. Never behind or beside those; place it in clear sky or clear background away from them.
- It is ONE thing. Never two things at once (a man and something he leads, a creature and its shadow).
- It must be over by two and a half seconds, and the picture must then look exactly as it did before, because the real video takes over at three seconds.${inner ? " A thing that is really in the picture (a plant, a door, a lamp, a frame, a screen) may never move, fall, break, open, switch on or change: only something that comes in and goes out again." : ""}
${inner ? `- Something that comes in comes from outside the picture, from behind a hard edge (a post, a door frame, a sofa back, the edge of the picture) or out of the dark. Never from behind a plant or anything soft.
` : ""}- Never write "glowing", "giant" (except for the kinds named so), "tiny", "faint", "subtle" or "brief".
- Any person or figure that appears is an adult, a stranger, never a child, and looks like nobody in particular. Do not name a character from a film, game or cartoon.

Never: anyone hurt, weapons aimed at people, anything sexual or humiliating, real people or brands, hate or political symbols, anything done to a child, ${onPerson.length ? "anything on or touching the people in the clip except the kinds listed as happening to one person" : "anything on or touching the people in the clip"}, and nothing that reads as a real attack (no plane or missile hitting a building, no shooting, no named landmark destroyed).

Titles are two to four words, plain. The sound is a short phrase describing the event's sound as it would be heard from where the camera is.`;
  const schema = { type: "object", additionalProperties: false, required: ["scene", "why", "zone", "ideas"], properties: {
    scene: { type: "string", enum: ["sky", ...(room.length ? ["room"] : []), ...(onPerson.length ? ["person"] : []), "none"] }, why: { type: "string" },
    zone: { type: "object", additionalProperties: false, required: ["x0", "y0", "x1", "y1"], properties: { x0: { type: "number" }, y0: { type: "number" }, x1: { type: "number" }, y1: { type: "number" } } },
    ideas: { type: "array", items: { type: "object", additionalProperties: false, required: ["kind", "title", "event", "sound"], properties: { kind: { type: "string", enum: allowed.length ? allowed : [...HOOK_KINDS] }, title: { type: "string" }, event: { type: "string" }, sound: { type: "string" } } } } } };
  return { system, schema, kinds: allowed };
}
