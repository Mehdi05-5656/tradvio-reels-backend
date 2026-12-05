// Cliffhanger (Micro Drama, docs/micro-drama/PLAN.md): the quote and the job. A job of the instrument runner, like a
// full ad (no migration): options.drama holds the person's input; the runner directs the episode (Claude), draws the
// described cast (Seedream 5.5 on fal), renders every scene at once (Seedance 2.0 reference-to-video, 720p 9:16, 10 s,
// sound on), joins them with their sound and stores the episode plus each scene (the studio opens them one by one).
// Every step is kept in the job's progress, so a restart resumes without paying for a scene twice. A scene that
// cannot be made fails the whole run and refunds it (studioFail): a half episode is never charged.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { recordCost } from "./studio-costs.js";
import { command } from "./video-render.js";
import { falPoll, falSubmit, SEEDREAM_55_USD } from "./studio-fal.js";
import { RecastError, billedUsdOf } from "./studio-recast.js";
import { creditValueFloor, creditsForCost, type PlanLike } from "./studio-pricing.js";
import { checkInput, directEpisode, dramaPrice, DramaError, scenePrompt, SCENE_ENDPOINT, SCENE_SECONDS, sceneCount, type Episode } from "./studio-drama.js";

type Env = Record<string, string | undefined>;
export const dramaEnabled = (env: Env = process.env) => String(env.STUDIO_DRAMA_ENABLED ?? "").toLowerCase() === "true";
/** open to everyone (else admins only), on the owner's yes */
export const dramaOpen = (env: Env = process.env) => String(env.STUDIO_DRAMA_OPEN ?? "").toLowerCase() === "true";
export const DRAMA_ENDPOINT = "clone8/drama";
const CAST_ENDPOINT = "bytedance/seedream/v5.5/text-to-image";

/** The price shown on the key: the episode's cost at the margin floor. Imported cast must be the person's own pictures. */
export async function quoteDrama(sb: SupabaseClient, u: string, raw: any, plans: PlanLike[], o: { admin: boolean; env?: Env }) {
  const env = o.env ?? process.env;
  if (!dramaEnabled(env) || (!dramaOpen(env) && !o.admin)) throw new DramaError("drama_unknown", "Cliffhanger is not open yet", 404);
  // Continue -> Part 2: the person's own finished episode; same cast (its pictures are reused), its story continues
  let previous: string | null = null, prevRaw: any = null, reused = 0;
  if (raw?.previous_job) {
    const r = await sb.from("studio_jobs").select("id,status,options,progress").eq("id", String(raw.previous_job)).eq("user_id", u).maybeSingle();
    if (r.error) throw r.error;
    const pj: any = r.data;
    if (!pj || pj.options?.endpoint !== DRAMA_ENDPOINT || pj.status !== "done" || !pj.progress?.episode) throw new DramaError("drama_episode_unknown", "Continue from one of your finished episodes", 404);
    previous = pj.id; prevRaw = pj.options.drama; reused = Object.keys(pj.progress?.cast_keys ?? {}).length;
  }
  const input = checkInput(prevRaw ? { ...prevRaw, story: String(raw?.story ?? "").trim() || prevRaw.story, length: raw?.length ?? prevRaw.length, vibe: raw?.vibe ?? prevRaw.vibe } : raw);
  const ids = input.cast.map((c) => c.asset_id).filter((x): x is string => !!x);
  if (ids.length) {
    const a = await sb.from("studio_assets").select("id,kind,status").eq("user_id", u).in("id", ids);
    if (a.error) throw a.error;
    for (const id of ids) { const row = (a.data ?? []).find((x: any) => x.id === id); if (!row || row.kind !== "image" || row.status !== "ready") throw new DramaError("drama_cast_missing", "A character's picture is not in your library", 404); }
  }
  const described = Math.max(0, input.cast.filter((c) => !c.asset_id).length - reused);
  const { usd } = dramaPrice(input.length, described);
  const credits = creditsForCost(usd, creditValueFloor(plans));
  const scenes = sceneCount(input.length);
  return { tool: "instrument" as const, credits,
    options: { endpoint: DRAMA_ENDPOINT, drama: input, ...(previous ? { drama_previous: previous } : {}), look_title: `Cliffhanger · ${input.length} s${previous ? " · next part" : ""}`, usd, cost_usd: usd, priced_by: "table" as const, units: input.length, output: "video" as const, params: {}, inputs: {} },
    summary: `Cliffhanger · ${input.length} s · ${scenes} scenes${input.cast.length ? ` · ${input.cast.map((c) => c.name).join(", ")}` : ""}` };
}

