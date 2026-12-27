// SEKAI's cast lobby (owner, Dec 19 2026: "make the characters more prominent ... right below the input section ... each
// of their characters ... full body ... each in a unique pose ... like a game lobby with friends before pressing play").
// Each character gets one more picture besides its sheet: the same character, full body, in its own pose, on a dark
// stage, so the lobby shows the cast standing together. Made with the character's drawing (the price went from 4 to 8
// credits to hold the 50 % floor, owner's yes Dec 19 2026), or once, at our cost, for characters drawn before.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import type { SupabaseClient } from "@supabase/supabase-js";
import { falPoll, falSubmit } from "./studio-fal.js";
import { recordCost } from "./studio-costs.js";

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;
/** Nano Banana Pro (owner, Dec 19 2026: the lobby drawn in the show's look, "Pose only, 23 credits"): it draws in the
 *  look's own frames; Seedream 5.5 did not. */
export const POSE_ENDPOINT = "fal-ai/nano-banana-pro/edit";
export const POSE_USD = 0.15;
/** The pose cut out of its background (Dec 19 2026, polish pass: the drawings come back on near-black, not black, so each
 *  stood in a dark box on the stage). BiRefNet v2 on fal, about $0.000575 per compute second, about 2 s a picture. */
export const CUTOUT_ENDPOINT = "fal-ai/birefnet/v2";
export const CUTOUT_USD = 0.002;
/** One pose per place in the cast, so nobody in the lobby stands the same way. */
export const POSES = [
  "standing tall with arms crossed and chin raised, confident",
  "one hand on the hip, the other raised in a clenched fist, grinning",
  // (owner, Dec 20 2026: Luffy, the third member, got "crouched low on one knee" and looked bigger than the others: the
  //  lobby trims each figure and fits it to the same box, so a shorter figure is scaled up. Every pose stands.)
  "standing in a fighting stance, feet apart, fists raised, ready to spring forward",
  "leaning back with hands in the pockets, a sideways smirk",
  "mid-stride, coat and hair flaring, looking back over the shoulder",
  "holding their signature item forward toward the viewer",
  "one arm stretched out pointing ahead, determined",
  "back to back stance, glancing to the side, calm and guarded",
];
export const poseOf = (n: number) => POSES[((n % POSES.length) + POSES.length) % POSES.length];
export function posePrompt(n: number, frame?: string, styleRefs = 0): string {
  if (styleRefs) return `The same character as in image 1, exactly: the same face, hair, outfit and colours. DRAW IT EXACTLY in the drawing style, line work, colour palette, light and shading of the last ${styleRefs === 1 ? 'image' : `${styleRefs} images`} (frames of this show's look${frame ? `: ${frame}` : ''}); copy nothing else from ${styleRefs === 1 ? 'it' : 'them'}. Full body from head to feet, ${poseOf(n)}. Plain flat light grey background with no shadow and no floor line, nothing else in the picture, no text.`;
  return `The same character as in the image, exactly: the same face, hair, outfit, colours and drawing style${frame ? ` (${frame})` : ""}. Full body from head to feet, ${poseOf(n)}. Plain flat light grey background with no shadow and no floor line, nothing else in the picture (it is cut out afterwards). Portrait 2:3. One character only. No text, no logos.`;
}
export const poseBody = (prompt: string, sheetUrl: string, styleUrls: string[] = []) => ({ prompt, image_urls: [sheetUrl, ...styleUrls.slice(0, 2)], aspect_ratio: "2:3", resolution: "2K", num_images: 1, output_format: "jpeg" });

/** The figure trimmed to itself (a little room around it), so every character stands the same way in the lobby: feet on
 *  the floor, the head near the top. Null when ffmpeg cannot do it (the untrimmed cutout is used then). */
export async function trimToFigure(png: Buffer, ffmpeg = process.env.FFMPEG_PATH || "ffmpeg"): Promise<Buffer | null> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pose-")), src = path.join(dir, "in.png"), out = path.join(dir, "out.png");
  const run = (args: string[]) => new Promise<string>((res, rej) => execFile(ffmpeg, args, { timeout: 60_000, maxBuffer: 1 << 24 }, (e, so, se) => (e ? rej(e) : res(`${so}${se}`))));
  try {
    fs.writeFileSync(src, png);
    const log = await run(["-hide_banner", "-nostdin", "-i", src, "-vf", "alphaextract,format=gray,cropdetect=limit=0.1:round=2:skip=0", "-f", "null", "-"]);
    const crop = [...log.matchAll(/crop=(\d+):(\d+):(\d+):(\d+)/g)].pop(); if (!crop) return null;
    await run(["-v", "error", "-nostdin", "-y", "-i", src, "-vf", `crop=${crop[1]}:${crop[2]}:${crop[3]}:${crop[4]},pad=iw+40:ih+20:20:10:color=black@0`, "-pix_fmt", "rgba", out]);
    return fs.readFileSync(out);
  } catch { return null; } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** Draws a pose (the request is handed back so a restart collects it instead of paying again), cuts it out of its
 *  background and trims it to the figure, and keeps it at `key` + ".png" in studio-outputs (".jpg", the drawing as it
 *  came, when the cutout does not come back). Returns the key kept and what the cutout cost. */
