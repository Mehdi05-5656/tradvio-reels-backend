// Shorts Studio, the formats (docs/shorts-studio/PLAN.md §3; owner's "Yes, build it", Dec 9 2026).
//
// A format is a camera genre or an animation genre, not a scene: it carries the look, the camera, the sound and the
// shape of the story, which is why one line from the person is enough. Our own names and our own recipes: nothing here
// is taken from another tool or channel, and no format is named after another company's product.
//
// Phase 1 has six. Each format is one record: what the card says, the lengths that suit it (never a free slider), what
// the writer is told, how the video prompt opens, what sound it carries, what it never shows, and the note the person
// gets when posting (docs/shorts-studio/RESEARCH.md §3: animated needs no AI label, realistic footage and an AI song do).

export type ShortsFormatId = "animated_story" | "sing_along" | "anime" | "security_camera" | "doorbell_camera" | "animal_moment"
  /** no format chosen: the person's own words decide the look (owner, Dec 10 2026: "they do not NEED to have a format/template selected") */ | "free";

export type ShortsFormat = {
  id: ShortsFormatId; name: string;
  /** the card's one line */ line: string;
  /** animated formats may show cartoon children and take saved characters; camera formats are realistic footage; with
   *  no format the look is whatever the person's words ask for */
  kind: "animated" | "camera" | "free";
  /** the lengths offered, in seconds; the first is the default */ lengths: number[];
  /** one continuous take, or a short story in hard-cut shots */ shots: "one" | "story";
  /** saved characters (a reference picture) make sense here */ characters: boolean;
  /** the fast engine may be offered at 8 s when no saved character is used (engine test Dec 9 2026: only where it was good) */ fast: boolean;
  /** what the person is told when posting */ label: "none" | "ai" | "ai_song" | "ai_if_real";
  /** our own overlay, drawn after the render (never by the model) */ overlay: "cctv" | "doorbell" | null;
  /** the standard engine is asked to think before it films (its own setting, same list price). Doorbell camera: without it
   *  the camera left its fixed view on 2 of 5 first takes; with it 6 of 6 daytime and 2 of 3 night takes held (Dec 10 2026,
   *  BAKEOFF section 7). The night line stays short: restating the camera in it put the camera in the wrong place twice. */ think?: boolean;
  /** the voices the clip should carry: none, a sung hook, one quiet reaction from behind the camera, or whatever the
   *  person's words ask for (no format: speech is not judged) */ speech: "none" | "sung" | "reaction" | "free";
  /** how the video prompt opens */ look: string;
  /** what the writer is told about this format */ recipe: string;
  /** what the writer is told instead for a Cartoon Channel show's scene, whose story follows the story rules
   *  (studio-shorts.ts, STORY_RULES; owner, Dec 11 2026). Absent: the format's own recipe. */ showRecipe?: string;
  /** what the sound should be when the writer gives none */ sound: string;
  /** ideas typed into the empty box, and what "Give me an idea" starts from */ ideas: string[];
};

