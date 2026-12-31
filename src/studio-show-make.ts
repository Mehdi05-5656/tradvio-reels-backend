// Everything a project still needs, made in one go (owner, Dec 30 2026: "all preset and ready to make ... in one place that
// says make all"). One press is ONE run: started one by one, a series of twenty places stopped after the fourth, because a
// plan has a number of runs at once, and it went on only while the page stayed open. Here each character and place is still
// drawn by the same code as when it is made alone (studio-cartoon.ts runCastJob, studio-show-place.ts runAnimePlaceJob) and
// joins the project the moment it is done; what cannot be made costs nothing and says why on its own card.
import type { SupabaseClient } from "@supabase/supabase-js";
import { ShortsError, type ShortsDeps } from "./studio-shorts.js";
import { gateOpen } from "./studio-anime-art.js";
import { quoteAnimeCast } from "./studio-anime-show.js";
import { addDrawnMember, castMax, counted, readShow, runCastJob } from "./studio-cartoon.js";
import { dropped, quoteAnimePlace, runAnimePlaceJob } from "./studio-show-place.js";
import { RecastError } from "./studio-recast.js";
import { creditValueFloor, type PlanLike } from "./studio-pricing.js";
import { noteAnime } from "./anime-watch.js";
import { roomOpen } from "./studio-show-room.js";

type Env = Record<string, string | undefined>;
export const MAKE = { endpoint: "clone8/anime-make", most: 100, at_once: 4, beat_ms: 120_000 };
/** An entry of the rulebook, or someone the series' writer proposed ("p:Aki"), who has no entry. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, PROPOSED = /^p:\S.{0,59}$/, keyed = (x: any) => UUID.test(String(x?.note_id ?? "")) || PROPOSED.test(String(x?.note_id ?? ""));
export type MakeOne = { n: number; kind: "person" | "place"; note_id: string; name: string; credits: number; /** what its own job would hold */ ask: Record<string, any> };
export type LeftOut = { note_id: string; name: string; code: string; text: string };

/** The long texts every item repeats (the show's look), kept once: `{ $: 0 }` stands for shared[0]. */
const LONG = ["looks", "frame", "style", "own_look", "style_sheet", "style_frame"];
export function pack(items: MakeOne[]): { items: MakeOne[]; shared: string[] } {
  const shared: string[] = [], put = (o: any): any => Object.fromEntries(Object.entries(o).map(([k, v]) => {
    if (LONG.includes(k) && typeof v === "string" && v.length > 80) { let i = shared.indexOf(v); if (i < 0) i = shared.push(v) - 1; return [k, { $: i }]; }
    return [k, v && typeof v === "object" && !Array.isArray(v) ? put(v) : v]; }));
  return { items: items.map((x) => ({ ...x, ask: put(x.ask) })), shared };
}
export const unpack = (ask: any, shared: string[]): any => Object.fromEntries(Object.entries(ask ?? {}).map(([k, v]: [string, any]) => [k, v && typeof v === "object" && !Array.isArray(v) ? (typeof v.$ === "number" ? shared[v.$] ?? null : unpack(v, shared)) : v]));

/** `options.anime_make`: { show_id, items: [{ note_id, name?, describe? }] }: each priced and screened as if made alone. The
 *  price is their sum. One that cannot be made is left out with its reason (`left`) and the others go on. */
