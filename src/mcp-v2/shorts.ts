// Connector v2, group "shorts" (docs/api/INTEGRATIONS_PLAN.md §2.2). See mcp-v2/common.ts for the rules every tool follows.
//
// AI Shorts, Cartoon Channel and Cliffhanger. All three are Studio jobs of tool "instrument" whose options carry the
// feature (`options.shorts`, `options.shorts.show`, `options.drama`), priced by /api/studio/quote and started by
// /api/studio/jobs exactly as their pages do (tradvio-reels-v2 origin/feat/studio):
//   AI Shorts     src/pages/studio/Shorts.tsx make() (line 159)
//   Cartoon       src/pages/studio/Cartoon.tsx ShowScreen make() (line 183): a scene is an AI Shorts job with the show
//   Cliffhanger   src/pages/studio/Cliffhanger.tsx dramaRequest() (lines 38-49)
// Making a show, adding a cast member and making a voice stay on the Cartoon page for now (plan §2.2).
import { APP_URL, CONFIRM, MAKE, READ, err, helper, isUuid, ok, priceOrStart, refusal, type FeatureTool } from "./common.js";

const ids = (v: unknown): string[] => (Array.isArray(v) ? v : []).map((x) => String(x ?? "").trim()).filter(Boolean);
const list = (xs: unknown[]) => xs.join(", ");

// ---------------------------------------------------------------------------------------------------
// AI Shorts
// ---------------------------------------------------------------------------------------------------
/** The person's kept characters, as the page finds them (Shorts.tsx lines 87-97): one per description, from their
 *  finished Shorts, newest first; `job` is the newest Short of that character (the page's next episode continues it). */
export function shortsCharacters(jobs: any[]): Array<{ describe: string; job: string; episodes: number }> {
  const by = new Map<string, { describe: string; job: string; episodes: number }>();
  for (const j of jobs) {
    if (j?.tool !== "instrument" || j?.options?.endpoint !== "clone8/shorts" || j.status !== "done") continue;
    const c = j.options?.shorts?.character; if (!c?.describe) continue;
    const had = by.get(c.describe);
    if (!had) by.set(c.describe, { describe: c.describe, job: j.id, episodes: 1 }); else had.episodes += 1;
  }
  return [...by.values()];
}

/** options.shorts as Shorts.tsx make() sends it (line 159). */
export function shortsRequest(a: any): { ok: true; body: { tool: "instrument"; asset_id: null; options: { shorts: Record<string, unknown> } } } | { ok: false; reason: string } {
  const format = String(a?.format ?? "").trim(), idea = String(a?.idea ?? "").trim(), seconds = Number(a?.seconds);
  if (!format) return { ok: false, reason: "format is a format's id from clone8_shorts_formats (or \"free\" for no format, where offered)." };
  if (!idea) return { ok: false, reason: "Say what happens in the Short, in a line." };
  if (!(seconds > 0)) return { ok: false, reason: "seconds is one of the format's lengths from clone8_shorts_formats." };
  const refs = ids(a?.pictures);
  if (refs.some((x) => !isUuid(x))) return { ok: false, reason: "pictures are picture asset ids from clone8_library." };
  const previous = a?.next_episode_of != null && a.next_episode_of !== "" ? String(a.next_episode_of) : null;
  if (previous && !isUuid(previous)) return { ok: false, reason: "next_episode_of is the job id clone8_shorts_formats lists for a character." };
  const describe = typeof a?.character === "string" ? a.character.trim() : "";
  const shorts = { format, idea, seconds, speed: a?.speed === "fast" ? "fast" : "standard",
    ...(refs.length ? { references: refs } : {}),
    ...(previous ? { previous_job: previous } : describe ? { character: { describe } } : {}) };
  return { ok: true, body: { tool: "instrument", asset_id: null, options: { shorts } } };
}

