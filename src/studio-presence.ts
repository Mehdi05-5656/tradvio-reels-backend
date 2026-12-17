// Who is in each part of a clip (Dec 17 2026; owner: "When a user selects one person, ONLY that person should change
// throughout the entire video ... Where the selected person is absent, preserve the original footage without sending
// that shot for unnecessary generation"). Incident 2026-12-17-unpicked-person-changed-long-path: the long path sent every
// part with "replace the man in the gray striped tee", and in the part where he was absent the engine replaced the only
// person there.
//
// What this adds to what exists: studio-people.ts finds the people who matter (labels, face crops; probe.people) and the
// long path already cuts a clip into one part per camera shot (studio-longpath.ts shotPieces). Before anything is sent,
// one vision call looks at 2-3 stills of every part beside the picked people's own face crops and says, per part, whether
// a picked person is in it. A part where they are clearly absent is kept as filmed: never sent, its original footage goes
// into the video. "unsure", a failed check, or every part looking empty all mean: render, as before.
import type { SupabaseClient } from "@supabase/supabase-js";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { command } from "./video-render.js";
import { templateById } from "./studio-trendjack.js";

export const PRESENCE_VERSION = 1;
export type Picked = { label: string; key: string | null };
export type Selection = { selected: Picked[]; others: number; source: "targets" | "cast" | "trendjack" };
export type PartAnswer = { part: number; present: "yes" | "no" | "unsure"; why: string };
export type Presence = { v: number; selected: string[]; parts: PartAnswer[]; keep: number[]; note?: string };

/** Who was picked, when someone else in the clip matters too (only then can a part hold only people who must not change):
 *  the people picked on the page (options.targets), the people given a character each (options.cast with labels), or a
 *  Trendjack template that names one of several people (its `who`). null: everyone changes, or there is one person. */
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

/** When to look inside a part: every camera shot in it at least once (a part on the Seedance plan can hold many shots;
 *  three stills spread over a 14-cut part missed the named man entirely on the Closer clip, Dec 17 2026), two or three
 *  moments in a longer shot, away from the cut's own frames. When there are more shots than `maxStills`, the longest
 *  shots are looked at and a part with any shot left unseen is marked incomplete: it is never kept as filmed. */
export function partTimes(pieces: Array<{ start: number; end: number }>, cuts: number[] = [], maxStills = 36): { times: number[][]; complete: boolean[] } {
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const shots = pieces.map((p) => {
    const inner = [...new Set(cuts.map(r2))].filter((c) => c > p.start + 0.05 && c < p.end - 0.05).sort((a, b) => a - b);
    const b = [p.start, ...inner, p.end];
    return b.slice(0, -1).map((s, k) => ({ s, e: b[k + 1] }));
  });
  const all = shots.flat().length;
  const per = (len: number) => (len < 2.5 ? 1 : len < 6 ? 2 : 3);
  let budget = shots.flat().reduce((n, x) => n + per(x.e - x.s), 0) <= maxStills ? "full" : all <= maxStills ? "one" : "longest";
  const longest = new Set(shots.flat().sort((a, b) => (b.e - b.s) - (a.e - a.s)).slice(0, maxStills).map((x) => `${x.s}`));
  const times: number[][] = [], complete: boolean[] = [];
  for (const list of shots) {
    const t: number[] = []; let seenAll = true;
    for (const x of list) {
      const len = x.e - x.s;
      if (budget === "longest" && !longest.has(`${x.s}`)) { seenAll = false; continue; }
      const n = budget === "full" ? per(len) : 1;
      const fr = n === 1 ? [0.5] : n === 2 ? [0.3, 0.7] : [0.15, 0.5, 0.85];
      for (const f of fr) t.push(r2(x.s + len * f));
    }
    if (!t.length) { const p = list[0]; t.push(r2((p.s + list[list.length - 1].e) / 2)); seenAll = false; }
    times.push(t); complete.push(seenAll);
  }
  return { times, complete };
}

/** The parts to keep as filmed: only a clear "no". If every part came back "no" (the picked person was not found at
 *  all), nothing is kept: the job renders as before rather than deliver an unchanged video. */
export function keepPlan(parts: PartAnswer[], count: number, complete?: boolean[]): number[] {
  const no = parts.filter((p) => p.present === "no" && p.part >= 1 && p.part <= count && complete?.[p.part - 1] !== false).map((p) => p.part - 1);
  const keep = [...new Set(no)].sort((a, b) => a - b);
  return keep.length >= count ? [] : keep;
}

