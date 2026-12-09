// Clone8 Studio: UGC Skills, plan 2 (docs/ugc-skills/PLAN2_SKILL_TEMPLATES.md). A skill its owner gives templates.
//
// Owner, Dec 7 2026: "this is going to work under a skill someone makes (i.e. me ... I attach my templates for the
// skill and users (my UGC creators) can select a template, and from there there can be directional steps that the
// skill owner can set for it properly)". The owner approved the screens in the preview the same night ("Looks good,
// build it").
//
// The owner, on their skill's page:
//   - saves templates: the example creators copy, the screen recording (cut here to the layout's screen box), the step
//     names over it, and directions if they want them (a line, an optional second line, a moment, a picture, Tip or
//     Must). Saving cuts the screen, builds the guide video creators can film along with (the directions' moments are
//     its cues), cuts the directions' pictures and hears the example's own hook line (so creators say theirs);
//   - asks for suggested directions (Claude looks at eight frames and the words of the example);
//   - makes an invite link and says who pays (the owner, within a monthly limit per creator, or each creator).
// A creator, invited by link, opens the skill, picks a template, drops their takes and makes the video. The video is a
// normal ugc_video job (studio-ugc.ts renders it); when the owner pays, studio_create_skill_job charges the owner's
// wallet (migration 20261219000000).
//
// Off with UGC Skills itself (STUDIO_UGC_ENABLED). Making templates is for Clone8's admins until STUDIO_UGC_OPEN=true;
// a creator only needs the invite.
import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Express, Request, Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { claudeBody } from "./claude-body.js";
import { assFilter, docWords, wordsFor } from "./studio-caption-video.js";
import { ffmpeg } from "./studio-clips.js";
import { recordEvent } from "./studio-events.js";
import { logClaudeCost } from "./studio-pricing.js";
import { hookExamplesOf, probeTake, quoteUgc, skillRole, takeStrip, ugcCredits, ugcEnabled, ugcOpen, UgcError, type UgcDeps } from "./studio-ugc.js";
import { HOOK_IDEAL_S, skillDir, skillTemplateId, talkFromRow, templateFromRow, UGC_BUCKET, UGC_TEMPLATES, type SkillDirectionRow, type SkillStep, type SkillTemplateRow } from "./studio-ugc-templates.js";
import { HOOK_TEXT, UGC_FONTS } from "./ugc-compose.js";
import { TALK, TALK_LOOKS } from "./ugc-talk.js";
import { chirp, countin } from "./ugc-sync.js";

type Env = Record<string, string | undefined>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const SKILL_UGC = {
  screen_min_s: 8, screen_max_s: 90, example_max_s: 180, directions: 12, steps: 14,
  line: 60, more: 140, name: 40, tline: 90, step_name: 60, pic_bytes: 120_000, invite_days: 7, invite_uses: 100,
} as const;
export const SUGGEST_MODEL = "claude-haiku-5-5";
const round2 = (n: number) => Math.round(n * 100) / 100;
const clean = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u001f{}\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const run = (bin: string, args: string[], timeoutMs: number, maxBuffer = 8 << 20) => new Promise<Buffer>((resolve, reject) => {
  execFile(bin, args, { encoding: "buffer", maxBuffer, timeout: timeoutMs }, (err, stdout) => (err ? reject(err) : resolve(stdout as Buffer)));
});
const netIn = (url: string) => (/^https?:/.test(url) ? ["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5", "-rw_timeout", "30000000"] : []);

export type SkillUgcDeps = UgcDeps & {
  /** the media work, swappable in tests */
  prepExample?: (url: string, video: string, poster: string) => Promise<number>;
  prepScreen?: (url: string, from: number, to: number, out: string) => Promise<number>;
  buildGuide?: (screen: string, row: SkillTemplateRow, out: string, env: Env) => Promise<void>;
  frame?: (url: string, at: number) => Promise<Buffer | null>;
  fetch?: typeof fetch;
};

// ---------------------------------------------------------------------------------------------------
// Media: the example, the screen, the guide, a picture of a moment
// ---------------------------------------------------------------------------------------------------
/** The example as the page plays it (H.264, at most 720 wide, sound kept) and its poster. Returns its length. */
export async function prepExample(url: string, video: string, poster: string): Promise<number> {
  await ffmpeg(["-v", "error", "-nostdin", "-y", ...netIn(url), "-t", String(SKILL_UGC.example_max_s), "-i", url, "-vf", "scale='min(720,iw)':-2:flags=lanczos,setsar=1,fps=30",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", video], { timeoutMs: 6 * 60_000 });
  await ffmpeg(["-v", "error", "-nostdin", "-y", "-ss", "0.5", "-i", video, "-frames:v", "1", "-vf", "scale=540:-2", "-q:v", "4", poster], { timeoutMs: 60_000 });
  return (await probeTake(video)).seconds;
}
/** The stretch of the screen recording that plays, filling the layout's screen box (cropped, never stretched), 30 fps,
 *  no sound. Returns its length. */
export async function prepScreen(url: string, from: number, to: number, out: string): Promise<number> {
  const b = UGC_TEMPLATES[0].body.screen_box;
  await ffmpeg(["-v", "error", "-nostdin", "-y", ...netIn(url), "-ss", from.toFixed(3), "-t", (to - from).toFixed(3), "-i", url,
    "-vf", `fps=30,scale=${b.w}:${b.h}:force_original_aspect_ratio=increase:flags=lanczos,crop=${b.w}:${b.h},setsar=1`,
    "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-movflags", "+faststart", out], { timeoutMs: 6 * 60_000 });
  return (await probeTake(out)).seconds;
}

/** A WAV file (16-bit, mono) from samples in -1..1. */
export function wav(x: Float64Array, sr: number): Buffer {
  const b = Buffer.alloc(44 + x.length * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + x.length * 2, 4); b.write("WAVE", 8); b.write("fmt ", 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write("data", 36); b.writeUInt32LE(x.length * 2, 40);
  for (let i = 0; i < x.length; i++) b.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(x[i] * 32767))), 44 + i * 2);
  return b;
}
/** The guide's sound, the same layout the line-up listens for (ugc-sync.ts): silence, the count-in (a rising sweep
 *  and three notes), silence through the whole body (the creator's own sound stays clean), the falling sweep after it. */
