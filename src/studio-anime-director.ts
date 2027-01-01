// Anime Studio's director: GPT-6.3 Astra (owner, Dec 15 2026: "we will go with astra ... yes we will stick with astra
// for this"), reached through our fal account's OpenRouter route, as in the R&D (anime-rnd/ears/hear.py,
// energy1/director.py). It writes the series and every episode's shot table. Claude Sonnet is the fallback when Astra
// does not answer or answers something unreadable, so a person never waits on one supplier.
//   STUDIO_ANIME_DIRECTOR = "astra" (default) | "claude"
//   STUDIO_ANIME_DIRECTOR_MODEL = the Claude fallback (default claude-sonnet-5-5)
// Each Astra answer's cost is logged the way Claude's are ([cost] lines read by the cost ledger).
import { ShortsError, answerJson, askModel, type ShortsDeps } from "./studio-shorts.js";
import { recordCost } from "./studio-costs.js";
import { FETCH_GIVES_UP_MS, patientPost } from "./patient-fetch.js";

export const ASTRA_MODEL = "openai/gpt-6.3-astra";
/** Named-character shows (studio-anime-fan.ts FAN_WRITER_MODEL). */
export const FAN_DIRECTOR_MODEL = "google/gemini-4-hydrogen";
export const ASTRA_URL = "https://fal.run/openrouter/router/openai/v1/chat/completions";
export type DirectorAsk = { system: string; user: string; schema: Record<string, any>; max_tokens: number; attempt_ms?: number;
  /** a show with named characters (studio-anime-fan.ts): Gemini, then Astra, never Claude (Claude replaced Naruto and Goku
   *  with invented characters 6 of 6 times in the R&D of Dec 19 2026; Gemini kept them 4 of 4) */ fan?: boolean;
  /** the most Gemini may write for this one, its thinking included (else worked out from max_tokens) */ gemini_room?: number;
  /** told which writer's answer is the one returned */ by?: (model: string) => void };

/** The most Gemini may write in one answer. */
export const GEMINI_ROOM = 65000;
/** Astra's request body: the system and the person's part, the answer held to the schema. */
export function astraBody(a: DirectorAsk, model = ASTRA_MODEL) {
  // Gemini thinks first and its thinking counts against max_tokens (live, Dec 19 2026: a named-character short's
  // storyboard stopped at exactly 8,000 tokens twice and was lost): its answer gets its own room, its thinking a cap,
  // as the worker gives it (kage-motion anime-fan.ts ask)
  // And twice the answer's room on top (Dec 24 2026: all 7 lost screenplays since Dec 20 had stopped at exactly the old
  // limit, 20,600 tokens for a minute and 32,260 for the owner's 2:46; it thinks past its cap, and Japanese lines come
  // with their English). Only what is written is paid for.
  const gemini = model === FAN_DIRECTOR_MODEL;
  return { model, max_tokens: gemini ? Math.min(GEMINI_ROOM, a.gemini_room ?? a.max_tokens * 2 + 10000) : a.max_tokens, ...(gemini ? { reasoning: { max_tokens: 4000 } } : {}), temperature: 0.7,
    messages: [{ role: "system", content: a.system }, { role: "user", content: a.user }],
    response_format: { type: "json_schema", json_schema: { name: "answer", strict: true, schema: a.schema } } };
}
/** The answer's JSON, or null when there is none (an empty or cut-off answer counts as no answer: R&D, Dec 16 2026, a
 *  check call returned content None and must never count as a pass). */
export function astraAnswer(body: any): any | null {
  const text = body?.choices?.[0]?.message?.content;
  if (typeof text !== "string" || !text.trim()) return null;
  try { return answerJson(text.replace(/^```(?:json)?\s*|\s*```$/g, "")); } catch { return null; }
}

