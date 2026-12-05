// Micro Drama, the director (docs/micro-drama/PLAN.md, Dec 4 2026).
//
// OpenArt's Micro Drama (verified Dec 4 2026: vertical 720x1280, ~10 s scenes with native sound and several hard-cut
// shots inside each, the cast as reference pictures; Seedance 2.0 reference-to-video) made ours: 0-4 characters, the
// story (up to 5,000 characters), an optional vibe, and a length (30 s / 60 s, the default / 90 s / 2 min). Claude
// writes the episode: a hook in the first two seconds, beats that escalate, a twist and a cliffhanger, as N scenes of
// 10 s. Each scene is one Seedance 2.0 reference-to-video call (720p, 9:16, audio on) with its cast as @Image
// references; scenes are joined into the episode and opened as an Editing Studios project, where each scene can be
// re-prompted and re-made on its own (only that scene is paid for).
//
// This file holds the pure parts (lengths, the price, the director's prompt and schema, checking what comes back, the
// Seedance prompt for a scene) and the one Claude call. The job runner and routes come next (phase 1).

export type DramaVibe = "romance" | "thriller" | "comedy" | "horror" | "custom";
export type DramaLength = 30 | 60 | 90 | 120;
export const DRAMA_LENGTHS: DramaLength[] = [30, 60, 90, 120];
export const DEFAULT_LENGTH: DramaLength = 60;
export const SCENE_SECONDS = 10;
export const MAX_CAST = 4;
export const MAX_STORY = 5000;
/** OpenArt's engine, and ours (docs/micro-drama/PLAN.md); 2.5 / MAGI-2 can take over by env later */
export const SCENE_ENDPOINT = "bytedance/seedance-2.0/reference-to-video";

export type CastMember = { name: string; /** what they look like and who they are (for a described character, also the picture's prompt) */ describe: string; asset_id?: string | null };
export type DramaInput = { cast: CastMember[]; story: string; vibe?: DramaVibe | null; vibe_text?: string | null; length?: number };

export type SceneLine = { who: string; text: string };
export type Scene = {
  n: number; title: string; place: string;
  /** names of the cast in this scene, as in DramaInput.cast */ cast: string[];
  /** what we see, cut by cut: 2-4 shots (framing, action, camera) */ shots: string[];
  lines: SceneLine[]; sound: string;
};
export type Episode = { title: string; logline: string; hook: string; cliffhanger: string; scenes: Scene[] };

export class DramaError extends Error {
  constructor(public code: string, message: string, public status = 400, public retry = false) { super(message); }
}

/** The length asked for, as one we offer (60 s when unknown). */
export function dramaLength(raw: unknown): DramaLength {
  const n = Number(raw);
  return (DRAMA_LENGTHS as number[]).includes(n) ? (n as DramaLength) : DEFAULT_LENGTH;
}
export const sceneCount = (len: DramaLength) => Math.round(len / SCENE_SECONDS);

/** The person's input, cleaned: at most 4 cast members with a name and a description, the story trimmed to 5,000. */
export function checkInput(raw: any): Required<Pick<DramaInput, "cast" | "story">> & { vibe: DramaVibe | null; vibe_text: string | null; length: DramaLength } {
  const story = String(raw?.story ?? "").trim().slice(0, MAX_STORY);
  if (story.length < 12) throw new DramaError("drama_story_short", "Say what happens in your story (a sentence or two at least)");
  const castIn: any[] = Array.isArray(raw?.cast) ? raw.cast : [];
  if (castIn.length > MAX_CAST) throw new DramaError("drama_cast_too_many", `Up to ${MAX_CAST} characters`);
  const seen = new Set<string>();
  const cast = castIn.map((c, i) => {
    const name = String(c?.name ?? "").trim().slice(0, 40) || `Character ${i + 1}`;
    const key = name.toLowerCase();
    if (seen.has(key)) throw new DramaError("drama_cast_duplicate", `Two characters are called ${name}`);
    seen.add(key);
    const describe = String(c?.describe ?? "").trim().slice(0, 600);
    const asset_id = typeof c?.asset_id === "string" && c.asset_id ? c.asset_id : null;
    if (!asset_id && describe.length < 6) throw new DramaError("drama_cast_undescribed", `Describe ${name}, or import a picture`);
    return { name, describe, asset_id };
  });
  const vibes: DramaVibe[] = ["romance", "thriller", "comedy", "horror", "custom"];
  const vibe = vibes.includes(raw?.vibe) ? (raw.vibe as DramaVibe) : null;
  const vibe_text = vibe === "custom" ? String(raw?.vibe_text ?? "").trim().slice(0, 200) || null : null;
  return { cast, story, vibe, vibe_text, length: dramaLength(raw?.length) };
}