// ---------------------------------------------------------------------------------------------------
// Cartoon Channel
// ---------------------------------------------------------------------------------------------------
/** A scene of a show, as Cartoon.tsx ShowScreen make() sends it (line 183). */
export function cartoonRequest(a: any): { ok: true; body: { tool: "instrument"; asset_id: null; options: { shorts: Record<string, unknown> } } } | { ok: false; reason: string } {
  if (!isUuid(a?.show_id)) return { ok: false, reason: "show_id is a show's id from clone8_cartoon_shows." };
  const episode = a?.episode_id != null && a.episode_id !== "" ? String(a.episode_id) : null;
  if (episode && !isUuid(episode)) return { ok: false, reason: "episode_id is an episode's id from clone8_cartoon_shows (leave it out for a new episode)." };
  const cast = ids(a?.cast);
  if (!cast.length) return { ok: false, reason: "cast: the ids of who is in this scene, from clone8_cartoon_shows." };
  const idea = String(a?.idea ?? "").trim();
  if (idea.length < 8) return { ok: false, reason: "Say what happens in the scene, in a line." }; // the page's own floor (ideaOk)
  const seconds = Number(a?.seconds);
  if (!(seconds > 0)) return { ok: false, reason: "seconds is one of the lengths clone8_cartoon_shows lists." };
  const talk = a?.talk === "write" || a?.talk === "own" ? a.talk : "none";
  const lines = (Array.isArray(a?.lines) ? a.lines : []).map((l: any) => ({ who: String(l?.who ?? "").trim(), text: String(l?.text ?? "").trim().replace(/^["“]|["”]$/g, "") })).filter((l: any) => l.who && l.text);
  if (talk === "own" && !lines.length) return { ok: false, reason: "talk \"own\" needs lines: who says each (a cast id) and what they say." };
  if (lines.some((l: any) => !cast.includes(l.who))) return { ok: false, reason: "Every line's `who` must be one of this scene's cast." };
  const shorts = { show: { id: a.show_id, ...(episode ? { episode } : {}) }, cast, idea, seconds, aspect: a?.aspect === "16:9" ? "16:9" : "9:16",
    ...(talk !== "none" ? { talk, ...(talk === "own" ? { lines } : {}) } : {}) };
  return { ok: true, body: { tool: "instrument", asset_id: null, options: { shorts } } };
}

// ---------------------------------------------------------------------------------------------------
// Cliffhanger
// ---------------------------------------------------------------------------------------------------
const VIBES = ["romance", "thriller", "comedy", "horror", "custom"] as const;
const DRAMA_LENGTHS = [30, 60, 90, 120];
/** The page's dramaRequest (Cliffhanger.tsx lines 38-49), with the chat's cast in place of the page's cards. */
export function dramaRequest(a: any): { ok: true; body: { tool: "instrument"; asset_id: null; options: { drama: Record<string, unknown> } } } | { ok: false; reason: string } {
  const story = String(a?.story ?? "").trim(), length = DRAMA_LENGTHS.includes(Number(a?.length)) ? Number(a.length) : 60; // 60 s: the page's default
  const vibe = (VIBES as readonly string[]).includes(String(a?.vibe)) ? String(a.vibe) : null;
  const previous = a?.previous_job != null && a.previous_job !== "" ? String(a.previous_job) : null;
  if (previous) {
    if (!isUuid(previous)) return { ok: false, reason: "previous_job is the job id of one of the person's finished Cliffhanger episodes (clone8_recent)." };
    return { ok: true, body: { tool: "instrument", asset_id: null, options: { drama: { previous_job: previous, story: story.slice(0, 5000), length, ...(vibe ? { vibe } : {}) } } } };
  }
  if (story.length < 12) return { ok: false, reason: "Say what happens in the story." };
  const cast = (Array.isArray(a?.cast) ? a.cast : []).slice(0, 4).map((c: any) => ({ name: String(c?.name ?? "").trim(), describe: String(c?.describe ?? "").trim(), asset_id: c?.asset_id ? String(c.asset_id) : null }));
  if (cast.some((c: any) => c.asset_id && !isUuid(c.asset_id))) return { ok: false, reason: "A character's asset_id is a picture's id from clone8_library." };
  const bad = cast.find((c: any) => !c.asset_id && c.describe.length < 6);
  if (bad) return { ok: false, reason: `Describe ${bad.name || "each character"}, or give a picture from the library.` };
  const names = cast.map((c: any) => c.name.toLowerCase());
  if (names.some((n: string, i: number) => !n || names.indexOf(n) !== i)) return { ok: false, reason: "Give every character its own name." };
  const drama = { cast, story: story.slice(0, 5000), vibe, vibe_text: vibe === "custom" ? String(a?.vibe_text ?? "").trim() : null, length };
  return { ok: true, body: { tool: "instrument", asset_id: null, options: { drama } } };
}

const money = (p: any) => `${p.seconds} s: ${p.credits} credits`;

