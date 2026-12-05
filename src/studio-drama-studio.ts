// Cliffhanger Studio (docs/micro-drama/PLAN.md, phase 2, Dec 5 2026). After an episode is made, each scene can be
// changed on its own (its shots, its lines, its place, a note) and re-made: only that scene is filmed and paid for,
// with the episode's own cast pictures, and every take is kept. A re-cut joins the picked take of every scene (and
// any new order) into a new episode, free. Both are jobs of the instrument runner (no migration):
//   options.drama_scene = { episode_job, n, scene }      one Seedance 2.0 R2V call, retaken if refused (like episodes)
//   options.drama_join  = { episode_job, picks, order }  ffmpeg only, credits 0
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { recordCost } from "./studio-costs.js";
import { command } from "./video-render.js";
import { RecastError, billedUsdOf } from "./studio-recast.js";
import { creditValueFloor, creditsForCost, type PlanLike } from "./studio-pricing.js";
import { checkInput, DramaError, scenePrompt, SCENE_ENDPOINT, SCENE_SECONDS, type Episode, type Scene } from "./studio-drama.js";
import { dramaEnabled, dramaOpen, joinArgs, RETAKE_NOTE, SCENE_RETAKES, sceneBody, DRAMA_ENDPOINT } from "./studio-drama-run.js";

type Env = Record<string, string | undefined>;
export const SCENE_JOB_ENDPOINT = "clone8/drama-scene";
export const JOIN_JOB_ENDPOINT = "clone8/drama-join";
export const SCENE_USD = SCENE_SECONDS * 0.1735;

/** The person's own finished episode (a drama job), with what it was made from. */
async function loadEpisode(sb: SupabaseClient, u: string, id: unknown) {
  const r = await sb.from("studio_jobs").select("id,user_id,status,options,progress,outputs").eq("id", String(id ?? "")).eq("user_id", u).maybeSingle();
  if (r.error) throw r.error;
  const j: any = r.data;
  if (!j || j.options?.endpoint !== DRAMA_ENDPOINT || !j.options?.drama) throw new DramaError("drama_episode_unknown", "That episode is not yours or does not exist", 404);
  if (j.status !== "done" || !j.progress?.episode) throw new DramaError("drama_episode_unfinished", "That episode is not finished yet", 409);
  return j as { id: string; user_id: string; options: any; progress: any; outputs: any[] };
}

/** A scene as the person changed it: shots (2-4), lines (who must be in its cast), place, a note to the camera. */
export function editScene(base: Scene, raw: any, castNames: string[]): Scene {
  const shots = Array.isArray(raw?.shots) ? raw.shots.map((x: any) => String(x ?? "").trim().slice(0, 400)).filter(Boolean).slice(0, 4) : base.shots;
  if (!shots.length) throw new DramaError("drama_scene_empty", "A scene needs at least one shot");
  const names = new Map(castNames.map((n) => [n.toLowerCase(), n]));
  let words = 0;
  const lines = Array.isArray(raw?.lines) ? raw.lines.flatMap((l: any) => {
    const who = names.get(String(l?.who ?? "").trim().toLowerCase()), text = String(l?.text ?? "").trim().replace(/\s+/g, " ").slice(0, 200);
    if (!who || !text) return [];
    words += text.split(" ").length;
    return [{ who, text }];
  }) : base.lines;
  if (words > 30) throw new DramaError("drama_scene_wordy", "Too many words for 10 seconds: keep the lines under about 25 words");
  const cast = Array.isArray(raw?.cast) ? raw.cast.map((x: any) => names.get(String(x).toLowerCase())).filter(Boolean) : base.cast;
  const note = String(raw?.note ?? "").trim().slice(0, 300);
  return { ...base, shots: note ? [...shots.slice(0, 3), `${shots[3] ?? ""} ${note}`.trim()].filter(Boolean) : shots, lines, cast,
    place: typeof raw?.place === "string" && raw.place.trim() ? raw.place.trim().slice(0, 200) : base.place };
}