const VIBE_WORDS: Record<DramaVibe, string> = {
  romance: "Romance: longing looks, near-misses, a confession that changes everything; warm, intimate light.",
  thriller: "Thriller: dread that builds, secrets, a threat closing in; cold light, tight framing, silence before the hit.",
  comedy: "Comedy: escalating misunderstandings, deadpan reactions, a punchline at the end of every scene; bright light.",
  horror: "Horror: something wrong in an ordinary place, slow reveals, a scare that lands on the cut; dark, low light.",
  custom: "",
};

export const DIRECTOR_SYSTEM = [
  "You direct vertical micro dramas: short, addictive, made for TikTok, Reels and Shorts. Viewers decide in the first two seconds whether to keep watching, so every episode opens on a hook (a slap, a secret, a shocking line, a threat) and ends on a cliffhanger that makes them need the next part.",
  "You write one episode as scenes of exactly 10 seconds. Each scene is filmed by a video model in one take that can contain 2 to 4 hard-cut shots (for example: a wide two-shot, then a close-up on one face, then a reverse close-up). Write each shot so a camera crew could film it: framing, what the people do, camera movement.",
  "Dialogue is spoken aloud by the characters and lip-synced, so it must fit the time: at most about 22 spoken words in a scene, in short natural lines (people interrupt, whisper, snap). Melodrama is welcome: big emotions, sharp lines, reveals. No narrator.",
  "Use only the cast you are given, by their exact names, and keep how they look exactly as described in every scene. Extras (a waiter, a crowd, a police officer) may appear without lines. Places should be vivid and filmable in 10 seconds.",
  "Keep it safe for social platforms: no sex, no graphic gore, no real people or brands, no minors in romance or danger.",
  "Escalate every scene. The last scene ends on the cliffhanger, mid-moment, with no resolution.",
].join("\n");

export const EPISODE_SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["title", "logline", "hook", "cliffhanger", "scenes"],
  properties: {
    title: { type: "string" }, logline: { type: "string" }, hook: { type: "string" }, cliffhanger: { type: "string" },
    scenes: { type: "array", items: {
      type: "object", additionalProperties: false, required: ["title", "place", "cast", "shots", "lines", "sound"],
      properties: {
        title: { type: "string" }, place: { type: "string" },
        cast: { type: "array", items: { type: "string" } },
        shots: { type: "array", items: { type: "string" } },
        lines: { type: "array", items: { type: "object", additionalProperties: false, required: ["who", "text"], properties: { who: { type: "string" }, text: { type: "string" } } } },
        sound: { type: "string" },
      },
    } },
  },
} as const;

