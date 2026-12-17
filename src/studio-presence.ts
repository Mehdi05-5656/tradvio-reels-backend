// Who is in each shot of a clip (Dec 17 2026; owner: "When a user selects one person, ONLY that person should change
// throughout the entire video"; then: "I do not want a failed detection to result in replacing unselected people").
// Incident 2026-12-17-unpicked-person-changed-long-path: the long path sent every part with "replace the man in the gray
// striped tee", and in the part where he was absent the engine replaced the only person there.
//
// Builds on what exists: studio-people.ts (the people who matter, labels, face crops on probe.people), the camera cuts the
// long path plans with, and studio-keep-shots.ts (Trendjack's "keep as filmed": shots put back from the source after the
// render, each boundary snapped to the render's own cut).
//
// Per SHOT, one vision call (the picked people's face crops, then stills of every shot) answers yes / no / unsure:
// - yes: rendered.
// - no (confirmed absence): kept as filmed. A part of the plan whose shots are all "no" is never sent (no cost); a "no"
//   shot inside a part that is rendered is put back from the source afterwards (keepOriginalShots).
// - unsure after a second, closer look: rendered, then checked against the source (verifyShots); put back as filmed
//   unless the check confirms only picked people changed (a check that cannot run puts it back).
// - the picked person confirmed in no shot, even on the second look: nothing is rendered; the job ends with every credit
//   back ("target_not_found"). A check that cannot run at all is retried later; it never means "render everything".
import type { SupabaseClient } from "@supabase/supabase-js";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { command } from "./video-render.js";
import { templateById } from "./studio-trendjack.js";

export const PRESENCE_VERSION = 2;
export type Picked = { label: string; key: string | null };
export type Selection = { selected: Picked[]; others: number; source: "targets" | "cast" | "trendjack" };
export type Verdict = "yes" | "no" | "unsure";
export type Shot = { start: number; end: number };
export type ShotAnswer = Shot & { shot: number; present: Verdict; why: string; pass: 1 | 2; seen: boolean };
export type Presence = {
  v: number; selected: string[]; shots: ShotAnswer[]; established: boolean; passes: number;
  keep: number[];                   // parts of the plan never sent (every shot in them "no")
  restore: Array<[number, number]>; // "no" shots inside parts that are rendered: put back from the source after the render
  verify: Array<[number, number]>;  // "unsure" shots that are rendered: checked against the source after the render
};
export class PresenceUnavailable extends Error {}

/** Who was picked, when someone else in the clip matters too: the people picked on the page (options.targets), the people
 *  given a character each (options.cast with labels), or a Trendjack template that names one of several people (`who`). */
export function selection(options: any, probe: any): Selection | null {
  const people: any[] = Array.isArray(probe?.people) ? probe.people : [];
  const targets = Array.isArray(options?.targets) ? options.targets.map((x: any) => String(x ?? "").trim()).filter(Boolean) : [];
  const cast = Array.isArray(options?.cast) && options.cast.length > 1 && options.cast.every((m: any) => m?.label) ? options.cast.map((m: any) => String(m.label).trim()) : [];
  const picked: string[] = targets.length ? targets : cast;
  if (picked.length) {
    const others = people.length ? people.filter((p) => !picked.includes(String(p.label))).length : 1; // not found: assume someone else
    if (others < 1) return null;
    return { selected: picked.map((label) => ({ label, key: people.find((p) => String(p.label) === label)?.key ?? null })), others, source: targets.length ? "targets" : "cast" };
  }
  const t = probe?.trendjack ? templateById(probe.trendjack) : null;
  if (t && t.people > 1 && !t.everyone) return { selected: [{ label: t.who, key: null }], others: t.people - 1, source: "trendjack" };
  return null;
}

/** The switch (STUDIO_PRESENCE): "on" for every job, "off" (or unset) for none, or a comma list of account ids (the owner's
 *  live test before it opens to everyone). Off: the long path behaves as it did before this check existed. */
export function presenceOn(env: Record<string, string | undefined>, userId: string | null | undefined): boolean {
  const v = String(env.STUDIO_PRESENCE ?? "").trim().toLowerCase();
  if (v === "on") return true;
  if (!v || v === "off") return false;
  return !!userId && v.split(",").map((x) => x.trim()).includes(String(userId).toLowerCase());
}

