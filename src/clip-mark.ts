// The Clone8 watermark on Clips, for 20 % fewer credits (owner, Dec 28 2026: "why not add it to clipping as well"), the
// same offer SEKAI and UTSUSHI have (studio-anime-people.ts): our lettering, small and white, top left for 10 s, then
// top right for 10 s, and so on.
// It is drawn as a subtitle shape, not as a picture: the extra cutting machines (clip-cutter-remote.ts) already take a
// subtitle file with each clip, so they draw it as they are.
//   STUDIO_CLIPS_WATERMARK = open | on | true (everyone), off (nobody), unset (Studio admins only)
import { WATERMARK_OFF, watermarkedCredits } from "./studio-anime-people.js";

export const CLIP_MARK = { off: WATERMARK_OFF, every_s: 10 } as const;
export function clipMarkOpen(env: Record<string, string | undefined> = process.env, admin = false): boolean {
  const v = String(env.STUDIO_CLIPS_WATERMARK ?? "").trim().toLowerCase();
  if (/^(0|false|no|off)$/.test(v)) return false;
  return /^(1|true|yes|on|open|all)$/.test(v) || admin;
}
/** What a run is charged: 20 % less when its clips carry the mark. */
export const clipRunCredits = (credits: number, marked: unknown) => (marked === true ? watermarkedCredits(credits) : credits);

/** Where a clip's own clean stretch of the recording is kept (studio-projects.ts), for making the clip again. A marked run's
 *  has a name of its own: whatever is made from it (the Editor, Editing Studios, a Viral Hook, a captioned copy) starts
 *  from this file, so each draws the mark again, and nothing made from the finished clip gets it twice. */
export const keptKey = (user: string, project: string, marked: unknown) => `${user}/edit/${project}/${marked ? "source-c8" : "source"}.mp4`;
export const keptMarked = (key: unknown) => /\/edit\/[^/]+\/source-c8\.mp4$/.test(String(key ?? ""));

/** The lettering (anime-rnd/irl/mark/draw.py, our own drawing), 1175 x 280. */
const SHAPE = { w: 1175, h: 280, path: "m 15 80 l 170 80 170 81 173 81 173 82 177 83 181 87 181 89 183 91 183 94 184 94 184 146 73 146 70 149 70 211 71 211 71 213 73 213 73 214 184 214 184 2" +
  "66 183 266 183 269 182 269 181 273 177 277 175 277 173 279 170 279 170 280 14 280 14 279 11 279 11 278 7 277 3 273 3 271 1 269 1 266 0 266 0 94 1 94 1" +
  " 91 2 91 3 87 7 83 m 207 0 l 295 0 299 4 299 220 316 220 316 221 320 222 322 227 323 227 323 273 322 273 321 277 316 279 316 280 206 280 206 279 202 2" +
  "78 200 273 199 273 199 227 200 227 201 223 206 221 206 220 221 220 221 60 206 60 206 59 202 58 200 53 199 53 199 7 200 7 202 2 m 353 80 l 520 80 520 8" +
  "1 523 81 523 82 527 83 531 87 531 89 533 91 533 94 534 94 534 266 533 266 533 269 532 269 531 273 527 277 525 277 523 279 520 279 520 280 352 280 352 " +
  "279 349 279 349 278 345 277 341 273 341 271 339 269 339 266 338 266 338 94 339 94 339 91 340 91 341 87 345 83 m 413 140 l 410 143 410 217 411 217 411 " +
  "219 413 219 413 220 459 220 459 219 461 219 461 217 462 217 462 143 461 143 461 141 459 141 459 140 m 564 80 l 727 80 727 81 730 81 730 82 734 83 738 " +
  "87 738 89 740 91 740 94 741 94 741 220 748 220 753 225 753 275 750 279 748 279 748 280 669 280 669 147 666 144 628 144 625 147 625 280 554 280 550 277" +
  " 550 275 549 275 549 94 550 94 550 91 551 91 552 87 556 83 m 783 80 l 946 80 946 81 949 81 949 82 953 83 957 87 957 89 959 91 959 94 960 94 960 200 84" +
  "1 200 838 203 838 227 841 230 960 230 960 266 959 266 959 269 958 269 957 273 953 277 951 277 949 279 946 279 946 280 782 280 782 279 779 279 779 278 " +
  "775 277 771 273 771 271 769 269 769 266 768 266 768 94 769 94 769 91 770 91 771 87 775 83 m 841 130 l 838 133 838 161 839 161 839 163 841 163 841 164 " +
  "891 164 891 163 893 163 893 161 894 161 894 133 893 133 893 131 891 131 891 130 m 1000 0 l 1151 0 1151 1 1154 1 1154 2 1158 3 1162 7 1162 9 1164 11 11" +
  "64 14 1165 14 1165 122 1168 123 1172 127 1172 129 1174 131 1174 134 1175 134 1175 266 1174 266 1174 269 1173 269 1172 273 1168 277 1166 277 1164 279 1" +
  "161 279 1161 280 989 280 989 279 986 279 986 278 982 277 978 273 978 271 976 269 976 266 975 266 975 134 976 134 976 131 977 131 978 127 982 123 985 1" +
  "22 985 14 986 14 986 11 987 11 988 7 992 3 m 1052 56 l 1049 59 1049 95 1050 95 1050 97 1052 97 1052 98 1098 98 1098 97 1100 97 1100 95 1101 95 1101 59" +
  " 1100 59 1100 57 1098 57 1098 56 m 1050 174 l 1047 177 1047 219 1048 219 1048 221 1050 221 1050 222 1100 222 1100 221 1102 221 1102 219 1103 219 1103 " +
  "177 1102 177 1102 175 1100 175 1100 174" };