export async function quoteDramaScene(sb: SupabaseClient, u: string, raw: any, plans: PlanLike[], o: { admin: boolean; env?: Env }) {
  const env = o.env ?? process.env;
  if (!dramaEnabled(env) || (!dramaOpen(env) && !o.admin)) throw new DramaError("drama_unknown", "Cliffhanger is not open yet", 404);
  const ep = await loadEpisode(sb, u, raw?.episode_job);
  const episode: Episode = ep.progress.episode;
  const n = Number(raw?.n), base = episode.scenes.find((s) => s.n === n);
  if (!base) throw new DramaError("drama_scene_unknown", "That scene is not in the episode", 404);
  const scene = editScene(base, raw?.scene ?? {}, checkInput(ep.options.drama).cast.map((c) => c.name));
  const credits = creditsForCost(SCENE_USD, creditValueFloor(plans));
  return { tool: "instrument" as const, credits,
    options: { endpoint: SCENE_JOB_ENDPOINT, drama_scene: { episode_job: ep.id, n, scene }, look_title: `Cliffhanger · scene ${n}`, usd: SCENE_USD, cost_usd: SCENE_USD, priced_by: "table" as const, units: SCENE_SECONDS, output: "video" as const, params: {}, inputs: {} },
    summary: `Cliffhanger · ${episode.title} · re-make scene ${n}` };
}

export async function quoteDramaJoin(sb: SupabaseClient, u: string, raw: any, o: { admin: boolean; env?: Env }) {
  const env = o.env ?? process.env;
  if (!dramaEnabled(env) || (!dramaOpen(env) && !o.admin)) throw new DramaError("drama_unknown", "Cliffhanger is not open yet", 404);
  const ep = await loadEpisode(sb, u, raw?.episode_job);
  const all = (ep.progress.episode as Episode).scenes.map((s) => s.n);
  const order = (Array.isArray(raw?.order) ? raw.order.map(Number) : all).filter((n: number) => all.includes(n));
  if (!order.length || new Set(order).size !== order.length) throw new DramaError("drama_join_order", "Pick each scene once");
  const picks: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw?.picks ?? {})) if (all.includes(Number(k)) && typeof v === "string" && v) picks[k] = v;
  return { tool: "instrument" as const, credits: 0,
    options: { endpoint: JOIN_JOB_ENDPOINT, drama_join: { episode_job: ep.id, picks, order }, look_title: "Cliffhanger · re-cut", usd: 0, cost_usd: 0, priced_by: "table" as const, units: order.length * SCENE_SECONDS, output: "video" as const, params: {}, inputs: {} },
    summary: `Cliffhanger · ${(ep.progress.episode as Episode).title} · re-cut` };
}

type Deps = { env?: Env; fetch?: typeof fetch; log?: (l: string) => void; sleep?: (ms: number) => Promise<void>; now?: () => number;
  run?: (args: string[]) => Promise<unknown>; probe?: (file: string) => Promise<{ seconds: number }> };
type Hooks = { renew: (p: Record<string, any>) => Promise<void>; fail: (code: string, retry: boolean, detail?: unknown) => Promise<string>;
  hf: (path: string, init?: RequestInit & { idempotency?: string }) => Promise<{ status: number; body: any }> };

/** Signed links to the episode's cast pictures: drawn ones from the episode's outputs, imported ones from the library. */
async function castUrls(sb: SupabaseClient, ep: any): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const c of checkInput(ep.options.drama).cast) {
    const key = ep.progress?.cast_keys?.[c.name];
    if (key) { const s = await sb.storage.from("studio-outputs").createSignedUrl(key, 7200); if (s.data?.signedUrl) out[c.name] = s.data.signedUrl; continue; }
    if (c.asset_id) {
      const a = await sb.from("studio_assets").select("object_key,status").eq("id", c.asset_id).eq("user_id", ep.user_id).maybeSingle();
      if (a.data?.status === "ready") { const s = await sb.storage.from("studio-uploads").createSignedUrl(a.data.object_key, 7200); if (s.data?.signedUrl) out[c.name] = s.data.signedUrl; }
    }
  }
  return out;
}

