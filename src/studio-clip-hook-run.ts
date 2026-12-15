// AI hooks chosen WITH a Clips run (owner, Dec 7 2026: "it should be an option before users click generate ... see the
// finalized credit amount and it automatically pieces and puts the clip(s) together at the end ... if [a hook is]
// refused it should tell them ... but still make them the clips ... I'm not eating any cost").
// Plan and price: docs/clipping-studio/HOOKS_IN_RUN.md.
//
// How it fits the run without touching the run's money:
//   1. The Clips quote carries the choice (`options.hooks`: how many clips, which template or the person's own idea,
//      what one hook costs, the most they can come to). The run's own price and hold are NOT changed: the app shows
//      clips + hooks as one total and checks the balance against it.
//   2. When the run has been completed and charged for its clips, one more job is created: the pack. It holds
//      count x price and is an ordinary instrument job, so it has its own slot, its own lease and its own refund.
//      It can therefore never fail, slow or re-charge the Clips run.
//   3. The pack goes down the run's clips, best first. For each it looks (the idea writer: is there open sky, and
//      the three templates fitted to this clip), picks the event, and makes the hook with the same function the
//      single hook on a finished clip uses (studio-clip-hook.ts makeHook). It stops at the number asked for, or
//      after looking at twice that many clips plus two.
//   4. It is charged for the hooks made, at the price shown; the rest of its hold goes back. No hook made = failed
//      with the reason, everything back. Each clip's outcome is kept on the job (made / skipped / failed, and why).
// What a person does not pay for is carried by the price of the hooks that are made (clip-studio-engines.ts).
import type { Express } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cleanKinds, isTouch, isWide, kindFits, sceneOf, type HookKind, type HookScene } from "./clip-hook-rules.js";
import { costUsd, credits as hookCredits, routeFor } from "./clip-studio-engines.js";
import { RecastError } from "./studio-recast.js";
import { creditValueFloor, type PlanLike } from "./studio-pricing.js";
import { ClipHookError, checkOpening, HOOK_LIMITS, HOOK_NAME, HOOK_TRIED_CODES, clipCant, clipFails, clipTriedWhy, clipTitle, clipHookScenes, clipHooksEnabled, clipHooksOpen, clipIdeas, hookRoutes, keptIdeas, loadClip, makeHook, roomsReady, screenEvent, type HookDeps, type HookInput, type Ideas } from "./studio-clip-hook.js";

type Env = Record<string, string | undefined>;
export const PACK_ENDPOINT = "clone8/clip-hook-pack";
export const RUN_HOOK_COUNTS = [1, 3, 5, 10];
/** The pack never looks at more clips than this for the hooks asked for (each look is ours to pay). */
export const maxLooks = (count: number) => 2 * count + 2;
const text = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** `kinds` = the hooks the person picked (mode "kind"): one, or several to spread over the clips. `kind` is the first
 *  of them, kept for runs and apps from before picks were a list. */
export type RunHooksAsk = { count: number; mode: "surprise" | "kind" | "own"; kind?: HookKind; kinds?: HookKind[]; event?: string };
export type RunHooks = RunHooksAsk & { sound?: string; per_hook: number; hold: number };

/** What the person asked for, made safe; null = no hooks. A run of two clips cannot take three hooks. Never throws. */
export function cleanRunHooks(raw: any, clips: number, scenes?: readonly HookScene[]): RunHooksAsk | null {
  if (!raw || typeof raw !== "object") return null;
  const n = Math.round(Number(raw.count)); if (!RUN_HOOK_COUNTS.includes(n)) return null;
  const count = Math.min(n, Math.max(1, Math.round(Number(clips)) || 1));
  if (raw.mode === "kind") { const kinds = cleanKinds(Array.isArray(raw.kinds) && raw.kinds.length ? raw.kinds : [raw.kind], scenes); return kinds.length ? { count, mode: "kind", kind: kinds[0], kinds } : null; }
  if (raw.mode === "own") { const event = text(raw.event, HOOK_LIMITS.event_max); return event.length >= HOOK_LIMITS.event_min ? { count, mode: "own", event } : null; }
  return { count, mode: "surprise" };
}

