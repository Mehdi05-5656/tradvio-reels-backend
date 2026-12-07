// Clone8 Studio: UGC Skills, the templates by Clone8 (docs/ugc-skills/PLAN.md section 2).
//
// A template is one video recipe: the layout, the screen recording and its step labels, the cues a creator may film
// along with, and broad guidance on the setting. The numbers of "clipping_stopwatch" are read from the UGC thread's
// frozen style (ugc-lab/remix/styles/justine-clipping: layout, step frames, captions) and from
// ugc-lab/ugc-skills/phase1/skill/clipping_stopwatch.json (cues). Its media (the cut screen recording, the guide video,
// the example) is in the private bucket under ugc/<template>/, put there by scripts/ugc-seed.mjs.
//
// Guidance is advice, never a rule (owner, Dec 7 2026: "not too strict on instructions ... very broad. Not trying to
// put them in a box"): nothing is refused for not following it.
import type { UgcTemplate } from "./ugc-compose.js";

export type Cue = { t: number; cue: string; say: string };
export type Guidance = {
  /** one line under the heading */
  line: string;
  /** the usual answers for this template, each with a short why; shown as "usually yes", never enforced */
  usual: Array<{ id: "seated" | "computer_in_frame" | "looking_at_screen" | "pretend_typing"; label: string; usually: boolean; note: string }>;
  /** broad tips, at most a handful */
  tips: string[];
};
export type UgcTemplateFull = UgcTemplate & {
  cues: Cue[];
  guidance: Guidance;
  /** hooks a creator may look at and must not copy; the originality check compares against these */
  reference_hooks: string[];
  /** suggestions for the ending line; {n} is the number shown */
  endings: string[];
  keyword: string;
  media: { screen: string; guide: string; example: string; example_poster: string };
};

export const UGC_BUCKET = "studio-outputs";
const media = (id: string) => ({ screen: `ugc/${id}/screen.mp4`, guide: `ugc/${id}/guide.mp4`, example: `ugc/${id}/example.mp4`, example_poster: `ugc/${id}/example.jpg` });

export const UGC_TEMPLATES: UgcTemplateFull[] = [
  {
    id: "clipping_stopwatch",
    title: "Clips: stopwatch how-to",
    line: "You at your desk on top, the Clone8 Clips flow below, a stopwatch and step labels between. About 30 seconds.",
    size: { w: 1080, h: 1920 }, fps: 30,
    hook: { frames: { default: 131, min: 60, max: 240 }, video_box: { x: 0, y: 490, w: 1080, h: 950 }, caption: { cy: 367.5, pitch: 88, em: 82 } },
    body: {
      frames: 793,
      creator_box: { x: 0, y: 0, w: 1080, h: 848 },
      timer_box: { x: 324, y: 738, w: 432, h: 110 },
      caption_band: { y: 848, h: 224 },
      screen_box: { x: 0, y: 1072, w: 1080, h: 848 },
      step_frames: [0, 90, 180, 252, 296, 334, 424, 549, 647, 711, 793],
      captions: [
        "Step 1: Open YouTube|& search a streamer", "Step 2: Pick a long stream", "Step 3: Copy the video link", "Step 4: Google \"clone8.io\"",
        "Step 5: Open Clips", "Step 6: Paste the link", "Step 7: Pick how many clips", "Step 8: Hit Find clips", "Step 9: LET IT COOK",
        "5 viral clips from one stream|(comment \"CLIPS\" for the link)",
      ],
    },
    guide: { lead_s: 5, countin_s: 4, tail_s: 2.6, end_marker_after_s: 0.7 },
    cues: [
      { t: 0.0, cue: "TYPE", say: "Type a search" }, { t: 3.0, cue: "WATCH", say: "Scroll, click a video. Hand on the mouse" },
      { t: 8.4, cue: "TYPE", say: "Type a few letters" }, { t: 9.9, cue: "WATCH", say: "Look at the screen, click once" },
      { t: 13.1, cue: "TYPE", say: "Tap two keys (paste)" }, { t: 14.1, cue: "WATCH", say: "Pick a setting. Hand on the mouse" },
      { t: 18.3, cue: "CLICK", say: "One big click. Lean in" }, { t: 18.8, cue: "WAIT", say: "Hand on your chin. Wait" },
      { t: 21.6, cue: "SIP", say: "Take a sip" }, { t: 23.7, cue: "REACT", say: "Look impressed at the screen" },
      { t: 25.5, cue: "THUMBS UP", say: "Thumbs up to the camera" },
    ],
    guidance: {
      line: "Film it the way you would really sit and work. The example shows the feel, not a script.",
      usual: [
        { id: "seated", label: "Sitting down, in a room", usually: true, note: "A desk, a bed, a sofa. Anywhere you would open a laptop." },
        { id: "computer_in_frame", label: "Computer in frame", usually: true, note: "Even just its edge or its glow. It tells people you are doing the thing." },
        { id: "looking_at_screen", label: "Looking at the screen", usually: true, note: "Most of the time. Look at the camera for your hook and at the very end." },
        { id: "pretend_typing", label: "Pretend typing", usually: true, note: "Type when the screen types, hand on the mouse when it browses. Close is fine." },
      ],
      tips: [
        "Phone on its side or upright, both work. Keep your face and hands in the picture.",
        "Your own room, your own outfit, your own energy. Look at the example for where to sit and where to look.",
        "The hook is yours: say it your way. Never another creator's line.",
      ],
    },
    reference_hooks: [
      "How to make $5k-10k / month clipping streams", "How I make $5k-10k / month clipping streams", "How to make $5k-10k a month clipping streamers",
      "The $5k-10k / month clipping method", "Making $5k-10k / month clipping streams like this", "How to make $5k-10k / month clipping on YouTube",
    ],
    endings: [
      "{n} viral clips from one stream|(comment \"CLIPS\" for the link)", "{n} clips ready to post|(comment \"CLIPS\" for the link)",
      "One stream, {n} viral clips|(comment \"CLIPS\" for the link)", "{n} clips, zero editing|(comment \"CLIPS\" for the link)",
      "{n} posts from one stream|(comment \"CLIPS\" for the link)",
    ],
    keyword: "CLIPS",
    media: media("clipping_stopwatch"),
  },
];
export const ugcTemplate = (id: unknown): UgcTemplateFull | null => UGC_TEMPLATES.find((t) => t.id === id) ?? null;
export const bodySeconds = (t: UgcTemplate) => t.body.frames / t.fps;