/** What the director is told for one episode. */
export function directorMessage(input: ReturnType<typeof checkInput>, previous?: Episode | null): string {
  const n = sceneCount(input.length);
  const cast = input.cast.length
    ? input.cast.map((c) => `- ${c.name}: ${c.describe || "(from their picture)"}`).join("\n")
    : "(no cast given: invent at most 3 characters, describe each in one line inside the scenes that need them)";
  return [
    `Write episode ${previous ? "2 (the next part)" : "1"} of a vertical micro drama: exactly ${n} scenes of 10 seconds (${input.length} seconds in all).`,
    input.vibe && input.vibe !== "custom" ? `Vibe. ${VIBE_WORDS[input.vibe]}` : input.vibe_text ? `Vibe. ${input.vibe_text}` : null,
    `Cast (use these exact names):\n${cast}`,
    `What happens (the person's story; follow it, sharpen it):\n${input.story}`,
    previous ? `The story so far (episode 1 ended on: ${previous.cliffhanger}). Pick up right after that moment, same cast, and end on a new cliffhanger.\nEpisode 1 scenes: ${previous.scenes.map((s) => `${s.n}. ${s.title}`).join("; ")}` : null,
    `Scene 1 opens on the hook within its first two seconds. Scene ${n} ends on the cliffhanger.`,
  ].filter(Boolean).join("\n\n");
}

/** Claude's episode, checked: the right number of scenes, known cast only, 2-4 shots, dialogue that fits 10 s. */
export function checkEpisode(raw: any, input: ReturnType<typeof checkInput>): Episode {
  const n = sceneCount(input.length);
  const scenesIn: any[] = Array.isArray(raw?.scenes) ? raw.scenes : [];
  if (scenesIn.length < n) throw new DramaError("drama_plan_short", `The episode came back with ${scenesIn.length} of ${n} scenes`, 502, true);
  const names = new Map(input.cast.map((c) => [c.name.toLowerCase(), c.name]));
  const scenes: Scene[] = scenesIn.slice(0, n).map((s, i) => {
    const cast = (Array.isArray(s?.cast) ? s.cast : []).map((x: any) => names.get(String(x).trim().toLowerCase())).filter((x: any): x is string => !!x);
    const shots = (Array.isArray(s?.shots) ? s.shots : []).map((x: any) => String(x).trim()).filter(Boolean).slice(0, 4);
    if (!shots.length) throw new DramaError("drama_plan_unfilmable", `Scene ${i + 1} has no shots`, 502, true);
    let words = 0;
    const lines: SceneLine[] = [];
    for (const l of Array.isArray(s?.lines) ? s.lines : []) {
      const who = names.get(String(l?.who ?? "").trim().toLowerCase()) ?? (input.cast.length ? null : String(l?.who ?? "").trim().slice(0, 40));
      const text = String(l?.text ?? "").trim().replace(/\s+/g, " ");
      if (!who || !text) continue;
      const w = text.split(" ").length;
      if (words + w > 26) break; // what fits in 10 s of lip-synced speech
      words += w; lines.push({ who, text: text.slice(0, 200) });
    }
    return { n: i + 1, title: String(s?.title ?? `Scene ${i + 1}`).slice(0, 80), place: String(s?.place ?? "").slice(0, 200), cast, shots, lines, sound: String(s?.sound ?? "").slice(0, 160) };
  });
  return {
    title: String(raw?.title ?? "Untitled").slice(0, 80), logline: String(raw?.logline ?? "").slice(0, 280),
    hook: String(raw?.hook ?? "").slice(0, 200), cliffhanger: String(raw?.cliffhanger ?? "").slice(0, 200), scenes,
  };
}

/** The Seedance prompt for one scene: the cast as @Image references (in the order their pictures are sent), the
 *  shots as hard cuts, the spoken lines, the sound. `refs` is the scene's cast in picture order. */
