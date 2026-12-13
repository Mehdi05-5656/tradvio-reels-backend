// Connector v2, group "edit" (docs/api/INTEGRATIONS_PLAN.md §2.2). See mcp-v2/common.ts for the rules every tool follows.
//
// Reshoot, Stunts and Editing Studios, on a video in the person's library. Pages mirrored (tradvio-reels-v2
// origin/feat/studio):
//   Reshoot          src/pages/studio/Reshoot.tsx: the plan (line 481, POST /reshoot/plan), make() (lines 572-576) through
//                    submit() (line 130, tool "reshoot"); the edit is fitted first by src/lib/reshoot-fit.ts fitShots
//   Stunts           src/pages/studio/Stunts.tsx: the ideas (line 285, POST /stunts/ideas), make() (line 326) through
//                    submit() (line 120, tool "stunts")
//   Editing Studios  src/pages/studio/EditingStudios.tsx: open (line 75), words and shots (lines 528-532), Export
//                    (line 499). Export is free (capped a day per project). The paid AI edits (/studios/:id/generate) are
//                    left out on purpose (plan §8), and so is saving edits from chat: the project is edited on its page.
import { duration, type CompositionDoc } from "../composition.js";
import { APP_URL, ASSET, CONFIRM, MAKE, READ, err, helper, isUuid, ok, priceOrStart, refusal, type FeatureTool } from "./common.js";

/** Free steps that write something of the person's (a project, a new library video), never spending. */
const FREE_WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const RIGHTS = { type: "boolean", description: "true only when the person confirmed the video is of them, or of people who agreed to be in it" } as const;
const r2 = (x: number) => Math.round(x * 100) / 100;
const secs = (n: unknown) => `${Number(n).toFixed(1)} s`;

// ---------------------------------------------------------------------------------------------------
// Reshoot
// ---------------------------------------------------------------------------------------------------
const ANGLES = ["same", "closeup", "three_quarter_left", "three_quarter_right", "side_left", "side_right", "low", "high", "overhead", "wide"] as const;
const MOVES = ["none", "orbit", "push_in"] as const;
const LIGHTS = ["same", "golden_hour", "night", "cool", "warm", "studio", "neon"] as const;
type Shot = { id: string; start: number; end: number; keep: boolean; angle: string; move: string; light: string; place: string; outfit: string; why?: string };
const LIMITS = { shot_min: 4, shot_max: 8, move_max: 12, max_moves: 2, max_shots: 12, text_max: 120 }; // the page's RESHOOT_LIMITS (src/lib/reshoot.ts line 16)
const pick = (all: readonly string[], v: unknown, d: string) => (all.includes(String(v)) ? String(v) : d);
const changes = (c: Pick<Shot, "angle" | "move" | "light" | "place" | "outfit">) => c.angle !== "same" || c.move !== "none" || c.light !== "same" || !!c.place.trim() || !!c.outfit.trim();

/** The page's fitShots (src/lib/reshoot-fit.ts), unchanged: the edit fitted to what the renderer can do before it is
 *  priced and sent, so the chat, like the person on the page, has no rules to learn. */