export async function runDramaSceneJob(sb: SupabaseClient, deps: Deps, job: any, h: Hooks): Promise<string> {
  const log = deps.log ?? (() => undefined), sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))), now = deps.now ?? Date.now, f = deps.fetch ?? fetch;
  const dir = await mkdtemp(join(tmpdir(), "studio-drama-scene-"));
  try {
    const req = job.options?.drama_scene ?? {};
    const ep = await loadEpisode(sb, job.user_id, req.episode_job);
    const input = checkInput(ep.options.drama), scene: Scene = req.scene;
    const urls = await castUrls(sb, ep);
    const refs = input.cast.filter((c) => scene.cast.includes(c.name) && urls[c.name]);
    const p: any = job.progress ?? {};
    let tries = Number(p.tries ?? 0), request: string | null = p.request ?? null;
    const send = async () => {
      const prompt = scenePrompt(scene, refs, { vibe: input.vibe }) + (tries > 0 ? ` ${RETAKE_NOTE}` : "");
      const r = await h.hf(`/${SCENE_ENDPOINT}`, { method: "POST", body: JSON.stringify(sceneBody(prompt, refs.map((c) => urls[c.name]))), idempotency: `${job.id}-r${tries}` });
      if (![200, 201, 202].includes(r.status) || !r.body?.request_id) throw new RecastError("recast_rejected", `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
      request = String(r.body.request_id);
      await h.renew({ request, tries, submitted_at: p.submitted_at ?? new Date(now()).toISOString(), note: tries ? "Re-filming the scene" : "Filming the scene" });
    };
    if (!request) await send();
    const started = Date.parse(p.submitted_at ?? "") || now();
    for (;;) {
      if (now() - started > 40 * 60_000) throw new RecastError("recast_timeout");
      let q: { status: number; body: any };
      try { q = await h.hf(`/requests/${encodeURIComponent(request!)}/status`, { method: "GET" }); } catch (e: any) { if (e instanceof RecastError && e.retry) { await sleep(10_000); continue; } throw e; }
      const status = String(q.body?.status ?? "").toLowerCase();
      if (["failed", "nsfw", "canceled", "cancelled"].includes(status)) {
        log(`[drama] scene refused ${JSON.stringify({ job: job.id, scene: req.n, take: tries, status })}`);
        if (tries < SCENE_RETAKES) { tries++; await send(); continue; }
        throw new RecastError(status === "nsfw" ? "recast_nsfw" : "recast_failed", `scene refused on every take`);
      }
      if (status !== "completed") { await sleep(10_000); continue; }
      const billed = billedUsdOf(q.body);
      recordCost({ job_id: job.id, user_id: job.user_id ?? null, tool: "instrument", provider: "higgsfield", product: SCENE_ENDPOINT, source: "drama_scene", units: { seconds: SCENE_SECONDS }, usd: billed ?? SCENE_USD, basis: billed != null ? "metered" : "list", ref: `higgsfield:${request}`, note: `Cliffhanger re-made scene ${req.n} of ${ep.id}` });
      const url = q.body?.video?.url ?? q.body?.videos?.[0]?.url ?? JSON.stringify(q.body).match(/https:[^"]+\.mp4[^"]*/)?.[0];
      if (!url) throw new RecastError("recast_failed", "no video in the answer");
      const v = await f(url); if (!v.ok) throw new RecastError("recast_failed", `download ${v.status}`, true);
      const file = join(dir, "scene.mp4"); await writeFile(file, Buffer.from(await v.arrayBuffer()));
      const base = `${job.user_id}/${job.id}/${job.lease_token}`;
      const up = await sb.storage.from("studio-outputs").upload(`${base}/1.mp4`, await readFile(file), { contentType: "video/mp4", upsert: true });
      if (up.error) throw up.error;
      const seconds = (await (deps.probe ?? probe)(file)).seconds;
      const done = await sb.rpc("studio_complete", { p_job: job.id, p_token: job.lease_token, p_outputs: [{ index: 1, key: `${base}/1.mp4`, kind: "video", duration: seconds, tool: "instrument", endpoint: SCENE_JOB_ENDPOINT, scene: req.n, episode_job: ep.id, title: scene.title }], p_credits_charged: job.credits_reserved });
      return done.error ? "completion_unconfirmed" : "done";
    }
  } catch (e: any) {
    const code = e instanceof DramaError || e instanceof RecastError ? e.code : "drama_failed";
    log(`[drama] scene failed ${JSON.stringify({ job: job.id, code, error: String(e?.message ?? e).slice(0, 300) })}`);
    return h.fail(code, e instanceof RecastError ? !!e.retry : false, e);
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}

/** The key of the picked take of scene n: a finished re-make of this episode's scene n by the same person, else the
 *  episode's own scene. */
async function takeKey(sb: SupabaseClient, ep: any, n: number, pick: string | undefined): Promise<string> {
  if (pick) {
    const r = await sb.from("studio_jobs").select("status,options,outputs").eq("id", pick).eq("user_id", ep.user_id).maybeSingle();
    const t: any = r.data;
    if (!t || t.status !== "done" || t.options?.drama_scene?.episode_job !== ep.id || Number(t.options?.drama_scene?.n) !== n || !t.outputs?.[0]?.key) throw new DramaError("drama_take_unknown", `The take picked for scene ${n} is not available`, 404);
    return t.outputs[0].key;
  }
  const own = (ep.outputs ?? []).find((o: any) => Number(o.scene) === n);
  if (!own?.key) throw new DramaError("drama_take_unknown", `Scene ${n} has no take`, 404);
  return own.key;
}

export async function runDramaJoinJob(sb: SupabaseClient, deps: Deps, job: any, h: Hooks): Promise<string> {
  const log = deps.log ?? (() => undefined), run = deps.run ?? ((a: string[]) => command("ffmpeg", a, undefined, 300_000));
  const dir = await mkdtemp(join(tmpdir(), "studio-drama-join-"));
  try {
    const req = job.options?.drama_join ?? {};
    const ep = await loadEpisode(sb, job.user_id, req.episode_job);
    const order: number[] = req.order;
    await h.renew({ done: 0, total: order.length + 1, note: "Gathering the scenes" });
    const parts: string[] = [];
    for (let i = 0; i < order.length; i++) {
      const key = await takeKey(sb, ep, order[i], req.picks?.[String(order[i])]);
      const dl = await sb.storage.from("studio-outputs").download(key);
      if (dl.error || !dl.data) throw new RecastError("recast_failed", `scene ${order[i]} could not be read`, true);
      const file = join(dir, `part-${i}.mp4`); await writeFile(file, Buffer.from(await dl.data.arrayBuffer())); parts.push(file);
      await h.renew({ done: i + 1 });
    }
    await h.renew({ note: "Cutting the episode" });
    const out = join(dir, "episode.mp4"), poster = join(dir, "poster.jpg");
    await run(joinArgs(parts, out));
    await run(["-v", "error", "-nostdin", "-y", "-ss", "0.6", "-i", out, "-frames:v", "1", "-q:v", "3", poster]);
    const base = `${job.user_id}/${job.id}/${job.lease_token}`;
    const up = await sb.storage.from("studio-outputs").upload(`${base}/1.mp4`, await readFile(out), { contentType: "video/mp4", upsert: true });
    if (up.error) throw up.error;
    const pu = await sb.storage.from("studio-outputs").upload(`${base}/1.jpg`, await readFile(poster), { contentType: "image/jpeg", upsert: true });
    const seconds = (await (deps.probe ?? probe)(out)).seconds;
    const done = await sb.rpc("studio_complete", { p_job: job.id, p_token: job.lease_token, p_outputs: [{ index: 1, key: `${base}/1.mp4`, poster_key: pu.error ? undefined : `${base}/1.jpg`, kind: "video", duration: seconds, tool: "instrument", endpoint: JOIN_JOB_ENDPOINT, episode_job: ep.id, title: (ep.progress.episode as Episode).title }], p_credits_charged: 0 });
    log(`[drama] re-cut ${JSON.stringify({ job: job.id, episode: ep.id, scenes: order.length })}`);
    return done.error ? "completion_unconfirmed" : "done";
  } catch (e: any) {
    const code = e instanceof DramaError || e instanceof RecastError ? e.code : "drama_failed";
    log(`[drama] re-cut failed ${JSON.stringify({ job: job.id, code, error: String(e?.message ?? e).slice(0, 300) })}`);
    return h.fail(code, e instanceof RecastError ? !!e.retry : false, e);
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}

async function probe(file: string): Promise<{ seconds: number }> {
  const out = (await command("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "json", file], undefined, 60_000)).toString();
  return { seconds: Number(JSON.parse(out || "{}")?.format?.duration) || 0 };
}
