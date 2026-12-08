// Where a body take is usable (owner, Dec 7 2026: "it should account for when they're setting up and cut the beginning
// a bit if necessary, and the end if it shows them looking at the phone / going to pause. It should be smart.").
//
// One Claude Haiku call looks at about a frame a second of the take (at most 40, tiled into one picture) and says the
// first frame where the person is settled and doing the act, and the last one before they reach for the phone, look
// at it, stand up or leave. About $0.002 a take; read once per take and kept. Without a key, or when the call fails,
// the whole take is used (minus a fraction of a second at each end), so nothing depends on it working.
import { execFile } from "node:child_process";
import { claudeBody } from "./claude-body.js";
import { logClaudeCost } from "./studio-pricing.js";

export type Span = { from: number; to: number; how: "seen" | "whole"; why?: string; /** where their face is, from the top of the frame (0) to the bottom (1), while they act */ face_y?: number | null };
export const SPAN_MODEL = "claude-haiku-5-5";
const run = (args: string[], timeoutMs: number) => new Promise<Buffer>((resolve, reject) => {
  execFile("ffmpeg", args, { encoding: "buffer", maxBuffer: 16 << 20, timeout: timeoutMs }, (err, out) => (err ? reject(err) : resolve(out as Buffer)));
});
const netIn = (url: string) => (/^https?:/.test(url) ? ["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5", "-rw_timeout", "30000000"] : []);
const r2 = (n: number) => Math.round(n * 100) / 100;

/** The frames' times: about one a second, at most 40, each in the middle of its stretch. */
export function spanTimes(seconds: number): number[] {
  const n = Math.max(6, Math.min(40, Math.round(seconds)));
  return Array.from({ length: n }, (_, k) => r2((seconds * (k + 0.5)) / n));
}
/** The frames tiled 8 across, each 144 px wide, in time order (left to right, then down). */
export async function spanSheet(url: string, seconds: number): Promise<Buffer | null> {
  const times = spanTimes(seconds), rows = Math.ceil(times.length / 8);
  try {
    if (seconds <= 120) {
      // one pass over the take: the frames at the chosen rate (a short take decodes in seconds)
      return await run(["-v", "error", "-nostdin", ...netIn(url), "-i", url, "-vf", `fps=${times.length}/${seconds.toFixed(3)},scale=144:-2,setsar=1,tile=8x${rows}:padding=2`, "-frames:v", "1", "-q:v", "6", "-f", "image2pipe", "-c:v", "mjpeg", "-"], 4 * 60_000);
    }
    const ins: string[] = [], parts: string[] = [];
    times.forEach((t, k) => { ins.push(...netIn(url), "-ss", t.toFixed(2), "-i", url); parts.push(`[${k}:v]scale=144:-2,setsar=1[s${k}]`); });
    return await run(["-v", "error", "-nostdin", ...ins, "-filter_complex", `${parts.join(";")};${times.map((_, k) => `[s${k}]`).join("")}concat=n=${times.length}:v=1:a=0,tile=8x${rows}:padding=2[v]`, "-map", "[v]", "-frames:v", "1", "-q:v", "6", "-f", "image2pipe", "-c:v", "mjpeg", "-"], 4 * 60_000);
  } catch { return null; }
}

const SYSTEM = `A creator filmed themselves on a phone, acting along with something on their computer screen (watching it,
typing, clicking, reacting). You see frames of that recording tiled left to right, then down, in time order.
Find the first frame where they are settled and doing the act, and the last frame before they stop doing it: reaching
toward the camera or phone, looking at the phone to stop it, standing up, leaving, or adjusting the camera.
Frames where they simply look at the screen, think, sip or react are part of the act. If they are acting from the very
first frame, first is 0; if until the very last, last is the last index. In "why", call the person "they". face_y: where the middle of their face is while they act, as a fraction of the frame's height from the top (0) to the bottom (1).`;
const SCHEMA = { type: "object", additionalProperties: false, required: ["first", "last", "why", "face_y"], properties: { first: { type: "integer" }, last: { type: "integer" }, why: { type: "string", description: "one short sentence" }, face_y: { type: "number" } } };

export async function usableSpan(url: string, seconds: number, o: { env?: Record<string, string | undefined>; log?: (l: string) => void; fetch?: typeof fetch; sheet?: (url: string, seconds: number) => Promise<Buffer | null>; user?: string | null } = {}): Promise<Span> {
  const whole: Span = { from: r2(Math.min(0.2, seconds / 20)), to: r2(Math.max(0, seconds - Math.min(0.3, seconds / 20))), how: "whole" };
  const env = o.env ?? process.env, key = env.ANTHROPIC_API_KEY;
  if (!key || !(seconds > 2)) return whole;
  const times = spanTimes(seconds), step = seconds / times.length;
  const jpg = await (o.sheet ?? spanSheet)(url, seconds);
  if (!jpg) return whole;
  try {
    const model = env.STUDIO_UGC_SPAN_MODEL || SPAN_MODEL;
    const r = await (o.fetch ?? fetch)("https://api.anthropic.com/v1/messages", {
      method: "POST", redirect: "error", headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: claudeBody({ model, max_tokens: 600, system: SYSTEM, output_config: { format: { type: "json_schema", schema: SCHEMA } },
        messages: [{ role: "user", content: [
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: jpg.toString("base64") } },
          { type: "text", text: `${times.length} frames, index 0 to ${times.length - 1}, at seconds: ${times.join(", ")}.` },
        ] }] }),
      signal: AbortSignal.timeout(40_000),
    });
    if (!r.ok) { (o.log ?? console.log)(`[ugc] span ${r.status}`); return whole; }
    const body: any = await r.json(); logClaudeCost(o.log, "ugc body span", String(body?.model ?? model), body?.usage, o.user ?? null);
    const j = JSON.parse((body?.content ?? []).find((b: any) => b?.type === "text")?.text ?? "{}");
    const first = Math.max(0, Math.min(times.length - 1, Math.round(Number(j.first)))), last = Math.max(first, Math.min(times.length - 1, Math.round(Number(j.last))));
    if (!Number.isFinite(first) || !Number.isFinite(last)) return whole;
    // from the start of the first good frame's stretch to the end of the last one's (the whole take at either edge)
    const from = first === 0 ? whole.from : r2(times[first] - step / 2), to = last === times.length - 1 ? whole.to : r2(times[last] + step / 2);
    const fy = Number(j.face_y), face_y = Number.isFinite(fy) && fy > 0 && fy < 1 ? r2(fy) : null;
    return to - from > 1 ? { from, to, how: "seen", why: String(j.why ?? "").slice(0, 160), face_y } : { ...whole, face_y };
  } catch (e: any) { (o.log ?? console.log)(`[ugc] span failed: ${String(e?.message ?? e).slice(0, 120)}`); return whole; }
}