export function guideSound(bodyS: number, sr = 48000): { x: Float64Array; body0: number; total: number } {
  const g = UGC_TEMPLATES[0].guide, body0 = g.lead_s + g.countin_s, endM = body0 + bodyS + g.end_marker_after_s, total = body0 + bodyS + g.tail_s;
  const x = new Float64Array(Math.ceil(total * sr));
  const add = (at: number, s: Float64Array) => { const i0 = Math.floor(at * sr); for (let i = 0; i < s.length && i0 + i < x.length; i++) x[i0 + i] += 0.7 * s[i]; };
  add(g.lead_s, countin(sr, g.countin_s)); add(endM, chirp(sr, false));
  return { x, body0, total };
}
const assTime = (s: number) => { const cs = Math.max(0, Math.round(s * 100)); return `${Math.floor(cs / 360000)}:${String(Math.floor(cs / 6000) % 60).padStart(2, "0")}:${String(Math.floor(cs / 100) % 60).padStart(2, "0")}.${String(cs % 100).padStart(2, "0")}`; };
const assText = (s: string) => s.replace(/[{}\\]/g, "").replace(/\n/g, "\\N");
/** The guide video, 1920 x 1080: the screen on the left at its final timing, on the right what to do now and next.
 *  Before it, "start filming" and the count-in; after it, "done". */
export function guideAss(row: SkillTemplateRow, bodyS: number): string {
  const tpl = templateFromRow(row)!, g = UGC_TEMPLATES[0].guide, body0 = g.lead_s + g.countin_s, end = body0 + bodyS;
  const f = UGC_FONTS.label.name, ev: string[] = [];
  const line = (a: number, b: number, style: string, text: string) => ev.push(`Dialogue: 0,${assTime(a)},${assTime(b)},${style},,0,0,0,,${assText(text)}`);
  line(0, g.lead_s, "Mid", "Start filming on your phone now.\nSound on. It counts you in.");
  [3, 2, 1].forEach((n, k) => line(g.lead_s + k + 1, g.lead_s + k + 2, "Big", String(n)));
  const cues = tpl.cues.length ? tpl.cues : [{ t: 0, cue: "GO", say: "Do it the way the example does" }];
  if (cues[0].t > 0.3) line(body0, body0 + cues[0].t, "Next", `NEXT  ${cues[0].cue}`);
  cues.forEach((c, i) => {
    const a = body0 + c.t, b = i + 1 < cues.length ? body0 + cues[i + 1].t : end;
    if (b <= a) return;
    line(a, b, "Now", c.cue); line(a, b, "Say", c.say);
    if (i + 1 < cues.length) line(a, b, "Next", `NEXT  ${cues[i + 1].cue}`);
  });
  line(end, end + g.tail_s, "Mid", "Done. Keep filming a moment, then stop.");
  return ["[Script Info]", "ScriptType: v4.00+", "PlayResX: 1920", "PlayResY: 1080", "WrapStyle: 0", "ScaledBorderAndShadow: yes", "",
    "[V4+ Styles]", "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Big,${f},360,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1`,
    `Style: Mid,${f},64,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,80,80,0,1`,
    `Style: Now,${f},96,&H00C9F25E,&H00C9F25E,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,8,1415,40,330,1`,
    `Style: Say,${f},40,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,8,1415,40,470,1`,
    `Style: Next,${f},34,&H00909090,&H00909090,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,2,1415,40,120,1`, "",
    "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text", ...ev, ""].join("\n");
}
export async function buildGuide(screen: string, row: SkillTemplateRow, out: string, env: Env): Promise<void> {
  const bodyS = Number(row.body_frames) / 30, snd = guideSound(bodyS), dir = await mkdtemp(join(tmpdir(), "studio-guide-"));
  try {
    const a = join(dir, "guide.wav"), s = join(dir, "guide.ass");
    await writeFile(a, wav(snd.x, 48000)); await writeFile(s, guideAss(row, bodyS));
    const sw = Math.round(1080 * 1080 / 848);
    await ffmpeg(["-v", "error", "-nostdin", "-y", "-f", "lavfi", "-i", `color=black:s=1920x1080:r=30:d=${snd.total.toFixed(3)}`, "-i", screen, "-i", a,
      "-filter_complex", `[1:v]fps=30,scale=${sw}:1080:flags=lanczos,setsar=1,setpts=PTS-STARTPTS+${snd.body0}/TB[s];[0:v][s]overlay=0:0:eof_action=pass,${assFilter(s, env)},format=yuv420p[v]`,
      "-map", "[v]", "-map", "2:a", "-t", snd.total.toFixed(3), "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-movflags", "+faststart", out], { timeoutMs: 6 * 60_000 });
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}
/** A square picture of a moment: the top of the frame, where the creator is in these layouts (180 x 180, JPEG). */
export async function frameAt(url: string, at: number): Promise<Buffer | null> {
  try {
    return await run("ffmpeg", ["-v", "error", "-nostdin", ...netIn(url), "-ss", Math.max(0, at).toFixed(2), "-i", url, "-frames:v", "1",
      "-vf", "crop='min(iw,ih*0.45)':'min(iw,ih*0.45)':'(iw-min(iw,ih*0.45))/2':0,scale=180:180,setsar=1,format=yuvj420p", "-q:v", "5", "-f", "image2pipe", "-c:v", "mjpeg", "-"], 60_000, 1 << 20);
  } catch { return null; }
}
const dataUrl = (jpg: Buffer) => `data:image/jpeg;base64,${jpg.toString("base64")}`;
const fromDataUrl = (v: unknown): Buffer | null => {
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(v ?? ""));
  if (!m) return null;
  const b = Buffer.from(m[1], "base64");
  return b.length > 100 && b.length <= SKILL_UGC.pic_bytes && b[0] === 0xff && b[1] === 0xd8 ? b : null;
};

// ---------------------------------------------------------------------------------------------------
// Suggested directions: Claude looks at the example
// ---------------------------------------------------------------------------------------------------
const SUGGEST_SYSTEM = `You help a brand brief the creators who will film themselves copying an example video (UGC).
You see eight frames of the example, left to right in time, and what is said with times.
Write 3 to 5 directions a creator reads before filming: the setting, where to look, what the hands do, a gesture at a
moment. Each is advice, plain and short, in the second person. Never the words to say: the creator's hook is their own.
Never a person's name, a brand or a place. "at" is the second in the example where it shows best.`;
const SUGGEST_SCHEMA = { type: "object", additionalProperties: false, required: ["directions"], properties: { directions: { type: "array", items: {
  type: "object", additionalProperties: false, required: ["line", "more", "at"],
  properties: { line: { type: "string" }, more: { type: "string" }, at: { type: "number" } } } } } };