export function fitShots(input: Shot[], limits = LIMITS): Shot[] {
  const len = (s: Shot) => s.end - s.start, on = (s: Shot) => !s.keep && changes(s);
  let out = input.map((s) => ({ ...s }));
  for (let i = 0; i < out.length; i++) {
    const s = out[i];
    if (!on(s) || len(s) >= limits.shot_min - 0.01) continue;
    const need = limits.shot_min - len(s), next = out[i + 1], prev = out[i - 1];
    const spare = (x?: Shot) => (x ? len(x) - (on(x) ? limits.shot_min : 0.5) : -1);
    if (spare(next) >= need) { s.end = r2(s.end + need); next!.start = s.end; continue; }
    if (spare(prev) >= need) { s.start = r2(s.start - need); prev!.end = s.start; continue; }
    if (!next && !prev) continue;
    if (next) { s.end = next.end; out.splice(i + 1, 1); } else if (prev) { s.start = prev.start; out.splice(i - 1, 1); i--; }
    i--;
  }
  let moves = 0;
  for (const s of out) { if (!on(s) || s.move === "none") continue; moves++; if (moves > limits.max_moves) s.move = "none"; }
  const parts: Shot[] = [];
  for (const s of out) {
    if (!on(s)) { parts.push(s); continue; }
    let rest: Shot = s;
    if (s.move !== "none" && len(s) > limits.move_max + 0.01) {
      const moveLen = Math.min(limits.move_max, len(s) - limits.shot_min);
      parts.push({ ...s, end: r2(s.start + moveLen) });
      rest = { ...s, id: `${s.id}m`, start: r2(s.start + moveLen), move: "none" };
    } else if (s.move !== "none") { parts.push(s); continue; }
    const k = Math.max(1, Math.ceil(len(rest) / limits.shot_max - 1e-6)), each = len(rest) / k;
    for (let j = 0; j < k; j++) parts.push({ ...rest, id: j ? `${rest.id}p${j}` : rest.id, start: r2(rest.start + j * each), end: j + 1 === k ? rest.end : r2(rest.start + (j + 1) * each) });
  }
  out = parts;
  for (let i = 0; out.length > limits.max_shots && i < out.length - 1; ) {
    if (!on(out[i]) && !on(out[i + 1])) { out[i] = { ...out[i], end: out[i + 1].end }; out.splice(i + 1, 1); } else i++;
  }
  while (out.length > limits.max_shots) {
    let best = -1, bestScore = Infinity;
    for (let i = 0; i < out.length - 1; i++) {
      const a = out[i], b = out[i + 1], joined = b.end - a.start;
      const moving = (on(a) && a.move !== "none") || (on(b) && b.move !== "none");
      if (on(a) || on(b)) { if (joined > (moving ? limits.move_max : limits.shot_max) + 0.01) continue; if (on(a) && on(b) && a.move !== "none" && b.move !== "none") continue; }
      const same = on(a) && on(b) && a.angle === b.angle && a.light === b.light && a.place === b.place && a.outfit === b.outfit;
      const score = joined - (same ? 100 : 0);
      if (score < bestScore) { bestScore = score; best = i; }
    }
    if (best < 0) break;
    const a = out[best], b = out[best + 1], base = on(a) ? a : b;
    out.splice(best, 2, { ...base, start: a.start, end: b.end, keep: !on(base), move: on(a) && a.move !== "none" ? a.move : on(b) && b.move !== "none" ? b.move : base.move });
  }
  return out;
}

/** The chat's shots as the page holds them (Reshoot.tsx fromPlan, line 488): a shot with any change is re-filmed. */
const shotsOf = (raw: unknown): Shot[] => (Array.isArray(raw) ? raw : []).map((s: any, i: number) => {
  const c = { angle: pick(ANGLES, s?.angle, "same"), move: pick(MOVES, s?.move, "none"), light: pick(LIGHTS, s?.light, "same"), place: String(s?.place ?? "").slice(0, LIMITS.text_max), outfit: String(s?.outfit ?? "").slice(0, LIMITS.text_max) };
  return { id: `s${i}`, start: Number(s?.start), end: Number(s?.end), keep: s?.keep === true || !changes(c), ...c, ...(s?.why ? { why: String(s.why) } : {}) };
});

