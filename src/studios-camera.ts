// Editing Studios: Move camera (an AI re-shoot of a range from a camera that travels). Engine: Seedance 2.5 video edit.
// Research: docs/editing-studios/CAMERA_ANGLE_RND.md. Round 1 asked for moves by name ("dolly in") and every engine
// made a flat 2D zoom of the picture (Ken Burns). Round 2 described the camera's PATH through the space and what that
// does to near and far things (things pass under the lens, surfaces turn, unseen parts come into view, focus changes),
// with timed beats and holds, and never the words zoom / closer / tighter: Seedance then moved through the space
// (flat-transform score 29-48 % while moving, Higgsfield's own demo 41-60 %). Every move below is written that way.
// `tested` marks the moves that passed parallax.py and a frame-by-frame look (Nov 30-Dec 1 2026: 11 of 12). pushin
// failed twice (a short push makes almost no parallax, so it reads as a picture zoom): the app does not offer it.

export type CameraAiMove = { id: string; name: string; group: "Travel" | "Orbit" | "Rise and fall" | "Style" | "Lens"; what: string; path: string; tested?: boolean; optical?: boolean };

/** What makes it a camera in the room, not a bigger picture (round 2's wording). */
export const REAL_CAMERA = "This is a real camera moving through 3D space, never an enlargement of the picture: near things slide across the frame faster than far things, surfaces turn to new angles, parts of the place that were outside the first frame come into view, and focus changes with distance.";
/** Where the take starts (Dec 1 2026): without it 8 of 11 moves began on another framing (Three moves at half size,
 *  dolly out 2.4x tighter), so the edit opened with a jump. With it, Three moves started at zoom 0.94 / 3 % shift. */
export const START_ON_ORIGINAL = "The first frame of the new video is exactly the first frame of this video: the same camera position, angle, framing and lens, nothing moved, cropped or added. The camera starts from there, completely still for the first instant, and only then begins to move.";
/** What must not change (every engine prompt that held kept these words). */
// "the light, the colours and the sky..." added Dec 1 2026: a demo take drifted a dusk sky from orange to purple
// mid-move, and orbits grew a warm haze (§8)
export const KEEP_SCENE = "Keep everything in the scene exactly the same: the people, their faces, hair, clothes, hands, their words, mouths and motion and its timing, every object and the place. The light, the colours and the sky stay exactly as they are in every frame, with no change in brightness, haze or tint. Only the camera moves. No new objects, people or text.";