export const SHORTS_FORMATS: ShortsFormat[] = [
  { id: "animated_story", name: "Animated story", line: "A tiny film: a hero, a helper and one big moment, in feature-film 3D.",
    kind: "animated", lengths: [15, 10], shots: "story", characters: true, fast: false, label: "none", overlay: null, speech: "none",
    look: "Feature-film quality 3D animation for young children: glossy, rounded shapes, big expressive eyes, soft warm light, saturated colours.",
    recipe: "A complete tiny story a small child can follow with the sound off: one hero, one helper with a single odd trait, one big harmless threat or problem. The threat is on screen, large, in the very first frame with the hero small. Then the helper arrives, then the rescue or the fix, then a sweet payoff; the last shot answers the first (the same place, the problem turned into something lovely). Calm pace: every shot at least two seconds. Nobody is hurt and nothing is scary for long.",
    showRecipe: "A gentle comedy scene for all ages in feature-film 3D, with the show's own characters: it must make a child laugh and an adult smile. Big readable faces and bodies, physical comedy, slapstick where nobody is hurt. Every shot at least a second and a half, so each action reads.",
    sound: "playful orchestral music, soft sound effects that match the action, happy giggles",
    ideas: ["A fox cub is building a snowman when a giant snowball rolls down the hill", "A little turtle is late for the beach party and a hermit crab offers a ride", "A baby dragon who can only blow bubbles saves the picnic from the rain"] },
  { id: "sing_along", name: "Sing-along", line: "A bright nursery-style clip with a short original song, every move on the beat.",
    kind: "animated", lengths: [8, 15], shots: "one", characters: true, fast: true, label: "ai_song", overlay: null, speech: "sung",
    look: "Bright 3D nursery-rhyme animation for toddlers: rounded shapes, pastel colours, a smiling sun in the sky.",
    recipe: "One continuous shot with a gentle drifting camera and no cuts. One cute character does one simple repeated action, and every repeat lands exactly on the beat of the music. A short ORIGINAL song is sung by a warm, friendly voice: two lines for 8 seconds, four lines for 15, simple words a toddler can copy, a rhyme at the end of each pair. Write the song yourself: never a known nursery rhyme, tune or lyric.",
    sound: "a cheerful original children's song with a simple clear melody",
    ideas: ["A duckling in blue rain boots jumps in puddles", "A sleepy bear counts stars before bed", "A little train says hello to every animal it passes"] },
  { id: "anime", name: "Anime", line: "One decisive moment in hand-drawn anime: the stare, the dash, the strike.",
    kind: "animated", lengths: [10, 15], shots: "story", characters: true, fast: false, label: "none", overlay: null, speech: "none",
    look: "Hand-drawn 2D Japanese anime: cel shading, bold line work, dramatic lighting, timed key poses.",
    recipe: "One decisive moment, not a whole plot: a wide shot that sets two sides against each other, a close-up of the eyes or the hand, one burst of action with speed lines and a single impact, then the still aftermath that shows who won. Adults or creatures only; no blood, no gore. The hero keeps one unmistakable look (hair, coat, colour) in every shot.",
    showRecipe: "Drama and action in hand-drawn anime, with the show's own characters: stares, dashes and strikes, tension that tightens with every beat, and a single striking image to end on. Adults or creatures only; no blood, no gore. Each character keeps its unmistakable look (hair, coat, colour) in every shot.",
    sound: "weather or wind, one deep drum hit on the impact, a clean ring of metal",
    ideas: ["A swordswoman with a white braid faces a shadow beast on a rainy rooftop", "A courier on a hoverboard outruns a storm to deliver one letter", "An old chef catches a falling tower of plates without looking up"] },
  { id: "security_camera", name: "Security camera", line: "A fixed camera, an ordinary place, and something that should not be on tape.",
    kind: "camera", lengths: [8, 10], shots: "one", characters: false, fast: false, label: "ai", overlay: "cctv", speech: "none",
    look: "Real security camera footage from a fixed camera mounted high in a corner. Slight wide-angle distortion, soft grain, a little compression noise.",
    recipe: "One continuous take and the camera never moves. An ordinary, quiet place (a backyard, a shop after closing, a garage, a kitchen at night); then one harmless, funny or impossible thing happens, clearly, in the middle of the frame, and plays out fully before the clip ends. Animals, objects or adults seen from a distance; never a child, never a crime, never an injury. Say whether it is night (black-and-white infrared night vision) or day (washed-out colour).",
    sound: "quiet room tone or night air, and only the sounds the action makes",
    ideas: ["A raccoon discovers the trampoline in the backyard at night", "The office chair rolls itself to the window to watch the rain", "Two cats hold a meeting on the kitchen counter at 3 AM"] },
  { id: "doorbell_camera", name: "Doorbell camera", line: "Something arrives on the porch, and the doorbell camera catches all of it.",
    kind: "camera", lengths: [8, 10], shots: "one", characters: false, fast: false, label: "ai", overlay: "doorbell", speech: "none", think: true,
    // the wording that held the camera still (Dec 9 2026: the shorter look drifted and lost the fisheye on one take of two;
    // this one held on its retake). The fixed things are named so the engine has something to keep in place.
    look: "Footage from a doorbell camera fixed to the wall beside a front door, seen from chest height, looking out and slightly down over a porch and a front path. The camera is locked off: the porch, the steps and the path stay in exactly the same place in every frame. Extreme wide-angle fisheye lens: straight lines bend at the edges and the corners are slightly dark. No door and no door frame in view. Slight compression noise.",
    recipe: "One continuous take and the camera never moves. Something walks, rolls or flies up the front path to the door, does one unexpected thing right in front of the lens (large in the frame because of the wide angle), and leaves or stays. Animals, objects, weather or adults only; never a child, never a break-in, never anyone hurt. Say whether it is night or day.",
    sound: "outdoor air, footsteps or paws on the path, only the sounds the visitor makes",
    ideas: ["A peacock walks up to the front door and fans its tail at the camera", "A delivery drone lowers a single cupcake onto the doormat", "A family of ducks stops at the door as if waiting to be let in"] },
  { id: "animal_moment", name: "Animal moment", line: "A wild animal caught doing something you would not believe, filmed on a phone.",
    kind: "camera", lengths: [8, 10], shots: "one", characters: false, fast: false, label: "ai", overlay: null, speech: "reaction",
    look: "Real handheld phone footage of wildlife, filmed from a distance and zoomed in: slightly shaky, natural light, true colours, a little zoom softness.",
    recipe: "One continuous handheld take. A real animal, in a real place it lives, does one surprising, charming thing that is physically possible for it, clearly and for long enough to enjoy. No people in the frame. Behind the camera one adult may whisper a single short amazed reaction (four words at most, for example \"no way\").",
    sound: "wind and birds, the animal's own sounds, the faint rustle of the person holding the phone",
    ideas: ["A sea otter cracks a clam on its belly and offers a piece to its friend", "A red panda slides down a snowy branch on purpose, twice", "An octopus carries two coconut halves across the sand like a suitcase"] },
];