type Deps = { env?: Env; fetch?: typeof fetch; log?: (l: string) => void; sleep?: (ms: number) => Promise<void>; now?: () => number;
  run?: (args: string[]) => Promise<unknown>; probe?: (file: string) => Promise<{ seconds: number; audio: boolean }>;
  direct?: typeof directEpisode };
type Hooks = { renew: (p: Record<string, any>) => Promise<void>; fail: (code: string, retry: boolean, detail?: unknown) => Promise<string>;
  hf: (path: string, init?: RequestInit & { idempotency?: string }) => Promise<{ status: number; body: any }> };
type SceneState = { request?: string; key?: string; poster?: string; seconds?: number; booked?: boolean; /** retakes after a refusal */ tries?: number; /** refused on every take */ dead?: string };
/** a refused scene is filmed again this many times, reworded, before the run gives up */
export const SCENE_RETAKES = 2;
export const RETAKE_NOTE = "Original characters in an original scene, invented for this story: not from any film, show, book, game or brand.";
const POLL_MS = 10_000, MAX_WAIT_MS = 45 * 60_000;

/** The body sent to Seedance for one scene: its prompt and its cast pictures, in the order the prompt names them. */
export function sceneBody(prompt: string, imageUrls: string[]) {
  return { prompt, image_urls: imageUrls.slice(0, 9), duration: SCENE_SECONDS, resolution: "720p", aspect_ratio: "9:16", generate_audio: true };
}
/** ffmpeg arguments that join the scenes with their sound (hard cuts, 720x1280, 30 fps). */
export function joinArgs(parts: string[], out: string): string[] {
  const chain = parts.map((_, i) => `[${i}:v:0]scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2,fps=30,setsar=1[v${i}];[${i}:a:0]aresample=48000[a${i}]`).join(";")
    + ";" + parts.map((_, i) => `[v${i}][a${i}]`).join("") + `concat=n=${parts.length}:v=1:a=1[v][a]`;
  return ["-v", "error", "-nostdin", "-y", ...parts.flatMap((p) => ["-i", p]), "-filter_complex", chain, "-map", "[v]", "-map", "[a]",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", out];
}

export async function runDramaJob(sb: SupabaseClient, deps: Deps, job: any, h: Hooks): Promise<string> {
  const env = deps.env ?? process.env, log = deps.log ?? (() => undefined), sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))), now = deps.now ?? Date.now;
  const f = deps.fetch ?? fetch;
  const dir = await mkdtemp(join(tmpdir(), "studio-drama-"));
  const base = `${job.user_id}/${job.id}/${job.lease_token}`;
  try {
    const input = checkInput(job.options?.drama);
    const p: any = job.progress ?? {};
    // 1. the episode
    // Part 2: the previous episode (the story so far) and its cast pictures
    let prev: any = null;
    if (job.options?.drama_previous) {
      const r = await sb.from("studio_jobs").select("id,progress").eq("id", job.options.drama_previous).eq("user_id", job.user_id).maybeSingle();
      prev = r.data ?? null;
      if (!prev?.progress?.episode) throw new DramaError("drama_episode_unknown", "The episode to continue is gone", 404);
      if (!p.cast_keys && prev.progress.cast_keys) await h.renew({ cast_keys: prev.progress.cast_keys });
    }
    let episode: Episode | null = p.episode ?? null;
    if (!episode) {
      await h.renew({ stage: "direct", note: prev ? "Writing the next part" : "Writing your episode" });
      episode = await (deps.direct ?? directEpisode)({ env, fetch: f, log }, input, prev?.progress?.episode ?? null);
      await h.renew({ episode, note: "Casting" });
    }
    // 2. the cast pictures: imported ones are signed from the library, described ones drawn once (kept for every scene)
    const castKeys: Record<string, string> = { ...(prev?.progress?.cast_keys ?? {}), ...(p.cast_keys ?? {}) };
    const urlOf: Record<string, string> = {};
    for (const c of input.cast) {
      if (c.asset_id) {
        const a = await sb.from("studio_assets").select("object_key,status").eq("id", c.asset_id).eq("user_id", job.user_id).maybeSingle();
        if (a.error || !a.data || a.data.status !== "ready") throw new DramaError("drama_cast_missing", `${c.name}'s picture is gone`, 404);
        const s = await sb.storage.from("studio-uploads").createSignedUrl(a.data.object_key, 7200);
        if (s.error || !s.data) throw new DramaError("drama_cast_missing", `${c.name}'s picture could not be read`, 404);
        urlOf[c.name] = s.data.signedUrl; continue;
      }
      if (!castKeys[c.name]) {
        await h.renew({ stage: "cast", note: `Casting ${c.name}` });
        const q = await falSubmit(f, env, CAST_ENDPOINT, { prompt: `Photoreal portrait reference of ${c.describe}, waist up, facing the camera, neutral expression, soft even light, plain light grey background, sharp detail, natural skin`, image_size: { width: 1072, height: 1424 }, num_images: 1, output_format: "jpeg", enable_safety_checker: true, watermark: false, sync_mode: false });
        let res: any = null; const t0 = now();
        for (;;) { if (now() - t0 > 10 * 60_000) throw new RecastError("recast_timeout"); const r = await falPoll(f, env, q); if (r.state === "done") { res = r.result; break; } await sleep(3000); }
        const url = res?.images?.[0]?.url; if (!url) throw new RecastError("recast_failed", "no cast picture came back");
        const img = await f(url); if (!img.ok) throw new RecastError("recast_failed", `cast download ${img.status}`, true);
        const key = `${base}/cast-${Object.keys(castKeys).length + 1}.jpg`;
        const up = await sb.storage.from("studio-outputs").upload(key, Buffer.from(await img.arrayBuffer()), { contentType: "image/jpeg", upsert: true });
        if (up.error) throw up.error;
        recordCost({ job_id: job.id, user_id: job.user_id ?? null, tool: "instrument", provider: "fal", product: CAST_ENDPOINT, source: "drama_cast", units: { images: 1 }, usd: SEEDREAM_55_USD["1.5k"], basis: "list", ref: `fal:${q.request_id}`, note: `Cliffhanger cast: ${c.name}` });
        castKeys[c.name] = key; await h.renew({ cast_keys: castKeys });
      }
      const s = await sb.storage.from("studio-outputs").createSignedUrl(castKeys[c.name], 7200);
      if (s.error || !s.data) throw new DramaError("drama_cast_missing", `${c.name}'s picture could not be read`);
      urlOf[c.name] = s.data.signedUrl;
    }
    // 3. every scene at once; each request id is kept, so a restart polls instead of paying again. A scene the renderer
    //    refuses (its filters flag harmless scenes: episode 375a9f2b's office reveal was "potential copyright") is filmed
    //    again with reworded shots, up to SCENE_RETAKES times; finished scenes are never thrown away. If one still cannot
    //    be made, the scenes still filming are waited for and booked first (375a9f2b left two billed scenes out of the
    //    ledger), then the run fails and is refunded.
    const scenes: Record<string, SceneState> = { ...(p.scenes ?? {}) };
    await h.renew({ stage: "scenes", done: Object.values(scenes).filter((s) => s.key).length, total: episode.scenes.length, note: "Filming the scenes" });
    const send = async (s: Episode["scenes"][number], st: SceneState) => {
      const refs = input.cast.filter((c) => s.cast.includes(c.name));
      const take = st.tries ?? 0;
      const prompt = scenePrompt(s, refs, { vibe: input.vibe }) + (take > 0 ? ` ${RETAKE_NOTE}` : "");
      const r = await h.hf(`/${SCENE_ENDPOINT}`, { method: "POST", body: JSON.stringify(sceneBody(prompt, refs.map((c) => urlOf[c.name]))), idempotency: take > 0 ? `${job.id}-scene-${s.n}-r${take}` : `${job.id}-scene-${s.n}` });
      if (![200, 201, 202].includes(r.status) || !r.body?.request_id) throw new RecastError("recast_rejected", `scene ${s.n}: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
      st.request = String(r.body.request_id);
    };
    for (const s of episode.scenes) {
      const st = (scenes[s.n] ??= {});
      if (st.request || st.key || st.dead) continue;
      await send(s, st);
      await h.renew({ scenes, submitted_at: p.submitted_at ?? new Date(now()).toISOString() });
    }
    const started = Date.parse(job.progress?.submitted_at ?? "") || now();
    for (;;) {
      const waiting = episode.scenes.filter((s) => !scenes[s.n].key && !scenes[s.n].dead);
      if (!waiting.length) break;
      if (now() - started > MAX_WAIT_MS) throw new RecastError("recast_timeout");
      for (const s of waiting) {
        const st = scenes[s.n];
        let q: { status: number; body: any };
        try { q = await h.hf(`/requests/${encodeURIComponent(st.request!)}/status`, { method: "GET" }); } catch (e: any) { if (e instanceof RecastError && e.retry) continue; throw e; }
        const status = String(q.body?.status ?? "").toLowerCase();
        if (status === "failed" || status === "nsfw" || status === "canceled" || status === "cancelled") {
          const code = status === "nsfw" ? "recast_nsfw" : "recast_failed";
          log(`[drama] scene refused ${JSON.stringify({ job: job.id, scene: s.n, take: st.tries ?? 0, status, detail: JSON.stringify(q.body?.error ?? q.body?.detail ?? "").slice(0, 200) })}`);
          if ((st.tries ?? 0) < SCENE_RETAKES) { st.tries = (st.tries ?? 0) + 1; await send(s, st); await h.renew({ scenes, note: `Re-filming scene ${s.n}` }); }
          else { st.dead = code; await h.renew({ scenes }); }
          continue;
        }
        if (status !== "completed") continue;
        const billed = billedUsdOf(q.body), usd = billed ?? SCENE_SECONDS * 0.1735;
        if (!st.booked) { recordCost({ job_id: job.id, user_id: job.user_id ?? null, tool: "instrument", provider: "higgsfield", product: SCENE_ENDPOINT, source: "drama_scene", units: { seconds: SCENE_SECONDS }, usd, basis: billed != null ? "metered" : "list", ref: `higgsfield:${st.request}`, note: `Cliffhanger scene ${s.n}` }); st.booked = true; }
        const url = q.body?.video?.url ?? q.body?.videos?.[0]?.url ?? JSON.stringify(q.body).match(/https:[^"]+\.mp4[^"]*/)?.[0];
        if (!url) throw new RecastError("recast_failed", `scene ${s.n}: no video in the answer`);
        const v = await f(url); if (!v.ok) throw new RecastError("recast_failed", `scene ${s.n} download ${v.status}`, true);
        const file = join(dir, `scene-${s.n}.mp4`); await writeFile(file, Buffer.from(await v.arrayBuffer()));
        const key = `${base}/scene-${s.n}.mp4`;
        const up = await sb.storage.from("studio-outputs").upload(key, await readFile(file), { contentType: "video/mp4", upsert: true });
        if (up.error) throw up.error;
        st.key = key; st.seconds = (await (deps.probe ?? defaultProbe)(file)).seconds;
        await h.renew({ scenes, done: episode.scenes.filter((x) => scenes[x.n].key).length, note: `Scene ${s.n} is ready` });
      }
      if (episode.scenes.some((s) => !scenes[s.n].key && !scenes[s.n].dead)) await sleep(POLL_MS);
    }
    const lost = episode.scenes.find((s) => scenes[s.n].dead);
    if (lost) throw new RecastError(scenes[lost.n].dead!, `scene ${lost.n} could not be made after ${SCENE_RETAKES + 1} takes`);
    // 4. the episode: the scenes joined with their sound
    await h.renew({ stage: "join", note: "Cutting the episode" });
    const parts: string[] = [];
    for (const s of episode.scenes) {
      const file = join(dir, `scene-${s.n}.mp4`);
      try { await readFile(file); } catch {
        const dl = await sb.storage.from("studio-outputs").download(scenes[s.n].key!);
        if (dl.error || !dl.data) throw new RecastError("recast_failed", `scene ${s.n} could not be read back`, true);
        await writeFile(file, Buffer.from(await dl.data.arrayBuffer()));
      }
      parts.push(file);
    }
    const run = deps.run ?? defaultRun;
    const ep = join(dir, "episode.mp4"), poster = join(dir, "poster.jpg");
    await run(joinArgs(parts, ep));
    await run(["-v", "error", "-nostdin", "-y", "-ss", "0.6", "-i", ep, "-frames:v", "1", "-q:v", "3", poster]);
    const epKey = `${base}/1.mp4`, posterKey = `${base}/1.jpg`;
    const up = await sb.storage.from("studio-outputs").upload(epKey, await readFile(ep), { contentType: "video/mp4", upsert: true });
    if (up.error) throw up.error;
    const pu = await sb.storage.from("studio-outputs").upload(posterKey, await readFile(poster), { contentType: "image/jpeg", upsert: true });
    const seconds = (await (deps.probe ?? defaultProbe)(ep)).seconds;
    const outputs = [
      { index: 1, key: epKey, poster_key: pu.error ? undefined : posterKey, kind: "video", duration: Math.round(seconds * 1000) / 1000, tool: "instrument", endpoint: DRAMA_ENDPOINT, title: episode.title },
      ...episode.scenes.map((s, i) => ({ index: i + 2, key: scenes[s.n].key!, kind: "video", duration: scenes[s.n].seconds ?? SCENE_SECONDS, tool: "instrument", endpoint: SCENE_ENDPOINT, scene: s.n, title: s.title })),
    ];
    const done = await sb.rpc("studio_complete", { p_job: job.id, p_token: job.lease_token, p_outputs: outputs, p_credits_charged: job.credits_reserved });
    if (done.error) return "completion_unconfirmed";
    log(`[drama] done ${JSON.stringify({ job: job.id, scenes: episode.scenes.length, seconds })}`);
    return "done";
  } catch (e: any) {
    const code = e instanceof DramaError || e instanceof RecastError ? e.code : "drama_failed";
    const retry = e instanceof RecastError ? !!e.retry : e instanceof DramaError ? e.retry : false;
    log(`[drama] failed ${JSON.stringify({ job: job.id, code, error: String(e?.message ?? e).slice(0, 300) })}`);
    return h.fail(code, retry, e);
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}

async function defaultRun(args: string[]) { return command("ffmpeg", args, undefined, 300_000); }
async function defaultProbe(file: string): Promise<{ seconds: number; audio: boolean }> {
  const out = (await command("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type:format=duration", "-of", "json", file], undefined, 60_000)).toString();
  const j = JSON.parse(out);
  return { seconds: Number(j?.format?.duration) || 0, audio: (j?.streams ?? []).some((x: any) => x?.codec_type === "audio") };
}
