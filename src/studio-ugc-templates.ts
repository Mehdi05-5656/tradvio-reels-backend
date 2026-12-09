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
import { talkLookOf, talkSoundOf, type TalkBeat, type TalkLook, type TalkSound, type TalkVocab } from "./ugc-talk.js";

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

/** The hook (owner, Dec 7 2026: "a hook any length, ideally under 7 seconds"): from 1 s (less does not read) to 30 s
 *  (frames.max below), and creators are told the ideal. Nothing is refused for being over the ideal. */
export const HOOK_IDEAL_S = 7;
export const UGC_BUCKET = "studio-outputs";
const media = (id: string) => ({ screen: `ugc/${id}/screen.mp4`, guide: `ugc/${id}/guide.mp4`, example: `ugc/${id}/example.mp4`, example_poster: `ugc/${id}/example.jpg` });

export const UGC_TEMPLATES: UgcTemplateFull[] = [
  {
    id: "clipping_stopwatch",
    title: "Clips: stopwatch how-to",
    line: "You at your desk on top, the Clone8 Clips flow below, a stopwatch and step labels between. About 30 seconds.",
    size: { w: 1080, h: 1920 }, fps: 30,
    hook: { frames: { default: 131, min: 30, max: 900 }, video_box: { x: 0, y: 490, w: 1080, h: 950 }, caption: { cy: 367.5, pitch: 88, em: 82 } },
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

// ---------------------------------------------------------------------------------------------------
// Templates a skill's owner made (UGC Skills plan 2, docs/ugc-skills/PLAN2_SKILL_TEMPLATES.md). They live in
// studio_skill_templates and use the stopwatch layout above with their own screen recording, step labels, length and
// cues. Their id in a job or a cache key is "skill:<uuid>", so they never collide with Clone8's own.
// ---------------------------------------------------------------------------------------------------
export type SkillStep = { name: string; at: number };
export type SkillDirectionRow = { id: string; line: string; more: string | null; at: number | null; pic_key: string | null; must: boolean };
export type SkillTemplateRow = {
  id: string; skill_id: string; name: string; line: string; layout: "stopwatch" | "selfie" | "over_screen" | "talk"; state: "live" | "draft" | "removed"; position: number;
  /** the talking layout's own settings (TalkConfig); null for the others */ config?: TalkConfig | null;
  example_key: string | null; example_poster_key: string | null; example_seconds: number | null; hook_seconds: number | null;
  screen_key: string | null; guide_key: string | null; body_frames: number | null;
  steps: SkillStep[]; directions: SkillDirectionRow[]; reference_hooks: string[]; created_at?: string; updated_at?: string;
};
export const SKILL_TEMPLATE_PREFIX = "skill:";
export const skillTemplateId = (id: string) => `${SKILL_TEMPLATE_PREFIX}${id}`;
export const skillDir = (id: string) => `ugc/skills/${id}`;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The frames at which each label starts, for a body of `frames` frames (the last label runs to the end). */
export function stepFrames(steps: SkillStep[], frames: number, fps = 30): number[] {
  const at = steps.map((s) => Math.max(0, Math.min(frames - 1, Math.round(Number(s.at) * fps)))).sort((a, b) => a - b);
  const out: number[] = [];
  for (const f of at) if (!out.length || f > out[out.length - 1]) out.push(f);
  if (!out.length || out[0] !== 0) out.unshift(0);
  return [...out, frames];
}

/** A row as a full template on the stopwatch layout: what the quote, the line-up and the renderer read. */
export function templateFromRow(r: SkillTemplateRow): UgcTemplateFull | null {
  if (r.layout !== "stopwatch" || !r.screen_key || !r.body_frames) return null;
  const base = UGC_TEMPLATES[0], fps = base.fps, frames = r.body_frames;
  const steps = [...(r.steps ?? [])].sort((a, b) => a.at - b.at);
  const sf = stepFrames(steps, frames, fps);
  const names = steps.length ? steps.map((s) => s.name) : [""];
  // one label per start frame: when two steps fell on one frame, the later name wins
  const captions = sf.slice(0, -1).map((f) => { let n = ""; steps.forEach((s, i) => { if (Math.round(s.at * fps) <= f) n = names[i]; }); return n || names[0]; });
  const hookS = Number(r.hook_seconds) || 0;
  const cues: Cue[] = (r.directions ?? []).filter((d) => d.at != null && Number(d.at) >= hookS && Number(d.at) - hookS < frames / fps)
    .map((d) => ({ t: Math.round((Number(d.at) - hookS) * 100) / 100, cue: d.line.toUpperCase().slice(0, 24), say: d.more ?? d.line }))
    .sort((a, b) => a.t - b.t);
  return {
    ...base, id: skillTemplateId(r.id), title: r.name, line: r.line,
    body: { ...base.body, frames, step_frames: sf, captions },
    cues, reference_hooks: (r.reference_hooks ?? []).filter(Boolean), endings: [], keyword: "",
    guidance: { line: "", usual: [], tips: [] },
    media: { screen: r.screen_key, guide: r.guide_key ?? "", example: r.example_key ?? "", example_poster: r.example_poster_key ?? "" },
  };
}

// ---------------------------------------------------------------------------------------------------
// The talking layout (owner, Dec 8 2026, "Clipping style 2"): one take of the creator talking; the template is a list
// of moments (ugc-talk.ts TalkBeat), each with a short screen clip, kept in the row's `steps`, and its lines and
// spellings in `config`. Its clips live under ugc/skills/<id>/clips/.
// ---------------------------------------------------------------------------------------------------
export type TalkBeatRow = { id: string; name: string; say: string; keys: string[]; clip_key?: string | null; clip_w?: number; clip_h?: number; clip_s?: number; at?: number; end?: boolean };
export type TalkConfig = { /** the example's opening line: shown as the example, never to be copied */ open_line: string; close_line: string; vocab: TalkVocab; /** what the opening is for, shown while practising */ opening_say?: string; opening_seconds?: number; /** the look on the creator's picture: "night" (the default for this layout) or "none" */ look?: string; /** the sound on their voice: "headset" (the default) or "none" */ sound?: string };
export type TalkTemplate = { id: string; title: string; line: string; beats: TalkBeat[]; open_line: string; close_line: string; vocab: TalkVocab; opening_say: string; opening_seconds: number; /** the look on the creator's picture (null: as filmed) */ look: TalkLook | null; /** the sound on their voice (null: as recorded) */ sound: TalkSound | null;
  reference_hooks: string[]; media: { example: string; example_poster: string } };
/** A row as a talking template: its moments with their clips' storage keys as `src` (the caller signs them). */
export function talkFromRow(r: SkillTemplateRow): TalkTemplate | null {
  if (r.layout !== "talk") return null;
  const rows = (Array.isArray(r.steps) ? r.steps : []) as unknown as TalkBeatRow[], c = (r.config ?? {}) as Partial<TalkConfig>;
  const beats: TalkBeat[] = rows.filter((b) => b && b.id && Array.isArray(b.keys)).map((b) => ({ id: String(b.id), name: String(b.name ?? ""), say: String(b.say ?? ""), keys: b.keys.map(String), end: b.end === true, at: Number(b.at) || 0,
    clip: b.clip_key && Number(b.clip_w) > 0 && Number(b.clip_h) > 0 && Number(b.clip_s) > 0 ? { src: b.clip_key, w: Number(b.clip_w), h: Number(b.clip_h), seconds: Number(b.clip_s) } : null }));
  if (!beats.length) return null;
  const open = String(c.open_line ?? "");
  return { id: skillTemplateId(r.id), title: r.name, line: r.line, beats, open_line: open, close_line: String(c.close_line ?? ""), vocab: Array.isArray(c.vocab) ? c.vocab : [],
    opening_say: String(c.opening_say ?? ""), opening_seconds: Number(c.opening_seconds) || 0, look: c.look === "none" ? null : talkLookOf(c.look) ?? "night", sound: c.sound === "none" ? null : talkSoundOf(c.sound) ?? "headset",
    reference_hooks: [...new Set([open, ...(r.reference_hooks ?? [])].filter(Boolean))], media: { example: r.example_key ?? "", example_poster: r.example_poster_key ?? "" } };
}

type Db = { from: (t: string) => any };
/** A skill's talking template by "skill:<uuid>" (with its row), or null when that id is not one. */
export async function resolveTalk(sb: Db, id: unknown): Promise<{ tt: TalkTemplate; row: SkillTemplateRow } | null> {
  const s = String(id ?? "");
  if (!s.startsWith(SKILL_TEMPLATE_PREFIX)) return null;
  const uuid = s.slice(SKILL_TEMPLATE_PREFIX.length);
  if (!UUID_RE.test(uuid)) return null;
  const r = await sb.from("studio_skill_templates").select("*").eq("id", uuid).neq("state", "removed").maybeSingle();
  if (r.error) throw r.error;
  const tt = r.data ? talkFromRow(r.data as SkillTemplateRow) : null;
  return tt ? { tt, row: r.data as SkillTemplateRow } : null;
}
/** Clone8's template by its name, or a skill's template by "skill:<uuid>" (with its row, for who may use it). */
export async function resolveTemplate(sb: Db, id: unknown): Promise<{ tpl: UgcTemplateFull; row: SkillTemplateRow | null } | null> {
  const s = String(id ?? "");
  if (!s.startsWith(SKILL_TEMPLATE_PREFIX)) { const t = ugcTemplate(s); return t ? { tpl: t, row: null } : null; }
  const uuid = s.slice(SKILL_TEMPLATE_PREFIX.length);
  if (!UUID_RE.test(uuid)) return null;
  const r = await sb.from("studio_skill_templates").select("*").eq("id", uuid).neq("state", "removed").maybeSingle();
  if (r.error) throw r.error;
  if (!r.data) return null;
  const tpl = templateFromRow(r.data as SkillTemplateRow);
  return tpl ? { tpl, row: r.data as SkillTemplateRow } : null;
}

// ---------------------------------------------------------------------------------------------------
// Fitting a body take to the screen (owner, Dec 7 2026: "it should be smart"). The take's usable stretch (where the
// person is set up, ugc-span.ts) and whatever part of the guide is in it decide how the screen plays:
//   - lined up by the guide's sound: the screen plays in step; if the take covers only part of it (they started late
//     or stopped early), the video uses that part of the screen;
//   - a free take: from where they are set up; if it is shorter than the screen, the screen plays faster to fit, up to
//     SCREEN_FAST_MAX; shorter still is refused with what to do.
// ---------------------------------------------------------------------------------------------------
export const SCREEN_FAST_MAX = 1.5;
export const BODY_MIN_S = 10;
export type BodyFit = { start: number; rate: number; screen_from: number; screen_speed: number; frames: number; how: "synced" | "synced_part" | "free" | "free_fast"; note: string };
export type BodyLine = { ok: true; body_start_s: number; rate: number; covers: { from: number; to: number }; by: "both" | "countin" | "end" } | null;
const rr = (n: number) => Math.round(n * 100) / 100;
const s1 = (n: number) => `${n.toFixed(1)} s`;
export function fitBody(tpl: UgcTemplate, take: { seconds: number }, span: { from: number; to: number }, line: BodyLine): BodyFit | { error: string; why: string } {
  const fps = tpl.fps, B = tpl.body.frames / fps, minS = Math.min(B, Math.max(BODY_MIN_S, B * 0.4));
  if (line) {
    const s = line.body_start_s, r = line.rate || 1;
    const b0 = Math.max(0, line.covers.from, (span.from - s) / r), b1 = Math.min(B, line.covers.to, (span.to - s) / r);
    if (b1 - b0 >= minS) {
      const part = b0 > 0.05 || b1 < B - 0.05;
      const bits = [b0 > 0.05 ? `you came in ${s1(b0)} into the screen, so the video starts there` : "", b1 < B - 0.05 ? `you stopped ${s1(B - b1)} before its end, so it ends there` : ""].filter(Boolean);
      return { start: rr(s + b0 * r) , rate: r, screen_from: rr(b0), screen_speed: 1, frames: Math.round((b1 - b0) * fps), how: part ? "synced_part" : "synced",
        note: part ? `Lined up with the screen by the guide's sound; ${bits.join(" and ")}.` : "Lined up with the screen by the guide's sound." };
    }
  }
  const L = Math.max(0, Math.min(take.seconds, span.to) - Math.max(0, span.from));
  const trimmed = span.from > 0.5 || span.to < take.seconds - 0.5 ? " (the setting up and the stop are left out)" : "";
  if (L >= B - 0.02) return { start: rr(Math.max(0, span.from)), rate: 1, screen_from: 0, screen_speed: 1, frames: tpl.body.frames, how: "free", note: `Uses ${s1(B)} of you at the desk${trimmed}.` };
  if (L * SCREEN_FAST_MAX >= B && L >= 5) {
    const speed = Math.round((B / L) * 1000) / 1000;
    return { start: rr(Math.max(0, span.from)), rate: 1, screen_from: 0, screen_speed: speed, frames: Math.floor(L * fps), how: "free_fast", note: `${s1(L)} of you at the desk${trimmed}: the screen plays ${speed.toFixed(2)}× faster to fit.` };
  }
  return { error: "ugc_body_too_short", why: `This take has ${s1(L)} of you at the desk${trimmed}. This screen needs at least ${s1(Math.ceil((B / SCREEN_FAST_MAX) * 10) / 10)} (it can play up to ${SCREEN_FAST_MAX}× faster), or film with the guide and the take lines up by itself.` };
}
/** The template as this body plays it: the screen's part and speed, the labels moved with it. */
export function fitTemplate<T extends UgcTemplate>(tpl: T, fit: { screen_from?: number; screen_speed?: number; frames?: number } | null | undefined): T {
  if (!fit || !fit.frames) return tpl;
  const fps = tpl.fps, from = Number(fit.screen_from) || 0, speed = Number(fit.screen_speed) || 1, frames = Math.round(fit.frames);
  const sf = tpl.body.step_frames, caps = tpl.body.captions;
  const at = (f: number) => Math.round(((f / fps - from) / speed) * fps);
  const steps: number[] = [], labels: string[] = [];
  for (let i = 0; i < sf.length - 1; i++) {
    const a = Math.max(0, at(sf[i])), b = Math.min(frames, at(sf[i + 1]));
    if (b <= a) continue;
    if (steps.length && a <= steps[steps.length - 1]) continue;
    steps.push(a); labels.push(caps[i] ?? caps[caps.length - 1] ?? "");
  }
  if (!steps.length || steps[0] !== 0) { steps.unshift(0); labels.unshift(labels[0] ?? caps[0] ?? ""); }
  return { ...tpl, body: { ...tpl.body, frames, step_frames: [...steps, frames], captions: labels } };
}

/** The body's framing that puts the face about 40 % down the creator's box (owner, Dec 7 2026: an upright 4K take
 *  was cut through the middle and lost the top of the head). From the face height ugc-span.ts saw; null without one. */
export function faceFrame(faceY: number | null | undefined, src: { w: number; h: number }, slot: { w: number; h: number }): { cx: number; cy: number; zoom: number } | null {
  if (faceY == null || !(faceY > 0 && faceY < 1) || !(src.w > 0 && src.h > 0)) return null;
  const hf = Math.min(1, src.w / (slot.w / slot.h) / src.h); // the crop's height as a share of the frame's
  return { cx: 0.5, cy: Math.round(Math.min(1, Math.max(0, faceY + 0.1 * hf)) * 1000) / 1000, zoom: 1 };
}