/** A Short with no format chosen. Not one of the cards: the box works without one. The look, the shots and whether
 *  anyone speaks all come from the person's own words; the writer fills in what they left out. No drawn character (a
 *  drawn character needs a format's look); the person's own pictures are how something stays the same here. */
export const FREE_FORMAT: ShortsFormat = { id: "free", name: "Your own style", line: "No format: your words decide the look.",
  kind: "free", lengths: [8, 10, 15], shots: "story", characters: false, fast: false, label: "ai_if_real", overlay: null, speech: "free",
  look: "",
  recipe: "No format was chosen, so the person's own words decide everything: the look (animated or real footage, and which kind), the place, who is in it and what happens. Keep exactly what they asked for and fill in only what they left out, choosing what makes one clear, striking short video that works with the sound off. Use one continuous take when the idea is one moment, or a few shots with hard cuts when it is a small story. Someone may speak only when the idea asks for it: then write their exact words in quotes inside the shot, one short line at most per shot. Put the look into `look` as one sentence a video model can follow (for example \"Real handheld phone footage in daylight\" or \"Stop-motion clay animation with soft studio light\").",
  sound: "the natural sound of the scene",
  // (short enough to sit in three lines of the box on a phone)
  ideas: ["A paper boat sails down a rainy street like a nature documentary", "A clay chef flips a pancake so high it lands on the moon", "A golden retriever in sunglasses skateboards along the beach"] };

/** The format by its id. Nothing, an empty value or "free" is the Short with no format. */
export const formatOf = (id: unknown): ShortsFormat | null => (id == null || id === "" || id === "free" ? FREE_FORMAT : SHORTS_FORMATS.find((f) => f.id === id) ?? null);

/** What the person is told beside Download (inform, never block). */
export const LABEL_NOTE: Record<ShortsFormat["label"], string> = {
  none: "Clearly animated, so no AI label is needed when you post it.",
  ai: "This looks like real footage. Turn on the AI label when you post it on YouTube, TikTok or Instagram.",
  ai_song: "The song is AI-made. Turn on the AI label when you post it on YouTube or Instagram.",
  ai_if_real: "If it looks like real footage, turn on the AI label when you post it on YouTube, TikTok or Instagram.",
};

/** How many shots a story format gets at a length: a new framing about every three seconds, never under two. */
export function shotRange(f: ShortsFormat, seconds: number): [number, number] {
  if (f.kind === "free") return [1, seconds >= 15 ? 5 : seconds >= 10 ? 4 : 3]; // one take or a small story: the idea decides
  if (f.shots === "one") return [1, 1];
  // (30 s is a show's scene, Cartoon Channel Studio: a longer story, more shots)
  return seconds >= 30 ? [6, 8] : seconds >= 15 ? [4, 5] : seconds >= 10 ? [3, 4] : [2, 3];
}
