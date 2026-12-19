// SEKAI's cast lobby (owner, Dec 19 2026: "make the characters more prominent ... right below the input section ... each
// of their characters ... full body ... each in a unique pose ... like a game lobby with friends before pressing play").
// Each character gets one more picture besides its sheet: the same character, full body, in its own pose, on a dark
// stage, so the lobby shows the cast standing together. Made with the character's drawing (the price went from 4 to 8
// credits to hold the 50 % floor, owner's yes Dec 19 2026), or once, at our cost, for characters drawn before.
import type { SupabaseClient } from "@supabase/supabase-js";
import { falPoll, falSubmit } from "./studio-fal.js";
import { recordCost } from "./studio-costs.js";

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;
export const POSE_ENDPOINT = "bytedance/seedream/v5.5/edit";
export const POSE_USD = 0.03;
/** One pose per place in the cast, so nobody in the lobby stands the same way. */
export const POSES = [
  "standing tall with arms crossed and chin raised, confident",
  "one hand on the hip, the other raised in a clenched fist, grinning",
  "crouched low on one knee, ready to spring forward",
  "leaning back with hands in the pockets, a sideways smirk",
  "mid-stride, coat and hair flaring, looking back over the shoulder",
  "holding their signature item forward toward the viewer",
  "one arm stretched out pointing ahead, determined",
  "back to back stance, glancing to the side, calm and guarded",
];
export const poseOf = (n: number) => POSES[((n % POSES.length) + POSES.length) % POSES.length];
export function posePrompt(n: number, frame?: string): string {
  return `The same character as in the image, exactly: the same face, hair, outfit, colours and drawing style${frame ? ` (${frame})` : ""}. Full body from head to feet, ${poseOf(n)}. Plain pure black background with a soft spotlight from above and a faint rim light, no floor line, nothing else in the picture. Portrait 2:3. One character only. No text, no logos.`;
}
export const poseBody = (prompt: string, sheetUrl: string) => ({ prompt, image_urls: [sheetUrl], image_size: { width: 1024, height: 1536 }, num_images: 1, output_format: "jpeg", enable_safety_checker: true, sync_mode: false });

/** Submits a pose (the request is handed back so a restart collects it instead of paying again), waits, keeps the picture
 *  at `key` in studio-outputs. */
export async function makePose(sb: SupabaseClient, d: { env: Env; fetch?: Fetch; sleep?: (ms: number) => Promise<void>; now?: () => number }, o: { sheetUrl: string; n: number; frame?: string; key: string; request?: any; onRequest?: (q: any) => Promise<void> }): Promise<string> {
  const fx = d.fetch ?? fetch, sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))), now = d.now ?? Date.now;
  let q = o.request ?? null;
  if (!q) { q = await falSubmit(fx, d.env, POSE_ENDPOINT, poseBody(posePrompt(o.n, o.frame), o.sheetUrl)); await o.onRequest?.(q); }
  const t0 = now(); let res: any = null;
  for (;;) { if (now() - t0 > 5 * 60_000) throw new Error("pose timeout"); const r = await falPoll(fx, d.env, q); if (r.state === "done") { res = r.result; break; } await sleep(2500); }
  const url = res?.images?.[0]?.url; if (!url) throw new Error("no pose came back");
  const img = await fx(url); if (!img.ok) throw new Error(`pose download ${img.status}`);
  const up = await sb.storage.from("studio-outputs").upload(o.key, Buffer.from(await img.arrayBuffer()), { contentType: "image/jpeg", upsert: true });
  if (up.error) throw up.error;
  return o.key;
}
export const bookPose = (o: { job_id?: string | null; user_id: string; ref: string; note: string }) =>
  recordCost({ job_id: o.job_id ?? null, user_id: o.user_id, tool: "instrument", provider: "fal", product: POSE_ENDPOINT, source: "anime_pose", units: { images: 1 }, usd: POSE_USD, basis: "list", ref: o.ref, note: o.note } as any);