/** The body Reshoot.tsx make() sends (lines 572-576) through submit() (line 130). */
export function reshootRequest(a: any): { ok: true; body: { tool: "reshoot"; asset_id: string; options: Record<string, unknown> } } | { ok: false; reason: string } {
  if (!isUuid(a?.asset_id)) return { ok: false, reason: "asset_id is a video's id from clone8_library." };
  if (a?.rights !== true) return { ok: false, reason: "Ask the person first: is the video of them, or of people who agreed to be in it? Then call again with rights: true." };
  const shots = shotsOf(a?.shots);
  if (shots.some((s) => !Number.isFinite(s.start) || !Number.isFinite(s.end) || s.end <= s.start)) return { ok: false, reason: "Every shot needs a start and an end in seconds (clone8_reshoot_plan gives them)." };
  if (a?.mode === "look") {
    const look = { light: pick(LIGHTS, a?.look?.light, "same"), place: String(a?.look?.place ?? "").trim().slice(0, LIMITS.text_max), outfit: String(a?.look?.outfit ?? "").trim().slice(0, LIMITS.text_max) };
    if (!changes({ angle: "same", move: "none", ...look })) return { ok: false, reason: "One look needs a light, a place or an outfit." };
    // the page's lookShots (line 568): each stretch takes the look, the camera kept; the stretches are what is sent
    const fitted = shots.length ? fitShots(shots.map((s) => ({ ...s, ...look, angle: "same", move: "none", keep: false }))) : [];
    return { ok: true, body: { tool: "reshoot", asset_id: a.asset_id, options: { rights: true, mode: "look", look, ...(fitted.length ? { shots: fitted.map((s) => ({ start: s.start, end: s.end })) } : {}) } } };
  }
  if (!shots.length) return { ok: false, reason: "shots: the edit, shot by shot (start from clone8_reshoot_plan's)." };
  if (!shots.some((s) => !s.keep)) return { ok: false, reason: "Change at least one shot: a camera, a move, light, a place or an outfit." };
  const fitted = fitShots(shots);
  return { ok: true, body: { tool: "reshoot", asset_id: a.asset_id, options: { rights: true, mode: "multicam",
    shots: fitted.map((s) => ({ start: s.start, end: s.end, keep: s.keep || !changes(s), angle: s.angle, move: s.move, light: s.light, place: s.place.trim(), outfit: s.outfit.trim(), ...(s.why ? { why: s.why } : {}) })) } } };
}

// ---------------------------------------------------------------------------------------------------
// Stunts
// ---------------------------------------------------------------------------------------------------
const SPEEDS = [1.5, 2, 2.5];
/** The body Stunts.tsx make() sends (line 326) through submit() (line 120). A gag's title is the idea's, or the first
 *  five words of its prompt (the page's titleOfGag, line 65); a gag of the person's own resumes where it starts. */
export function stuntsRequest(a: any): { ok: true; body: { tool: "stunts"; asset_id: string; options: Record<string, unknown> } } | { ok: false; reason: string } {
  if (!isUuid(a?.asset_id)) return { ok: false, reason: "asset_id is a video's id from clone8_library." };
  if (a?.rights !== true) return { ok: false, reason: "Ask the person first: is the video of them, or of people who agreed to be in it? Then call again with rights: true." };
  const gags = (Array.isArray(a?.gags) ? a.gags : []).map((g: any) => {
    const at = Number(g?.at), prompt = String(g?.prompt ?? "").trim(), resume = g?.resume != null && Number.isFinite(Number(g.resume)) ? Number(g.resume) : at;
    const title = (String(g?.title ?? "").trim() || prompt.split(/\s+/).slice(0, 5).join(" ") || "Your own").slice(0, 60);
    return { at, resume, title, prompt };
  });
  if (!gags.length) return { ok: false, reason: "gags: at least one moment (from clone8_stunt_ideas, or the person's own) with what happens." };
  if (gags.some((g: any) => !Number.isFinite(g.at) || !g.prompt)) return { ok: false, reason: "Every gag needs `at` (seconds into the video) and a prompt saying what happens." };
  const speed = SPEEDS.includes(Number(a?.speed)) ? Number(a.speed) : 2; // 2: the page's default
  return { ok: true, body: { tool: "stunts", asset_id: a.asset_id, options: { rights: true, speed, gags } } };
}