export async function suggestDirections(input: { strip: Buffer; seconds: number; words: Array<{ text: string; start: number }> }, u: string | null, deps: SkillUgcDeps): Promise<Array<{ line: string; more: string | null; at: number }>> {
  const env = deps.env ?? process.env, key = env.ANTHROPIC_API_KEY;
  if (!key) throw new UgcError("suggest_unavailable", "Suggestions are not available just now", 503);
  const model = env.STUDIO_UGC_SUGGEST_MODEL || SUGGEST_MODEL;
  const times = Array.from({ length: 8 }, (_, k) => round2((input.seconds * (k + 0.5)) / 8));
  const said = input.words.slice(0, 160).map((w) => `${w.start.toFixed(1)} ${w.text}`).join("\n");
  const r = await (deps.fetch ?? fetch)("https://api.anthropic.com/v1/messages", {
    method: "POST", redirect: "error", headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: claudeBody({ model, max_tokens: 700, system: SUGGEST_SYSTEM, output_config: { format: { type: "json_schema", schema: SUGGEST_SCHEMA } },
      messages: [{ role: "user", content: [
        { type: "image", source: { type: "base64", media_type: "image/jpeg", data: input.strip.toString("base64") } },
        { type: "text", text: `<example seconds="${round2(input.seconds)}" frames_at="${times.join(", ")}">\n<said>\n${said || "(nothing heard)"}\n</said>\n</example>` },
      ] }] }),
    signal: AbortSignal.timeout(45_000),
  });
  if (!r.ok) { (deps.log ?? console.log)(`[ugc-skills] suggest ${r.status}: ${(await r.text().catch(() => "")).slice(0, 160)}`); throw new UgcError("suggest_failed", "No suggestions just now. Try again, or write them yourself.", 502); }
  const body: any = await r.json(); logClaudeCost(deps.log, "ugc directions", String(body?.model ?? model), body?.usage, u);
  if (body?.stop_reason === "refusal") throw new UgcError("suggest_failed", "No suggestions for this example. Write them yourself.", 422);
  const j = JSON.parse((body?.content ?? []).find((b: any) => b?.type === "text")?.text ?? "{}");
  return (Array.isArray(j?.directions) ? j.directions : []).slice(0, 5).map((d: any) => ({ line: clean(d?.line, SKILL_UGC.line), more: clean(d?.more, SKILL_UGC.more) || null, at: Math.max(0, Math.min(input.seconds, round2(Number(d?.at) || 0))) })).filter((d: any) => d.line);
}

// ---------------------------------------------------------------------------------------------------
// What a page sees
// ---------------------------------------------------------------------------------------------------
type SkillRow = { id: string; slug: string; user_id: string; author_name: string; state: string; ugc_payer?: "owner" | "creator"; ugc_cap?: number | null };
async function signMany(sb: SupabaseClient, keys: string[], seconds = 6 * 3600): Promise<Map<string, string>> {
  const list = [...new Set(keys.filter(Boolean))];
  if (!list.length) return new Map();
  const s = await sb.storage.from(UGC_BUCKET).createSignedUrls(list, seconds);
  return new Map<string, string>(((s as any).data ?? []).filter((x: any) => x?.signedUrl).map((x: any) => [x.path, x.signedUrl]));
}
export function templateView(r: SkillTemplateRow, url: Map<string, string>) {
  const talk = talkFromRow(r);
  if (talk) {
    // the talking layout: one take; the moments with their clips, and the numbers the page's phone draws with
    return {
      id: r.id, name: r.name, line: r.line, layout: "talk", state: r.state === "live" ? "live" : "draft",
      example: url.get(r.example_key ?? "") ?? "", example_poster: url.get(r.example_poster_key ?? "") ?? null, seconds: Number(r.example_seconds) || 0,
      parts: { hook: null, body: { seconds: 0 } }, directions: [], engine: skillTemplateId(r.id), screen: null, guide: null, steps: [], captions: null, step_frames: null, ready: true, render: null,
      talk: { open_line: talk.open_line, close_line: talk.close_line, opening_say: talk.opening_say, opening_seconds: talk.opening_seconds, line_max: HOOK_TEXT.max_chars,
        limits: { take_max_s: TALK.limits.take_max_s, video_max_s: TALK.limits.video_max_s },
        layout: { size: TALK.size, creator_box: TALK.creator_box, clip_w: TALK.clip.w, line: TALK.line, caption: TALK.caption },
        // the look on the creator's picture, with its numbers so the page's preview can show it
        look: talk.look, look_spec: talk.look ? TALK_LOOKS[talk.look] : null, sound: talk.sound,
        beats: talk.beats.map((b) => ({ id: b.id, name: b.name, say: b.say, at: b.at ?? 0, end: b.end === true, clip: b.clip && url.get(b.clip.src) ? { src: url.get(b.clip.src)!, w: b.clip.w, h: b.clip.h, seconds: b.clip.seconds } : null })) },
    };
  }
  const full = templateFromRow(r), bodyS = r.body_frames ? round2(r.body_frames / 30) : 0;
  return {
    id: r.id, name: r.name, line: r.line, layout: r.layout, state: r.state === "live" ? "live" : "draft",
    example: url.get(r.example_key ?? "") ?? "", example_poster: url.get(r.example_poster_key ?? "") ?? null, seconds: Number(r.example_seconds) || 0,
    parts: { hook: { min: 1, max: 30, ideal: HOOK_IDEAL_S, line: true }, body: { seconds: bodyS } },
    directions: (r.directions ?? []).map((d) => ({ id: d.id, line: d.line, more: d.more, at: d.at, pic: d.pic_key ? url.get(d.pic_key) ?? null : null, must: d.must })),
    engine: skillTemplateId(r.id), screen: url.get(r.screen_key ?? "") ?? null, guide: r.guide_key ? url.get(r.guide_key) ?? null : null,
    steps: r.steps ?? [], captions: full ? full.body.captions : null, step_frames: full ? full.body.step_frames : null, ready: !!full,
    // what the page's phone needs to draw the video as it will render (creators cannot read the admin-only config)
    render: full ? { size: full.size, fps: full.fps, hook: full.hook, body: full.body, cues: full.cues, guide: full.guide, body_seconds: bodyS } : null,
  };
}
const templateKeys = (r: SkillTemplateRow) => [r.example_key, r.example_poster_key, r.screen_key, r.guide_key, ...(r.directions ?? []).map((d) => d.pic_key),
  ...(r.layout === "talk" && Array.isArray(r.steps) ? (r.steps as any[]).map((b) => b?.clip_key) : [])].filter(Boolean) as string[];