export const SHORTS_TOOLS: FeatureTool[] = [
  {
    group: "shorts", open: "shorts",
    def: { name: "clone8_shorts_formats", title: "AI Shorts formats", description: "The AI Shorts formats open to this person (each with its lengths and prices, whether it keeps a character and takes their own pictures), and the characters they already have for a next episode. Free to call. Call it before clone8_make_short.",
      inputSchema: { type: "object", properties: {} }, annotations: READ },
    run: async (_a, call, ctx) => {
      const [cfg, jobs] = await Promise.all([call("GET", "/api/studio/shorts/config"), call("GET", "/api/studio/jobs")]);
      if (cfg.status !== 200) return refusal(cfg, ctx);
      const c = cfg.json ?? {}, mine = jobs.status === 200 ? shortsCharacters(jobs.json?.jobs ?? []) : [];
      const fmt = (f: any) => `- ${f.id}: ${f.name}. ${f.line} Lengths: ${list((f.prices ?? []).map(money))}${f.characters ? `; keeps a character (a new one: ${list((f.prices ?? []).filter((p: any) => p.with_new_character).map((p: any) => `${p.seconds} s ${p.with_new_character}`))} credits)` : "; no saved characters"}${f.pictures === false ? "; does not take the person's own pictures" : ""}${f.fast ? `; "fast" works up to ${c.engines?.fast?.max_seconds ?? 8} s` : ""}.`;
      const lines = [
        `AI Shorts: one line and a format in, one vertical Short out (${c.engines?.standard?.minutes?.join("-") ?? "a few"} minutes). The idea is ${c.limits?.idea_min ?? 8}-${c.limits?.idea_max ?? 400} characters.`,
        ...(c.formats ?? []).map(fmt),
        ...(c.free ? [`- free: ${c.free.name}. ${c.free.line} Lengths: ${list((c.free.prices ?? []).map(money))}.`] : []),
        ...(c.references ? [`The person's own pictures (up to ${c.references.max}, picture asset ids from clone8_library): ${c.references.works ?? ""} ${c.references.note ?? ""}`.trim()] : []),
        mine.length ? `Their characters (next_episode_of continues one):\n${mine.map((k) => `- "${k.describe}" (${k.episodes} episode${k.episodes === 1 ? "" : "s"}): next_episode_of ${k.job}`).join("\n")}` : "No saved character yet: give `character` (a description) on an animated format to start one.",
      ];
      return ok(lines.join("\n"), { ...c, characters: mine });
    },
  },
  {
    group: "shorts", open: "shorts",
    def: { name: "clone8_make_short", title: "Make an AI Short", description: "One vertical Short from a line and a format (from clone8_shorts_formats). Spends credits only with confirm: true; without it, returns the price. An idea Clone8 cannot film is refused with the reason before anything is spent. Follow it with clone8_job.",
      inputSchema: { type: "object", properties: {
        format: { type: "string", description: "a format's id from clone8_shorts_formats (\"free\" for no format, where offered)" },
        idea: { type: "string", description: "what happens, in the person's words" },
        seconds: { type: "number", description: "one of the format's lengths" },
        speed: { type: "string", enum: ["standard", "fast"], description: "fast: only where the format offers it (short lengths, no character, no pictures)" },
        character: { type: "string", description: "a new character for an animated format: what they are, their colours, what they wear" },
        next_episode_of: { type: "string", description: "the next episode of a kept character: the job id clone8_shorts_formats lists for it" },
        pictures: { type: "array", items: { type: "string" }, maxItems: 4, description: "the person's own picture asset ids (clone8_library), where offered" },
        confirm: CONFIRM,
      }, required: ["format", "idea", "seconds"] }, annotations: MAKE },
    run: async (a, call, ctx) => {
      const r = shortsRequest(a); if (r.ok === false) return err(r.reason);
      return priceOrStart(call, r.body, a.confirm, ctx, { page: "shorts", feature: "clone8_make_short", what: "AI Short", timeoutMs: 110_000 });
    },
  },
  {
    group: "shorts", open: "cartoon",
    def: { name: "clone8_cartoon_shows", title: "Cartoon shows", description: "The person's Cartoon Channel shows: each show's look, cast (with ids, and who has a voice), episodes (with ids) and the scene lengths and prices. Free to call. New shows and characters are made on the Cartoon page.",
      inputSchema: { type: "object", properties: {} }, annotations: READ },
    run: async (_a, call, ctx) => helper(call, "GET", "/api/studio/cartoon", undefined, ctx, (j) => {
      const shows: any[] = j.shows ?? [], looks: any[] = j.looks ?? [];
      if (!shows.length) return `No show yet. A show (its look and its characters) is started on the Cartoon page: ${APP_URL}/#studio/cartoon`;
      const show = (s: any) => {
        const prices = j.prices_by_look?.[s.look] ?? j.prices ?? [];
        const cast = (s.cast ?? []).filter((c: any) => !c.gone).map((c: any) => `${c.name} (${c.id}${c.voice ? ", has a voice" : ""})`);
        const eps = (s.episodes ?? []).map((e: any) => `   - episode ${e.number} "${e.title}" (${e.id}): ${e.scenes?.length ?? 0} scene${e.scenes?.length === 1 ? "" : "s"}, ${e.aspect}${e.making ? `, ${e.making} being made` : ""}`);
        return [`${s.name} (${s.id}), look ${looks.find((l) => l.id === s.look)?.name ?? s.look}. Scenes: ${list(prices.map((p: any) => `${p.seconds} s ${p.credits} credits${p.talk_credits ? ` (${p.talk_credits} with talking)` : ""}`))}.`,
          `   cast: ${cast.length ? cast.join(", ") : "nobody yet (add characters on the Cartoon page)"}`, ...eps].join("\n");
      };
      return [`Up to ${j.limits?.scene_cast_max ?? 3} characters in a scene. Lengths: ${list(j.lengths ?? [])} s. Shapes: ${list(j.aspects ?? [])}.`, ...shows.map(show)].join("\n");
    }),
  },
  {
    group: "shorts", open: "cartoon",
    def: { name: "clone8_make_cartoon_episode", title: "Make a cartoon scene", description: "A new episode of one of the person's shows, or the next scene of an episode, with the show's own characters. Spends credits only with confirm: true; without it, returns the price. A talking scene needs each speaker to have a voice (made on the Cartoon page). Follow it with clone8_job.",
      inputSchema: { type: "object", properties: {
        show_id: { type: "string", description: "the show's id from clone8_cartoon_shows" },
        episode_id: { type: "string", description: "add the next scene to this episode; leave out to start a new episode" },
        cast: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 3, description: "the cast ids of who is in the scene" },
        idea: { type: "string", description: "what happens, in the person's words" },
        seconds: { type: "number", description: "one of the lengths clone8_cartoon_shows lists" },
        aspect: { type: "string", enum: ["9:16", "16:9"], description: "a new episode's shape (default 9:16); a scene keeps its episode's" },
        talk: { type: "string", enum: ["none", "write", "own"], description: "none (default); write: Clone8 writes the lines; own: the person's lines" },
        lines: { type: "array", maxItems: 10, items: { type: "object", properties: { who: { type: "string", description: "a cast id" }, text: { type: "string", maxLength: 160 } }, required: ["who", "text"] }, description: "talk own only" },
        confirm: CONFIRM,
      }, required: ["show_id", "cast", "idea", "seconds"] }, annotations: MAKE },
    run: async (a, call, ctx) => {
      const r = cartoonRequest(a); if (r.ok === false) return err(r.reason);
      return priceOrStart(call, r.body, a.confirm, ctx, { page: "cartoon", feature: "clone8_make_cartoon_episode", what: "Cartoon scene", timeoutMs: 110_000 });
    },
  },
  {
    group: "shorts", open: "drama",
    def: { name: "clone8_make_cliffhanger", title: "Make a Cliffhanger episode", description: "A vertical micro-drama episode that ends on a cliffhanger: up to four characters (described, or a picture from the library), the story, a vibe and a length. Or part 2 of a finished episode. Spends credits only with confirm: true; without it, returns the price. Follow it with clone8_job.",
      inputSchema: { type: "object", properties: {
        story: { type: "string", maxLength: 5000, description: "what happens (optional for a next part)" },
        cast: { type: "array", maxItems: 4, items: { type: "object", properties: { name: { type: "string", maxLength: 24 }, describe: { type: "string", description: "how they look (needed without a picture)" }, asset_id: { type: "string", description: "a picture of them from clone8_library" } }, required: ["name"] } },
        vibe: { type: "string", enum: [...VIBES] },
        vibe_text: { type: "string", description: "vibe custom only: the vibe in the person's words" },
        length: { type: "number", enum: DRAMA_LENGTHS, description: "seconds; default 60" },
        previous_job: { type: "string", description: "part 2: the job id of a finished Cliffhanger episode (clone8_recent); its cast and story carry over" },
        confirm: CONFIRM,
      } }, annotations: MAKE },
    run: async (a, call, ctx) => {
      const r = dramaRequest(a); if (r.ok === false) return err(r.reason);
      return priceOrStart(call, r.body, a.confirm, ctx, { page: "cliffhanger", feature: "clone8_make_cliffhanger", what: "Cliffhanger episode" });
    },
  },
];
