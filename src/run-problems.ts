// Problems inside a run that still went on (framing fell back, a stretch failed every try, a clip replaced by a spare),
// recorded as `run_problem` events for the Health page and alerts (run-health.ts). A leaf module on purpose: it is
// imported by studio-clips.ts, and run-health.ts imports clips-watch.ts -> studio.ts -> the tools -> studio-clips.ts,
// so putting this in run-health.ts made an import cycle (Class extends value undefined at load, Dec 3 2026 test run).
import { currentCostRun } from "./studio-costs.js";
import { recordEvent } from "./studio-events.js";

export type ProblemKind = "framing_fallback" | "stretch_failed" | "clip_replaced" | "clip_set_aside" | "video_gone";
/** Called where it happens; the run is taken from the context (withCostRun). Never throws. */
export function noteProblem(kind: ProblemKind, detail: string, extra: Record<string, any> = {}) {
  try {
    const run = currentCostRun();
    recordEvent({ kind: "vendor", name: "run_problem", user_id: run?.user_id ?? null, props: { job: run?.job_id ?? null, tool: run?.tool ?? null, kind, detail: String(detail).slice(0, 240), ...extra } });
  } catch { /* never fails a run */ }
}
