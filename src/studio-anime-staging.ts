// Shots nobody could stage, put right before the film is made (the owner, Dec 27 2026, of a film that follows its clip:
// "she's running toward him outside ... all of a sudden in the next cut the monster is somehow inside"). The script had
// the camera behind her, looking ahead, and asked it to show him smashing in BEHIND her: the engine drew him in front.
// Measured on 12 + 20 of our own scripts: about 1 cut in 40 is like that, mostly in chases and at doors. A rule for the
// writer changed nothing (8 in 329 cuts without it, 8 in 326 with it); a reader who only looks for this finds it (24
// scripts, 839 cuts: 7 such shots before, 1 after; 14 shots written again). So the
// finished script is read once and ONLY the shots that cannot be staged are written again. Nothing is added to what the
// film engine is told. When the read fails, the script is used as it is.
import type { Screenplay } from "./studio-anime-screenplay.js";
import { askModel, type ShortsDeps } from "./studio-shorts.js";

export type StagingFix = { shot: number; kind: string; sure: number; why: string; camera: string; what: string };
const KINDS = ["camera_cannot_see", "turned_unseen"] as const;
const S = { type: "string" } as const, I = { type: "integer" } as const;
export const STAGING_SCHEMA = { type: "object", additionalProperties: false, required: ["fixes"], properties: { fixes: { type: "array", items: { type: "object", additionalProperties: false,
  required: ["shot", "kind", "sure", "why", "camera", "what"], properties: { shot: I, kind: { type: "string", enum: [...KINDS] }, sure: I, why: S, camera: S, what: S } } } } } as const;
export const STAGING_READER = [
  "You are the continuity supervisor of an animated film. You read its shot list; every shot is a hard cut from the one before. Keep a floor plan in your head: for each shot, where each character stands against the landmarks of the place, which way they face or move in the WORLD, where the camera stands and which way it looks.",
  "Find ONLY the shots that cannot be staged as written, or where a viewer would lose track of where people are:",
  "- camera_cannot_see: the camera looks one way and the shot also asks for something behind it (a camera behind a runner, looking ahead, asked to show the pursuer behind the runner).",
  "- turned_unseen: someone ran one way in the world, away from someone or through a door, and in the next shot faces or fights back the other way, with no turn shown in either. A new camera angle on the same facing is not this.",
  "A fast cut, a small step left out, a thing not mentioned, or a landmark, prop or light that seems a little off is NOT a fault, and dust, light or debris that could be at the edge of the picture is not either: leave those shots alone. Most films have none to three; an empty list is a good answer. `sure`, 1 to 5: 3 when the shot truly cannot be staged as written, 5 when any viewer would notice.",
  "For each one, write that shot again in `camera` and `what`, changing AS LITTLE AS POSSIBLE:",
  "- keep what happens, who does it, every character's label word for word, the blow, the effects, and about the same number of words. The shot keeps its time and its spoken line.",
  "- for camera_cannot_see, move the camera, not the action: film someone chased from AHEAD of them, looking back, so they come toward the camera with the danger behind them in the same picture; film someone going through a door from INSIDE, looking back out at the door. Then make `what` agree with the new camera: what they run toward is now behind the camera, so it is no longer in the picture.",
  "- your shot must join BOTH its neighbours: it begins as the shot before it ended, and it ends with everyone where, and facing the way, the next shot has them. When someone flees in this shot and in the next one stands, crouches, slides or fights with the pursuer in FRONT of them, this shot ends with them landing and spinning round to face the pursuer: write that turn.",
  "`why`: one short plain sentence.",
].join("\n");
export const stagingAsk = (sp: Pick<Screenplay, "places" | "cast" | "beats">) => [`PLACES\n${(sp.places ?? []).map((p) => `${p.id}: ${p.look}`).join("\n")}`, `CHARACTERS (their labels)\n${sp.cast.map((c) => c.label).join("\n")}`,
  `SHOTS\n${sp.beats.map((b, i) => `${i + 1} (${b.from}-${b.to} s${b.place ? `, ${b.place}` : ""}) CAMERA: ${b.camera} | ${b.what}`).join("\n")}`].join("\n\n");

const has = (t: string, label: string) => t.toLowerCase().includes(label.toLowerCase().replace(/^the /, ""));
/** The fixes that are kept: sure enough, with the same people in the shot, and not much longer (a longer shot is one the
 *  film engine skips things in). At most one shot in six: a script with more wrong than that is not mended shot by shot. */
export function stagingFixes(sp: Pick<Screenplay, "cast" | "beats">, raw: any): StagingFix[] {
  const seen = new Set<number>(), out: StagingFix[] = [];
  for (const x of (Array.isArray(raw?.fixes) ? raw.fixes : []) as any[]) {
    const n = Number(x?.shot), b = sp.beats[n - 1], camera = String(x?.camera ?? "").replace(/\s+/g, " ").trim(), what = String(x?.what ?? "").replace(/\s+/g, " ").trim();
    if (!b || seen.has(n) || !(Number(x?.sure) >= 3) || camera.length < 4 || camera.length > 300 || what.length < 20 || what.length > Math.max(b.what.length * 1.4, b.what.length + 80)) continue;
    if (sp.cast.some((c) => has(b.what, c.label) !== has(what, c.label))) continue;
    if (camera === b.camera && what === b.what) continue;
    seen.add(n); out.push({ shot: n, kind: String(x.kind), sure: Number(x.sure), why: String(x?.why ?? "").slice(0, 240), camera, what });
  }
  return out.sort((a, z) => z.sure - a.sure).slice(0, Math.max(2, Math.ceil(sp.beats.length / 6)));
}
/** The most a script waits for this read (measured: 9 s, 18 s at the longest). */
export const STAGING_WAIT_MS = 60_000;
/** The script with the shots that could not be staged written again, in place. Never throws. */
export async function mendStaging(d: ShortsDeps, sp: Screenplay, u: string): Promise<StagingFix[]> {
  const env = d.env ?? process.env, log = d.log ?? console.log;
  if (env.ANIME_STAGING === "off" || !sp.cast.length || sp.beats.length < 3) return [];
  try {
    let late: ReturnType<typeof setTimeout> | undefined;
    const out: any = await Promise.race([new Promise((_, no) => { late = setTimeout(() => no(new Error("not in time")), STAGING_WAIT_MS); }), askModel(d, { model: env.STUDIO_ANIME_STAGING_MODEL || "claude-opus-5-5", max_tokens: 12_000, system: STAGING_READER, output_config: { effort: "medium", format: { type: "json_schema", schema: STAGING_SCHEMA } },
      messages: [{ role: "user", content: stagingAsk(sp) }] }, "anime_staging", u, { attempt_ms: STAGING_WAIT_MS })]).finally(() => clearTimeout(late));
    const fixes = stagingFixes(sp, out);
    for (const f of fixes) { const b = sp.beats[f.shot - 1]; b.camera = f.camera; b.what = f.what; delete b.soft; }
    log(`[anime] staging ${JSON.stringify({ shots: sp.beats.length, found: (out?.fixes ?? []).length, mended: fixes.map((f) => `${f.shot}:${f.kind}`) })}`);
    return fixes;
  } catch (e: any) { log(`[anime] staging read skipped: ${String(e?.message ?? e).slice(0, 120)}`); return []; }
}
