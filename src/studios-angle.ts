// Editing Studios: Change angle (the range cut to a second camera: the same moment, filmed from another position).
// Higgsfield's Angles edit (owner's recording, Dec 1 2026) is a hard cut to a new view, the person still speaking in
// sync, the light and place unchanged; 16 named views (azimuth / elevation) and a shot size. Research:
// docs/editing-studios/CAMERA_ANGLE_RND.md §14. Bake-off Dec 1 2026 (riad + a selfie talking clip, Seedance 2.5 video
// edit 480p, 4 s):
//   - the view in words: a real new camera position in every test, the action and the lips kept in time (motion
//     cross-correlation lag 0.00 s on the selfie), the side right by the photographer's convention (a camera on the
//     person's left shows their left cheek);
//   - a still of the new view drawn first (Qwen Image Edit 2511 Multiple Angles, open weights; Seedream 5.0) and passed
//     as the first frame: Seedance followed it only for a 90-degree turn and otherwise stayed near the original view;
//   - Kling O3 with the still: an unchanged copy (as in Reshoot).
//   Round 2 (words only): back, top-down, over the shoulder, low and a wide shot size, all real views with the pour kept.
//   tested: 7 of 16 views plus close and wide sizes; the rest are the same wording on the other side.
// So the view goes in words. The original's first frame is NOT passed (Move camera does: it must start on the original
// view; an angle must not).

export type ShotSize = "wide" | "default" | "close";
export type AngleView = { id: string; name: string; group: "Around" | "Above and below" | "Behind"; az: number; el: number; words: string; tested?: boolean };

/** The 16 views (Higgsfield's catalog positions), each said as where the camera now stands. */
export const ANGLE_VIEWS: AngleView[] = [
  { id: "front", name: "Front", group: "Around", az: 0, el: 0, words: "straight in front of the person at eye level, facing them head-on" },
  { id: "34left", name: "¾ left", group: "Around", az: 315, el: 0, tested: true, words: "moved round about 45 degrees to the person's left side at eye level, so their face is seen in three-quarter view" },
  { id: "34right", name: "¾ right", group: "Around", az: 45, el: 0, words: "moved round about 45 degrees to the person's right side at eye level, so their face is seen in three-quarter view" },
  { id: "profileleft", name: "Profile left", group: "Around", az: 270, el: 0, tested: true, words: "moved round 90 degrees to the person's left side at eye level, so the person is seen in profile" },
  { id: "profileright", name: "Profile right", group: "Around", az: 90, el: 0, words: "moved round 90 degrees to the person's right side at eye level, so the person is seen in profile" },
  { id: "low", tested: true, name: "Low", group: "Above and below", az: 0, el: -25, words: "moved down low in front of the person, below chest height, looking up at them" },
  { id: "high", name: "High", group: "Above and below", az: 0, el: 45, words: "raised high in front of the person, above their head, looking down at them" },
  { id: "topdown", tested: true, name: "Top-down", group: "Above and below", az: 0, el: 90, words: "straight above the person, looking directly down at them and what is around them" },
  { id: "high34left", name: "High ¾ left", group: "Above and below", az: 315, el: 30, words: "moved round about 45 degrees to the person's left side and up above their head, looking down at them" },
  { id: "high34right", name: "High ¾ right", group: "Above and below", az: 45, el: 30, tested: true, words: "moved round about 45 degrees to the person's right side and up above their head, looking down at them" },
  { id: "low34left", name: "Low ¾ left", group: "Above and below", az: 315, el: -20, words: "moved round about 45 degrees to the person's left side and down low, looking up at them" },
  { id: "low34right", name: "Low ¾ right", group: "Above and below", az: 45, el: -20, words: "moved round about 45 degrees to the person's right side and down low, looking up at them" },
  { id: "back", tested: true, name: "Back", group: "Behind", az: 180, el: 0, words: "moved round 180 degrees to behind the person at eye level, so they are seen from the back with what is in front of them beyond" },
  { id: "otsright", tested: true, name: "Over the shoulder right", group: "Behind", az: 150, el: 10, words: "behind the person's right shoulder, a little above it, looking past the shoulder at what is in front of them" },
  { id: "otsleft", name: "Over the shoulder left", group: "Behind", az: 210, el: 10, words: "behind the person's left shoulder, a little above it, looking past the shoulder at what is in front of them" },
  { id: "rear34right", name: "Rear ¾ right", group: "Behind", az: 135, el: 0, words: "moved round about 135 degrees to behind the person's right side at eye level, so they are seen from behind and the side" },
];
export const angleView = (id: string) => ANGLE_VIEWS.find((v) => v.id === id) ?? null;