/** The templates part of a skill's page, for its owner or a creator it was shared with; null when it has none and
 *  the viewer cannot add any. */
export async function skillUgcView(sb: SupabaseClient, skill: SkillRow, u: string, o: { admin: boolean; env?: Env }) {
  const env = o.env ?? process.env;
  if (!ugcEnabled(env)) return null;
  const role = skill.user_id === u ? "owner" : await skillRole(sb, skill.id, u);
  const t = await sb.from("studio_skill_templates").select("*").eq("skill_id", skill.id).neq("state", "removed").order("position").order("created_at");
  if (t.error) throw t.error;
  const rows = (t.data ?? []) as SkillTemplateRow[];
  const canMake = role === "owner" && (ugcOpen(env) || o.admin);
  if (!rows.length && !canMake) return null;
  if (!role && !o.admin) return null;
  const shown = role === "owner" ? rows : rows.filter((r) => r.state === "live");
  const pay = await sb.from("studio_skills").select("ugc_payer,ugc_cap").eq("id", skill.id).maybeSingle();
  if (!pay.error && pay.data) { skill = { ...skill, ugc_payer: pay.data.ugc_payer, ugc_cap: pay.data.ugc_cap }; }
  const hooks = await hookExamplesOf(sb, skill.id);
  const url = await signMany(sb, [...shown.flatMap(templateKeys), ...hooks.flatMap((x) => [x.key, x.poster_key ?? ""])]);
  const out: any = { role: role === "owner" ? "owner" : "creator", owner_name: skill.author_name || "the owner", payer: skill.ugc_payer ?? "owner", price: ugcCredits(env), cap: skill.ugc_cap ?? null, templates: shown.map((r) => templateView(r, url)),
    // short videos that show ways to open, for every hook section ("View hook examples")
    hook_examples: hooks.filter((x) => url.get(x.key)).map((x) => ({ id: x.id, title: x.title, line: x.line, why: x.why, url: url.get(x.key)!, poster: x.poster_key ? url.get(x.poster_key) ?? null : null, seconds: x.seconds })) };
  if (role === "owner") {
    const m = await sb.from("studio_skill_members").select("user_id", { count: "exact", head: true }).eq("skill_id", skill.id).eq("status", "active");
    const v = await sb.from("studio_jobs").select("id", { count: "exact", head: true }).eq("tool", "ugc_video").eq("status", "done").contains("options", { skill_id: skill.id });
    out.creators = m.count ?? 0; out.videos = v.count ?? 0; out.can_make = canMake;
    out.spent_month = await ownerSpentThisMonth(sb, skill.id);
  }
  return out;
}
/** What the owner's credits paid this calendar month (UTC, as the limit counts) for creators' videos with this skill:
 *  the jobs that carry a payer (only a creator's video the owner pays for does), less any that failed (refunded). */
export async function ownerSpentThisMonth(sb: SupabaseClient, skillId: string, now = new Date()): Promise<number> {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const j = await sb.from("studio_jobs").select("credits_reserved,status,payer_id").eq("tool", "ugc_video").contains("options", { skill_id: skillId })
    .gte("created_at", start).limit(5000);
  if (j.error) return 0;
  return (j.data ?? []).filter((r: any) => r.payer_id && ["queued", "running", "done"].includes(r.status)).reduce((n: number, r: any) => n + (Number(r.credits_reserved) || 0), 0);
}
/** Who pays for a creator's video, as the owner set it: "owner" (their credits, optionally up to a monthly limit per
 *  creator) or "creator" (each creator's own plan). The limit is never below one video's price. */
export function cleanPayer(b: any, price: number): { payer: "owner" | "creator"; cap: number | null } | null {
  if (b?.payer !== "owner" && b?.payer !== "creator") return null;
  if (b.payer === "creator" || b.cap == null || b.cap === "") return { payer: b.payer, cap: null };
  const n = Math.round(Number(b.cap));
  if (!Number.isFinite(n) || n < Math.max(1, price) || n > 1_000_000) return null;
  return { payer: "owner", cap: n };
}

/** The skills shared with this creator (their ids). */
export async function skillsSharedWith(sb: SupabaseClient, u: string): Promise<string[]> {
  const m = await sb.from("studio_skill_members").select("skill_id").eq("user_id", u).eq("status", "active").limit(100);
  return m.error ? [] : (m.data ?? []).map((x: any) => String(x.skill_id));
}
/** Whether this person was given this skill (a creator may open a private skill they were invited to). */
export async function isSkillMember(sb: SupabaseClient, skillId: string, u: string): Promise<boolean> {
  const m = await sb.from("studio_skill_members").select("status").eq("skill_id", skillId).eq("user_id", u).maybeSingle();
  return !m.error && m.data?.status === "active";
}

// ---------------------------------------------------------------------------------------------------
// Saving a template
// ---------------------------------------------------------------------------------------------------
export function cleanSteps(v: unknown, screenS: number): SkillStep[] {
  const list = Array.isArray(v) ? v : [];
  return list.slice(0, SKILL_UGC.steps).map((s: any) => ({ name: clean(String(s?.name ?? "").replace(/ \/ /g, "|"), SKILL_UGC.step_name).replace(/\s*\|\s*/g, "|"), at: round2(Math.max(0, Math.min(Math.max(0, screenS - 0.5), Number(s?.at) || 0))) }))
    .filter((s) => s.name).sort((a, b) => a.at - b.at);
}
export function cleanDirections(v: unknown, exampleS: number): Array<SkillDirectionRow & { pic?: unknown }> {
  const list = Array.isArray(v) ? v : [];
  return list.slice(0, SKILL_UGC.directions).map((d: any) => ({
    id: /^[a-z0-9-]{1,40}$/i.test(String(d?.id ?? "")) ? String(d.id) : `d-${randomUUID().slice(0, 8)}`,
    line: clean(d?.line, SKILL_UGC.line), more: clean(d?.more, SKILL_UGC.more) || null,
    at: d?.at == null || d.at === "" || !Number.isFinite(Number(d.at)) ? null : round2(Math.max(0, Math.min(exampleS || 600, Number(d.at)))),
    pic_key: null, must: d?.must === true, pic: d?.pic,
  })).filter((d) => d.line);
}