const r2 = (n: number) => Math.round(n * 100) / 100;
/** The camera shots inside the window, from the cuts the plan used. */
export function shotsOf(window: number, cuts: number[]): Shot[] {
  const inner = [...new Set(cuts.map(r2))].filter((c) => c > 0.05 && c < window - 0.05).sort((a, b) => a - b);
  const b = [0, ...inner, r2(window)];
  return b.slice(0, -1).map((s, k) => ({ start: s, end: b[k + 1] }));
}

/** When to look inside each shot. First look: one still in a shot under 2.5 s, two under 6 s, three otherwise; over the
 *  budget, one each; over that, the longest shots only and the others marked unseen (an unseen shot is never "no").
 *  Second look (`close`): four stills a shot (one in a shot under half a second), for the shots still in doubt. */
export function stillPlan(shots: Shot[], close = false, budget = close ? 40 : 36): { times: number[][]; seen: boolean[] } {
  const want = (len: number) => (close ? (len < 0.5 ? 1 : 4) : len < 2.5 ? 1 : len < 6 ? 2 : 3);
  const frac: Record<number, number[]> = { 1: [0.5], 2: [0.3, 0.7], 3: [0.15, 0.5, 0.85], 4: [0.1, 0.37, 0.63, 0.9] };
  const full = shots.reduce((n, s) => n + want(s.end - s.start), 0) <= budget, one = shots.length <= budget;
  const longest = new Set([...shots.keys()].sort((a, b) => (shots[b].end - shots[b].start) - (shots[a].end - shots[a].start)).slice(0, budget));
  const times: number[][] = [], seen: boolean[] = [];
  for (const [i, s] of shots.entries()) {
    if (!full && !one && !longest.has(i)) { times.push([]); seen.push(false); continue; }
    const n = full ? want(s.end - s.start) : 1;
    times.push(frac[n].map((f) => r2(s.start + (s.end - s.start) * f))); seen.push(true);
  }
  return { times, seen };
}

/** From the answers per shot, what the job does: which parts are never sent, which shots are put back after the render,
 *  which are checked after it. Pure, so it is tested. Nothing is kept unless the picked person was found somewhere. */
export function decide(shots: ShotAnswer[], parts: Shot[]): Pick<Presence, "established" | "keep" | "restore" | "verify"> {
  const established = shots.some((s) => s.present === "yes");
  if (!established) return { established, keep: [], restore: [], verify: [] };
  const overlaps = (a: Shot, b: Shot) => Math.min(a.end, b.end) - Math.max(a.start, b.start) > 0.02;
  const keep = parts.map((p, i) => ({ p, i })).filter(({ p }) => { const inside = shots.filter((s) => overlaps(s, p)); return inside.length > 0 && inside.every((s) => s.present === "no"); }).map(({ i }) => i);
  const rendered = parts.filter((_, i) => !keep.includes(i));
  const inRendered = (s: Shot) => rendered.some((p) => overlaps(s, p));
  const restore = shots.filter((s) => s.present === "no" && inRendered(s)).map((s) => [s.start, s.end] as [number, number]);
  const verify = shots.filter((s) => s.present === "unsure" && inRendered(s)).map((s) => [s.start, s.end] as [number, number]);
  return { established, keep, restore, verify };
}

export const PRESENCE_PROMPT = `You check which shots of a video show the PICKED people, so only they are changed and every other shot is left exactly as filmed.

You get: a face crop or a description of each picked person (A, B, ...), then numbered stills grouped by shot (one camera shot each).

For EACH shot, answer whether ANY picked person appears in ANY of its stills:
- "yes": a picked person is visible, even partly hidden, turned away, small, at the edge, or passing behind something.
- "no": no still of that shot shows a picked person. Only answer "no" when you are sure.
- "unsure": you cannot tell (dark, blurred, too small, a face hidden while the clothes match).
Rules:
- Match a picked person by face, hair, build and clothing together. Two different people can wear similar clothes: same clothes but a different face, hair or build is NOT the picked person.
- Other people do not count: people who were not picked, bystanders, passers-by, faces on screens or posters, reflections.
- A shot showing only unpicked people, only bystanders, or nobody at all is "no".
- why: a few words (e.g. "only the man in the black vest", "picked man at left").`;
export const SECOND_LOOK = "This is a second, closer look at shots that were unclear, or at a video where the picked person was not found at first. Look carefully at every still.";
const SCHEMA = {
  type: "object", additionalProperties: false, required: ["shots"],
  properties: { shots: { type: "array", items: { type: "object", additionalProperties: false, required: ["shot", "present", "why"],
    properties: { shot: { type: "integer" }, present: { type: "string", enum: ["yes", "no", "unsure"] }, why: { type: "string" } } } } },
};