/** On a Clips quote: the hooks the run will try for. The quote's own credits are left alone. A typed idea that does
 *  not pass the screen is dropped and said (`hooks_refused`): it is never a reason to refuse the run. */
export async function attachRunHooks(q: { credits: number; options: any }, raw: any, plans: PlanLike[], o: { env: Env; admin: boolean; user: string; deps?: HookDeps }): Promise<void> {
  if (raw == null || !q?.options) return;
  if (!clipHooksEnabled(o.env) || (!clipHooksOpen(o.env) && !o.admin)) return;
  if (q.options.youtube_direct === false || q.options.plan_from) return; // (a run that only chooses moments makes no clips to hook)
  // (only hooks of the scenes the server can make: a pick it cannot make is left out; none left = said, never a refusal of the run)
  const scenes = clipHookScenes(o.env, await roomsReady(o.deps ?? {}, o.env)), ask = cleanRunHooks(raw, Number(q.options.count) || 1, scenes);
  if (!ask) { if (raw?.mode === "kind" && cleanKinds(Array.isArray(raw.kinds) && raw.kinds.length ? raw.kinds : [raw.kind]).length) q.options.hooks_refused = "Those hooks cannot be made yet."; return; }
  let own: { event: string; sound: string } | null = null;
  if (ask.mode === "own") {
    try { own = await screenEvent({ env: o.env, ...(o.deps ?? {}) }, ask.event!, o.user); }
    catch (e: any) { q.options.hooks_refused = e instanceof ClipHookError ? e.message : "We could not check your idea just now."; return; }
  }
  const per = hookCredits("hook", plans);
  q.options.hooks = { ...ask, ...(own ? { event: own.event, sound: own.sound } : {}), per_hook: per, hold: ask.count * per } satisfies RunHooks;
}

// ---------------------------------------------------------------------------------------------------
// The hand-over at the end of a Clips run
// ---------------------------------------------------------------------------------------------------
export type Pack = { /** the Clips run that asked for it; "" when the person started it on the Viral Hook page */ run: string; from?: "page"; collection_id: string | null; clips: string[]; count: number; mode: RunHooks["mode"]; kind?: HookKind; kinds?: HookKind[];
  /** the page: the hook chosen for a clip (clips not named here get the one that fits best: Surprise me) */ picks?: Record<string, HookKind>;
  /** the page: a clip's hook in the person's own words ("Write your own"), as it came out of the screen. Owner, Dec 8
   *  2026: "what happened to the option to make their own hook" (it had been left behind on the Find clips form). */ events?: Record<string, { event: string; sound: string }>;
  event?: string; sound?: string; per_hook: number };
/** A typed idea is a far event (the screen only passes those), so it needs open sky. Said before the price where we
 *  already know the clip is indoors, and on the clip's outcome where we find out while making it. */
export const OWN_NEEDS_SKY = "Your own idea needs open sky, and this clip is indoors. Pick one of the hooks for this clip instead.";

// ---------------------------------------------------------------------------------------------------
// The Viral Hook page (owner, Dec 7 2026: hooks leave the Find clips form; a page of its own where the person picks
// clips from any run and a hook per clip; docs/clipping-studio/HOOKS_AFTER.md)
// ---------------------------------------------------------------------------------------------------
export const PACK_MAX = 10;
/** Which of these clips can take a hook, and for the others why not: read from what is stored (no look, no cost). */
export async function clipsCan(sb: SupabaseClient, u: string, ids: unknown, o: { /** Studio admins are not held to the per-clip retry limit (their own tests) */ admin?: boolean } = {}): Promise<Record<string, { ok: true } | { ok: false; code: string; why: string }>> {
  const list = [...new Set((Array.isArray(ids) ? ids : []).map(String).filter((x) => UUID.test(x)))].slice(0, 80), out: Record<string, any> = {};
  if (!list.length) return out;
  const [a, p] = await Promise.all([
    sb.from("studio_assets").select("id,kind,status,object_key,probe").eq("user_id", u).in("id", list),
    sb.from("studio_projects").select("asset_id,source_key,source_expires_at,layout:doc->layout").eq("user_id", u).in("asset_id", list)]);
  if (a.error) throw a.error; if (p.error) throw p.error;
  const assets = new Map((a.data ?? []).map((r: any) => [r.id, r])), projects = new Map((p.data ?? []).map((r: any) => [r.asset_id, r]));
  // a clip tried and failed twice in the last 24 hours is set aside until tomorrow (said on its tile, before anything is asked or paid)
  const fails = o.admin ? new Map<string, number>() : await clipFails(sb, u);
  for (const id of list) { const no = clipCant(assets.get(id), projects.get(id)), n = fails.get(id) ?? 0;
    out[id] = no ? { ok: false, code: no.code, why: no.message } : n >= HOOK_LIMITS.clip_fails_per_day ? { ok: false, code: "hook_clip_tried", why: clipTriedWhy(n) } : { ok: true }; }
  return out;
}
/** The price of hooks on the clips a person chose, with the hook chosen for each, and the job's options. One hold of
 *  clips x price; only hooks that are made are charged (runClipHookPack). Throws the plain reason, charging nothing,
 *  when a clip cannot take a hook or a hook cannot be made here. */
