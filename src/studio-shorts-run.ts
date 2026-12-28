// Shorts Studio: the quote, the job and the page's config (docs/shorts-studio/PLAN.md §4, BAKEOFF.md; owner's "Yes,
// build it", Dec 9 2026). A job of the instrument runner, like Cliffhanger (no migration): options.shorts holds the
// person's cleaned input. How one Short is made:
//   1. Before any price: the idea is screened (studio-shorts.ts screenIdea). A refused idea never reaches a price.
//   2. The writer turns the idea into shots by the format's recipe (Claude).
//   3. A described character is drawn once (Seedream 5.5) and kept; "Next episode" reuses that picture, so a series
//      cannot drift. The picture goes to the engine as a reference.
//   4. One take on Wan 3.0 (or Veo 3.1 Lite when the person chose fast and it is offered). A take the engine refuses
//      is not billed and is sent again reworded, up to MAX_REFUSALS times.
//   5. The take is looked at (frames against the format and the character picture) and listened to (speech where
//      there should be none). A take that is not right is made once more at our cost; a second miss fails the job,
//      which refunds it in full: a person never pays for a Short that did not come out right.
//   6. Camera formats get our own overlay (a recording dot, the place, a ticking clock), drawn here, never by the model.
// Every paid step is kept in the job's progress, so a restart resumes without paying for a take twice.
//
// Off until STUDIO_SHORTS_ENABLED=true; until STUDIO_SHORTS_OPEN=true only Studio admins can use it.
// NOT yet proven: no job has run through this file against the real database or the real engines (Dec 9 2026). The
// engine requests themselves are the ones the engine test ran (docs/shorts-studio/bakeoff/bake.mjs).
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Express } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
// How this file is loaded matters (Dec 9 2026): the instrument runner imports it at the top, like Cliffhanger's runner.
// Loading it there through a dynamic import changed the order the Studio's modules start in, and two TikTok Shop test
// files failed with "Class extends value undefined". The caption fonts and the admin check are loaded where they are used.
import { recordCost } from "./studio-costs.js";
import { falPoll, falSubmit } from "./studio-fal.js";
import { creditValueFloor, creditsForCost, type PlanLike } from "./studio-pricing.js";
import { RecastError, billedUsdOf } from "./studio-recast.js";
import { command } from "./video-render.js";
import { revoiceTake, speakersOf } from "./studio-revoice.js";
import { LABEL_NOTE, formatOf } from "./shorts-formats.js";
import { CHARACTER_ENDPOINT, CHARACTER_USD, ENGINES, ShortsError, castOf, storyScene, revoiced, linesVerdict, talking, cameraClockStart, cameraOverlayAss, characterBody, characterPrompt, checkFrames, checkInput, engineRequest, referencesOf, screenIdea, shortsConfig, shortsUsd, speechVerdict, videoPrompt, writePlan, type SceneMemory,
  type ShortsCharacter, type ShortsDeps, type ShortsInput, type ShortsPlan, type ShortsVerdict } from "./studio-shorts.js";
import { ownOpen, ownReferences, signOwn, smallJpeg, type OwnDeps } from "./studio-shorts-own.js";
import { VOICE_LIMITS, joinOf, sceneOf, storyOf, trimMp3, warmScene, type SceneJoin } from "./studio-cartoon.js";
import { customerReason, engineReason, voiceSeconds } from "./instrument-check.js";

type Env = Record<string, string | undefined>;
const on = (v: unknown) => /^(1|true|yes|on)$/i.test(String(v ?? ""));
export const shortsEnabled = (env: Env = process.env) => on(env.STUDIO_SHORTS_ENABLED) && !!env.HIGGSFIELD_API_KEY && !!env.ANTHROPIC_API_KEY;
/** Open to everyone with a plan. Until then only Studio admins. */
export const shortsOpen = (env: Env = process.env) => shortsEnabled(env) && on(env.STUDIO_SHORTS_OPEN);
export const SHORTS_ENDPOINT = "clone8/shorts";
/** a take that is not right is made once more at our cost; a second miss refunds the run */
export const MAX_PAID_TAKES = 2;
/** a take the engine refuses (unbilled) is sent again reworded this many times before the run gives up */
export const MAX_REFUSALS = 2;
const POLL_MS = 8_000, MAX_WAIT_MS = 25 * 60_000;
/** A job's lease lasts 10 minutes (studio_claim) and a 30 s take renders for longer than that (13 min 16 s on live,
 *  job 22e43359, Dec 10 2026): unrenewed, the job was claimed a second time while the first run still waited, and
 *  both runs booked the take. The wait renews the lease this often; a lost lease ends the wait. */
const LEASE_RENEW_MS = 2 * 60_000;
/** What the person reads when both takes missed. They were not charged. */
export const NOT_RIGHT: Record<NonNullable<ShortsVerdict["why"]>, string> = {
  format: "We made it twice and it did not come out in this format. You were not charged. Try wording the idea differently.",
  character: "We made it twice and your character did not stay the same. You were not charged. Try a simpler idea for this character.",
  text: "We made it twice and stray words showed up in the picture. You were not charged. Try wording the idea differently.",
  lines: "We made it twice and the lines were not said clearly. You were not charged. Try shorter lines.",
  speech: "We made it twice and someone spoke where nobody should. You were not charged. Try wording the idea differently.",
};