export async function quoteAnimeMake(sb: SupabaseClient, u: string, raw: any, plans: PlanLike[], o: { admin: boolean; env?: Env; deps?: ShortsDeps }) {
  const env = o.env ?? process.env; gateOpen(env, o.admin); if (!roomOpen(env, o.admin)) throw new ShortsError("tool_not_open", "Making everything at once opens soon.", 503);
  const show = await readShow(sb, u, raw?.show_id, "anime"), asked = [...new Map(((Array.isArray(raw?.items) ? raw.items : []) as any[]).filter(keyed).map((x) => [String(x.note_id), x])).values()];
  if (!asked.length) throw new ShortsError("make_nothing", "There is nothing to make yet.", 400);
  if (asked.length > MAKE.most) throw new ShortsError("make_many", `Up to ${MAKE.most} can be made in one go. Leave some out and make them after.`, 400);
  const [rows, going] = await Promise.all([
    sb.from("studio_show_notes").select("id,kind,name,pictures").eq("user_id", u).eq("show_id", show.id).eq("state", "live").in("id", asked.map((x) => String(x.note_id)).filter((k) => UUID.test(k))),
    sb.from("studio_jobs").select("options,progress").eq("user_id", u).in("status", ["queued", "running"]).limit(100)]);
  if (rows.error) throw rows.error; if (going.error) throw going.error;
  const byId = new Map(((rows.data ?? []) as any[]).map((r) => [String(r.id), r])), busy = new Set(((going.data ?? []) as any[]).flatMap((j) => ((j.options?.anime_make?.items ?? []) as any[]).filter((x) => !j.progress?.items?.[x.n]?.state).map((x) => String(x.note_id))));
  let room = castMax(show) - counted(show.cast).length, people = 0;
  const got: Array<{ item: Omit<MakeOne, "n">; usd: number } | LeftOut> = new Array(asked.length), one = async (i: number) => {
    const x = asked[i], id = String(x.note_id), row = byId.get(id) ?? (PROPOSED.test(id) ? { kind: "person", name: id.slice(2) } : null), name = String(x.name ?? row?.name ?? "").slice(0, 60), out = (code: string, text: string): LeftOut => ({ note_id: id, name, code, text });
    if (!row || !["person", "place"].includes(row.kind)) { got[i] = out("entry_unknown", "It is not in this project any more."); return; }
    if (busy.has(id)) { got[i] = out("make_busy", "It is being made already."); return; }
    if (row.kind === "place" && (row.pictures ?? []).length) { got[i] = out("make_done", "It has a picture already."); return; }
    try {
      if (row.kind === "place") { const q = await quoteAnimePlace(sb, u, { show_id: show.id, note_id: id, how: "words", count: 1 }, plans, o); got[i] = { usd: q.options.usd, item: { kind: "place", note_id: id, name: q.options.anime_place.name, credits: q.credits, ask: { endpoint: q.options.endpoint, anime_place: q.options.anime_place } } }; return; }
      if (room-- <= 0) throw new ShortsError("cast_full", `A show can have up to ${castMax(show)} characters. Take one out to add another.`, 400);
      const pose = show.cast.length + people++, q = await quoteAnimeCast(sb, u, { show_id: show.id, name: x.name ?? row.name, describe: x.describe }, plans, o);
      got[i] = { usd: q.options.usd, item: { kind: "person", note_id: id, name: q.options.cartoon_cast.name, credits: q.credits, ask: { endpoint: q.options.endpoint, cartoon_cast: { ...q.options.cartoon_cast, pose_n: pose } } } };
    } catch (e: any) { if (!(e instanceof ShortsError) || e.status >= 500) throw e; got[i] = out(e.code, String(e.message)); }
  };
  // (each asks the database, and for a person whether the name is someone else's character: a few at a time)
  let next = 0; await Promise.all(Array.from({ length: 6 }, async () => { while (next < asked.length) await one(next++); }));
  const go = got.filter((x): x is { item: Omit<MakeOne, "n">; usd: number } => "item" in x), left = got.filter((x): x is LeftOut => "code" in x);
  if (!go.length) throw new ShortsError("make_none", left[0]?.text ?? "None of them can be made as they are.", 422);
  const usd = Math.round(go.reduce((s, x) => s + x.usd, 0) * 1e4) / 1e4, credits = go.reduce((s, x) => s + x.item.credits, 0), kept = pack(go.map((x, n) => ({ n, ...x.item })));
  return { tool: "instrument" as const, credits,
    options: { endpoint: MAKE.endpoint, anime_make: { v: 1, show_id: show.id, items: kept.items, shared: kept.shared, left }, look_title: `Characters and places · ${show.name}`, usd, cost_usd: usd, priced_by: "table" as const, units: go.length, output: "image" as const, params: {}, inputs: {} },
    summary: `${go.length} for ${show.name} · you pay only for the ones that come out`, floor: creditValueFloor(plans) };
}

type Hooks = { renew: (p: Record<string, any>) => Promise<void>; fail: (code: string, retry: boolean, detail?: unknown) => Promise<string> };
/** The run: a few at a time. How far each is lives in the job's progress, so a restart goes on where it was and pays for
 *  nothing twice. Charged for the ones that came out; the rest goes back when it ends. */