export const CAMERA_AI_MOVES: CameraAiMove[] = [
  { id: "swing", name: "Three moves", group: "Travel", tested: true, what: "Swing to the side, back to centre, then in close",
    path: "a camera on a motion-control arm that physically travels through the place in three moves, each easing in and then settling still: over the first fifth of the clip it travels forward past the nearest objects and swings around to one side of the main person, so the foreground passes under the lens and slides out of the frame and the background turns to a new angle; it holds still for a moment; over the next fifth it swings back to face them straight on, closer than at the start; it holds; then it travels in to a close-up of the person and what they are doing, the background going soft; it holds to the end" },
  { id: "dollyin", name: "Dolly in", group: "Travel", tested: true, what: "The camera travels forward toward the person",
    path: "a camera on a dolly that physically travels forward through the place toward the main person over the whole clip, ending in a close-up of their face; as it travels, things at the edges of the frame slide out faster than the back wall, the walls and furniture behind them shift against them and against each other, and the background gets softer as the camera nears them" },
  { id: "dollyout", tested: true, name: "Dolly out", group: "Travel", what: "The camera travels back, showing more of the place",
    path: "a camera on a dolly that physically travels backward away from the main person over the whole clip, revealing more of the place around them; as it travels back, new objects and walls enter at the edges of the frame, near things pass in front of the lens and the person grows smaller against a background that comes into sharper focus" },
  { id: "pushin", name: "Slow push in", group: "Travel", what: "A slow, barely noticeable push toward the face",
    path: "a camera on a dolly that travels slowly but clearly forward toward the main person over the whole clip, about one metre, from the current framing to a medium close-up of their face and shoulders; the nearest objects slide out past the edges of the frame, the back wall shifts against them with real parallax and softens" },
  { id: "orbitleft", tested: true, name: "Orbit left", group: "Orbit", what: "The camera arcs around the person to the left",
    path: "a camera that physically arcs around the main person toward the left of the frame, about thirty degrees over the whole clip, always aimed at them, so we see them from a more side-on angle by the end and the background slides past behind them with real parallax" },
  { id: "orbitright", tested: true, name: "Orbit right", group: "Orbit", what: "The camera arcs around the person to the right",
    path: "a camera that physically arcs around the main person toward the right of the frame, about thirty degrees over the whole clip, always aimed at them, so we see them from a more side-on angle by the end and the background slides past behind them with real parallax" },
  { id: "craneup", tested: true, name: "Crane up", group: "Rise and fall", what: "The camera rises and tilts down to keep the person",
    path: "a camera on a crane that physically rises over the whole clip while tilting down to keep the main person in frame, so we look down on them by the end; the floor and the tops of tables and objects come into view and the background drops away behind them" },
  { id: "cranedown", tested: true, name: "Crane down", group: "Rise and fall", what: "The camera lowers and tilts up to keep the person",
    path: "a camera on a crane that physically lowers over the whole clip while tilting up to keep the main person in frame, so we look up at them by the end; near objects rise across the bottom of the frame and the ceiling and upper walls come into view" },
  { id: "dutchpush", tested: true, name: "Dutch angle push", group: "Style", what: "A push in while the horizon rolls into a tilt",
    path: "a camera that rolls clockwise around its own lens while it travels forward toward the main person: by the end the whole picture is tilted about twenty degrees, so the horizon, the table edges and the walls all run diagonally across the frame; the roll starts at once and keeps growing steadily, and the background shifts against them as the camera travels" },
  { id: "handheld", tested: true, name: "Handheld", group: "Style", what: "Operator drift and a little shake",
    path: "a handheld camera held by an operator standing near the main person: small natural drifts, sways and corrections in position and angle over the whole clip, with the background shifting slightly against them as the operator's body moves; no big moves" },
  { id: "fpv", tested: true, name: "FPV drone", group: "Style", what: "A fast swooping arc that passes close to the person",
    path: "a small FPV drone that flies through the place in one fast swooping curve: it comes in from further back, banks around the main person passing close to them, and ends facing them; objects rush past the lens with strong parallax and the horizon tilts with the banking" },
  { id: "crashin", tested: true, name: "Crash zoom in", group: "Lens", optical: true, what: "A fast, punchy lens zoom into the face, then a hold",
    path: "a camera that stays in place for the first fifth of the clip, then the lens zooms in very fast to a tight close-up of the main person's face in a fraction of a second and holds there to the end; the camera itself does not travel" },
];

export const cameraMove = (id: string) => CAMERA_AI_MOVES.find((m) => m.id === id) ?? null;

/** The words sent to the engine for a Move camera edit: a move from the list, or the person's own description of one
 *  (wrapped in the same recipe). Lens moves keep the camera in place, so they skip the travel paragraph. */
export function cameraPrompt(ask: string, hasText: boolean, opts: { firstFrame?: boolean } = {}): string {
  const m = cameraMove(ask.trim());
  const keep = KEEP_SCENE + (hasText ? " Any text on screen stays where it is." : "");
  // with the first frame passed as a reference picture the take opens on it (demo test Dec 1 2026: zoom 0.98, 1 % shift;
  // words alone gave 0.97 with a lantern added in front)
  const START = opts.firstFrame ? START_ON_ORIGINAL.replace("is exactly the first frame of this video:", "is exactly the reference picture, which is the first frame of this video:") : START_ON_ORIGINAL;
  if (m) return `${START} Then re-film this exact shot with ${m.path}. ${m.optical ? "" : REAL_CAMERA + " "}${keep}`;
  return `${START} Then re-film this exact shot with a real camera that physically travels: ${ask.trim().replace(/\.?$/, ".")} ${REAL_CAMERA} ${keep}`;
}