/** Where it sits, as on an anime film (kage-motion worker/anime-mark.ts): the letters' height and their distance from the
 *  edges, on a frame 1080 wide (tall) or 1080 high (wide). Tall: clear of the bar TikTok and Reels lay over the top. */
const AT = { tall: { h: 46, x: 44, y: 150 }, wide: { h: 60, x: 46, y: 46 } };
const time = (s: number) => { const c = Math.round(Math.max(0, s) * 100), p = (n: number, w = 2) => String(n).padStart(w, "0"); return `${Math.floor(c / 360000)}:${p(Math.floor(c / 6000) % 60)}:${p(Math.floor(c / 100) % 60)}.${p(c % 100)}`; };
/** The subtitle file with the mark in it: the clip's captions (`base`) with the mark added, or the mark alone. */
export function markAss(frame: { w: number; h: number }, seconds: number, base: string | null = null): string {
  const at = frame.h > frame.w ? AT.tall : AT.wide, k = Math.min(frame.w, frame.h) / 1080, r = (n: number) => Math.round(n * 100) / 100;
  const h = at.h * k, scale = (h / SHAPE.h) * 100, w = (SHAPE.w * scale) / 100, soft = r(h / 14), ev: string[] = [];
  for (let n = 0; n * CLIP_MARK.every_s < seconds; n++) {
    const x = n % 2 ? frame.w - w - at.x * k : at.x * k, y = at.y * k, when = `${time(n * CLIP_MARK.every_s)},${time((n + 1) * CLIP_MARK.every_s)}`;
    const draw = (layer: number, dy: number, look: string) => ev.push(`Dialogue: ${layer},${when},Clone8Mark,,0,0,0,,{\\an7\\pos(${r(x)},${r(y + dy)})\\fscx${r(scale)}\\fscy${r(scale)}\\bord0\\shad0${look}\\p1}${SHAPE.path}`);
    draw(90, h / 30, `\\1c&H000000&\\1a&H78&\\blur${soft}`); draw(91, 0, "\\1c&HFFFFFF&\\1a&H0F&");
  }
  const style = "Style: Clone8Mark,Arial,20,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1";
  if (base) return `${base.replace(/(\r?\n)(\r?\n)?\[Events\]/, (m) => `\n${style}${m}`).replace(/\s*$/, "")}\n${ev.join("\n")}\n`;
  return ["[Script Info]", "ScriptType: v4.00+", `PlayResX: ${frame.w}`, `PlayResY: ${frame.h}`, "ScaledBorderAndShadow: yes", "WrapStyle: 2", "YCbCr Matrix: None", "", "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    style, "", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text", ...ev, ""].join("\n");
}