export async function quoteClipHookPack(sb: SupabaseClient, u: string, raw: any, plans: PlanLike[], o: { admin: boolean; env?: Env; deps?: HookDeps }) {
  const env = o.env ?? process.env, deps: HookDeps = { env, ...(o.deps ?? {}) };
  if (!clipHooksEnabled(env) || (!clipHooksOpen(env) && !o.admin)) throw new ClipHookError("hook_unknown", "That is not available yet", 404);
  const list: any[] = Array.isArray(raw?.items) ? raw.items : [];
  if (!list.length) throw new ClipHookError("hook_bad_request", "Choose at least one clip");
  if (list.length > 4 * PACK_MAX) throw new ClipHookError("hook_bad_request", `Up to ${PACK_MAX} clips at a time`);
  const scenes = clipHookScenes(env, await roomsReady(deps, env)), clips: string[] = [], picks: Record<string, HookKind> = {}, events: Record<string, { event: string; sound: string }> = {};
  const kept = (deps as any).kept ?? keptIdeas;
  const fails = o.admin ? new Map<string, number>() : await clipFails(sb, u);
  for (const it of list) {
    const clip = await loadClip(sb, u, it?.asset_id);   // (its own clip, ready, its recording kept, long enough, one shot at the start: or the plain reason)
    await checkOpening(sb, deps, u, clip);              // (one shot at the start, measured on the clip itself: stored cuts can miss a short first shot)
    { const n = fails.get(clip.asset.id) ?? 0; if (n >= HOOK_LIMITS.clip_fails_per_day) throw new ClipHookError("hook_clip_tried", clipTriedWhy(n), 429); }
    if (clips.includes(clip.asset.id)) continue;       // (the same clip twice is one hook)
    if (clips.length >= PACK_MAX) throw new ClipHookError("hook_bad_request", `Up to ${PACK_MAX} clips at a time`);
    // their own words for this clip: through the screen here too (the page checks as they type; the price never
    // trusts that), and refused before any price on a clip we have already seen is indoors
    if (typeof it?.event === "string" && it.event.trim()) {
      const ev = await screenEvent(deps, it.event, u);
      const seen: Ideas | null = await kept(sb, deps, u, clip.asset.id).catch(() => null);
      if (seen?.scene === "room") throw new ClipHookError("hook_no_sky", OWN_NEEDS_SKY);
      events[clip.asset.id] = ev;
    } else if (it?.kind != null && it.kind !== "surprise") {
      const k = cleanKinds([it.kind], scenes)[0];
      if (!k) throw new ClipHookError("hook_bad_request", "One of those hooks cannot be made yet. Pick another, or let us choose.");
      picks[clip.asset.id] = k;
    }
    clips.push(clip.asset.id);
  }
  const count = clips.length, per = hookCredits("hook", plans), r = routeFor("hook"), usd = Math.round(costUsd("hook") * count * 10000) / 10000;
  const pack: Pack = { run: "", from: "page", collection_id: null, clips, count, mode: "surprise", ...(Object.keys(picks).length ? { picks } : {}), ...(Object.keys(events).length ? { events } : {}), per_hook: per };
  return { tool: "instrument" as const, credits: count * per,
    options: { endpoint: PACK_ENDPOINT, clip_hook_pack: pack, look_title: `${HOOK_NAME}s · ${count} ${count === 1 ? "clip" : "clips"}`, usd, cost_usd: usd, priced_by: "table" as const, units: count * r.seconds, output: "video" as const, params: {}, inputs: {} },
    summary: `${count} ${count === 1 ? "hook" : "hooks"} · ${per} credits each · only hooks that are made are charged`, floor: creditValueFloor(plans) };
}
/** Called once the run is completed and charged. Creates the pack job (its own hold), or says on the run why no
 *  hooks will be added. Never throws: the run is finished whatever happens here. */