/** Formats only Studio admins can use while the feature is open to everyone. Doorbell camera is held since Dec 9 2026:
 *  its first take drifted on 2 of 4 (our check catches it and the retake passes, but that job then costs us double,
 *  far under the 50 % floor). `STUDIO_SHORTS_HELD` is a comma list; set it to an empty value to release every format. */
export const heldFormats = (env: Env = process.env): Set<string> => new Set(String(env.STUDIO_SHORTS_HELD ?? "doorbell_camera").split(",").map((x) => x.trim()).filter(Boolean));
/** The page's config as one person sees it: a held format is left out for customers and marked for admins. */
export function configFor<T extends { formats: Array<{ id: string }>; free?: unknown; references?: unknown }>(cfg: T, admin: boolean, env: Env = process.env): T {
  const held = heldFormats(env);
  // the Short with no format and the person's own pictures: admins until STUDIO_SHORTS_OWN opens them; a customer's
  // config does not carry them, so the page draws neither
  const own = admin || ownOpen(env);
  return { ...cfg, ...(own ? { own_held: !ownOpen(env) } : { free: null, references: null }), formats: cfg.formats.filter((f) => admin || !held.has(f.id)).map((f) => (held.has(f.id) ? { ...f, held: true } : f)) };
}

/** The price shown on the key: the Short's cost at the margin floor. The idea is screened here, before the price. */
export async function quoteShorts(sb: SupabaseClient, u: string, raw: any, plans: PlanLike[], o: { admin: boolean; env?: Env; deps?: OwnDeps }) {
  const env = o.env ?? process.env, deps: OwnDeps = { env, ...(o.deps ?? {}) };
  if (!shortsEnabled(env) || (!shortsOpen(env) && !o.admin)) throw new ShortsError("shorts_unknown", "AI Shorts is not open yet", 404);
  // a scene of a Cartoon Channel Studio show (studio-cartoon.ts): the show gives the look and the cast's pictures, which
  // were looked at when they joined the cast; nothing else of the request's format, character or pictures is used
  const scene = raw?.show != null ? await sceneOf(sb, u, raw, { admin: o.admin, env, d: deps }) : null;
  // (the scene's lines go with it: live Dec 11 2026, 01:03 PT, a talking scene's request was rebuilt without them and
  // would have been made silent)
  if (scene) raw = { idea: raw.idea, seconds: raw.seconds, format: scene.format, references: scene.cast.map((c) => c.asset_id), ...(raw.talk != null ? { talk: raw.talk, lines: raw.lines } : {}) };
  // Next episode: the person's own finished Short with a saved character; that character is kept exactly
  let previous: string | null = null, inherited: ShortsCharacter | null = null;
  if (raw?.previous_job) {
    const r = await sb.from("studio_jobs").select("id,status,options,progress").eq("id", String(raw.previous_job)).eq("user_id", u).maybeSingle();
    if (r.error) throw r.error;
    const pj: any = r.data;
    if (!pj || pj.options?.endpoint !== SHORTS_ENDPOINT || pj.status !== "done" || !pj.progress?.character_key || !pj.options?.shorts?.character) throw new ShortsError("shorts_episode_unknown", "Continue from one of your finished Shorts that has a saved character", 404);
    previous = pj.id; inherited = pj.options.shorts.character;
  }
  const input = checkInput(raw, inherited, scene ? { lengths: scene.lengths } : {});
  if (scene) { input.cast = scene.cast; input.show = scene.show; if (scene.aspect === "16:9") input.aspect = "16:9"; if (scene.bible && storyScene(input)) input.bible = scene.bible; input.references = scene.cast.map((c) => ({ asset_id: c.asset_id, shows: c.describe })); }
  if (input.talk && !scene) { delete input.talk; delete input.lines; } // lines are a show's: an AI Short is made as before
  if (scene && input.talk) {
    if ((input.lines ?? []).some((l) => !scene.cast.some((c) => c.id === l.who))) throw new ShortsError("lines_who", "A line is said by a character who is not in this scene. Add them to the scene, or give the line to someone who is.", 400);
    const speakers = input.talk === "own" ? scene.cast.filter((c) => input.lines!.some((l) => l.who === c.id)) : scene.cast;
    const mute = speakers.filter((c) => !c.voice).map((c) => c.name);
    if (mute.length) throw new ShortsError("voice_missing", `${mute.join(" and ")} ${mute.length === 1 ? "has" : "have"} no voice yet. Make ${mute.length === 1 ? "one" : "theirs"} under Characters first.`, 400);
  }
  if (!o.admin && heldFormats(env).has(input.format)) throw new ShortsError("shorts_format_held", `${formatOf(input.format)!.name} is not open yet. Pick another format.`, 404);
  if (!scene && !o.admin && !ownOpen(env) && (input.format === "free" || referencesOf(input).length)) throw new ShortsError("shorts_own_held", input.format === "free" ? "Pick one of the formats first." : "Your own pictures are not open in Shorts yet. Take them out to make this Short.", 404);
  // the person's own pictures: theirs, usable, and what each shows, before the idea is screened and before any price.
  // A step that fails here leaves a line: the first live test met one "could not be checked just now" that nothing in
  // the log explained (Dec 10 2026; this path had no log at all). A refusal with words for the person is not a failure.
  const step = async <T>(name: string, run: () => Promise<T>): Promise<T> => {
    try { return await run(); } catch (e: any) {
      if (!(e instanceof ShortsError) || e.status >= 500) deps.log?.(`[shorts] quote failed ${JSON.stringify({ step: name, user: u, format: input.format, pictures: referencesOf(input).length, code: e?.code ?? null, error: String(e?.message ?? e).slice(0, 200) })}`);
      throw e;
    }
  };
  if (!scene && referencesOf(input).length) input.references = await step("pictures", () => ownReferences(sb, deps, u, referencesOf(input).map((r) => r.asset_id)));
  await step("screen", () => screenIdea(deps, input, u));
  const f = formatOf(input.format)!, e = ENGINES[input.speed];
  const usd = shortsUsd(input.seconds, { speed: input.speed, newCharacter: !!input.character && !previous, story: storyScene(input), revoice: revoiced(input) });
  const credits = creditsForCost(usd, creditValueFloor(plans));
  return { tool: "instrument" as const, credits,
    options: { endpoint: SHORTS_ENDPOINT, shorts: input, ...(previous ? { shorts_previous: previous } : {}), look_title: scene ? `${scene.show.name} · ${scene.show.scene > 1 ? `scene ${scene.show.scene}` : "new episode"} · ${input.seconds} s` : `${f.kind === "free" ? "Short" : f.name} · ${input.seconds} s${previous ? " · next episode" : ""}`, usd, cost_usd: usd, priced_by: "table" as const, units: input.seconds, output: "video" as const, params: {}, inputs: {} },
    summary: `${f.name} · ${input.seconds} s · ${e.name} · about ${e.minutes[0]}-${e.minutes[1]} min · not charged if it cannot be made`, floor: creditValueFloor(plans) };
}

