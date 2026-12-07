// Clipping tools: which engine makes what, and what it costs. The one routing table for the clipping thread (the AI
// hook today, the Clip Editing Studio's AI tools later), so a new engine or a bake-off result changes every clipping
// tool at once. Editing Studios keeps its own picks (studios-gen.ts engineFor); this file only READS its engine list
// and cost formulas and never changes them.
//
// From the hook bake-off (docs/clipping-studio/BAKEOFF.md, Dec 6 2026, $54.44):
//   - far events on Kling 4.0, 3 s, 720p: 7 of 9 takes usable, 2 refused by the check, no refusals by the engine;
//   - Kling 4.0 Flash drew a game-like fireball, Kling O3 was not tested on far events: neither is offered for hooks;
//   - Seedance draws things as if filmed but refused 3 of 13 takes and costs 3.5x: not offered;
//   - Wan VACE added nothing in 5 of 6; first-frame and first+last-frame generation re-invent how people move.
// MAGI-2 (not yet unlocked for our key) gets a row here when it is, as one more engine.
import { ENGINES, genBody, type Engine, type Res } from "./studios-gen.js";
import { creditValueFloor, creditsForCost, MARGIN_TARGET, type PlanLike } from "./studio-pricing.js";

export type ClipTool = "hook";
export type Route = { engine: Engine; seconds: number; res: Res; /** share of takes that have to be made twice */ retry_share: number; /** our dollars for everything around the take */ overhead_usd: number };

/** Version 1: one tier. 25 % of takes made twice (2 of 9 failed the check in the bake-off); $0.03 around each take
 *  (the idea about $0.012, the screen and checks about $0.003, two renders about $0.008, the sound $0.008 measured). */
export const ROUTES: Record<ClipTool, Route> = {
  hook: { engine: "kling_40", seconds: 3, res: "720p", retry_share: 0.25, overhead_usd: 0.03 },
};
export const routeFor = (tool: ClipTool): Route => ROUTES[tool];

/** Our cost of one take on the routed engine (list rate). */
export const takeUsd = (tool: ClipTool): number => { const r = ROUTES[tool]; return Math.round(ENGINES[r.engine].usd(r.seconds, r.res) * 10000) / 10000; };
/** What the price is built on: the take, the share made twice, and the work around it. */
export const costUsd = (tool: ClipTool): number => { const r = ROUTES[tool]; return Math.round((takeUsd(tool) * (1 + r.retry_share) + r.overhead_usd) * 10000) / 10000; };
/** Credits at the owner's floor: at least 50 % margin at the cheapest credit. */
export const credits = (tool: ClipTool, plans: PlanLike[]): number => Math.max(1, creditsForCost(costUsd(tool), creditValueFloor(plans), MARGIN_TARGET));
/** The request body for the routed engine. */
export const requestBody = (tool: ClipTool, url: string, prompt: string): Record<string, unknown> => { const r = ROUTES[tool]; return genBody(r.engine, url, prompt, { seconds: r.seconds, res: r.res }); };
export const endpointOf = (tool: ClipTool): string => ENGINES[ROUTES[tool].engine].endpoint;
export const minutesOf = (tool: ClipTool): [number, number] => ENGINES[ROUTES[tool].engine].minutes;