export async function startRunHooks(sb: SupabaseClient, deps: { env?: Env; log?: (l: string) => void }, run: { job: { id: string; user_id: string; options: any }; made: Array<{ rank: number; asset_id: string; seconds: number }>; collection_id?: string | null }): Promise<{ started: boolean; job_id?: string; reason?: string }> {
  const env = deps.env ?? process.env, log = deps.log ?? (() => undefined), h: RunHooks | undefined = run.job.options?.hooks;
  if (!h || !clipHooksEnabled(env)) return { started: false, reason: "off" };
  const note = async (why: string) => { if (run.collection_id) await sb.from("studio_collections").update({ note: `No hooks were added: ${why}. Nothing was charged for them.`, updated_at: new Date().toISOString() }).eq("id", run.collection_id).eq("user_id", run.job.user_id).then(() => undefined, () => undefined); };
  try {
    const clips = [...(run.made ?? [])].filter((m) => Number(m.seconds) >= HOOK_LIMITS.min_clip_seconds).sort((a, b) => a.rank - b.rank).map((m) => m.asset_id);
    const count = Math.min(Number(h.count) || 0, clips.length), per = Number(h.per_hook) || 0;
    if (!count || !per) { await note(`none of the clips is ${HOOK_LIMITS.min_clip_seconds} seconds or longer`); return { started: false, reason: "no_clips" }; }
    const pack: Pack = { run: run.job.id, collection_id: run.collection_id ?? null, clips, count, mode: h.mode, ...(h.kind ? { kind: h.kind } : {}), ...(h.kinds?.length ? { kinds: h.kinds } : {}), ...(h.event ? { event: h.event, sound: h.sound } : {}), per_hook: per };
    const usd = Math.round(costUsd("hook") * count * 10000) / 10000;
    const title = text(run.job.options?.source?.title ?? "", 80);
    const options = { endpoint: PACK_ENDPOINT, clip_hook_pack: pack, look_title: `${HOOK_NAME}s${title ? ` · ${title}` : ""}`.slice(0, 120), usd, cost_usd: usd, priced_by: "table" as const, units: count * routeFor("hook").seconds, output: "video" as const, params: {}, inputs: {}, via: "clips_run" };
    const r = await sb.rpc("studio_create_job", { p_user: run.job.user_id, p_tool: "instrument", p_asset: null, p_options: options, p_credits: count * per });
    if (r.error || !r.data?.id) {
      const m = `${r.error?.code ?? ""} ${r.error?.message ?? ""}`;
      const why = /insufficient_credits/.test(m) ? "there were not enough credits left when the clips were done" : /too_many_jobs/.test(m) ? "you were at your plan's limit of runs at once" : /subscription_required/.test(m) ? "there is no plan on this account" : "something went wrong on our side";
      log(`[clip-hook] pack not started ${JSON.stringify({ run: run.job.id, error: m.trim().slice(0, 200) })}`);
      await note(why); return { started: false, reason: m.trim() || "create_failed" };
    }
    log(`[clip-hook] pack ${r.data.id} for run ${run.job.id}: ${count} of ${clips.length} clips`);
    return { started: true, job_id: r.data.id };
  } catch (e: any) { log(`[clip-hook] pack not started ${JSON.stringify({ run: run.job.id, error: String(e?.message ?? e).slice(0, 200) })}`); await note("something went wrong on our side"); return { started: false, reason: "error" }; }
}