export type PresenceDeps = { env?: Record<string, string | undefined>; fetch?: typeof fetch; log?: (l: string) => void;
  still?: (video: string, at: number, target: string, size: number) => Promise<void> };
async function still(video: string, at: number, target: string, size: number) {
  await command("ffmpeg", ["-v", "error", "-nostdin", "-y", "-ss", Math.max(0, at).toFixed(3), "-i", video, "-frames:v", "1", "-vf", `scale='if(gt(iw,ih),${size},-2)':'if(gt(iw,ih),-2,${size})'`, "-q:v", "5", target], undefined, 60_000);
}
const jpeg = (b: Buffer) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b.toString("base64") } });

async function refs(sb: SupabaseClient, sel: Selection): Promise<any[]> {
  const content: any[] = [];
  for (const [i, p] of sel.selected.entries()) {
    let crop: Buffer | null = null;
    if (p.key) { const d = await sb.storage.from("studio-outputs").download(p.key).catch(() => null); if (d?.data) crop = Buffer.from(await d.data.arrayBuffer()); }
    content.push({ type: "text", text: `Picked person ${String.fromCharCode(65 + i)}: ${p.label}${crop ? " (face crop below)" : ""}` });
    if (crop) content.push(jpeg(crop));
  }
  return content;
}
/** One model call, tried twice; a call that fails both times throws PresenceUnavailable. */
async function ask(deps: PresenceDeps, userId: string, system: string, content: any[], schema: any, feature: string): Promise<any> {
  const env = deps.env ?? process.env;
  // loaded here, not at the top: studio-clips sits in an import cycle that breaks when this module is loaded first
  const { claudeJson } = await import("./studio-clips.js");
  let last: any = null;
  for (let k = 0; k < 2; k++) {
    try { return await claudeJson(deps as any, { model: env.STUDIO_PRESENCE_MODEL || "claude-sonnet-5-5", max_tokens: 2000, output_config: { effort: "low", format: { type: "json_schema", schema } }, system, messages: [{ role: "user", content }] }, feature, userId); }
    catch (e) { last = e; }
  }
  throw new PresenceUnavailable(`the check could not run: ${String((last as any)?.message ?? last).slice(0, 120)}`);
}

/** Looks at the given shots (indexes into `shots`) and returns an answer for each; a shot left unanswered or unseen is unsure. */
async function look(sb: SupabaseClient, deps: PresenceDeps, userId: string, video: string, dir: string, shots: Shot[], which: number[], sel: Selection, close: boolean): Promise<Map<number, { present: Verdict; why: string; seen: boolean }>> {
  const subset = which.map((i) => shots[i]);
  const plan = stillPlan(subset, close);
  const content: any[] = [...(await refs(sb, sel))];
  for (const [k, ts] of plan.times.entries()) {
    if (!ts.length) continue;
    const s = subset[k];
    content.push({ type: "text", text: `Shot ${k + 1} (${s.start.toFixed(2)}-${s.end.toFixed(2)} s):` });
    for (const [j, t] of ts.entries()) { const f = join(dir, `${close ? "c" : "a"}${which[k]}-${j}.jpg`); await (deps.still ?? still)(video, t, f, close ? 768 : 512); content.push(jpeg(await readFile(f))); }
  }
  content.push({ type: "text", text: `Answer for every shot listed (${plan.times.filter((t) => t.length).length}).` });
  const out = await ask(deps, userId, close ? `${PRESENCE_PROMPT}\n\n${SECOND_LOOK}` : PRESENCE_PROMPT, content, SCHEMA, "people_presence");
  const got = new Map<number, { present: Verdict; why: string; seen: boolean }>();
  for (const x of Array.isArray(out?.shots) ? out.shots : []) {
    const k = Number(x?.shot) - 1; if (!(k >= 0 && k < subset.length) || !plan.seen[k]) continue;
    got.set(which[k], { present: ["yes", "no", "unsure"].includes(x?.present) ? x.present : "unsure", why: String(x?.why ?? "").slice(0, 80), seen: true });
  }
  for (const [k, i] of which.entries()) if (!got.has(i)) got.set(i, { present: "unsure", why: plan.seen[k] ? "not answered" : "not looked at", seen: plan.seen[k] });
  return got;
}

/** The whole check: a first look at every shot; a second, closer look at the shots in doubt (or at every shot when the
 *  picked person was not found at all); then the decision. Throws PresenceUnavailable when a look cannot run. */