export async function runAnimeMakeJob(sb: SupabaseClient, deps: ShortsDeps & { now?: () => number; join?: typeof addDrawnMember; beat_ms?: number }, job: any, h: Hooks): Promise<string> {
  const log = deps.log ?? (() => undefined), sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))), a = job.options?.anime_make, items = (a?.items ?? []) as MakeOne[], shared = (a?.shared ?? []) as string[];
  if (!a?.show_id || !items.length) return h.fail("make_request_unknown", false, "no items");
  const at: Record<string, any> = { ...(job.progress?.items ?? {}) }, ended = (n: number) => ["done", "failed"].includes(at[n]?.state), count = () => items.filter((x) => ended(x.n)).length;
  let gone = false, last: Promise<void> = Promise.resolve();
  // (one write at a time, each with all of it: two at once would put back what the other had just said)
  const save = () => (last = last.then(async () => {
    if (gone) return; try { await h.renew({ stage: "make", note: `${count()} of ${items.length} ready`, done: count(), total: items.length, items: { ...at } }); }
    catch (e: any) { if (e instanceof RecastError && e.code === "lease_lost") gone = true; log(`[anime] make: progress not kept ${JSON.stringify({ job: job.id, error: String(e?.message ?? e).slice(0, 160) })}`); } }));
  const lost = () => { if (gone) throw new RecastError("lease_lost"); };
  const one = async (x: MakeOne) => {
    let result: { outputs: any[]; charge: number } | null = null, stop: { code: string; retry: boolean; detail: string } | null = null;
    for (let turn = 0; turn < 3 && !gone; turn++) {
      if (turn) await sleep(3000 * turn); result = null; stop = null;
      const it: any = { id: job.id, item: x.n, user_id: job.user_id, tool: job.tool, lease_token: `${job.lease_token}/${x.n}`, credits_reserved: x.credits, options: unpack(x.ask, shared), progress: { ...(at[x.n] ?? {}) } };
      const hooks = {
        renew: async (p: Record<string, any>) => { lost(); it.progress = { ...it.progress, ...p }; const { stage: _s, note: _n, done: _d, total: _t, ...keep } = p; if (Object.keys(keep).length) { at[x.n] = { ...at[x.n], ...keep }; await save(); lost(); } },
        fail: async (code: string, retry: boolean, detail?: unknown) => { stop = { code, retry: retry || dropped(detail), detail: String((detail as any)?.message ?? detail ?? code) }; return "failed"; },
        complete: async (outputs: any[], charge: number) => { lost(); result = { outputs, charge }; } };
      // (alone, a drawing that could not join its cast waits for the page to add it; here it counts as not made, and is not charged)
      const join: typeof addDrawnMember = async (s, u, show, j, d) => { for (let t = 0; ; t++) { try { return await (deps.join ?? addDrawnMember)(s, u, t ? await readShow(s, u, a.show_id, "anime") : show, { ...j, item: x.n }, d); }
        catch (e: any) { if (t < 2 && !(e instanceof ShortsError && e.status < 500 && e.status !== 409)) continue; stop = { code: e?.code && e instanceof ShortsError ? e.code : "make_not_joined", retry: false, detail: String(e?.message ?? e) }; throw e; } } };
      try { if (x.kind === "place") await runAnimePlaceJob(sb, deps, it, hooks); else await runCastJob(sb, { ...deps, join } as any, it, hooks); }
      catch (e: any) { stop = { code: "make_failed", retry: true, detail: String(e?.message ?? e) }; }
      if (!(stop as any)?.retry) break;
    }
    if (gone) return; const s = stop as { code: string; detail: string } | null, r = result as { outputs: any[]; charge: number } | null;
    if (r && !s) at[x.n] = { state: "done", outputs: r.outputs, charge: r.charge };
    else { at[x.n] = { state: "failed", code: s?.code ?? "make_failed" }; noteAnime(() => sb, { code: s?.code ?? "make_failed", stage: "make", user_id: job.user_id ?? null, detail: `${x.kind === "place" ? "a place" : "a character"} of a project was not made (${x.name}; job ${job.id}): ${s?.detail ?? "nothing came back"}` }, log); }
    await save();
  };
  const beat = setInterval(() => void save(), deps.beat_ms ?? MAKE.beat_ms);
  try {
    await save(); const line = items.filter((x) => !ended(x.n));
    await Promise.all(Array.from({ length: MAKE.at_once }, async () => { while (line.length && !gone) await one(line.shift()!); }));
  } finally { clearInterval(beat); }
  await last; if (gone) return "lease_lost";
  const made = items.filter((x) => at[x.n]?.state === "done"); if (!made.length) return h.fail(at[items[0].n]?.code ?? "make_failed", false, "none of them could be made");
  const outputs = made.flatMap((x) => (at[x.n].outputs as any[]).map((y) => ({ ...y, item: x.n }))).map((y, k) => ({ ...y, index: k + 1 }));
  const end = await sb.rpc("studio_complete", { p_job: job.id, p_token: job.lease_token, p_outputs: outputs, p_credits_charged: Math.min(Number(job.credits_reserved) || 0, made.reduce((s, x) => s + (Number(at[x.n].charge) || 0), 0)) });
  if (end.error) return "completion_unconfirmed";
  log(`[anime] made in one go ${JSON.stringify({ job: job.id, show: a.show_id, made: made.length, of: items.length })}`); return "done";
}