// ---------------------------------------------------------------------------------------------------
// The pack job
// ---------------------------------------------------------------------------------------------------
type Job = { id: string; user_id: string; tool: string; lease_token: string; options: any; credits_reserved: number; progress: any; attempts: number; created_at?: string };
type Hooks = { renew: (p: Record<string, any>) => Promise<void>; fail: (code: string, retry: boolean, detail?: unknown) => Promise<string>; hf: (path: string, init?: RequestInit & { idempotency?: string }) => Promise<{ status: number; body: any }> };
export type PackItem = { asset_id: string; state: "made" | "skipped" | "failed"; /** failed after takes were made (counts toward the clip's tries today) */ tried?: boolean; why?: string; kind?: HookKind | "own"; /** what the clip was found to be */ scene?: HookScene; title?: string; out?: string; output?: Record<string, any>; /** the template asked for did not fit, this one was used */ swapped?: boolean };
/** A hook that was tried and did not come out is "failed"; every other plain reason is a clip that did not fit. */
const TRIED = new Set(HOOK_TRIED_CODES);

/** Which event this clip gets, or null when nothing fits it.
 *  The writer has already looked at the clip and said what it is (`ideas.scene`); only hooks of THAT scene are in
 *  `ideas`, and that is checked again here. So:
 *   - Surprise me: the hook that fits this clip and has been used least so far in the run (an outdoor clip gets a sky
 *     hook, an indoor clip a room hook, and two clips in a row never the same when there is a choice);
 *   - picked hooks: the same, among the picks only. A clip none of the picks fits gets no hook (and no charge):
 *     nothing they did not choose is put in its place;
 *   - their own idea: a far event, so only on a clip with open sky. */
export function chooseEvent(p: Pick<Pack, "mode" | "kind" | "kinds" | "event" | "sound">, ideas: Ideas, used: Array<HookKind | "own" | undefined>): { event: string; sound: string; kind: HookKind | "own"; swapped: boolean } | null {
  const scene: HookScene = ideas.scene ?? "sky";
  if (p.mode === "own") return p.event && scene === "sky" ? { event: p.event, sound: p.sound || "a distant rumble, far away", kind: "own", swapped: false } : null;
  // (ideas kept before hooks had kinds: explosion, meteor, rocket, in that order)
  const OLD: HookKind[] = ["explosion", "meteor", "rocket"];
  const picks = p.mode === "kind" ? (p.kinds?.length ? p.kinds : p.kind ? [p.kind] : []) : null;
  const fit = ideas.ideas.map((i, k) => ({ ...i, kind: i.kind ?? OLD[k] })).filter((i) => !!i.kind && kindFits(i.kind, scene) && (!picks || picks.includes(i.kind!)));
  if (!fit.length) return null;
  const n = (k: HookKind) => used.filter((x) => x === k).length;
  const i = [...fit].sort((a, b) => n(a.kind!) - n(b.kind!))[0]; // (a stable sort: ties keep the writer's order, its best fit first)
  return { event: i.event, sound: i.sound, kind: i.kind!, swapped: false };
}

/** What the run page says when it is over, in one or two plain sentences. */
export function packWords(items: PackItem[], count: number): string {
  const made = items.filter((i) => i.state === "made").length, failed = items.filter((i) => i.state === "failed").length, skipped = items.filter((i) => i.state === "skipped").length;
  const first = made ? `${made} ${made === 1 ? "hook" : "hooks"} added${made < count ? ` of the ${count} asked for` : ""}.` : "No hook could be added.";
  const why = [skipped ? `${skipped} ${skipped === 1 ? "clip" : "clips"} had nothing in the first 3 seconds a hook fits` : "", failed ? `${failed} did not come out right` : ""].filter(Boolean).join("; ");
  return `${first}${why ? ` ${why[0].toUpperCase()}${why.slice(1)}.` : ""} ${made < count || !made ? "Only hooks that were made are charged." : ""}`.trim();
}

/** The pack's three outside steps can be replaced (tests): the look, the clip, the making of one hook. */
export type PackDeps = HookDeps & { ideas?: typeof clipIdeas; kept?: typeof keptIdeas; load?: typeof loadClip; make?: typeof makeHook; /** a clip's name, for a clip that was never loaded */ name?: typeof nameOfClip };
/** A clip's name read on its own, for the outcome of a clip that was left out or failed before it was loaded (the page
 *  lists every clip by name; Dec 8 2026: a failed one read "A clip"). Never a reason to fail: no name is no name. */