/** How long to wait before asking again after a try the host itself refused at once. */
export const DIRECTOR_REST = [3_000, 10_000, 20_000];
/** The director's answer, from Astra, else from Claude. `feature` names it in the cost log. */
export async function askDirector(d: ShortsDeps, a: DirectorAsk, feature: string, user: string | null): Promise<any> {
  const env = d.env ?? process.env, log = d.log ?? ((s: string) => console.log(s));
  const useAstra = (a.fan || String(env.STUDIO_ANIME_DIRECTOR ?? "astra").toLowerCase() !== "claude") && !!env.FAL_KEY;
  if (useAstra) {
    const models = a.fan ? [FAN_DIRECTOR_MODEL, FAN_DIRECTOR_MODEL, ASTRA_MODEL, ASTRA_MODEL] : [ASTRA_MODEL, ASTRA_MODEL];
    // (four tries used to go out within a second when the host itself was refusing: a short blip lost the script)
    const rest = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    for (let n = 1; n <= models.length; n++) { const model = models[n - 1], began = Date.now(); let down = false;
      try {
        const wait = a.attempt_ms ?? 240_000, asked = { signal: AbortSignal.timeout(wait), headers: { authorization: `Key ${String(env.FAL_KEY).trim()}`, "content-type": "application/json" }, body: JSON.stringify(astraBody(a, model)) };
        // (fetch gives up by itself at five minutes, before a very long script is finished: Dec 28 2026, patient-fetch.ts)
        const r = !d.fetch && wait >= FETCH_GIVES_UP_MS ? await patientPost(ASTRA_URL, asked) : await (d.fetch ?? fetch)(ASTRA_URL, { method: "POST", redirect: "error", ...asked });
        const body: any = r.ok ? await r.json() : null;
        const usd = Number(body?.usage?.cost);
        if (body) {
          const cost = Number.isFinite(usd) ? usd : 0, props = { model, input: body?.usage?.prompt_tokens ?? null, output: body?.usage?.completion_tokens ?? null, reported: Number.isFinite(usd) };
          log(`[cost] astra ${JSON.stringify({ feature, ...props, usd: Math.round(cost * 10000) / 10000 })}`);
          recordCost({ user_id: user ?? null, tool: "anime", provider: "fal", product: `openrouter/${model}`, source: feature, units: { input_tokens: Number(props.input) || 0, output_tokens: Number(props.output) || 0, calls: 1 }, usd: cost, basis: props.reported ? "metered" : "estimated", note: props.reported ? null : "the route reported no cost" });
        }
        const out = astraAnswer(body);
        if (out) { a.by?.(model); return out; }
        const cut = body?.choices?.[0]?.finish_reason === "length" || Number(body?.usage?.completion_tokens) >= astraBody(a, model).max_tokens;
        log(`[anime] director answer lost ${JSON.stringify({ feature, attempt: n, status: r.status, ...(cut ? { cut: true } : {}), ...(body ? { finish: body?.choices?.[0]?.finish_reason ?? null, chars: String(body?.choices?.[0]?.message?.content ?? "").length, refused: !!body?.choices?.[0]?.message?.refusal, error: body?.error?.message ? String(body.error.message).slice(0, 120) : undefined } : {}) })}`);
        // cut off at its limit: the same writer would only be cut off again (two minutes each), so the other one is asked
        while (cut && a.fan && models[n] === model) n++;
        down = r.status === 429 || r.status >= 500;
      } catch (e: any) { down = true; log(`[anime] director answer lost ${JSON.stringify({ feature, attempt: n, error: String(e?.message ?? e).slice(0, 120) })}`); }
      if (down && n < models.length && Date.now() - began < 20_000) await rest(DIRECTOR_REST[n - 1] ?? 20_000);
    }
    if (a.fan) throw new ShortsError("anime_director_busy", "The director is busy right now. Try again in a minute; nothing was charged.", 503, true);
    log(`[anime] director falls back to Claude ${JSON.stringify({ feature })}`);
  }
  if (a.fan) throw new ShortsError("anime_not_set_up", "Named characters are not set up yet.", 503);
  try {
    return await askModel(d, { model: env.STUDIO_ANIME_DIRECTOR_MODEL || "claude-sonnet-5-5", max_tokens: a.max_tokens, system: a.system, output_config: { format: { type: "json_schema", schema: a.schema } },
      messages: [{ role: "user", content: a.user }] }, feature, user, { attempt_ms: a.attempt_ms ?? 240_000 });
  } catch (e) {
    if (e instanceof ShortsError) throw e;
    throw new ShortsError("anime_director_busy", "The director is busy right now. Try again in a minute; nothing was charged.", 503, true);
  }
}
