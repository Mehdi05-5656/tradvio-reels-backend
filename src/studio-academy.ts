// Clone8 Academy: the Clone8 steps and their saved progress (docs/clipping-academy/START_HERE.md §A1, phase D).
// Owner, Dec 14 2026: "Clone8 steps only". Each academy has four steps that happen in Clone8 (make, post, get paid or
// track, make more); outside platforms never get steps. A step ticks itself when the person really does it, worked out
// here from what they did (a finished run of the academy's tool, a post of one of those runs sent from Clone8, joining
// the Creator Program); the rest are ticked by hand and saved in studio_academy_progress.
// GET  /api/studio/academy/progress            -> { academies: { [id]: { done: step[], auto: step[] } }, saved: bool }
// POST /api/studio/academy/progress {academy, step, done}  -> the same, after saving the hand tick
// Behind the Academy switches: admins while STUDIO_ACADEMY_ENABLED, everyone signed in once STUDIO_ACADEMY_OPEN too.
import type { Express, Request, Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { toolsEnabled } from "./studio.js";
import { isStudioAdmin } from "./studio-admin-auth.js";

export type AcademyId = "clipping" | "tiktok-shop" | "ai-shorts" | "faceless" | "films" | "cartoon" | "motivation";
/** How a step ticks itself; null = by hand only. */
export type AutoRule = "make" | "post" | "creator" | "more" | null;
export type Step = { id: string; auto: AutoRule };
/** Runs it takes for "make more" to tick itself: the first one plus five more. */
export const MORE_RUNS = 6;

const views = (third: string): Step[] => [{ id: "make", auto: "make" }, { id: "post", auto: "post" }, { id: third, auto: "creator" }, { id: "more", auto: "more" }];
export const STEPS: Record<AcademyId, Step[]> = {
  clipping: [{ id: "make", auto: "make" }, { id: "post", auto: "post" }, { id: "track", auto: null }, { id: "more", auto: "more" }],
  "tiktok-shop": [{ id: "make", auto: "make" }, { id: "post", auto: "post" }, { id: "winner", auto: null }, { id: "more", auto: "more" }],
  "ai-shorts": views("earn"), faceless: views("earn"), cartoon: views("earn"), motivation: views("earn"),
  films: [{ id: "make", auto: "make" }, { id: "post", auto: "post" }, { id: "track", auto: null }, { id: "more", auto: "more" }],
};
export const ACADEMY_IDS = Object.keys(STEPS) as AcademyId[];

/** A run, as read for progress (only the few option fields that say which tool made it). */
export type RunRow = { id: string; tool: string; endpoint?: string | null; shop?: string | null; story?: string | null; motivation?: string | null; show?: string | null };
/** Which academy's tool made a run (the same tests the pages use: TikTokShop.tsx, Shorts.tsx, Cartoon.tsx, admin toolKey). */
export function academyOfRun(j: RunRow): AcademyId | null {
  if (j.tool === "clips") return "clipping";
  if (j.tool === "longform") return "films";
  if (j.tool === "kage_motion" && j.story) return "faceless";
  if (j.tool === "kage_motion" && j.motivation) return "motivation";
  if (j.tool === "instrument" && j.shop) return "tiktok-shop";
  if (j.tool === "instrument" && j.endpoint === "clone8/shorts") return j.show ? "cartoon" : "ai-shorts";
  return null;
}

export type ProgressInput = { runs: RunRow[]; postedJobIds: string[]; creator: boolean; ticks: Array<{ academy: string; step: string }> };
export type Progress = Record<AcademyId, { done: string[]; auto: string[] }>;
/** Every academy's ticks: the automatic ones from what the person did, then their hand ticks. */
export function progressFrom(x: ProgressInput): Progress {
  const runs = new Map<AcademyId, string[]>();
  for (const r of x.runs) { const a = academyOfRun(r); if (a) runs.set(a, [...(runs.get(a) ?? []), r.id]); }
  const posted = new Set(x.postedJobIds);
  const out = {} as Progress;
  for (const a of ACADEMY_IDS) {
    const mine = runs.get(a) ?? [];
    const auto = STEPS[a].filter((s) =>
      (s.auto === "make" && mine.length > 0) || (s.auto === "post" && mine.some((id) => posted.has(id))) ||
      (s.auto === "creator" && x.creator) || (s.auto === "more" && mine.length >= MORE_RUNS)).map((s) => s.id);
    const hand = x.ticks.filter((t) => t.academy === a && STEPS[a].some((s) => s.id === t.step)).map((t) => t.step);
    out[a] = { done: STEPS[a].map((s) => s.id).filter((id) => auto.includes(id) || hand.includes(id)), auto };
  }
  return out;
}

const missingTable = (e: any) => /relation .* does not exist|could not find the table/i.test(String(e?.message ?? e));
/** Reads what the person did and their hand ticks. `saved` is false while the progress table does not exist yet. */
export async function readProgress(sb: SupabaseClient, u: string): Promise<{ academies: Progress; saved: boolean }> {
  const [runs, posts, member, ticks] = await Promise.all([
    sb.from("studio_jobs").select("id,tool,endpoint:options->>endpoint,shop:options->>shop,story:options->>story,motivation:options->>motivation,show:options->shorts->show->>id")
      .eq("user_id", u).eq("status", "done").in("tool", ["clips", "longform", "kage_motion", "instrument"]).order("created_at", { ascending: false }).limit(5000),
    sb.from("studio_social_posts").select("job_id").eq("user_id", u).in("status", ["posted", "partial", "scheduled", "queued", "sending"]).limit(5000),
    sb.from("studio_creator_members").select("status").eq("user_id", u).maybeSingle(),
    sb.from("studio_academy_progress").select("academy,step").eq("user_id", u).limit(500),
  ]);
  if (runs.error) throw runs.error;
  if (posts.error) throw posts.error;
  const saved = !ticks.error;
  if (ticks.error && !missingTable(ticks.error)) throw ticks.error;
  const academies = progressFrom({
    runs: (runs.data ?? []) as RunRow[],
    postedJobIds: (posts.data ?? []).map((p: any) => p.job_id).filter(Boolean),
    creator: !member.error && member.data?.status === "active",
    ticks: saved ? ((ticks.data ?? []) as any[]) : [],
  });
  return { academies, saved };
}

export function registerAcademy(app: Express, sbFn: () => SupabaseClient, deps: { env?: Record<string, string | undefined>; admin?: (req: Request, sb: SupabaseClient) => Promise<boolean> } = {}): void {
  const env = deps.env ?? process.env;
  const admin = deps.admin ?? ((req: Request, sb: SupabaseClient) => isStudioAdmin(req, sb, env));
  const userId = (req: Request): string | null => (req.auth && "user_id" in req.auth ? (req.auth as any).user_id : null);
  /** The Academy is on for this person: everyone once open, admins while only enabled; otherwise it does not exist. */
  const allowed = async (req: Request, res: Response, sb: SupabaseClient) => {
    const t = toolsEnabled(env) as any;
    if (t.academy || (t.academy_on && await admin(req, sb))) return true;
    res.status(404).json({ error: "not_found" }); return false;
  };
  const fail = (res: Response, e: any) => { console.error("[academy]", String(e?.message ?? e)); res.status(500).json({ error: "academy_failed" }); };

  app.get("/api/studio/academy/progress", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    const u = userId(req); if (!u) return res.status(401).json({ error: "unauthorized" });
    const sb = sbFn(); if (!(await allowed(req, res, sb))) return;
    try { res.json(await readProgress(sb, u)); } catch (e) { fail(res, e); }
  });
  app.post("/api/studio/academy/progress", async (req, res) => {
    const u = userId(req); if (!u) return res.status(401).json({ error: "unauthorized" });
    const sb = sbFn(); if (!(await allowed(req, res, sb))) return;
    const b = req.body ?? {};
    const academy = String(b.academy ?? "") as AcademyId, step = String(b.step ?? "");
    if (!STEPS[academy]?.some((s) => s.id === step)) return res.status(400).json({ error: "bad_step", detail: "No such step" });
    try {
      const w = b.done === false
        ? await sb.from("studio_academy_progress").delete().eq("user_id", u).eq("academy", academy).eq("step", step)
        : await sb.from("studio_academy_progress").upsert({ user_id: u, academy, step, done_at: new Date().toISOString() }, { onConflict: "user_id,academy,step" });
      if (w.error) { if (missingTable(w.error)) return res.status(503).json({ error: "progress_unavailable", detail: "Progress cannot be saved yet" }); throw w.error; }
      res.json(await readProgress(sb, u));
    } catch (e) { fail(res, e); }
  });
}