export async function nameOfClip(sb: SupabaseClient, u: string, assetId: string): Promise<string | undefined> {
  try { const a = await sb.from("studio_assets").select("name,title:probe->>title").eq("id", assetId).eq("user_id", u).maybeSingle(); return a.data ? clipTitle(a.data as any) : undefined; }
  catch { return undefined; }
}
export async function runClipHookPack(sb: SupabaseClient, deps: PackDeps, job: Job, h: Hooks): Promise<string> {
  const lookAt = deps.ideas ?? clipIdeas, keptLook = deps.kept ?? keptIdeas, load = deps.load ?? loadClip, make = deps.make ?? makeHook, nameOf = deps.name ?? nameOfClip;
  const log = deps.log ?? (() => undefined), u = job.user_id, p: Pack = job.options?.clip_hook_pack, per = Number(p?.per_hook) || 0;
  const st: Record<string, any> = { ...(job.progress ?? {}) };
  const items: PackItem[] = Array.isArray(st.items) ? [...st.items] : [];
  let cur: Record<string, any> | null = st.cur && typeof st.cur === "object" ? { ...st.cur } : null, looks = Number(st.looks) || 0;
  const save = async (q: Record<string, any>) => { Object.assign(st, q); await h.renew(q); };
  const beat = setInterval(() => { h.renew({}).catch(() => undefined); }, 4 * 60_000);
  const madeOf = () => items.filter((i) => i.state === "made");
  // "hook n of the count asked for": from the page every clip asked for is one hook, so n is the clip's place (a failed
  // first clip used to leave the second one reading "hook 1 of 2"); a run has spare clips, so there n counts the hooks made
  const nth = (made: number) => (p?.from === "page" ? Math.min(items.length + 1, Number(p.count) || 1) : made + 1);
  const settle = async () => {
    const made = madeOf(), charged = Math.min(job.credits_reserved, made.length * per), words = packWords(items, p.count);
    await save({ stage: "done", message: words, done: made.length, total: p.count, items, cur: null, charged });
    const done = await sb.rpc("studio_complete", { p_job: job.id, p_token: job.lease_token, p_outputs: made.map((m, k) => ({ ...(m.output ?? {}), index: k + 1 })), p_credits_charged: charged });
    return done.error ? "completion_unconfirmed" : "done";
  };
  try {
    if ((!p?.run && p?.from !== "page") || !Array.isArray(p.clips) || !p.count || !per) throw new ClipHookError("hook_bad_request", "The hooks' request is incomplete");
    for (const assetId of p.clips) {
      const made = madeOf().length;
      if (made >= p.count) break;
      if (items.some((i) => i.asset_id === assetId)) continue; // settled in an earlier attempt of this job
      const resuming = cur?.asset_id === assetId && !!cur?.input;
      if (!resuming && looks >= maxLooks(p.count)) break;
      let item: PackItem = { asset_id: assetId, state: "skipped" }; let seen: HookScene | undefined;
      try {
        if (!resuming) {
          await save({ stage: "choosing", message: `Looking at the clip · hook ${nth(made)} of ${p.count}`, done: made, total: p.count });
          // the writer looks at the clip, says whether it is outdoors or indoors, and only offers hooks of that scene
          // (the page: the hook chosen for THIS clip; a run: the hooks picked for all of them)
          const typed = p.events?.[assetId], own = typed ? undefined : p.picks?.[assetId];
          const picks = own ? [own] : p.mode === "kind" ? (p.kinds?.length ? p.kinds : p.kind ? [p.kind] : undefined) : undefined;
          // a hook picked on the page from the look it showed: that look is used as it is (the event made is the one
          // shown, and the look is not paid for twice); only a pick the look did not hold is looked at again
          // (their own words: the look is only asked where the sky is, so any look the page kept will do)
          const shown = own || typed ? await keptLook(sb, deps, u, assetId).catch(() => null) : null;
          const reuse = typed ? !!shown : !!shown?.candidate && shown.ideas.some((i) => i.kind === own);
          if (!reuse) looks++;
          const ideas = reuse ? shown! : await lookAt(sb, deps, u, assetId, { run: true, ...(picks ? { kinds: picks } : {}) });
          seen = ideas.scene ?? undefined;
          if (typed && ideas.scene === "room") throw new ClipHookError("hook_no_sky", OWN_NEEDS_SKY);
          if (typed && (!ideas.candidate || ideas.scene !== "sky")) throw new ClipHookError("hook_no_sky", "your own idea needs open sky in the first 3 seconds, and this clip has none");
          if (!ideas.candidate) throw new ClipHookError("hook_no_sky", own ? "the hook you picked does not fit this clip" : picks ? "none of the hooks you picked fits this clip" : "nothing in the first 3 seconds a hook fits (no open sky, no steady room)");
          if (p.mode === "own" && ideas.scene !== "sky") throw new ClipHookError("hook_no_sky", "your own idea needs open sky, and this clip is indoors");
          const pick = typed ? { event: typed.event, sound: typed.sound || "a distant rumble, far away", kind: "own" as const, swapped: false } : chooseEvent(own ? { mode: "kind", kinds: [own] } : p, ideas, items.map((i) => i.kind));
          if (!pick) throw new ClipHookError("hook_no_sky", own ? "the hook you picked does not fit this clip" : picks ? "none of the hooks you picked fits this clip" : "no hook fits this clip");
          const clip = await load(sb, u, assetId);
          const input: HookInput = { asset_id: clip.asset.id, project_id: clip.project.id, event: pick.event, sound: pick.sound, zone: ideas.zone, title: clip.title, from_ideas: !typed && p.mode !== "own", scene: ideas.scene ?? "sky", ...(pick.kind !== "own" && isWide(pick.kind) ? { wide: true } : {}), ...(pick.kind !== "own" && isTouch(pick.kind) ? { touch: true } : {}) };
          cur = { asset_id: assetId, input, kind: pick.kind, swapped: pick.swapped, scene: ideas.scene ?? "sky" };
          await save({ looks, cur });
        }
        const c = cur!, n = nth(made);
        const out = await make(sb, deps, { user: u, job_id: job.id, created_at: job.created_at, base: `${u}/${job.id}/${job.lease_token}/${assetId}`, idem: `${job.id}-${assetId.slice(0, 8)}`, input: c.input, st: c,
          renew: async (q) => { const { stage, message, ...rest } = q; Object.assign(c, rest); await save({ ...(stage ? { stage } : {}), ...(message ? { message: `${message} · hook ${n} of ${p.count}` } : {}), cur: c }); }, hf: h.hf });
        item = { asset_id: assetId, state: "made", kind: c.kind, ...(c.scene ? { scene: c.scene } : {}), title: c.input.title, out: out.asset_id, output: out.output, ...(c.swapped ? { swapped: true } : {}) };
      } catch (e: any) {
        if (e instanceof RecastError && (e.code === "lease_lost" || e.retry)) throw e; // (an outage: the whole job is tried again, and picks up here)
        const plain = e instanceof ClipHookError;
        const title = cur?.asset_id === assetId && cur?.input?.title ? String(cur.input.title) : await nameOf(sb, u, assetId);
        item = { asset_id: assetId, state: plain && !TRIED.has(e.code) ? "skipped" : "failed", ...(plain && TRIED.has(e.code) ? { tried: true } : {}), why: plain ? e.message : "something went wrong on our side", ...(cur?.kind ? { kind: cur.kind } : {}), ...(cur?.scene ?? seen ? { scene: cur?.scene ?? seen } : {}), ...(title ? { title } : {}) };
        log(`[clip-hook] pack ${job.id} clip ${assetId}: ${item.state} ${JSON.stringify({ code: e?.code ?? "error", detail: String(e?.message ?? e).slice(0, 200) })}`);
      }
      items.push(item); cur = null;
      await save({ items, cur: null, looks, done: madeOf().length, total: p.count });
    }
    if (!madeOf().length) return h.fail("hook_none_made", false, packWords(items, p.count));
    return await settle();
  } catch (e: any) {
    if (e instanceof RecastError && e.code === "lease_lost") throw e;
    const code = e instanceof ClipHookError ? e.code : e instanceof RecastError ? e.code : "worker_error", retry = e instanceof RecastError ? e.retry : !(e instanceof ClipHookError);
    log(`[clip-hook] pack failed ${JSON.stringify({ job: job.id, code, retry, detail: String(e?.message ?? e).slice(0, 300) })}`);
    // the last try, with hooks already in the library: those are charged, the rest goes back
    if (madeOf().length && (!retry || (job.attempts ?? 1) >= 3)) return await settle().catch(() => "completion_unconfirmed");
    return h.fail(code, retry, e instanceof ClipHookError ? e.message : e);
  } finally { clearInterval(beat); }
}