export function scenePrompt(scene: Scene, refs: Array<{ name: string; describe: string }>, opts: { vibe?: DramaVibe | null } = {}): string {
  const tag = (name: string) => { const k = refs.findIndex((r) => r.name === name); return k >= 0 ? `@Image${k + 1}` : name; };
  const who = refs.map((r, k) => `@Image${k + 1} is ${r.name}${r.describe ? ` (${r.describe})` : ""}`).join(". ");
  const shots = scene.shots.map((s, i) => `Shot ${i + 1}: ${s.replace(new RegExp(`\\b(${refs.map((r) => r.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") || "$^"})\\b`, "g"), (m) => `${m} ${tag(m)}`)}`).join(" Hard cut. ");
  const lines = scene.lines.length ? ` Dialogue, spoken aloud with exact lip sync: ${scene.lines.map((l) => `${l.who} ${tag(l.who)} says "${l.text}"`).join(" Then ")}.` : " No dialogue.";
  return [
    who ? `${who}. Keep their faces, hair and clothes exactly as in their pictures in every shot.` : "",
    `Vertical 9:16 cinematic micro drama scene, 10 seconds, ${scene.place}.`,
    shots + ".",
    lines,
    scene.sound ? ` Sound: ${scene.sound}.` : "",
    opts.vibe === "horror" || opts.vibe === "thriller" ? " Dark, tense, filmic light." : opts.vibe === "romance" ? " Warm, intimate, filmic light." : opts.vibe === "comedy" ? " Bright, natural light." : "",
    " Photoreal, shallow depth of field, no text, no subtitles, no watermark.",
  ].join("").replace(/\s+/g, " ").trim();
}

/** Credits for an episode from its cost: scenes at the engine's $/s, cast pictures, the director, the render; at the
 *  margin floor (docs/micro-drama/PLAN.md: $0.1735/s measured for Seedance 2.0 R2V at 720p). */
export function dramaPrice(len: DramaLength, described: number, o: { usdPerSecond?: number; creditFloorUsd?: number; margin?: number } = {}): { credits: number; usd: number } {
  const perS = o.usdPerSecond ?? 0.1735, floor = o.creditFloorUsd ?? 0.0161, margin = o.margin ?? 0.5;
  const usd = sceneCount(len) * SCENE_SECONDS * perS + described * 0.0525 + 0.25 + 0.05;
  return { credits: Math.ceil(usd / (floor * (1 - margin)) / 5) * 5, usd: Math.round(usd * 100) / 100 };
}

type Fetch = typeof fetch;
/** The one Claude call: the episode as JSON. */
export async function directEpisode(deps: { env?: Record<string, string | undefined>; fetch?: Fetch; log?: (l: string) => void }, input: ReturnType<typeof checkInput>, previous?: Episode | null): Promise<Episode> {
  const env = deps.env ?? process.env, key = env.ANTHROPIC_API_KEY;
  if (!key) throw new DramaError("drama_unavailable", "Micro Drama is not configured", 503);
  for (let attempt = 0; ; attempt++) {
    const r = await (deps.fetch ?? fetch)("https://api.anthropic.com/v1/messages", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(300_000),
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model: env.STUDIO_DRAMA_MODEL || "claude-opus-5-5", max_tokens: 16000, system: DIRECTOR_SYSTEM,
        output_config: { effort: env.STUDIO_DRAMA_EFFORT || "high", format: { type: "json_schema", schema: EPISODE_SCHEMA } },
        messages: [{ role: "user", content: directorMessage(input, previous) }],
      }),
    }).catch(() => null);
    if (r?.ok) {
      const out: any = await r.json();
      deps.log?.(`[drama] director ${String(out?.model ?? "")} in ${out?.usage?.input_tokens ?? "?"} out ${out?.usage?.output_tokens ?? "?"}`);
      if (out?.stop_reason === "refusal") throw new DramaError("drama_refused", "That story cannot be made; try another", 422);
      const text = (out?.content ?? []).filter((b: any) => b?.type === "text").map((b: any) => b.text).join("");
      let parsed: any; try { parsed = JSON.parse(text); } catch { throw new DramaError("drama_plan_failed", "The episode came back unreadable", 502, true); }
      return checkEpisode(parsed, input);
    }
    const status = r?.status ?? 0;
    if (attempt < 2 && (status === 0 || status === 429 || status >= 500)) { await new Promise((res) => setTimeout(res, 4000 * (attempt + 1))); continue; }
    throw new DramaError("drama_plan_failed", `The director did not answer (${status})`, 502, true);
  }
}
