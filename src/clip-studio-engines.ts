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
export type Route = { engine: Engine; seconds: number; res: Res;
  /** share of takes the finish check refuses (a refused take is made once more; two refusals = no hook, no charge) */ refused_share: number;
  /** clips the idea writer looks at for each hook that is made, and what one look costs */ looks: number; look_usd: number;
  /** around each hook made: the sound, the re-render and storage, the screen of a typed idea */ around_usd: number;
  /** the price is rounded up to a multiple of this many credits */ round_to: number };

/** Version 1: one tier, priced so that the hooks which are made carry everything spent on the ones which are not
 *  (owner, Dec 7 2026: "I'm not eating any cost"; docs/clipping-studio/HOOKS_IN_RUN.md section 2, prices-v3.mjs).
 *  A person pays only for a hook that is made, so per hook MADE the engine costs take / (1 - refused share): 4 of 19
 *  far takes were refused by Dec 7 (21 %); 30 % is used because 19 takes is a small sample. When a run picks the
 *  clips, about 1 clip in 5 qualifies (7 of 34 of the owner's clips with the three-template brief, Dec 7; the same
 *  three borderline clips refused on a second asking): 5 looks at $0.009 (measured, $0.0102 a call in that run).
 *  Around it: the sound $0.0079 (metered), re-render and storage $0.004, the screen $0.0002. That was $0.72: 90
 *  credits at the floor, with nothing to spare.
 *  Dec 7 2026, later: the scene brief (sky, room or neither; clip-hook-rules.ts ideasBrief) is longer than the
 *  three-template one and a look with it was billed $0.0146 on average (19 looks, rooms off; HOOKS_IN_RUN.md section
 *  23). 5 looks = $0.073, the hook $0.7468, and 90 credits would leave 48.4 %. Owner, same day: "Price it at 95"
 *  (the floor needs 93; sold in steps of 5). Set again from the cost ledger after the first 50 real hooks.
 *  Dec 8 2026, night: MEASURED AGAIN, and the look is dearer than the $0.0146 below. With rooms on, as on live, a
 *  look was billed $0.0210 on average (4 of the owner's clips), and $0.0241 once the sixteen new outdoor hooks were
 *  opened to "Surprise me" (owner: "Yes, open them"; the brief went from 8,392 to 13,100 characters). With 5 looks
 *  that is a hook of $0.779, then $0.794, against the $0.763 that 95 credits cover at the floor: under 50 % by this
 *  model either way (about 49 %, then 48 %); 100 credits cover it. Owner, the same night, shown those numbers: "Yes,
 *  100 credits". So `look_usd` is the measured $0.0241 and the price works out at 100 (the floor needs 99; sold in
 *  steps of 5). The model's other inputs lean the other way (30 % of takes refused is assumed; 1 of 7 was measured
 *  on right-length openings): set everything again from the cost ledger after the first 50 real hooks. */
export const ROUTES: Record<ClipTool, Route> = {
  hook: { engine: "kling_40", seconds: 3, res: "720p", refused_share: 0.3, looks: 5, look_usd: 0.0241, around_usd: 0.0121, round_to: 5 },
};
export const routeFor = (tool: ClipTool): Route => ROUTES[tool];

/** Our cost of one take on the routed engine (list rate). */
export const takeUsd = (tool: ClipTool): number => { const r = ROUTES[tool]; return Math.round(ENGINES[r.engine].usd(r.seconds, r.res) * 10000) / 10000; };
/** What the price is built on, per hook made: the takes (refused ones included), the looks, and the work around it. */
export const costUsd = (tool: ClipTool): number => { const r = ROUTES[tool]; return Math.round((takeUsd(tool) / (1 - r.refused_share) + r.looks * r.look_usd + r.around_usd) * 10000) / 10000; };
/** Credits at the owner's floor (at least 50 % margin at the cheapest credit), rounded up to the route's step. */
export const credits = (tool: ClipTool, plans: PlanLike[]): number => { const r = ROUTES[tool], c = Math.max(1, creditsForCost(costUsd(tool), creditValueFloor(plans), MARGIN_TARGET)); return Math.ceil(c / r.round_to) * r.round_to; };
/** The request body for the routed engine. */
export const requestBody = (tool: ClipTool, url: string, prompt: string): Record<string, unknown> => { const r = ROUTES[tool]; return genBody(r.engine, url, prompt, { seconds: r.seconds, res: r.res }); };
export const endpointOf = (tool: ClipTool): string => ENGINES[ROUTES[tool].engine].endpoint;
export const minutesOf = (tool: ClipTool): [number, number] => ENGINES[ROUTES[tool].engine].minutes;