// ---------------------------------------------------------------------------------------------------
// Routes: the check of a typed idea before a run, and what happened to a run's hooks
// ---------------------------------------------------------------------------------------------------
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A run's hooks, for its page: nothing asked, waiting for the clips, being made, or over (with each clip's outcome). */
export async function runHooksStatus(sb: SupabaseClient, u: string, runJob: string) {
  if (!UUID.test(runJob)) throw new ClipHookError("hook_bad_request", "Which run?");
  const run = await sb.from("studio_jobs").select("id,status,options").eq("id", runJob).eq("user_id", u).maybeSingle();
  const asked: RunHooks | null = run.data?.options?.hooks ?? null;
  if (!run.data || !asked) return { state: "none" as const, asked: 0, made: 0, per_hook: 0, items: [] as PackItem[], message: null as string | null, job_id: null as string | null };
  const pk = await sb.from("studio_jobs").select("id,status,progress,credits_charged,error_code").eq("user_id", u).eq("tool", "instrument").eq("options->clip_hook_pack->>run", runJob).order("created_at", { ascending: false }).limit(1);
  const j = pk.data?.[0] ?? null, items: PackItem[] = (Array.isArray(j?.progress?.items) ? j!.progress.items : []).map((i: PackItem) => ({ asset_id: i.asset_id, state: i.state, why: i.why, kind: i.kind, title: i.title, out: i.out, swapped: i.swapped }));
  const made = items.filter((i) => i.state === "made").length, base = { asked: asked.count, made, per_hook: asked.per_hook, items, job_id: j?.id ?? null };
  if (!j) return { ...base, state: ["queued", "running"].includes(String(run.data.status)) ? ("waiting" as const) : ("none" as const), message: null };
  const over = ["done", "failed", "canceled"].includes(String(j.status));
  return { ...base, state: over ? ("done" as const) : ("making" as const), message: over ? packWords(items, asked.count) : text(j.progress?.message ?? "Adding hooks", 120), charged: over ? Number(j.credits_charged) || 0 : null };
}