type Deps = ShortsDeps & { /** a voice sample cut shorter */ trimVoice?: (b: Buffer, seconds: number) => Promise<Buffer>; /** a small JPEG of a picture, for the look */ small?: (bytes: Buffer) => Promise<Buffer>; /** a show's finished scene, brought into the library */ warm?: typeof warmScene; /** the scenes either side of a show's scene */ joinOf?: typeof joinOf; now?: () => number; run?: (args: string[]) => Promise<unknown>; probe?: (file: string) => Promise<{ seconds: number; audio: boolean; width?: number; height?: number; fps?: number | null }>;
  write?: typeof writePlan; check?: typeof checkFrames;
  /** a few frames of a take, in order, as JPEGs */ frames?: (file: string, seconds: number, dir: string) => Promise<Buffer[]>;
  /** the words heard in a take; null when it cannot be listened to */ heard?: (file: string, dir: string) => Promise<string | null>;
  /** a talking scene's take with each character's own voice on its lines; null leaves the take as it is */ revoice?: typeof revoiceTake };
type Hooks = { renew: (p: Record<string, any>) => Promise<void>; fail: (code: string, retry: boolean, detail?: unknown) => Promise<string>;
  hf: (path: string, init?: RequestInit & { idempotency?: string }) => Promise<{ status: number; body: any }> };
type Take = { n: number; host: "hf" | "fal"; endpoint: string; request: string; status_url?: string; response_url?: string; usd: number; started: number; booked?: boolean };
const videoUrlOf = (b: any): string | null => b?.video?.url ?? b?.videos?.[0]?.url ?? b?.output?.video?.url ?? JSON.stringify(b ?? {}).match(/https:[^"]+\.mp4[^"]*/)?.[0] ?? null;