export async function piecePresence(sb: SupabaseClient, deps: PresenceDeps, job: { id: string; user_id: string }, video: string,
  parts: Shot[], sel: Selection, cuts: number[] = []): Promise<Presence> {
  const window = parts.length ? parts[parts.length - 1].end : 0;
  const shots = shotsOf(window, cuts);
  const dir = await mkdtemp(join(tmpdir(), "studio-presence-"));
  try {
    const answers = new Map<number, { present: Verdict; why: string; seen: boolean; pass: 1 | 2 }>();
    const first = await look(sb, deps, job.user_id, video, dir, shots, [...shots.keys()], sel, false);
    for (const [i, a] of first) answers.set(i, { ...a, pass: 1 });
    let passes = 1;
    const found = [...answers.values()].some((a) => a.present === "yes");
    const again = found ? [...answers.entries()].filter(([, a]) => a.present === "unsure").map(([i]) => i) : [...shots.keys()];
    if (again.length) {
      passes = 2;
      const second = await look(sb, deps, job.user_id, video, dir, shots, again, sel, true);
      for (const [i, a] of second) if (a.seen) answers.set(i, { ...a, pass: 2 });
    }
    const list: ShotAnswer[] = shots.map((s, i) => ({ shot: i + 1, ...s, ...(answers.get(i) ?? { present: "unsure" as Verdict, why: "not answered", seen: false, pass: 1 as const }) }));
    return { v: PRESENCE_VERSION, selected: sel.selected.map((s) => s.label), shots: list, passes, ...decide(list, parts) };
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}

export const VERIFY_PROMPT = `Each pair is the same moment of a video: first the ORIGINAL frame, then the RESULT after some people were replaced by a character. Only the PICKED people (listed first) were meant to be replaced.

For each shot answer:
- "ok": in the result, every person who changed is a picked person (or nobody changed and no picked person is in the original), and everyone else looks as in the original.
- "wrong": someone who is NOT a picked person was changed or replaced.
- "unsure": you cannot tell.
why: a few words.`;
const VERIFY_SCHEMA = {
  type: "object", additionalProperties: false, required: ["shots"],
  properties: { shots: { type: "array", items: { type: "object", additionalProperties: false, required: ["shot", "result", "why"],
    properties: { shot: { type: "integer" }, result: { type: "string", enum: ["ok", "wrong", "unsure"] }, why: { type: "string" } } } } },
};
/** After the render: for each doubtful shot, original and result side by side. Returns the shots to put back as filmed:
 *  every shot not confirmed "ok" (a check that cannot run puts them all back: never a guess that unpicked people are fine). */
export async function verifyShots(sb: SupabaseClient, deps: PresenceDeps, job: { id: string; user_id: string }, result: string, source: string,
  shots: Array<[number, number]>, sel: Selection): Promise<{ restore: Array<[number, number]>; answers: Array<{ at: [number, number]; result: string; why: string }> }> {
  if (!shots.length) return { restore: [], answers: [] };
  const dir = await mkdtemp(join(tmpdir(), "studio-verify-"));
  try {
    const content: any[] = [...(await refs(sb, sel))];
    for (const [k, [a, b]] of shots.entries()) {
      content.push({ type: "text", text: `Shot ${k + 1} (${a.toFixed(2)}-${b.toFixed(2)} s):` });
      for (const f of [0.3, 0.7]) {
        const t = r2(a + (b - a) * f), o = join(dir, `o${k}-${f}.jpg`), r = join(dir, `r${k}-${f}.jpg`);
        await (deps.still ?? still)(source, t, o, 512); await (deps.still ?? still)(result, t, r, 512);
        content.push({ type: "text", text: `original at ${t.toFixed(2)} s:` }, jpeg(await readFile(o)), { type: "text", text: "result:" }, jpeg(await readFile(r)));
      }
    }
    let out: any;
    try { out = await ask(deps, job.user_id, VERIFY_PROMPT, content, VERIFY_SCHEMA, "people_presence_verify"); }
    catch (e) { return { restore: shots, answers: shots.map((at) => ({ at, result: "check_failed", why: String((e as any)?.message ?? e).slice(0, 80) })) }; }
    const by = new Map<number, any>((Array.isArray(out?.shots) ? out.shots : []).map((x: any) => [Number(x?.shot) - 1, x]));
    const answers = shots.map((at, k) => ({ at, result: ["ok", "wrong", "unsure"].includes(by.get(k)?.result) ? by.get(k).result : "unsure", why: String(by.get(k)?.why ?? "").slice(0, 80) }));
    return { restore: answers.filter((x) => x.result !== "ok").map((x) => x.at), answers };
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}
