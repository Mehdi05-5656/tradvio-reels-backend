// "Trending on Clone8" (owner, Dec 6 2026: the home's top row is trending for everyone, regardless of sign-up answers,
// "based on most used features"). Ranks the features by how many different people ran each one in the last 14 days and
// returns only the order: never counts, people or anything per account, so it is public (the landing page reads it too).
import { readAllResult } from "./read-all.js";
import type { Express } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";

export const TRENDING_DAYS = 14;
type Row = { tool: string; user_id: string; endpoint?: string | null; platform?: string | null };

/** The feature (the app's page name) a job belongs to; null for work that is not a thing people make (posting, imports). */
export function pageOf(r: Row): string | null {
  const ep = String(r.endpoint ?? "");
  switch (r.tool) {
    case "clips": return ["twitch", "kick"].includes(String(r.platform ?? "")) ? "live" : "clips";
    case "kage_motion": case "story": case "motivation": case "kage": case "longform": return "stories";
    case "instrument":
      if (ep.startsWith("clone8/drama")) return "cliffhanger";
      if (/image|seedream|nano-banana|ideogram|recraft|soul/i.test(ep) && !/video/i.test(ep)) return "image";
      return "instruments";
    case "tiktok_shop": case "products": return "shop";
    case "recast": case "recast_second": case "recast_light_second": case "character": case "swap": case "trend": return "remake";
    case "editor": case "restyle": return "editing";
    case "splitscreen": return "splitscreen";
    case "captions": return "captions";
    case "reshoot": return "reshoot";
    case "stunts": return "stunts";
    case "blueprint": case "blueprint_versions": case "blueprint_copy": case "blueprint_plus_copy": return "blueprints";
    default: return null;
  }
}

/** Most different people first; ties by runs, then by name so the order is stable. */
export function rankPages(rows: Row[]): string[] {
  const by = new Map<string, { users: Set<string>; runs: number }>();
  for (const r of rows) {
    const p = pageOf(r); if (!p) continue;
    const e = by.get(p) ?? { users: new Set(), runs: 0 }; e.users.add(r.user_id); e.runs++; by.set(p, e);
  }
  return [...by.entries()].sort((a, b) => b[1].users.size - a[1].users.size || b[1].runs - a[1].runs || a[0].localeCompare(b[0])).map(([p]) => p);
}

let cache: { at: number; pages: string[] } | null = null;
const TTL_MS = 15 * 60_000;
export function resetTrendingCache() { cache = null; }

export function registerTrending(app: Express, sbFn: () => SupabaseClient, log: (s: string) => void = console.log, now = () => Date.now()) {
  app.get("/api/studio/trending", async (_req, res) => {
    res.setHeader("Cache-Control", "public, max-age=900");
    if (cache && now() - cache.at < TTL_MS) return res.json({ pages: cache.pages, window_days: TRENDING_DAYS });
    try {
      const since = new Date(now() - TRENDING_DAYS * 86400000).toISOString();
      const r = await readAllResult<any>((a, b) => sbFn().from("studio_jobs").select("tool,user_id,endpoint:options->>endpoint,platform:options->source->>platform").gte("created_at", since).order("id").range(a, b), 100_000); // 679 jobs in 14 days on Dec 11 2026
      if (r.error) throw new Error(r.error.message);
      cache = { at: now(), pages: rankPages((r.data ?? []) as Row[]) };
      res.json({ pages: cache.pages, window_days: TRENDING_DAYS });
    } catch (e) {
      log(`[trending] ${(e as Error).message}`);
      // the app keeps its own order when this is empty
      res.json({ pages: cache?.pages ?? [], window_days: TRENDING_DAYS });
    }
  });
}