export function registerUgcSkills(app: Express, h: { sbFn: () => SupabaseClient; env: Env; log: (l: string) => void; requireUser: (req: Request, res: Response) => string | null; isOwner: (req: any, sb: SupabaseClient) => Promise<boolean> }, deps: SkillUgcDeps = {}): void {
  const env = h.env, log = h.log, d: SkillUgcDeps = { ...deps, env, log };
  const fail = (res: Response, e: any) => {
    if (e?.code && typeof e.status === "number") return res.status(e.status).json({ error: e.code, message: e.message, detail: e.message });
    log(`[ugc-skills] ${String(e?.message ?? e).slice(0, 240)}`); res.status(500).json({ error: "ugc_skills_failed", message: "That did not work. Try again." });
  };
  const skillBySlug = async (sb: SupabaseClient, slug: string): Promise<SkillRow> => {
    const r = await sb.from("studio_skills").select("id,slug,user_id,author_name,state,ugc_payer,ugc_cap").eq("slug", String(slug).toLowerCase()).neq("state", "removed").maybeSingle();
    if (r.error) throw r.error;
    if (!r.data) throw new UgcError("skill_not_found", "There is no skill by that name", 404);
    return r.data as SkillRow;
  };
  /** The skill, if this person owns it and may give it templates (admins until STUDIO_UGC_OPEN). */
  const ownSkill = async (req: Request, sb: SupabaseClient, u: string): Promise<SkillRow> => {
    if (!ugcEnabled(env)) throw new UgcError("ugc_off", "UGC Skills is not switched on yet", 503);
    const s = await skillBySlug(sb, String(req.params.slug));
    if (s.user_id !== u) throw new UgcError("skill_not_yours", "Only the skill's owner can change its templates", 403);
    if (!ugcOpen(env) && !(await h.isOwner(req, sb))) throw new UgcError("ugc_off", "Templates on skills are not open yet", 403);
    return s;
  };
  /** A video of the owner's to read from: a library video of theirs, or a template's own file. */
  const sourceUrl = async (sb: SupabaseClient, u: string, skill: SkillRow, b: any, which: "example" | "screen" = "example"): Promise<{ url: string; seconds: number; asset: string | null }> => {
    if (UUID.test(String(b?.asset_id ?? ""))) {
      const a = await sb.from("studio_assets").select("id,kind,object_key,status,probe").eq("id", b.asset_id).eq("user_id", u).maybeSingle();
      if (a.error) throw a.error;
      if (!a.data || a.data.kind !== "video" || a.data.status !== "ready") throw new UgcError("video_not_found", "That video is not in your library", 404);
      const s = await sb.storage.from("studio-uploads").createSignedUrl(a.data.object_key, 3 * 3600);
      if (s.error || !s.data?.signedUrl) throw new UgcError("source_missing", "The video could not be read", 502);
      return { url: s.data.signedUrl, seconds: Number(a.data.probe?.duration) || 0, asset: a.data.id };
    }
    if (UUID.test(String(b?.template_id ?? ""))) {
      const t = await sb.from("studio_skill_templates").select("*").eq("id", b.template_id).eq("skill_id", skill.id).maybeSingle();
      if (t.error) throw t.error;
      const key = which === "screen" ? t.data?.screen_key : t.data?.example_key;
      if (!key) throw new UgcError("video_not_found", "That template has no video yet", 404);
      const url = (await signMany(sb, [key])).get(key);
      if (!url) throw new UgcError("source_missing", "The video could not be read", 502);
      return { url, seconds: which === "screen" ? Number(t.data.body_frames) / 30 : Number(t.data.example_seconds) || 0, asset: null };
    }
    throw new UgcError("video_not_found", "Pick a video", 400);
  };
  const put = async (sb: SupabaseClient, key: string, file: string | Buffer, type: string) => {
    const up = await sb.storage.from(UGC_BUCKET).upload(key, typeof file === "string" ? await readFile(file) : file, { contentType: type, upsert: true });
    if (up.error) throw new UgcError("store_failed", "It could not be saved just now. Try again.", 502);
  };

  // Save a template: new or changed. The files that changed are prepared here (a minute at most for a 90 s screen).
  app.post("/api/studio/skills/:slug/templates", async (req, res) => {
    const u = h.requireUser(req, res); if (!u) return;
    let dir: string | null = null;
    try {
      const sb = h.sbFn(), skill = await ownSkill(req, sb, u), b = req.body ?? {}, t = b.template ?? {};
      const id = UUID.test(String(t.id ?? "")) ? String(t.id) : null;
      let prev: SkillTemplateRow | null = null;
      if (id) { const p = await sb.from("studio_skill_templates").select("*").eq("id", id).eq("skill_id", skill.id).maybeSingle(); if (p.error) throw p.error; prev = (p.data as SkillTemplateRow) ?? null; }
      const tid = prev?.id ?? randomUUID(), base = skillDir(tid);
      const name = clean(t.name, SKILL_UGC.name);
      if (!name) throw new UgcError("template_invalid", "Give the template a name");
      if (!["stopwatch", "selfie", "over_screen"].includes(String(t.layout ?? "stopwatch"))) throw new UgcError("template_invalid", "Pick a layout");
      if (t.layout && t.layout !== "stopwatch") throw new UgcError("layout_soon", "That layout is coming soon. Use Stopwatch how-to for now.", 409);
      const row: Partial<SkillTemplateRow> & Record<string, any> = { ...(prev ?? {}), id: tid, skill_id: skill.id, name, line: clean(t.line, SKILL_UGC.tline), layout: "stopwatch", state: t.state === "live" ? "live" : "draft" };
      if (!prev) { const n = await sb.from("studio_skill_templates").select("id", { count: "exact", head: true }).eq("skill_id", skill.id).neq("state", "removed"); row.position = n.count ?? 0; }
      dir = await mkdtemp(join(tmpdir(), "studio-skill-tpl-"));
      // the example
      if (b.example_asset_id) {
        const src = await sourceUrl(sb, u, skill, { asset_id: b.example_asset_id });
        if (src.seconds > SKILL_UGC.example_max_s) throw new UgcError("example_too_long", `The example can be up to ${SKILL_UGC.example_max_s / 60} minutes`);
        const v = join(dir, "example.mp4"), p = join(dir, "example.jpg");
        const secs = await (d.prepExample ?? prepExample)(src.url, v, p);
        await put(sb, `${base}/example.mp4`, v, "video/mp4"); await put(sb, `${base}/example.jpg`, p, "image/jpeg").catch(() => undefined);
        row.example_key = `${base}/example.mp4`; row.example_poster_key = `${base}/example.jpg`; row.example_seconds = round2(secs);
      }
      if (!row.example_key) throw new UgcError("template_invalid", "Add the example video");
      // the screen: the stretch that plays, cut to the layout
      let screenChanged = false;
      if (b.screen_asset_id) {
        const src = await sourceUrl(sb, u, skill, { asset_id: b.screen_asset_id });
        const from = Math.max(0, Number(b.screen_from) || 0), to = Math.min(src.seconds || from + SKILL_UGC.screen_max_s, Number(b.screen_to) > from ? Number(b.screen_to) : from + SKILL_UGC.screen_max_s);
        if (to - from < SKILL_UGC.screen_min_s) throw new UgcError("screen_too_short", `The screen part needs at least ${SKILL_UGC.screen_min_s} seconds`);
        if (to - from > SKILL_UGC.screen_max_s + 0.05) throw new UgcError("screen_too_long", `The screen part can be up to ${SKILL_UGC.screen_max_s} seconds: pick where it starts and ends`);
        const sc = join(dir, "screen.mp4"), secs = await (d.prepScreen ?? prepScreen)(src.url, from, to, sc);
        await put(sb, `${base}/screen.mp4`, sc, "video/mp4");
        row.screen_key = `${base}/screen.mp4`; row.body_frames = Math.max(240, Math.min(2700, Math.round(secs * 30))); screenChanged = true;
      }
      if (row.state === "live" && !row.screen_key) throw new UgcError("template_invalid", "Add the screen recording");
      const screenS = Number(row.body_frames ?? 0) / 30, exampleS = Number(row.example_seconds) || 0;
      row.hook_seconds = round2(Math.max(0, exampleS - screenS));
      // the example's own hook line, heard (once, when the example is new): creators must say theirs
      if (b.example_asset_id) {
        try {
          const words = d.heard ? await d.heard(u, String(b.example_asset_id)) : docWords(await wordsFor(sb, d as any, u, String(b.example_asset_id)));
          const said = words.filter((w) => w.start < Math.max(2, row.hook_seconds as number)).map((w) => w.text).join(" ").trim();
          row.reference_hooks = said ? [said.slice(0, 160)] : [];
        } catch (e: any) { log(`[ugc-skills] example words ${tid}: ${String(e?.message ?? e).slice(0, 120)}`); }
      }
      row.steps = cleanSteps(t.steps, screenS || SKILL_UGC.screen_max_s);
      // the directions, with their pictures: one sent by the page, the one kept, or cut from the example at its moment
      const exUrl = (await signMany(sb, [row.example_key!])).get(row.example_key!);
      const was = new Map((prev?.directions ?? []).map((x) => [x.id, x]));
      const dirs: SkillDirectionRow[] = [];
      for (const x of cleanDirections(t.directions, exampleS)) {
        let pic_key: string | null = null;
        const sent = fromDataUrl(x.pic);
        if (sent) { pic_key = `${base}/pics/${x.id}-${Date.now().toString(36)}.jpg`; await put(sb, pic_key, sent, "image/jpeg"); }
        else if (was.get(x.id)?.pic_key && x.pic && was.get(x.id)!.at === x.at) pic_key = was.get(x.id)!.pic_key;
        else if (x.at != null && exUrl) { const jpg = await (d.frame ?? frameAt)(exUrl, x.at); if (jpg) { pic_key = `${base}/pics/${x.id}-${Date.now().toString(36)}.jpg`; await put(sb, pic_key, jpg, "image/jpeg"); } }
        dirs.push({ id: x.id, line: x.line, more: x.more, at: x.at, pic_key, must: x.must });
      }
      row.directions = dirs;
      // the guide: rebuilt when the screen or the cues changed
      const cueSig = (r: Partial<SkillTemplateRow>) => JSON.stringify((r.directions ?? []).filter((x) => x.at != null).map((x) => [x.line, x.more, x.at]).concat([[r.hook_seconds]]));
      if (row.screen_key && (screenChanged || !row.guide_key || cueSig(row) !== cueSig(prev ?? {}))) {
        const stored = screenChanged ? null : (await signMany(sb, [row.screen_key])).get(row.screen_key);
        if (!screenChanged && !stored) throw new UgcError("source_missing", "The screen recording could not be read", 502);
        const g = join(dir, "guide.mp4");
        await (d.buildGuide ?? buildGuide)(screenChanged ? join(dir, "screen.mp4") : stored!, row as SkillTemplateRow, g, env);
        await put(sb, `${base}/guide.mp4`, g, "video/mp4"); row.guide_key = `${base}/guide.mp4`;
      }
      const save = { id: tid, skill_id: skill.id, name: row.name, line: row.line, layout: "stopwatch", state: row.state, position: row.position ?? 0,
        example_key: row.example_key, example_poster_key: row.example_poster_key ?? null, example_seconds: row.example_seconds ?? null, hook_seconds: row.hook_seconds,
        screen_key: row.screen_key ?? null, guide_key: row.guide_key ?? null, body_frames: row.body_frames ?? null, steps: row.steps, directions: row.directions,
        reference_hooks: row.reference_hooks ?? [], updated_at: new Date().toISOString() };
      const w = await sb.from("studio_skill_templates").upsert(save).select("*").single();
      if (w.error) throw w.error;
      recordEvent({ user_id: u, kind: "feature", name: "ugc_template_saved", props: { skill: skill.slug, template: tid, state: save.state, directions: dirs.length, steps: save.steps.length, new: !prev } });
      res.json({ template: templateView(w.data as SkillTemplateRow, await signMany(sb, templateKeys(w.data as SkillTemplateRow))) });
    } catch (e) { fail(res, e); }
    finally { if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
  });

  app.delete("/api/studio/skills/:slug/templates/:id", async (req, res) => {
    const u = h.requireUser(req, res); if (!u) return;
    try {
      const sb = h.sbFn(), skill = await ownSkill(req, sb, u);
      if (!UUID.test(String(req.params.id))) throw new UgcError("template_not_found", "No such template", 404);
      const r = await sb.from("studio_skill_templates").update({ state: "removed", updated_at: new Date().toISOString() }).eq("id", req.params.id).eq("skill_id", skill.id);
      if (r.error) throw r.error;
      res.json({ ok: true });
    } catch (e) { fail(res, e); }
  });

  // A picture of a moment, for a direction the owner is writing (the page cannot read frames of a stored video).
  app.post("/api/studio/skills/:slug/frame", async (req, res) => {
    const u = h.requireUser(req, res); if (!u) return;
    try {
      const sb = h.sbFn(), skill = await ownSkill(req, sb, u), src = await sourceUrl(sb, u, skill, req.body ?? {});
      const jpg = await (d.frame ?? frameAt)(src.url, Math.max(0, Math.min(src.seconds || 600, Number(req.body?.at) || 0)));
      if (!jpg) throw new UgcError("frame_failed", "That moment could not be read", 502);
      res.json({ pic: dataUrl(jpg) });
    } catch (e) { fail(res, e); }
  });

  // Suggested directions from the example (one Claude Haiku call with eight frames and the words; about $0.01).
  app.post("/api/studio/skills/:slug/suggest", async (req, res) => {
    const u = h.requireUser(req, res); if (!u) return;
    try {
      const sb = h.sbFn(), skill = await ownSkill(req, sb, u), src = await sourceUrl(sb, u, skill, req.body ?? {});
      if (!(src.seconds > 0)) throw new UgcError("video_not_inspected", "The video is still being checked", 409);
      const strip = await (d.strip ?? takeStrip)(src.url, src.seconds);
      if (!strip) throw new UgcError("frame_failed", "The example could not be read", 502);
      let words: Array<{ text: string; start: number }> = [];
      if (src.asset) { try { words = d.heard ? await d.heard(u, src.asset) : docWords(await wordsFor(sb, d as any, u, src.asset)); } catch { /* frames alone still work */ } }
      const list = await suggestDirections({ strip, seconds: src.seconds, words }, u, d);
      const out = [];
      for (const x of list) { const jpg = await (d.frame ?? frameAt)(src.url, x.at); out.push({ id: `s-${randomUUID().slice(0, 8)}`, line: x.line, more: x.more, at: x.at, pic: jpg ? dataUrl(jpg) : null, must: false }); }
      recordEvent({ user_id: u, kind: "feature", name: "ugc_directions_suggested", props: { skill: skill.slug, count: out.length } });
      res.json({ directions: out });
    } catch (e) { fail(res, e); }
  });

  // An invite link, and who pays. The secret is in the link only; the table keeps its hash.
  app.post("/api/studio/skills/:slug/invite", async (req, res) => {
    const u = h.requireUser(req, res); if (!u) return;
    try {
      const sb = h.sbFn(), skill = await ownSkill(req, sb, u);
      // who pays is its own setting now (POST .../payer); a page from before Dec 7 2026 still sends it with the link
      if (req.body?.payer != null) {
        const set = cleanPayer(req.body, ugcCredits(env));
        if (set) { const up = await sb.from("studio_skills").update({ ugc_payer: set.payer, ugc_cap: set.cap }).eq("id", skill.id); if (up.error) throw up.error; }
      }
      const pay = await sb.from("studio_skills").select("ugc_payer,ugc_cap").eq("id", skill.id).maybeSingle();
      const payer = pay.data?.ugc_payer ?? "owner", cap = pay.data?.ugc_cap ?? null;
      const token = randomBytes(18).toString("base64url"), expires = new Date(Date.now() + SKILL_UGC.invite_days * 864e5).toISOString();
      const ins = await sb.from("studio_skill_invites").insert({ skill_id: skill.id, token_hash: createHash("sha256").update(token).digest("hex"), created_by: u, expires_at: expires, uses_left: SKILL_UGC.invite_uses });
      if (ins.error) throw ins.error;
      const appUrl = String(env.STUDIO_APP_URL || "https://app.clone8.io").replace(/\/+$/, "");
      res.json({ url: `${appUrl}/#studio/join?code=${token}`, expires_at: expires, payer, cap });
    } catch (e) { fail(res, e); }
  });

  // Who pays for the videos creators make with this skill (owner, Dec 7 2026: "the person that makes it chooses if they
  // pay for people that use the skill or not"). Takes effect on the next video; nothing made before changes.
  app.post("/api/studio/skills/:slug/payer", async (req, res) => {
    const u = h.requireUser(req, res); if (!u) return;
    try {
      const sb = h.sbFn(), skill = await ownSkill(req, sb, u);
      const set = cleanPayer(req.body, ugcCredits(env));
      if (!set) throw new UgcError("payer_invalid", `Pick who pays. A monthly limit is at least ${ugcCredits(env)} credits (one video).`, 400);
      const up = await sb.from("studio_skills").update({ ugc_payer: set.payer, ugc_cap: set.cap }).eq("id", skill.id);
      if (up.error) throw up.error;
      recordEvent({ user_id: u, kind: "feature", name: "ugc_skill_payer", props: { skill: skill.slug, payer: set.payer, cap: set.cap } });
      res.json({ ...set, spent_month: await ownerSpentThisMonth(sb, skill.id) });
    } catch (e) { fail(res, e); }
  });

  // A creator follows the link.
  app.post("/api/studio/skills/join", async (req, res) => {
    const u = h.requireUser(req, res); if (!u) return;
    try {
      const sb = h.sbFn(), code = String(req.body?.code ?? "");
      if (!/^[A-Za-z0-9_-]{16,64}$/.test(code)) throw new UgcError("invite_invalid", "That link is not right. Ask for a new one.", 404);
      const inv = await sb.from("studio_skill_invites").select("id,skill_id,expires_at,uses_left").eq("token_hash", createHash("sha256").update(code).digest("hex")).maybeSingle();
      if (inv.error) throw inv.error;
      if (!inv.data) throw new UgcError("invite_invalid", "That link is not right. Ask for a new one.", 404);
      const s = await sb.from("studio_skills").select("slug,user_id,state").eq("id", inv.data.skill_id).maybeSingle();
      if (s.error) throw s.error;
      if (!s.data || s.data.state === "removed") throw new UgcError("invite_invalid", "That skill is not there any more.", 404);
      if (s.data.user_id !== u) {
        const already = await isSkillMember(sb, inv.data.skill_id, u);
        if (!already) {
          if (Date.parse(inv.data.expires_at) < Date.now() || inv.data.uses_left <= 0) throw new UgcError("invite_expired", "That link has run out. Ask for a new one.", 410);
          const m = await sb.from("studio_skill_members").upsert({ skill_id: inv.data.skill_id, user_id: u, role: "creator", status: "active", joined_at: new Date().toISOString() });
          if (m.error) throw m.error;
          await sb.from("studio_skill_invites").update({ uses_left: inv.data.uses_left - 1 }).eq("id", inv.data.id);
          recordEvent({ user_id: u, kind: "feature", name: "ugc_skill_joined", props: { skill: s.data.slug } });
        }
      }
      res.json({ slug: s.data.slug });
    } catch (e) { fail(res, e); }
  });

  // Make a video with a template: the skill's own access check, then the quote, then the job (paid as the skill says).
  // `dry`: the quote only (what will be made, the price, who pays), nothing started: what Claude shows before the yes.
  const make = async (req: Request, res: Response, u: string, skill: SkillRow, tid: string) => {
    if (!ugcEnabled(env)) throw new UgcError("ugc_off", "UGC Skills is not switched on yet", 503);
    const sb = h.sbFn();
    const role = await skillRole(sb, skill.id, u);
    if (!role) throw new UgcError("skill_not_found", "There is no skill by that name", 404);
    if (!UUID.test(tid)) throw new UgcError("ugc_no_template", "Pick a template", 404);
    const t = await sb.from("studio_skill_templates").select("id,state,skill_id,name").eq("id", tid).eq("skill_id", skill.id).maybeSingle();
    if (t.error) throw t.error;
    if (!t.data || t.data.state === "removed" || (t.data.state !== "live" && role !== "owner")) throw new UgcError("ugc_no_template", "Pick a template", 404);
    const q = await quoteUgc(sb, d, u, { ...(req.body ?? {}), template: skillTemplateId(tid), ending: null }, { skill: skill.id });
    const pay = await sb.from("studio_skills").select("ugc_payer,ugc_cap").eq("id", skill.id).maybeSingle();
    const payer: "owner" | "creator" = role === "owner" || pay.data?.ugc_payer === "creator" ? "creator" : "owner";
    if (req.body?.dry === true) return res.json({ quote: q, credits: q.credits, payer, owner_name: skill.author_name || "the skill's owner", cap: payer === "owner" ? pay.data?.ugc_cap ?? null : null, template: t.data.name, started: false });
    const options = { ...q.options, via: (req as any).auth?.client_id || req.header("x-clone8-via") === "mcp" ? "connector" : "skill" };
    const r = await sb.rpc("studio_create_skill_job", { p_user: u, p_skill: skill.id, p_asset: q.options.body?.asset_id ?? q.options.take?.asset_id, p_options: options, p_credits: q.credits });
    if (r.error) {
      const m = String(r.error.message ?? r.error);
      const known: Record<string, [number, string]> = {
        owner_out_of_credits: [402, `${skill.author_name || "The skill's owner"} has no credits left for this skill. Tell them; nothing was charged.`],
        owner_plan_required: [402, `${skill.author_name || "The skill's owner"}'s plan has ended. Tell them; nothing was charged.`],
        skill_limit_reached: [429, "You have made this month's videos for this skill. More next month, or ask the skill's owner."],
        not_a_member: [403, "This skill is not shared with you any more."],
        too_many_jobs: [429, "You have videos being made already. Wait for one to finish."],
        insufficient_credits: [402, "Not enough credits for this video."], subscription_required: [402, "This needs a plan."],
        asset_not_ready: [409, "The upload has not finished."],
      };
      const k = Object.keys(known).find((c) => m.includes(c));
      if (k) throw new UgcError(k, known[k][1], known[k][0]);
      throw r.error;
    }
    recordEvent({ user_id: u, kind: "feature", name: "ugc_skill_make", props: { skill: skill.slug, template: tid, role, payer, via: options.via } });
    res.json({ job: r.data, quote: q, payer });
  };
  app.post("/api/studio/skills/:slug/make", async (req, res) => {
    const u = h.requireUser(req, res); if (!u) return;
    try { await make(req, res, u, await skillBySlug(h.sbFn(), String(req.params.slug)), String(req.body?.template_id ?? "")); } catch (e) { fail(res, e); }
  });
  // The same by the template's id alone ("skill:<uuid>" or the uuid), for the chat's make tool.
  app.post("/api/studio/ugc/skill-make", async (req, res) => {
    const u = h.requireUser(req, res); if (!u) return;
    try {
      const tid = String(req.body?.template_id ?? "").replace(/^skill:/, ""), sb = h.sbFn();
      if (!UUID.test(tid)) throw new UgcError("ugc_no_template", "Pick a template", 404);
      const t = await sb.from("studio_skill_templates").select("skill_id").eq("id", tid).maybeSingle();
      if (t.error) throw t.error;
      if (!t.data) throw new UgcError("ugc_no_template", "Pick a template", 404);
      const s = await sb.from("studio_skills").select("id,slug,user_id,author_name,state,ugc_payer,ugc_cap").eq("id", t.data.skill_id).neq("state", "removed").maybeSingle();
      if (s.error) throw s.error;
      if (!s.data) throw new UgcError("ugc_no_template", "Pick a template", 404);
      await make(req, res, u, s.data as SkillRow, tid);
    } catch (e) { fail(res, e); }
  });
  // The skills with templates this person can make videos with: their own and the ones shared with them (for the chat).
  app.get("/api/studio/ugc/skills", async (req, res) => {
    const u = h.requireUser(req, res); if (!u) return;
    try {
      if (!ugcEnabled(env)) return res.json({ skills: [] });
      const sb = h.sbFn(), admin = await h.isOwner(req, sb).catch(() => false);
      const own = await sb.from("studio_skills").select("id,slug,title,line,user_id,author_name,state,ugc_payer,ugc_cap").eq("user_id", u).neq("state", "removed").limit(50);
      if (own.error) throw own.error;
      const sharedIds = await skillsSharedWith(sb, u);
      const shared = sharedIds.length ? await sb.from("studio_skills").select("id,slug,title,line,user_id,author_name,state,ugc_payer,ugc_cap").in("id", sharedIds).neq("state", "removed") : { data: [], error: null };
      if ((shared as any).error) throw (shared as any).error;
      const out: any[] = [];
      for (const sk of [...(own.data ?? []), ...((shared as any).data ?? [])]) {
        const v = await skillUgcView(sb, sk as SkillRow, u, { admin, env });
        const live = (v?.templates ?? []).filter((t: any) => t.state === "live" || v?.role === "owner");
        if (v && live.length) out.push({ slug: sk.slug, title: sk.title, line: sk.line, ...v, templates: live });
      }
      res.json({ skills: out });
    } catch (e) { fail(res, e); }
  });
}