export async function makePose(sb: SupabaseClient, d: { env: Env; fetch?: Fetch; sleep?: (ms: number) => Promise<void>; now?: () => number; trim?: (png: Buffer) => Promise<Buffer | null>;
  /** someone else's character: the pose drawn by this instead (the engine that accepts it; studio-anime-fan.ts) */ draw?: (prompt: string, sheetUrl: string) => Promise<Buffer> }, o: { sheetUrl: string; n: number; frame?: string; key: string; request?: any; onRequest?: (q: any) => Promise<void>;
  /** the look's own frames (studio-anime-styles.ts lookRefUrls, or the person's own reference) */ styleUrls?: string[];
  /** nothing is drawn: the picture is a whole figure already and is only cut out (Dec 26 2026) */ cutOnly?: boolean;
  /** someone else's character: its name leads the request (plain, never disguised) */ who?: string }): Promise<{ key: string; cutout: boolean; drawn: "nano" | "other" }> {
  const fx = d.fetch ?? fetch, sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))), now = d.now ?? Date.now;
  const wait = async (q: any) => { const t0 = now(); for (;;) { if (now() - t0 > 5 * 60_000) throw new Error("pose timeout"); const r = await falPoll(fx, d.env, q); if (r.state === "done") return r.result; await sleep(2500); } };
  const base = o.key.replace(/\.(jpe?g|png)$/i, "");
  let url: string; const by: { drawn: "nano" | "other" } = { drawn: "nano" };
  const styleUrls = (o.styleUrls ?? []).slice(0, 2), prompt = `${o.who ? `${o.who}. ` : ""}${posePrompt(o.n, o.frame, styleUrls.length)}`;
  const viaOther = async () => {
    // drawn elsewhere (a named character Nano refused: the engine that accepts it): kept as it came first (the fallback)
    const pic = await d.draw!(posePrompt(o.n, o.frame), o.sheetUrl); by.drawn = "other";
    const up = await sb.storage.from("studio-outputs").upload(`${base}.jpg`, pic, { contentType: "image/jpeg", upsert: true }); if (up.error) throw up.error;
    const sg = await sb.storage.from("studio-outputs").createSignedUrl(`${base}.jpg`, 3600); return sg.data?.signedUrl ?? null;
  };
  if (o.cutOnly) url = o.sheetUrl;
  else try {
    let q = o.request ?? null;
    if (!q) { q = await falSubmit(fx, d.env, POSE_ENDPOINT, poseBody(prompt, o.sheetUrl, styleUrls)); await o.onRequest?.(q); }
    const got = (await wait(q))?.images?.[0]?.url; if (!got) throw new Error("no pose came back");
    url = got;
  } catch (e) {
    if (!d.draw) throw e;
    const u = await viaOther(); if (!u) return { key: `${base}.jpg`, cutout: false, drawn: by.drawn };
    url = u;
  }
  try {
    const c = await falSubmit(fx, d.env, CUTOUT_ENDPOINT, { image_url: url, model: "General Use (Heavy)", operating_resolution: "1024x1024", output_format: "png" });
    const cut = (await wait(c))?.image?.url; if (!cut) throw new Error("no cutout");
    const r = await fx(cut); if (!r.ok) throw new Error(`cutout download ${r.status}`);
    const png = Buffer.from(await r.arrayBuffer()), trimmed = (await (d.trim ?? ((b: Buffer) => trimToFigure(b)))(png)) ?? png;
    const up = await sb.storage.from("studio-outputs").upload(`${base}.png`, trimmed, { contentType: "image/png", upsert: true });
    if (up.error) throw up.error;
    return { key: `${base}.png`, cutout: true, drawn: by.drawn };
  } catch {
    if (by.drawn === "other") return { key: `${base}.jpg`, cutout: false, drawn: by.drawn };
    const img = await fx(url); if (!img.ok) throw new Error(`pose download ${img.status}`);
    const up = await sb.storage.from("studio-outputs").upload(`${base}.jpg`, Buffer.from(await img.arrayBuffer()), { contentType: "image/jpeg", upsert: true });
    if (up.error) throw up.error;
    return { key: `${base}.jpg`, cutout: false, drawn: by.drawn };
  }
}
export const bookPose = (o: { job_id?: string | null; user_id: string; ref: string; note: string; cutout?: boolean; usd?: number; product?: string; provider?: string; /** only the cut-out was paid for */ cutOnly?: boolean }) => {
  if (!o.cutOnly) recordCost({ job_id: o.job_id ?? null, user_id: o.user_id, tool: "instrument", provider: o.provider ?? "fal", product: o.product ?? POSE_ENDPOINT, source: "anime_pose", units: { images: 1 }, usd: o.usd ?? POSE_USD, basis: "list", ref: o.ref, note: o.note } as any);
  if (o.cutout) recordCost({ job_id: o.job_id ?? null, user_id: o.user_id, tool: "instrument", provider: "fal", product: CUTOUT_ENDPOINT, source: "anime_pose_cutout", units: { images: 1 }, usd: CUTOUT_USD, basis: "list", ref: o.ref, note: `${o.note} (cut out)` } as any);
};