const SIZE: Record<ShotSize, string> = {
  wide: "It is a wide shot: the whole person and much more of the place around them.",
  default: "The person is framed about as large as in the original.",
  close: "It is a close-up: the camera is much closer, framing the head and shoulders.",
};
/** What must stay: everything but where the camera stands (Reshoot's words that held the lips in time). */
export const KEEP_ANGLE = "Keep the person's face, hair, body and clothes exactly the same, and their lip movements, mouth shapes, words, expressions, gestures and head movements in exactly the same timing as the source. The place, every object and the light and colours stay the same. Only the camera position changes. No new objects, people or text.";

/** A cut to a second camera: the person keeps talking to the camera they were filmed by and never looks into the new
 *  one (owner, Dec 3 2026: "the side angle with no eye contact, in sync with the original"). Without it the person turned
 *  to the new lens; with it a ¾ view looked past the lens for the whole clip (fix3 a3, lips r 0.84 at one frame). */
export const SECOND_CAMERA = "This is a second camera the person does not know about. They keep talking to the main camera, which stays where the original camera was, exactly as in the source: their face and eyes stay aimed at that main camera, past this second camera, never into its lens, for the whole clip.";
/** With the side named, the eyes held off the lens every time (2 of 2; without it 1 of 2 drifted to the lens). */
export function secondCamera(v: AngleView | null): string {
  if (!v) return SECOND_CAMERA;
  const s = Math.sin((v.az * Math.PI) / 180);
  if (Math.abs(s) < 0.3 || v.el >= 80 || (v.az > 90 && v.az < 270)) return SECOND_CAMERA; // straight on, above, or behind
  const edge = s > 0 ? "right" : "left";
  return `This is a second camera the person does not know about. They keep talking to the main camera, which stays where the original camera was, exactly as in the source: in this new picture their face and their eyes point toward the ${edge} edge of the frame, past this second camera, and they never look into its lens, for the whole clip.`;
}

/** Which way the face points in the new picture. The side in words alone flipped once in four left views (the hover
 *  clip, Dec 1 2026): the person's left is the picture's right, and the engine sometimes took "left" as the picture's.
 *  A camera on the person's left sees their left cheek, so they face the LEFT edge of the frame (and the reverse). */
export function facing(v: AngleView): string {
  const s = Math.sin((v.az * Math.PI) / 180); // > 0: the camera is on their right
  if (Math.abs(s) < 0.3 || v.el >= 80) return "";
  const edge = s > 0 ? "right" : "left";
  return v.az > 90 && v.az < 270
    ? ` In the new picture we see them from behind, turned toward the ${edge === "left" ? "right" : "left"} edge of the frame.`
    : ` In the new picture their face points toward the ${edge === "left" ? "left" : "right"} edge of the frame, and we see their ${edge === "left" ? "left" : "right"} cheek.`;
}
/** The ask is "<view>" or "<view>:<size>" (from the grid), else the person's own words for the view. */
export function parseAngleAsk(ask: string): { view: AngleView | null; size: ShotSize; words: string } {
  const [id, size] = ask.trim().split(":");
  const v = angleView(id);
  const s: ShotSize = size === "wide" || size === "close" ? size : "default";
  return v ? { view: v, size: s, words: v.words } : { view: null, size: "default", words: ask.trim() };
}

export function anglePrompt(ask: string, hasText: boolean): string {
  const a = parseAngleAsk(ask);
  const where = a.view ? `The camera ${a.words.startsWith("moved") ? "has" : "is"} ${a.words}.${facing(a.view)}` : `The new camera position: ${a.words.replace(/\.?$/, ".")}`;
  const second = a.view?.id === "front" ? "" : secondCamera(a.view);
  return `Re-film this exact clip from a new camera angle. ${where} ${SIZE[a.size]} The camera stays still in that new position for the whole clip. ${second} ${KEEP_ANGLE}${hasText ? " Any text on screen stays as it is." : ""}`.replace(/\s+/g, " ").trim();
}