export async function runShortsJob(sb: SupabaseClient, deps: Deps, job: any, h: Hooks): Promise<string> {
  const env = deps.env ?? process.env, log = deps.log ?? (() => undefined), sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))), now = deps.now ?? Date.now;
  const fx = deps.fetch ?? fetch, run = deps.run ?? defaultRun, probe = deps.probe ?? defaultProbe;
  const d: ShortsDeps = { env, fetch: fx, log, sleep };
  const dir = await mkdtemp(join(tmpdir(), "studio-shorts-"));
  const base = `${job.user_id}/${job.id}/${job.lease_token}`;
  try {
    const input = job.options?.shorts as ShortsInput, f = formatOf(input?.format);
    if (!f || !input?.idea) throw new ShortsError("shorts_format_unknown", "This Short's request could not be read", 400);
    const p: any = job.progress ?? {};
    // Next episode: the earlier Short's character picture and the titles so far (so the writer does not repeat a story)
    let prev: any = null;
    if (job.options?.shorts_previous) {
      const r = await sb.from("studio_jobs").select("id,progress").eq("id", job.options.shorts_previous).eq("user_id", job.user_id).maybeSingle();
      prev = r.data ?? null;
      if (!prev?.progress?.character_key) throw new ShortsError("shorts_episode_unknown", "The Short to continue is gone", 404);
    }
    let series: string[] = p.series ?? (prev ? [...(prev.progress.series ?? []), prev.progress.plan?.title].filter(Boolean) : []);
    // a show's scene: the earlier episodes, and what this episode's earlier scenes already showed (studio-cartoon.ts)
    let sceneBefore: string[] = p.scene_before ?? [], sceneAfter: string[] = p.scene_after ?? [], memory: SceneMemory[] = p.memory ?? [];
    if (input.show && !p.plan && !p.series) {
      try { const s = await storyOf(sb, job.user_id, input.show, job.id); series = s.before; sceneBefore = s.scene; sceneAfter = s.after; memory = s.memory ?? []; }
      catch (e: any) { log(`[shorts] story so far left out ${JSON.stringify({ job: job.id, show: input.show.id, error: String(e?.message ?? e).slice(0, 160) })}`); }
    }

    // 1. the shots
    let plan: ShortsPlan | null = p.plan ?? null;
    if (!plan) {
      await h.renew({ stage: "write", note: "Writing your Short" });
      plan = await (deps.write ?? writePlan)(d, input, job.user_id ?? null, series, sceneBefore, sceneAfter, { memory });
      await h.renew({ plan, series, scene_before: sceneBefore, scene_after: sceneAfter, memory });
    }

    // 2. the character picture: an earlier episode's, or drawn once now; its request is kept so a restart does not pay twice
    let characterKey: string | null = p.character_key ?? prev?.progress?.character_key ?? null, referenceUrl: string | null = null, reference: Buffer | null = null;
    if (input.character) {
      if (!characterKey) {
        await h.renew({ stage: "character", note: "Drawing your character" });
        let q: { request_id: string; status_url: string; response_url: string } | null = p.character_request ?? null;
        if (!q) { q = await falSubmit(fx, env, CHARACTER_ENDPOINT, characterBody(characterPrompt(f, input.character.describe))); await h.renew({ character_request: q }); }
        let res: any = null; const t0 = now();
        for (;;) { if (now() - t0 > 10 * 60_000) throw new RecastError("recast_timeout"); const r = await falPoll(fx, env, q); if (r.state === "done") { res = r.result; break; } await sleep(3000); }
        const url = res?.images?.[0]?.url; if (!url) throw new RecastError("recast_failed", "no character picture came back");
        const img = await fx(url); if (!img.ok) throw new RecastError("recast_failed", `character download ${img.status}`, true);
        reference = Buffer.from(await img.arrayBuffer());
        characterKey = `${base}/character.jpg`;
        const up = await sb.storage.from("studio-outputs").upload(characterKey, reference, { contentType: "image/jpeg", upsert: true });
        if (up.error) throw up.error;
        recordCost({ job_id: job.id, user_id: job.user_id ?? null, tool: "instrument", provider: "fal", product: CHARACTER_ENDPOINT, source: "shorts_character", units: { images: 1 }, usd: CHARACTER_USD, basis: "list", ref: `fal:${q.request_id}`, note: "Shorts Studio saved character" });
      }
      if (!reference) { const dl = await sb.storage.from("studio-outputs").download(characterKey); reference = dl.error || !dl.data ? null : Buffer.from(await dl.data.arrayBuffer()); }
      // every episode keeps its own copy of the picture: the page shows it from this job's outputs, and the series
      // still stands if an earlier episode is deleted
      const own = `${base}/character.jpg`;
      if (characterKey !== own && reference) { const up = await sb.storage.from("studio-outputs").upload(own, reference, { contentType: "image/jpeg", upsert: true }); if (!up.error) characterKey = own; }
      if (characterKey !== p.character_key) await h.renew({ character_key: characterKey });
      const s = await sb.storage.from("studio-outputs").createSignedUrl(characterKey, 7200);
      if (s.error || !s.data) throw new ShortsError("shorts_character_gone", "Your character's picture could not be read", 404);
      referenceUrl = s.data.signedUrl;
    }

    // the person's own pictures, read from their library again (one may have been deleted since the price): the kept
    // character's picture first, theirs after it, which is the order the prompt numbers them in
    const ownUrls = await signOwn(sb, job.user_id, referencesOf(input));
    const referenceUrls = [...(referenceUrl ? [referenceUrl] : []), ...ownUrls];
    // a show's cast: small copies of their pictures for the look at each take (left out if one cannot be read)
    let castPics: Buffer[] = [];
    if (input.cast?.length) {
      try { castPics = await Promise.all(ownUrls.map(async (url) => { const r = await fx(url); if (!r.ok) throw new Error(`cast picture ${r.status}`); return (deps.small ?? smallJpeg)(Buffer.from(await r.arrayBuffer())); })); }
      catch (e: any) { castPics = []; log(`[shorts] cast pictures left out of the check ${JSON.stringify({ job: job.id, error: String(e?.message ?? e).slice(0, 160) })}`); }
    }

    // a show's scene meets the scenes either side of it: their frames are cut and handed to the engine once, and kept in
    // the job so every take (and a restart) uses the same ones
    let meet: { way: SceneJoin["way"]; start?: string | null; end?: string | null; before?: string | null; after?: string | null } | null = p.join ?? null;
    if (input.show && !meet) {
      try {
        const j = await (deps.joinOf ?? joinOf)(sb, job.user_id, input.show, castOf(input).map((c) => c.id), job.id, { talk: talking(input) });
        if (j.way === "cast") meet = { way: "cast" };
        else {
          const frame = async (key: string, which: "first" | "last") => {
            const dl = await sb.storage.from("studio-outputs").download(key);
            if (dl.error || !dl.data) throw new Error(`the scene's film ${key} could not be read`);
            const film = join(dir, `n-${which}.mp4`), pic = join(dir, `n-${which}.jpg`);
            await writeFile(film, Buffer.from(await dl.data.arrayBuffer()));
            await run(which === "last" ? ["-v", "error", "-y", "-sseof", "-0.2", "-i", film, "-vf", "format=yuvj420p", "-update", "1", "-q:v", "2", pic]
              : ["-v", "error", "-y", "-i", film, "-vf", "format=yuvj420p", "-frames:v", "1", "-q:v", "2", pic]);
            const up = await h.hf("/files/generate-upload-url", { method: "POST", body: JSON.stringify({ content_type: "image/jpeg" }) });
            if (up.status !== 200 || !up.body?.upload_url || !up.body?.public_url) throw new Error(`no upload address (${up.status})`);
            const put = await fx(String(up.body.upload_url), { method: "PUT", headers: { "Content-Type": "image/jpeg", ...(up.body.upload_headers ?? {}) }, body: await readFile(pic), signal: AbortSignal.timeout(120_000) } as any);
            if (!put.ok) throw new Error(`frame upload ${put.status}`);
            return String(up.body.public_url);
          };
          meet = { way: j.way, start: j.before ? await frame(j.before.key, "last") : null, end: j.after ? await frame(j.after.key, "first") : null, before: j.before?.job_id ?? null, after: j.after?.job_id ?? null };
        }
      } catch (e: any) { meet = { way: "cast" }; log(`[shorts] meet left out ${JSON.stringify({ job: job.id, error: String(e?.message ?? e).slice(0, 160) })}`); }
      await h.renew({ join: meet });
      log(`[shorts] meet ${JSON.stringify({ job: job.id, way: meet.way, before: meet.before ?? null, after: meet.after ?? null })}`);
    }
    // a scene that talks: each speaker's voice sample, read from storage and handed to the engine once, kept in the job
    let voices: { urls: string[]; pictures: number[] } = p.voices ?? { urls: [], pictures: [] };
    if (talking(input) && plan.lines?.length && !p.voices) {
      const cast = castOf(input), who = [...new Set(plan.lines.map((l) => l.who))].sort((a, b) => a - b).filter((n) => cast[n - 1]?.voice);
      // three 6 s samples were refused every time for their total length (Dec 27 2026): together they stay at 12 s
      const each = voiceSeconds(Math.min(5, who.length));
      for (const n of who.slice(0, 5)) {
        const dl = await sb.storage.from("studio-outputs").download(cast[n - 1].voice!);
        if (dl.error || !dl.data) throw new ShortsError("voice_gone", `${cast[n - 1].name}'s voice could not be read. Make it again under Characters.`, 404);
        const up = await h.hf("/files/generate-upload-url", { method: "POST", body: JSON.stringify({ content_type: "audio/mpeg" }) });
        if (up.status !== 200 || !up.body?.upload_url || !up.body?.public_url) throw new RecastError("recast_rejected", `no upload address for a voice (${up.status})`, true);
        const put = await fx(String(up.body.upload_url), { method: "PUT", headers: { "Content-Type": "audio/mpeg", ...(up.body.upload_headers ?? {}) }, body: each < VOICE_LIMITS.ref_seconds ? await (deps.trimVoice ?? trimMp3)(Buffer.from(await dl.data.arrayBuffer()), each) : Buffer.from(await dl.data.arrayBuffer()), signal: AbortSignal.timeout(120_000) } as any);
        if (!put.ok) throw new RecastError("recast_rejected", `voice upload ${put.status}`, true);
        voices.urls.push(String(up.body.public_url)); voices.pictures.push(n);
      }
      await h.renew({ voices });
    }
    const frames = meet?.way === "frames" && meet.start ? { start: meet.start, end: meet.end ?? null } : null;
    const joinRefs = meet?.way === "reference" ? [meet.start, meet.end].filter(Boolean) as string[] : [];
    const promptJoin = frames ? { way: "frames" as const, start: true, end: !!frames.end } : joinRefs.length ? { way: "reference" as const, start: !!meet!.start, end: !!meet!.end, from: referenceUrls.length + 1 } : null;

    // 3. the takes
    let take: Take | null = p.take ?? null, paid: number = p.paid ?? 0, refusals: number = p.refusals ?? 0;
    const verdicts: Array<ShortsVerdict & { take: number }> = [...(p.verdicts ?? [])];
    let final: string | null = null;
    for (;;) {
      if (!take) {
        const rq = engineRequest(input, videoPrompt(input, plan, { reference: !!referenceUrl, retake: refusals > 0, join: promptJoin, voices: voices.pictures }), [...referenceUrls, ...joinRefs], frames, voices.urls), n = paid + refusals + 1;
        if (rq.host === "hf") {
          const r = await h.hf(`/${rq.endpoint}`, { method: "POST", body: JSON.stringify(rq.body), idempotency: `${job.id}-short-${n}` });
          if (![200, 201, 202].includes(r.status) || !r.body?.request_id) throw new RecastError("recast_rejected", `take ${n}: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
          take = { n, host: "hf", endpoint: rq.endpoint, request: String(r.body.request_id), usd: rq.usd, started: now() };
        } else {
          const q = await falSubmit(fx, env, rq.endpoint, rq.body);
          take = { n, host: "fal", endpoint: rq.endpoint, request: q.request_id, status_url: q.status_url, response_url: q.response_url, usd: rq.usd, started: now() };
        }
        await h.renew({ take, stage: "film", engine: ENGINES[rq.speed].name, note: paid ? "Filming it once more" : "Filming your Short" });
      }
      // wait for this take
      let url: string | null = null, refused: string | null = null, said = "", billed: number | null = null, renewed = now();
      for (;;) {
        if (now() - take.started > MAX_WAIT_MS) throw new RecastError("recast_timeout");
        if (now() - renewed >= LEASE_RENEW_MS) { await h.renew({}); renewed = now(); }
        try {
          if (take.host === "hf") {
            const q = await h.hf(`/requests/${encodeURIComponent(take.request)}/status`, { method: "GET" });
            const status = String(q.body?.status ?? "").toLowerCase();
            if (["failed", "nsfw", "canceled", "cancelled"].includes(status)) { refused = status === "nsfw" ? "recast_nsfw" : "recast_failed"; said = engineReason(q.body); log(`[shorts] take refused ${JSON.stringify({ job: job.id, take: take.n, status, detail: JSON.stringify(q.body?.error ?? q.body?.detail ?? "").slice(0, 200) })}`); break; }
            if (status === "completed") { billed = billedUsdOf(q.body); url = videoUrlOf(q.body); if (!url) throw new RecastError("recast_failed", `take ${take.n}: no video in the answer`); break; }
          } else {
            const r = await falPoll(fx, env, { status_url: take.status_url!, response_url: take.response_url! });
            if (r.state === "done") { url = videoUrlOf(r.result); if (!url) throw new RecastError("recast_failed", `take ${take.n}: no video in the answer`); break; }
          }
        } catch (e: any) {
          if (e instanceof RecastError && e.retry) { await sleep(POLL_MS); continue; }
          if (e instanceof RecastError && take.host === "fal" && (e.code === "recast_nsfw" || e.code === "recast_failed") && !/no video in the answer/.test(e.message)) { refused = e.code; log(`[shorts] take refused ${JSON.stringify({ job: job.id, take: take.n, status: e.code })}`); break; }
          throw e;
        }
        await sleep(POLL_MS);
      }
      if (refused) {
        refusals += 1; const refusedBy = take.endpoint;
        if (refusals > MAX_REFUSALS) {
          const name = (Object.values(ENGINES).find((x) => [x.text, x.reference, (x as any).frames].includes(refusedBy)) ?? ENGINES.standard).name;
          await h.renew({ why: customerReason(name, refused === "recast_nsfw" ? "nsfw" : "failed", said) });
          throw new RecastError(refused, `${name} refused ${refusals} takes: ${said || "no reason given"}`);
        }
        take = null; await h.renew({ take: null, refusals, note: "Filming it again" });
        continue;
      }
      if (!take.booked) {
        paid += 1;
        // the lease is renewed first: a run that has lost the job to another run stops here and books nothing (the other books it)
        take.booked = true; await h.renew({ take, paid });
        recordCost({ job_id: job.id, user_id: job.user_id ?? null, tool: "instrument", provider: take.host === "hf" ? "higgsfield" : "fal", product: take.endpoint, source: "shorts_take", units: { seconds: input.seconds }, usd: billed ?? take.usd, basis: billed != null ? "metered" : "list", ref: `${take.host === "hf" ? "higgsfield" : "fal"}:${take.request}`, note: `Shorts Studio ${f.name}, take ${paid}` });
      }
      const v = await fx(url!); if (!v.ok) throw new RecastError("recast_failed", `take ${take.n} download ${v.status}`, true);
      const file = join(dir, `take-${take.n}.mp4`); await writeFile(file, Buffer.from(await v.arrayBuffer()));
      // the look and the listen: a check that cannot be done never blocks a finished take
      let verdict: ShortsVerdict = { ok: true, why: null, note: "" };
      try {
        const frames = await (deps.frames ?? defaultFrames(run))(file, input.seconds, dir);
        if (frames.length) verdict = await (deps.check ?? checkFrames)(d, input, frames, castPics.length ? castPics : reference, job.user_id ?? null, { look: plan.look });
        if (verdict.ok && (talking(input) ? !!plan.lines?.length : f.speech !== "sung" && f.speech !== "free")) {
          const heard = await (deps.heard ?? defaultHeard(d, job, input.seconds))(file, dir);
          if (heard != null) verdict = (talking(input) ? linesVerdict(plan.lines ?? [], heard) : speechVerdict(f, heard)) ?? verdict;
        }
      } catch (e: any) { log(`[shorts] check left out ${JSON.stringify({ job: job.id, take: take.n, error: String(e?.message ?? e).slice(0, 160) })}`); }
      verdicts.push({ take: take.n, ...verdict });
      log(`[shorts] take ${JSON.stringify({ job: job.id, take: take.n, format: f.id, engine: take.endpoint, ok: verdict.ok, why: verdict.why, note: verdict.note })}`);
      if (!verdict.ok && paid < MAX_PAID_TAKES) { take = null; await h.renew({ take: null, verdicts, note: "One more take: the first was not right" }); continue; }
      await h.renew({ verdicts });
      if (!verdict.ok) throw new ShortsError("shorts_not_right", NOT_RIGHT[verdict.why!], 422);
      final = file; break;
    }

    // 4. our overlay on camera formats (left out rather than failing a good take), the poster, the files
    await h.renew({ stage: "finish", note: "Finishing" });
    let out = final;
    // a scene where two or more characters speak: each line in its speaker's own voice (studio-revoice.ts). The engine
    // does not hold the voices it is given; a re-voice that fails leaves the take as it is
    if (storyScene(input) && talking(input) && plan.lines?.length && speakersOf(plan.lines).length >= 2) {
      await h.renew({ note: "Giving each character its own voice" });
      const rv = await (deps.revoice ?? revoiceTake)(sb, d, job, { file: final!, dir, seconds: input.seconds, lines: plan.lines, cast: castOf(input) }).catch(() => null);
      if (rv) out = rv;
    }
    if (f.overlay) {
      try {
        const ass = join(dir, "o.ass"), with_ = join(dir, "out.mp4");
        await writeFile(ass, cameraOverlayAss(f.overlay, input.seconds, cameraClockStart(new Date(now()), plan.night), plan.place));
        const { assFilter } = await import("./studio-caption-video.js");
        await run(["-v", "error", "-nostdin", "-y", "-i", out!, "-vf", assFilter(ass, env), "-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-c:a", "copy", "-movflags", "+faststart", with_]);
        await readFile(with_); out = with_;
      } catch (e: any) { log(`[shorts] overlay left out ${JSON.stringify({ job: job.id, error: String(e?.message ?? e).slice(0, 160) })}`); }
    }
    const poster = join(dir, "poster.jpg");
    const hasPoster = await run(["-v", "error", "-nostdin", "-y", "-ss", "0.6", "-i", out, "-frames:v", "1", "-q:v", "3", poster]).then(() => readFile(poster)).then(() => true).catch(() => false);
    const key = `${base}/1.mp4`, posterKey = `${base}/1.jpg`;
    const up = await sb.storage.from("studio-outputs").upload(key, await readFile(out), { contentType: "video/mp4", upsert: true });
    if (up.error) throw up.error;
    const pu = hasPoster ? await sb.storage.from("studio-outputs").upload(posterKey, await readFile(poster), { contentType: "image/jpeg", upsert: true }) : { error: true as any };
    const measured: { seconds: number; width?: number; height?: number; fps?: number | null } = await probe(out).catch(() => ({ seconds: input.seconds }));
    const seconds = measured.seconds || input.seconds;
    const outputs = [{ index: 1, key, poster_key: pu.error ? undefined : posterKey, kind: "video", duration: Math.round(seconds * 1000) / 1000, tool: "instrument", endpoint: SHORTS_ENDPOINT,
      title: plan.title, caption: plan.caption, format: f.id, label: f.label, label_note: LABEL_NOTE[f.label], takes: paid },
      // the saved character's picture, so the page can show who the series is about
      // (its poster key is the picture itself, so the list of jobs carries its address: without it the page drew every
      // saved character as an empty tile, owner Dec 10 2026)
      ...(input.character && characterKey ? [{ index: 2, key: characterKey, poster_key: characterKey, kind: "image", tool: "instrument", endpoint: SHORTS_ENDPOINT, title: "Character", character: input.character.describe }] : [])];
    const done = await sb.rpc("studio_complete", { p_job: job.id, p_token: job.lease_token, p_outputs: outputs, p_credits_charged: job.credits_reserved });
    if (done.error) return "completion_unconfirmed";
    // a show's scene goes into the library now, with its size on it, so its episode's editing room opens at once
    // (it took 8 s on live to bring two scenes over when the room was opened, Dec 10 2026). A miss here loses nothing:
    // the room brings it over itself.
    if (input.show) await (deps.warm ?? warmScene)(sb, job.user_id, input.show, { ...job, status: "done", outputs }, measured, { env, log }).catch((e: any) => log(`[shorts] scene not brought to the library ${JSON.stringify({ job: job.id, error: String(e?.message ?? e).slice(0, 160) })}`));
    log(`[shorts] done ${JSON.stringify({ job: job.id, format: f.id, seconds, takes: paid, refusals })}`);
    return "done";
  } catch (e: any) {
    const code = e instanceof ShortsError || e instanceof RecastError ? e.code : "shorts_failed";
    const retry = e instanceof RecastError ? !!e.retry : e instanceof ShortsError ? e.retry : false;
    log(`[shorts] failed ${JSON.stringify({ job: job.id, code, error: String(e?.message ?? e).slice(0, 300) })}`);
    return h.fail(code, retry, e);
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}

async function defaultRun(args: string[]) { return command("ffmpeg", args, undefined, 300_000); }
async function defaultProbe(file: string): Promise<{ seconds: number; audio: boolean; width?: number; height?: number; fps?: number | null }> {
  const out = (await command("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height,r_frame_rate:format=duration", "-of", "json", file], undefined, 60_000)).toString();
  const j = JSON.parse(out);
  const v = (j?.streams ?? []).find((x: any) => x?.codec_type === "video") ?? {}, [n, den] = String(v.r_frame_rate ?? "").split("/").map(Number);
  return { seconds: Number(j?.format?.duration) || 0, audio: (j?.streams ?? []).some((x: any) => x?.codec_type === "audio"), width: Number(v.width) || undefined, height: Number(v.height) || undefined, fps: n > 0 && den > 0 ? Math.round((n / den) * 100) / 100 : null };
}
/** Four frames across the take (12 %, 37 %, 62 %, 87 %), 360 px wide: enough to see the format, the character and stray words. */
const defaultFrames = (run: (args: string[]) => Promise<unknown>) => async (file: string, seconds: number, dir: string): Promise<Buffer[]> => {
  const out: Buffer[] = [];
  for (const [i, share] of [0.12, 0.37, 0.62, 0.87].entries()) {
    const jpg = join(dir, `frame-${i}.jpg`);
    await run(["-v", "error", "-nostdin", "-y", "-ss", (seconds * share).toFixed(2), "-i", file, "-frames:v", "1", "-vf", "scale=360:-2", "-q:v", "4", jpg]);
    out.push(await readFile(jpg));
  }
  return out;
};
/** The words in a take's sound, from the speech-to-text the audio tools use; null without a key (nothing is judged). */
const defaultHeard = (d: ShortsDeps, job: any, seconds: number) => async (file: string, dir: string): Promise<string | null> => {
  const env = d.env ?? process.env;
  if (!env.ELEVENLABS_API_KEY) return null;
  const { extractAudio, transcribe } = await import("./studio-eleven.js");
  const wav = join(dir, "heard.wav"); await extractAudio(file, wav);
  const t = await transcribe(d as any, { audio: await readFile(wav), diarize: false });
  recordCost({ job_id: job.id, user_id: job.user_id ?? null, tool: "instrument", provider: "elevenlabs", product: "scribe_v1", source: "shorts_listen", units: { seconds }, usd: Math.round((seconds / 3600) * 0.22 * 1e6) / 1e6, basis: "list", note: "Shorts Studio speech check, $0.22 an hour" });
  return t.text ?? "";
};

/** The page's config: the formats, the price of every length, the engines. Signed-in people only; admins while not open. */
export function registerShorts(app: Express, sbFn: () => SupabaseClient, deps: ShortsDeps = {}) {
  const env = deps.env ?? process.env;
  app.get("/api/studio/shorts/config", async (req: any, res: any) => {
    try {
      const u = req.auth && "user_id" in req.auth ? req.auth.user_id : null; if (!u) return res.status(401).json({ error: "unauthorized" });
      if (!shortsEnabled(env)) return res.status(503).json({ error: "tool_not_open", detail: "AI Shorts is not switched on yet" });
      const admin = await (await import("./studio-admin-auth.js")).isStudioAdmin(req, sbFn(), env);
      if (!shortsOpen(env) && !admin) return res.status(503).json({ error: "tool_not_open", detail: "AI Shorts opens soon" });
      const { PLANS } = await import("./studio.js");
      res.json({ ...configFor(shortsConfig(creditValueFloor(PLANS)), admin, env), open: shortsOpen(env) });
    } catch (e: any) { deps.log?.(`[shorts] route ${String(e?.message ?? e).slice(0, 200)}`); res.status(500).json({ error: "internal_error" }); }
  });
}
