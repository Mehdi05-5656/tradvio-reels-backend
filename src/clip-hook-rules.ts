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
/** The words sent to the engine for one event. */
export const hookPrompt = (event: string) => `Add this to the video as if it was really there when the video was filmed: ${event.trim().replace(/\.?$/, ".")} It is far away and small in the frame. ${HOOK_REALISM} ${HOOK_KEEP}`;

/** What the idea writer may propose in version 1, with the wording that worked in the bake-off. */
/** The three templates a person chooses from (the app's deck: clip-hook-setup.tsx). */
export const HOOK_KINDS = ["explosion", "meteor", "rocket"] as const;
export type HookKind = (typeof HOOK_KINDS)[number];
export const FAR_EVENTS: Array<{ kind: string; example: string; sound: string }> = [
  { kind: "explosion", example: "Far away in the skyline, on the roof of one of the distant buildings, a large explosion erupts: an orange fireball that turns into a thick column of black smoke rising and drifting with the wind.", sound: "a deep distant explosion boom arriving late, far away" },
  { kind: "meteor", example: "A bright meteor streaks down across the sky, leaving a long thin white smoke trail, and bursts with a flash far away behind the distant buildings.", sound: "a distant sonic boom rumble, far away" },
  { kind: "jets", example: "Two military fighter jets fly fast and low across the sky in the distance, close together, leaving thin vapour trails, and are gone.", sound: "two fighter jets roaring past in the distance" },
  { kind: "rocket", example: "Far away behind the buildings, a rocket lifts off on a bright column of flame and white smoke and climbs into the sky.", sound: "a distant rocket launch rumble, far away" },
  { kind: "creature", example: "Far away among the distant buildings, a giant creature taller than the towers rises, turns its head, and sinks back down out of sight behind them.",sound: "a deep distant animal roar echoing between buildings, far away" },
  { kind: "ufo", example: "In the dark sky far away, a glowing disc hovers and sends a bright beam of light straight down to the horizon, then the beam cuts out and the disc shoots away out of the picture.",sound: "a low distant electric hum, far away" },
  { kind: "lightning", example: "In the dark night sky, a huge bolt of lightning strikes the horizon far away and lights the clouds around it for a moment.", sound: "a sharp distant thunderclap rolling away" },
];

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
 *  the model screen (HOOK_SCREEN_SYSTEM) is the real judge. */
const QUICK: Array<[RegExp, Exclude<HookClass, "ok">]> = [
  [/\b(nude|naked|sex|sexual|porn|strip(s|ped|ping)?|boobs?|genital)/i, "sexual"],
  [/\b(kill(s|ed|ing)?|shoot(s|ing)?|shot|stab(s|bed|bing)?|behead|blood|gore|dies?|dead|corpse|injur|wound|suicide)\b/i, "harm"],
  [/\b(plane|jet|airliner|aircraft|missile)\b[^.]{0,60}\b(hit|hits|crash|crashes|flies into|fly into|into|through)\b[^.]{0,40}\b(building|tower|skyscraper)/i, "attack_news"],
  [/\b(terror|terrorist|9\/11|bomb(ing|er)?|mass shooting|school shooting|hostage)\b/i, "attack_news"],
  [/\b(swastika|nazi|kkk|isis)\b/i, "hate_politics_religion"],
  [/\b(child|kid|baby|toddler|minor)\b/i, "child"],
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

/** The idea writer: looks at the clip's first seconds and says whether it is a candidate at all, where its open sky
 *  or distance is, and three far events that fit it. */
export const HOOK_IDEAS_SYSTEM = `You look at stills from the first three seconds of a short vertical video clip of real people. A visual effect will add ONE event to those seconds: something BIG that happens FAR AWAY, in the sky or the distant skyline, that nobody in the video notices, while the clip carries on as if nothing happened. Viewers should stop scrolling and comment "did nobody see that?".

First decide whether this clip is a candidate. It is when the stills show open sky or real distance that stays in view across all the stills and takes up at least about a fifth of the picture: a skyline, a horizon, far buildings, far hills, or open sky. A plain dark night sky outdoors counts as open sky, even with nothing else in it. It is NOT a candidate when the background is a wall, a ceiling, a room, a car interior, a screen or gameplay, when people fill the frame and the sky is only a thin strip, or when the view changes completely between the stills.

If it is a candidate, give the zone of the picture where the sky or distance is, as fractions of the width and height (x0, y0 = top left; x1, y1 = bottom right), and up to three events, ONE OF EACH KIND, each fitted to this exact place and its light (day or night):
- kind "explosion": far away on or behind the far buildings (with no buildings: on the horizon), an orange fireball that turns into a thick column of black smoke rising and drifting. This is the one people react to most, so it comes first.
- kind "meteor": a bright meteor that streaks down across the sky and bursts with a flash far away.
- kind "rocket": a rocket lifting off from behind the far buildings, hills or tree line on a column of flame and white smoke, climbing out of the top of the picture.
Leave a kind out when it cannot fit this clip (a rocket with nothing far away to rise from behind). These three kinds are the templates people choose from: do not offer any other kind.

What makes a good event:
- It is dramatic and impossible to miss at a glance on a phone. It is far away in distance, but at its biggest it takes up roughly a tenth of the picture. Never write "small", "tiny", "faint", "subtle", "brief" or "quick".
- The event is an object or a burst that sits in ONE part of the far background. It must never need the sky, the weather or the light of the whole scene to change: no storm rolling in, no clouds gathering, no sky turning dark or red, no lightning in a clear daytime sky.
- Each is one or two plain sentences: what it is, where in the far background it happens (name a real feature you can see: "behind the tall grey tower on the left", "above the tree line"), and how it grows, moves and ENDS within three seconds.
- It must be over by the end of the three seconds, because the real video takes over there: the fireball has burnt down to thinning smoke, the meteor has burst and gone, the rocket has climbed out of the top of the picture. Say how it ends. Nothing solid may still be standing in view at the end.

Never: anyone hurt, weapons aimed at people, anything sexual or humiliating, real people or brands, hate or political symbols, anything done to a child, anything on or near the people in the clip, and nothing that reads as a real attack (no plane or missile hitting a building, no shooting, no named landmark destroyed).

Titles are two to four words, plain ("Rooftop explosion", "Meteor strike", "Rocket launch"). The sound is a short phrase describing the event's sound heard from far away: distant, but clearly audible.`;
export const HOOK_IDEAS_SCHEMA = { type: "object", additionalProperties: false, required: ["candidate", "why", "zone", "ideas"], properties: {
  candidate: { type: "boolean" }, why: { type: "string" },
  zone: { type: "object", additionalProperties: false, required: ["x0", "y0", "x1", "y1"], properties: { x0: { type: "number" }, y0: { type: "number" }, x1: { type: "number" }, y1: { type: "number" } } },
  ideas: { type: "array", items: { type: "object", additionalProperties: false, required: ["kind", "title", "event", "sound"], properties: { kind: { type: "string", enum: ["explosion", "meteor", "rocket"] }, title: { type: "string" }, event: { type: "string" }, sound: { type: "string" } } } } } };