// ---------------------------------------------------------------------------------------------------
// Editing Studios
// ---------------------------------------------------------------------------------------------------
const projectLine = (p: any) => {
  const comp = p?.composition as CompositionDoc | undefined;
  const d = comp?.tracks ? duration(comp) : NaN, len = Number.isFinite(d) ? d : null;
  const tracks = (comp?.tracks ?? []).filter((t) => t.items.length).map((t) => `${t.items.length} ${t.kind}`);
  const ex = p?.export ?? {};
  const exp = ex.state === "done" ? `Last export: library video ${ex.asset_id}.` : ex.state === "queued" || ex.state === "rendering" ? "Exporting now." : ex.state === "failed" ? `The last export failed${ex.error ? `: ${ex.error}` : ""}.` : "Not exported yet.";
  return `Project ${p?.id}${p?.title ? ` "${p.title}"` : ""}${len != null ? `, ${secs(len)}` : ""}${tracks.length ? ` (${tracks.join(", ")})` : ""}. ${exp} Edit it on its page: ${APP_URL}/#studio/editing?project=${p?.id}`;
};
const projectData = (p: any) => ({ project_id: p?.id ?? null, asset_id: p?.asset_id ?? null, title: p?.title ?? null, rev: p?.rev ?? null, seconds: p?.composition?.tracks && Number.isFinite(duration(p.composition)) ? duration(p.composition) : null, export: p?.export ?? null });

