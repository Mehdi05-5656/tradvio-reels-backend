// The moments a creator's own wording hid from the word search (ugc-talk.ts findBeats): one Claude Haiku call reads
// their numbered words and says where each missing moment starts, by meaning. About $0.001 a take, asked only when
// something is missing; without a key or on a failure the moments simply stay missing (their clips are left out).
import { claudeBody } from "./claude-body.js";
import { logClaudeCost } from "./studio-pricing.js";
import { beatQuestion, mergeBeatAnswers, redoCuts, redoQuestion, type BeatHit, type TalkBeat, type Word } from "./ugc-talk.js";

export const TALK_MODEL = "claude-haiku-5-5";
export async function askBeats(words: Word[], beats: TalkBeat[], hits: BeatHit[], o: { env?: Record<string, string | undefined>; log?: (l: string) => void; fetch?: typeof fetch; user?: string | null; /** the first word of the body (the hook before it is not searched) */ from?: number } = {}): Promise<BeatHit[]> {
  const env = o.env ?? process.env, key = env.ANTHROPIC_API_KEY, from = o.from ?? 0, q = beatQuestion(words, beats, hits, from);
  if (!key || !q.missing.length || words.length - from < 5) return hits;
  try {
    const model = env.STUDIO_UGC_TALK_MODEL || TALK_MODEL;
    const r = await (o.fetch ?? fetch)("https://api.anthropic.com/v1/messages", {
      method: "POST", redirect: "error", headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: claudeBody({ model, max_tokens: 800, system: q.system, output_config: { format: { type: "json_schema", schema: q.schema } }, messages: [{ role: "user", content: q.user }] }),
      signal: AbortSignal.timeout(40_000),
    });
    if (!r.ok) { (o.log ?? console.log)(`[ugc] talk moments ${r.status}`); return hits; }
    const body: any = await r.json(); logClaudeCost(o.log, "ugc talk moments", String(body?.model ?? model), body?.usage, o.user ?? null);
    const j = JSON.parse((body?.content ?? []).find((b: any) => b?.type === "text")?.text ?? "{}");
    return mergeBeatAnswers(words, beats, hits, Array.isArray(j.moments) ? j.moments : [], from);
  } catch (e: any) { (o.log ?? console.log)(`[ugc] talk moments failed: ${String(e?.message ?? e).slice(0, 120)}`); return hits; }
}

/** The earlier tries a later one replaced (owner, Dec 9 2026: "go with their latest take per step"): one Claude
 *  Haiku call reads the numbered words with their stops and proposes stretches to cut; redoCuts (ugc-talk.ts) makes
 *  only the safe ones. `already`: what the plain rules cut. Returns the cuts to add, or null when the model was not
 *  asked or did not answer (no key, switched off with STUDIO_UGC_REDO=off, a failure): the plain rules stand alone. */
export async function askRedos(words: Word[], beats: TalkBeat[], from: number, already: Array<[number, number]> = [], o: { env?: Record<string, string | undefined>; log?: (l: string) => void; fetch?: typeof fetch; user?: string | null } = {}): Promise<Array<[number, number]> | null> {
  const env = o.env ?? process.env, key = env.ANTHROPIC_API_KEY;
  if (!key || env.STUDIO_UGC_REDO === "off" || words.length < 12) return null;
  try {
    const model = env.STUDIO_UGC_REDO_MODEL || env.STUDIO_UGC_TALK_MODEL || TALK_MODEL, q = redoQuestion(words, beats, from);
    const r = await (o.fetch ?? fetch)("https://api.anthropic.com/v1/messages", {
      method: "POST", redirect: "error", headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: claudeBody({ model, max_tokens: 4000, system: q.system, output_config: { format: { type: "json_schema", schema: q.schema } }, messages: [{ role: "user", content: q.user }] }),
      signal: AbortSignal.timeout(40_000),
    });
    if (!r.ok) { (o.log ?? console.log)(`[ugc] talk redos ${r.status}`); return null; }
    const body: any = await r.json(); logClaudeCost(o.log, "ugc talk redos", String(body?.model ?? model), body?.usage, o.user ?? null);
    const j = JSON.parse((body?.content ?? []).find((b: any) => b?.type === "text")?.text ?? "{}"), asked: Array<{ from: number; to: number; why?: string }> = Array.isArray(j.cuts) ? j.cuts : [];
    const made = redoCuts(words, beats, from, asked, already);
    (o.log ?? console.log)(`[ugc] talk redos ${JSON.stringify({ asked: asked.length, made: made.length, cuts: made.map(([a, b]) => `${a}-${b}`), refused: asked.filter((x) => !made.some(([a, b]) => a === x.from && b === x.to)).map((x) => `${x.from}-${x.to}`) })}`);
    return made;
  } catch (e: any) { (o.log ?? console.log)(`[ugc] talk redos failed: ${String(e?.message ?? e).slice(0, 120)}`); return null; }
}