export function registerClipHookRun(app: Express, sbFn: () => SupabaseClient, deps: HookDeps = {}) {
  const { gate, fail, admin } = hookRoutes(sbFn, deps);
  // a typed idea, checked while the run is being set up: free, and a no is an answer, not an error
  app.post("/api/studio/clip-hook/check", async (req: any, res: any) => {
    try { const u = await gate(req, res); if (!u) return;
      try { await screenEvent(deps, String(req.body?.event ?? ""), u); res.json({ allowed: true }); }
      catch (e: any) { if (e instanceof ClipHookError && (e.code === "hook_refused" || e.code === "hook_event_required")) res.json({ allowed: false, reason: e.message }); else throw e; }
    } catch (e) { fail(res, e); }
  });
  // the Viral Hook page: which of a run's clips can take a hook (free, nothing is looked at)
  app.post("/api/studio/clip-hook/can", async (req: any, res: any) => {
    try { const u = await gate(req, res); if (!u) return; res.json({ clips: await clipsCan(sbFn(), u, req.body?.asset_ids, { admin: await admin(req).catch(() => false) }) }); } catch (e) { fail(res, e); }
  });
  app.get("/api/studio/clip-hook/run", async (req: any, res: any) => {
    try { const u = await gate(req, res); if (!u) return; res.json(await runHooksStatus(sbFn(), u, String(req.query?.job ?? ""))); } catch (e) { fail(res, e); }
  });
}