export const PRESENCE_PROMPT = `You check which parts of a video show the PICKED people, so only they are changed and every other part is left exactly as filmed.

You get: a face crop or a description of each picked person (A, B, ...), then numbered stills grouped by part (each part is one stretch of the video, usually one camera shot).

For EACH part, answer whether ANY picked person appears in ANY of its stills:
- "yes": a picked person is visible, even partly hidden, turned away, small, at the edge, or passing behind something.
- "no": no still of that part shows a picked person. Only answer "no" when you are sure.
- "unsure": you cannot tell (dark, blurred, too small, a face hidden while the clothes match).
Rules:
- Match a picked person by face, hair, build and clothing together. Two different people can wear similar clothes: same clothes but a different face, hair or build is NOT the picked person.
- Other people do not count: people who were not picked, bystanders, passers-by, faces on screens or posters, reflections.
- A part showing only unpicked people, only bystanders, or nobody at all is "no".
- why: a few words (e.g. "only the man in the black vest", "picked man at left").`;
const SCHEMA = {
  type: "object", additionalProperties: false, required: ["parts"],
  properties: { parts: { type: "array", items: { type: "object", additionalProperties: false, required: ["part", "present", "why"],
    properties: { part: { type: "integer" }, present: { type: "string", enum: ["yes", "no", "unsure"] }, why: { type: "string" } } } } },
};

export type PresenceDeps = { env?: Record<string, string | undefined>; fetch?: typeof fetch; log?: (l: string) => void;
  still?: (video: string, at: number, target: string) => Promise<void> };
async function smallStill(video: string, at: number, target: string) {
  await command("ffmpeg", ["-v", "error", "-nostdin", "-y", "-ss", Math.max(0, at).toFixed(3), "-i", video, "-frames:v", "1", "-vf", "scale='if(gt(iw,ih),512,-2)':'if(gt(iw,ih),-2,512)'", "-q:v", "5", target], undefined, 60_000);
}
const jpeg = (b: Buffer) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b.toString("base64") } });

/** One call: which parts show a picked person. Throws when the check cannot run (the caller renders everything then). */
export async function piecePresence(sb: SupabaseClient, deps: PresenceDeps, job: { id: string; user_id: string }, video: string,
  pieces: Array<{ start: number; end: number }>, sel: Selection, cuts: number[] = []): Promise<Presence> {
  const env = deps.env ?? process.env;
  const dir = await mkdtemp(join(tmpdir(), "studio-presence-"));
  try {
    const content: any[] = [];
    for (const [i, p] of sel.selected.entries()) {
      const name = String.fromCharCode(65 + i);
      let crop: Buffer | null = null;
      if (p.key) { const d = await sb.storage.from("studio-outputs").download(p.key).catch(() => null); if (d?.data) crop = Buffer.from(await d.data.arrayBuffer()); }
      content.push({ type: "text", text: `Picked person ${name}: ${p.label}${crop ? " (face crop below)" : ""}` });
      if (crop) content.push(jpeg(crop));
    }
    const { times, complete } = partTimes(pieces, cuts);
    for (const [i, ts] of times.entries()) {
      content.push({ type: "text", text: `Part ${i + 1} (${pieces[i].start.toFixed(1)}-${pieces[i].end.toFixed(1)} s):` });
      for (const [k, t] of ts.entries()) { const f = join(dir, `p${i + 1}-${k + 1}.jpg`); await (deps.still ?? smallStill)(video, t, f); content.push(jpeg(await readFile(f))); }
    }
    content.push({ type: "text", text: `Answer for all ${pieces.length} parts.` });
    // loaded here, not at the top: studio-clips sits in an import cycle that breaks when this module is loaded first
    const { claudeJson } = await import("./studio-clips.js");
    const out = await claudeJson(deps as any, { model: env.STUDIO_PRESENCE_MODEL || "claude-sonnet-5-5", max_tokens: 1500,
      output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } }, system: PRESENCE_PROMPT,
      messages: [{ role: "user", content }] }, "people_presence", job.user_id);
    const parts: PartAnswer[] = (Array.isArray(out?.parts) ? out.parts : []).map((x: any) => ({ part: Number(x?.part), present: ["yes", "no", "unsure"].includes(x?.present) ? x.present : "unsure", why: String(x?.why ?? "").slice(0, 80) }));
    // a part the answer left out is rendered (as before)
    for (let i = 1; i <= pieces.length; i++) if (!parts.some((x) => x.part === i)) parts.push({ part: i, present: "unsure", why: "not answered" });
    parts.sort((a, b) => a.part - b.part);
    const keep = keepPlan(parts, pieces.length, complete);
    const allNo = parts.filter((x) => x.part <= pieces.length).every((x) => x.present === "no");
    return { v: PRESENCE_VERSION, selected: sel.selected.map((s) => s.label), parts: parts.filter((x) => x.part >= 1 && x.part <= pieces.length), keep, ...(allNo ? { note: "picked person found in no part: every part rendered" } : {}) };
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}