export const EDIT_TOOLS: FeatureTool[] = [
  {
    group: "edit", open: "reshoot",
    def: { name: "clone8_reshoot_plan", title: "Plan a reshoot", description: "A proposed multi-camera edit of one talking take (5 to 60 s) from the library: where the cuts go and a camera, move, light, place or outfit per shot, with the words said. Free to call (needs a Clone8 plan; a fresh plan 20 times a day). Change it with the person, then clone8_make_reshoot.",
      inputSchema: { type: "object", properties: { asset_id: ASSET, fresh: { type: "boolean", description: "true: a new plan in place of the kept one" } }, required: ["asset_id"] }, annotations: READ },
    run: async (a, call, ctx) => {
      if (!isUuid(a.asset_id)) return err("asset_id is a video's id from clone8_library.");
      return helper(call, "POST", "/api/studio/reshoot/plan", { asset_id: a.asset_id, ...(a.fresh === true ? { fresh: true } : {}) }, ctx, (j) => {
        const words: any[] = j.words ?? [];
        const said = (s: any) => words.filter((w) => w.start >= s.start - 0.05 && w.start < s.end).map((w) => w.text).join(" ");
        const shot = (s: any, i: number) => `${i + 1}. ${secs(s.start)}-${secs(s.end)}: ${s.keep ? "kept as filmed" : [s.angle !== "same" ? s.angle : "", s.move !== "none" ? s.move : "", s.light !== "same" ? `${s.light} light` : "", s.place ? `in ${s.place}` : "", s.outfit ? `wearing ${s.outfit}` : ""].filter(Boolean).join(", ")}${s.why ? ` (${s.why})` : ""}${s.keep ? "" : `, ${s.credits} credits`}${said(s) ? `. Says: "${said(s)}"` : ""}`;
        return [`A ${secs(j.seconds)} take in ${(j.shots ?? []).length} shots. Only re-filmed shots are charged.`, ...(j.shots ?? []).map(shot),
          `Choices per shot: angle ${ANGLES.join("/")}; move ${MOVES.join("/")} (two moves at most); light ${LIGHTS.join("/")}; place and outfit in a few words. Or mode "look": one light, place or outfit for the whole take, the camera kept.`].join("\n");
      }, 110_000);
    },
  },
  {
    group: "edit", open: "reshoot",
    def: { name: "clone8_make_reshoot", title: "Make a reshoot", description: "Re-film a take as a multi-camera edit (the shots from clone8_reshoot_plan, changed as the person wants), or give the whole take one look. The voice and words stay the person's. Spends credits only with confirm: true; without it, returns the price. Follow it with clone8_job.",
      inputSchema: { type: "object", properties: {
        asset_id: ASSET, rights: RIGHTS,
        mode: { type: "string", enum: ["multicam", "look"], description: "multicam (default): shot by shot; look: one look for the whole take" },
        shots: { type: "array", maxItems: 24, items: { type: "object", properties: { start: { type: "number" }, end: { type: "number" }, keep: { type: "boolean" }, angle: { type: "string", enum: [...ANGLES] }, move: { type: "string", enum: [...MOVES] }, light: { type: "string", enum: [...LIGHTS] }, place: { type: "string" }, outfit: { type: "string" }, why: { type: "string" } }, required: ["start", "end"] }, description: "covering the whole take in order, as clone8_reshoot_plan gives them" },
        look: { type: "object", properties: { light: { type: "string", enum: [...LIGHTS] }, place: { type: "string" }, outfit: { type: "string" } }, description: "mode look only" },
        confirm: CONFIRM,
      }, required: ["asset_id", "rights"] }, annotations: MAKE },
    run: async (a, call, ctx) => {
      const r = reshootRequest(a); if (r.ok === false) return err(r.reason);
      return priceOrStart(call, r.body, a.confirm, ctx, { page: "reshoot", feature: "clone8_make_reshoot", what: "Reshoot" });
    },
  },
  {
    group: "edit", open: "stunts",
    def: { name: "clone8_stunt_ideas", title: "Stunt ideas", description: "Where an impossible ending fits in the person's clip (3 to 60 s, from the library) and three ideas for each moment. Free to call (needs a Clone8 plan; a fresh set 20 times a day). Then clone8_make_stunt.",
      inputSchema: { type: "object", properties: { asset_id: ASSET, fresh: { type: "boolean", description: "true: other ideas in place of the kept ones" } }, required: ["asset_id"] }, annotations: READ },
    run: async (a, call, ctx) => {
      if (!isUuid(a.asset_id)) return err("asset_id is a video's id from clone8_library.");
      return helper(call, "POST", "/api/studio/stunts/ideas", { asset_id: a.asset_id, ...(a.fresh === true ? { fresh: true } : {}) }, ctx, (j) => {
        const ms: any[] = j.moments ?? [];
        if (!ms.length) return `No moment found in this ${secs(j.seconds)} clip. The person can still pick their own moment (at least a second in) and say what happens.`;
        return [`A ${secs(j.seconds)} clip. Up to 6 stunts, at least 1.5 s apart.`, ...ms.map((m, i) => `${i + 1}. at ${secs(m.at)} (resume ${secs(m.resume)}), ${m.why}:\n${(m.ideas ?? []).map((x: any) => `   - ${x.title}: ${x.prompt}`).join("\n")}`)].join("\n");
      }, 110_000);
    },
  },
  {
    group: "edit", open: "stunts",
    def: { name: "clone8_make_stunt", title: "Make stunts", description: "The person's clip with impossible endings at the moments chosen (from clone8_stunt_ideas or their own): the real shot runs into the stunt, then carries on. Spends credits only with confirm: true; without it, returns the price. Follow it with clone8_job.",
      inputSchema: { type: "object", properties: {
        asset_id: ASSET, rights: RIGHTS,
        gags: { type: "array", minItems: 1, maxItems: 6, items: { type: "object", properties: { at: { type: "number", description: "seconds into the clip where the stunt takes over" }, resume: { type: "number", description: "where the real clip carries on (default: at)" }, title: { type: "string", maxLength: 60 }, prompt: { type: "string", maxLength: 600, description: "what happens, in a sentence or two" } }, required: ["at", "prompt"] } },
        speed: { type: "number", enum: SPEEDS, description: "how fast the stunt plays; default 2" },
        confirm: CONFIRM,
      }, required: ["asset_id", "rights", "gags"] }, annotations: MAKE },
    run: async (a, call, ctx) => {
      const r = stuntsRequest(a); if (r.ok === false) return err(r.reason);
      return priceOrStart(call, r.body, a.confirm, ctx, { page: "stunts", feature: "clone8_make_stunt", what: "Stunts" });
    },
  },
  {
    group: "edit", open: "editing_studios",
    def: { name: "clone8_edit_open", title: "Open a video to edit", description: "Opens a library video as an Editing Studios project (the same one each time) and returns its id, length and export state. Free. Editing itself happens on the project's page; this connector reads it and exports it.",
      inputSchema: { type: "object", properties: { asset_id: ASSET }, required: ["asset_id"] }, annotations: FREE_WRITE },
    run: async (a, call, ctx) => {
      if (!isUuid(a.asset_id)) return err("asset_id is a video's id from clone8_library.");
      return helper(call, "POST", "/api/studio/studios/open", { asset_id: a.asset_id }, ctx, projectLine);
    },
  },
  {
    group: "edit", open: "editing_studios",
    def: { name: "clone8_edit_read", title: "Read an edit project", description: "An Editing Studios project: its length and tracks, the words said (with times) and where the camera cuts, and whether its export is done. Free to call.",
      inputSchema: { type: "object", properties: { project_id: { type: "string", description: "from clone8_edit_open" } }, required: ["project_id"] }, annotations: READ },
    run: async (a, call, ctx) => {
      if (!isUuid(a.project_id)) return err("project_id is the id clone8_edit_open returned.");
      const [p, w, s] = await Promise.all([call("GET", `/api/studio/studios/${a.project_id}`), call("GET", `/api/studio/studios/${a.project_id}/words`), call("GET", `/api/studio/studios/${a.project_id}/shots`)]);
      if (p.status !== 200) return refusal(p, ctx);
      const words: any[] = w.status === 200 ? w.json?.media?.m1 ?? [] : [];
      const cuts: number[] = s.status === 200 ? s.json?.media?.m1 ?? [] : [];
      const said = words.length ? `Words (${w.json?.language ?? "language unknown"}): ${words.map((x) => `[${secs(x.start)}] ${x.text}`).join(" ")}` : w.status === 200 && w.json?.can_hear ? "Its words have not been heard yet (Captions on this video hears them)." : "No words read.";
      const shots = cuts.length ? `Camera cuts at: ${cuts.map(secs).join(", ")}.` : "No camera cut found.";
      return ok([projectLine(p.json), said, shots].join("\n"), { ...projectData(p.json), words, cuts, language: w.json?.language ?? null });
    },
  },
  {
    group: "edit", open: "editing_studios",
    def: { name: "clone8_edit_export", title: "Export an edit project", description: "Renders the project as last saved into a new video in the person's library. Free (up to 25 exports a day per project). It takes a minute or two: check with clone8_edit_read. split: true puts the edit and the original side by side.",
      inputSchema: { type: "object", properties: { project_id: { type: "string", description: "from clone8_edit_open" }, split: { type: "boolean", description: "true: before and after in one video" } }, required: ["project_id"] }, annotations: { ...FREE_WRITE, idempotentHint: false } },
    run: async (a, call, ctx) => {
      if (!isUuid(a.project_id)) return err("project_id is the id clone8_edit_open returned.");
      // EditingStudios.tsx line 499 through the client's studiosExport: {} for the final video, { mode: "split" } for both
      const r = await call("POST", `/api/studio/studios/${a.project_id}/export`, a.split === true ? { mode: "split" } : {}, { timeoutMs: 60_000 });
      if (r.status !== 200 && r.status !== 202) return refusal(r, ctx);
      return ok(`Exporting. ${projectLine(r.json)}`, { ...projectData(r.json), started: true });
    },
  },
];
