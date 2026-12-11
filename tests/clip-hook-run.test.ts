// AI hooks chosen with a Clips run: the choice on the quote, the hand-over when the run is done, and the pack job that
// makes them clip by clip, with every outside call faked.
import test from "node:test";
import assert from "node:assert/strict";
import { PLANS } from "../src/studio.js";
import { RecastError } from "../src/studio-recast.js";
import { ClipHookError, HOOK_ENGINE_TWICE } from "../src/studio-clip-hook.js";
import { attachRunHooks, chooseEvent, cleanRunHooks, maxLooks, nameOfClip, packWords, runClipHookPack, runHooksStatus, startRunHooks, PACK_ENDPOINT, OWN_NEEDS_SKY } from "../src/studio-clip-hook-run.js";

const ENV = { STUDIO_CLIP_HOOKS_ENABLED: "true", HIGGSFIELD_API_KEY: "k", ANTHROPIC_API_KEY: "k" };
const UID = "11111111-1111-4111-8111-111111111111", RUN = "99999999-9999-4999-8999-999999999999";
const A = (n: number) => `${String(n).repeat(8)}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;

// ---- the choice ----------------------------------------------------------------------------------------
test("the choice is made safe: the counts offered, a known template, an idea long enough; never more hooks than clips", () => {
  assert.deepEqual(cleanRunHooks({ count: 3, mode: "surprise" }, 10), { count: 3, mode: "surprise" });
  assert.deepEqual(cleanRunHooks({ count: 5, mode: "kind", kind: "meteor" }, 10), { count: 5, mode: "kind", kind: "meteor", kinds: ["meteor"] }, "one pick, as apps sent it before picks were a list");
  assert.deepEqual(cleanRunHooks({ count: 3, mode: "kind", kind: "purple", kinds: ["purple", "nope", "explosion", "purple"] }, 10), { count: 3, mode: "kind", kind: "purple", kinds: ["purple", "explosion"] }, "several picks: known hooks, each once, in the order picked");
  assert.deepEqual(cleanRunHooks({ count: 3, mode: "kind", kinds: ["purple", "explosion"] }, 10, ["sky"]), { count: 3, mode: "kind", kind: "explosion", kinds: ["explosion"] }, "where rooms cannot be made, a room pick is left out");
  assert.equal(cleanRunHooks({ count: 3, mode: "kind", kinds: ["purple", "face"] }, 10, ["sky"]), null, "and nothing is left when every pick was a room hook");
  assert.deepEqual(cleanRunHooks({ count: 3 }, 2), { count: 2, mode: "surprise" }, "a run of two clips takes two hooks at most");
  assert.equal(cleanRunHooks({ count: 4, mode: "surprise" }, 10), null, "only the counts on the slide");
  assert.equal(cleanRunHooks({ count: 3, mode: "kind", kind: "nope" }, 10), null, "only hooks of the catalog");
  assert.equal(cleanRunHooks({ count: 1, mode: "own", event: "too short" }, 10), null);
  assert.equal(cleanRunHooks(null, 10), null); assert.equal(cleanRunHooks("3", 10), null);
  assert.equal(cleanRunHooks({ count: 1, mode: "own", event: "  A giant wave rises   behind the skyline, far away " }, 10)!.event, "A giant wave rises behind the skyline, far away");
});

const quote = (o: any = {}) => ({ credits: 120, options: { count: 8, youtube_direct: true, ...o } });
test("on the quote: the hooks are carried with their price and the most they can come to; the run's own price is not touched", async () => {
  const q = quote(); await attachRunHooks(q, { count: 3, mode: "surprise" }, PLANS, { env: ENV, admin: true, user: UID });
  assert.equal(q.credits, 120, "the run holds what it always held");
  assert.deepEqual(q.options.hooks, { count: 3, mode: "surprise", per_hook: 100, hold: 300 });
  const few = quote({ count: 2 }); await attachRunHooks(few, { count: 5, mode: "kind", kind: "rocket" }, PLANS, { env: ENV, admin: true, user: UID });
  assert.deepEqual(few.options.hooks, { count: 2, mode: "kind", kind: "rocket", kinds: ["rocket"], per_hook: 100, hold: 200 });
  // rooms on a server that has not proven it can finish them: a room pick is dropped, and said when nothing is left
  const mixed = quote(); await attachRunHooks(mixed, { count: 3, mode: "kind", kinds: ["purple", "meteor"] }, PLANS, { env: { ...ENV, STUDIO_CLIP_HOOK_ROOMS: "true" }, admin: true, user: UID, deps: { roomsReady: false } });
  assert.deepEqual(mixed.options.hooks.kinds, ["meteor"], "the switch alone does not open rooms");
  const rooms = quote(); await attachRunHooks(rooms, { count: 3, mode: "kind", kinds: ["purple", "face"] }, PLANS, { env: ENV, admin: true, user: UID });
  assert.equal(rooms.options.hooks, undefined); assert.match(rooms.options.hooks_refused, /cannot be made yet/); assert.equal(rooms.credits, 120);
  const ready = quote(); await attachRunHooks(ready, { count: 3, mode: "kind", kinds: ["purple", "meteor"] }, PLANS, { env: { ...ENV, STUDIO_CLIP_HOOK_ROOMS: "true" }, admin: true, user: UID, deps: { roomsReady: true } });
  assert.deepEqual(ready.options.hooks.kinds, ["purple", "meteor"], "once the server can finish rooms and the switch is on");
});
test("on the quote: nothing where hooks are off, closed to this person, or the run makes no clips", async () => {
  for (const [env, admin, o] of [[{}, true, {}], [ENV, false, {}], [ENV, true, { youtube_direct: false }], [ENV, true, { plan_from: "c1" }]] as const) {
    const q = quote(o); await attachRunHooks(q, { count: 3, mode: "surprise" }, PLANS, { env: env as any, admin, user: UID }); assert.equal(q.options.hooks, undefined);
  }
  const open = quote(); await attachRunHooks(open, { count: 1, mode: "surprise" }, PLANS, { env: { ...ENV, STUDIO_CLIP_HOOKS_OPEN: "true" }, admin: false, user: UID });
  assert.equal(open.options.hooks.count, 1, "open to everyone once the second switch is on");
});
test("on the quote: their own idea is screened; a refused one is said and dropped, and the run is still quoted", async () => {
  const no = quote(); await attachRunHooks(no, { count: 3, mode: "own", event: "a plane flies into the tall tower on the left" }, PLANS, { env: ENV, admin: true, user: UID });
  assert.equal(no.options.hooks, undefined); assert.match(no.options.hooks_refused, /real attack/); assert.equal(no.credits, 120);
  const yes = quote(); await attachRunHooks(yes, { count: 1, mode: "own", event: "a giant wave rises behind the skyline, far away" }, PLANS, { env: ENV, admin: true, user: UID,
    deps: { ask: async () => ({ allowed: true, class: "ok", event: "Far away behind the skyline a giant wave rises and sinks back out of sight.", sound: "a distant roar of water" }) } });
  assert.equal(yes.options.hooks.event, "Far away behind the skyline a giant wave rises and sinks back out of sight."); assert.equal(yes.options.hooks.sound, "a distant roar of water");
  const down = quote(); await attachRunHooks(down, { count: 1, mode: "own", event: "a giant whale swims slowly across the far sky" }, PLANS, { env: ENV, admin: true, user: UID, deps: { ask: async () => { throw new Error("model down"); } } });
  assert.equal(down.options.hooks, undefined); assert.match(down.options.hooks_refused, /could not check/);
});

// ---- which event a clip gets -----------------------------------------------------------------------------
const IDEAS = (kinds: string[], scene: "sky" | "room" = "sky") => ({ candidate: true, why: scene === "sky" ? "open sky" : "a room", scene, zone: { x0: 0, y0: 0, x1: 1, y1: 0.4 }, ideas: kinds.map((k) => ({ kind: k as any, title: k, event: `The ${k} happens in the background and is gone.`, sound: `the ${k}` })) });
test("Surprise me spreads the hooks across the run; picks are used where they fit, and nothing else in their place; their own idea is theirs", () => {
  const all = IDEAS(["explosion", "meteor", "rocket"]);
  assert.equal(chooseEvent({ mode: "surprise" }, all, [])!.kind, "explosion", "the writer's best fit comes first");
  assert.equal(chooseEvent({ mode: "surprise" }, all, ["explosion"])!.kind, "meteor");
  assert.equal(chooseEvent({ mode: "surprise" }, all, ["explosion", "meteor"])!.kind, "rocket");
  assert.equal(chooseEvent({ mode: "surprise" }, all, ["explosion", "meteor", "rocket"])!.kind, "explosion");
  assert.equal(chooseEvent({ mode: "surprise" }, IDEAS(["meteor", "rocket"]), ["meteor"])!.kind, "rocket", "only what fits this clip");
  assert.deepEqual([chooseEvent({ mode: "kind", kind: "rocket" }, all, [])!.kind, chooseEvent({ mode: "kind", kind: "rocket" }, all, [])!.swapped], ["rocket", false]);
  assert.equal(chooseEvent({ mode: "kind", kind: "rocket" }, IDEAS(["explosion", "meteor"]), []), null, "a pick that does not fit is never swapped for something they did not choose");
  assert.deepEqual(chooseEvent({ mode: "own", event: "Their own far event.", sound: "" }, all, []), { event: "Their own far event.", sound: "a distant rumble, far away", kind: "own", swapped: false });
  assert.equal(chooseEvent({ mode: "surprise" }, { ...all, ideas: [] }, []), null);
  // ideas kept before hooks had kinds: explosion, meteor, rocket, in the order written
  const old = { candidate: true, why: "open sky", scene: "sky" as const, zone: all.zone, ideas: all.ideas.map(({ kind, ...i }) => i) };
  assert.equal(chooseEvent({ mode: "kind", kind: "meteor" }, old, [])!.event, all.ideas[1].event);
});
test("the surprise follows the scene: an outdoor clip gets a sky hook, an indoor clip a room hook, never the other way round", () => {
  const sky = IDEAS(["explosion", "jetpack"]), room = IDEAS(["purple", "face", "sparks"], "room");
  // a run of five clips, outdoors and indoors mixed, on Surprise me
  const used: any[] = [];
  for (const clip of [sky, room, room, sky, room]) { const pick = chooseEvent({ mode: "surprise" }, clip, used)!; used.push(pick.kind); }
  assert.deepEqual(used, ["explosion", "purple", "face", "jetpack", "sparks"], "each clip gets a hook of its own scene, and no hook twice while another is unused");
  // even if the writer slipped a hook of the wrong scene in, it is not used
  assert.equal(chooseEvent({ mode: "surprise" }, IDEAS(["explosion"], "room"), []), null, "a sky hook is never put on a room");
  assert.equal(chooseEvent({ mode: "surprise" }, IDEAS(["purple", "meteor"], "sky"), [])!.kind, "meteor", "a room hook is never put under open sky");
  // several picks: each clip gets one of them that fits its scene, a different one from the clip before
  const picks = { mode: "kind" as const, kind: "purple" as const, kinds: ["purple", "explosion", "hands"] as any };
  assert.equal(chooseEvent(picks, sky, [])!.kind, "explosion");
  assert.equal(chooseEvent(picks, IDEAS(["hands", "purple"], "room"), ["explosion"])!.kind, "hands", "the writer's best fit among the picks");
  assert.equal(chooseEvent(picks, IDEAS(["hands", "purple"], "room"), ["explosion", "hands"])!.kind, "purple", "then the one not used yet");
  assert.equal(chooseEvent(picks, IDEAS(["face", "sparks"], "room"), []), null, "a room clip none of the picks fits gets no hook");
  // their own idea is a far event: only under open sky
  assert.equal(chooseEvent({ mode: "own", event: "Their own far event." }, room, []), null);
});
test("what the run page says when the hooks are over", () => {
  assert.equal(packWords([{ asset_id: "a", state: "made" }, { asset_id: "b", state: "made" }], 2), "2 hooks added.");
  assert.equal(packWords([{ asset_id: "a", state: "made" }, { asset_id: "b", state: "skipped" }, { asset_id: "c", state: "failed" }], 3), "1 hook added of the 3 asked for. 1 clip had nothing in the first 3 seconds a hook fits; 1 did not come out right. Only hooks that were made are charged.");
  assert.equal(packWords([{ asset_id: "a", state: "skipped" }, { asset_id: "b", state: "skipped" }], 1), "No hook could be added. 2 clips had nothing in the first 3 seconds a hook fits. Only hooks that were made are charged.");
});

// ---- the hand-over when the run is done --------------------------------------------------------------------
function fakeSb(o: { create?: { error?: any }; jobs?: any[] } = {}) {
  const log: any = { rpc: [] as any[], notes: [] as string[] };
  const sb: any = {
    rpc: async (fn: string, args: any) => { log.rpc.push({ fn, args }); return fn === "studio_create_job" ? (o.create?.error ? { data: null, error: o.create.error } : { data: { id: "pack1" }, error: null }) : { data: true, error: null }; },
    from: (name: string) => { const f: any[] = []; const q: any = { select: () => q, eq: (k: string, v: any) => { f.push([k, v]); return q; }, order: () => q, limit: () => q,
      update: (row: any) => { if (name === "studio_collections" && row.note) log.notes.push(row.note); return q; },
      maybeSingle: async () => ({ data: (o.jobs ?? []).find((j) => f.every(([k, v]) => !(k in j) || j[k] === v) && !j.options?.clip_hook_pack) ?? null, error: null }),
      then: (ok: any) => ok({ data: (o.jobs ?? []).filter((j) => j.options?.clip_hook_pack?.run === f.find(([k]) => k === "options->clip_hook_pack->>run")?.[1]), error: null }) }; return q; },
  };
  return { sb, log };
}
const RUNJOB = (hooks: any) => ({ id: RUN, user_id: UID, options: { hooks, source: { title: "Speed on the roof" } } });
const MADE = [{ rank: 2, asset_id: A(2), seconds: 31 }, { rank: 1, asset_id: A(1), seconds: 28 }, { rank: 3, asset_id: A(3), seconds: 4 }, { rank: 4, asset_id: A(4), seconds: 40 }];
test("when the run is done, one job is made for its hooks: best clips first, its own hold at the price that was shown", async () => {
  const { sb, log } = fakeSb();
  const r = await startRunHooks(sb, { env: ENV }, { job: RUNJOB({ count: 3, mode: "kind", kind: "meteor", per_hook: 90, hold: 270 }), made: MADE, collection_id: "c1" });
  assert.deepEqual(r, { started: true, job_id: "pack1" });
  const c = log.rpc[0]; assert.equal(c.fn, "studio_create_job"); assert.equal(c.args.p_tool, "instrument"); assert.equal(c.args.p_user, UID); assert.equal(c.args.p_credits, 270);
  const p = c.args.p_options.clip_hook_pack; assert.equal(c.args.p_options.endpoint, PACK_ENDPOINT);
  assert.deepEqual(p.clips, [A(1), A(2), A(4)], "by rank, and a clip under 5 seconds is left out");
  assert.deepEqual([p.run, p.count, p.mode, p.kind, p.per_hook, p.collection_id], [RUN, 3, "meteor" && "kind", "meteor", 90, "c1"]);
  assert.equal(c.args.p_options.cost_usd, 2.3829, "three hooks at our cost (3 x 0.7943), for the ledger");
});
test("a run without hooks, or with hooks switched off since, hands nothing over", async () => {
  const { sb, log } = fakeSb();
  assert.equal((await startRunHooks(sb, { env: ENV }, { job: RUNJOB(undefined), made: MADE, collection_id: "c1" })).started, false);
  assert.equal((await startRunHooks(sb, { env: {} }, { job: RUNJOB({ count: 1, mode: "surprise", per_hook: 90, hold: 90 }), made: MADE, collection_id: "c1" })).started, false);
  assert.equal(log.rpc.length, 0); assert.equal(log.notes.length, 0);
});
test("no credits left when the clips are done: no hooks, said on the run, nothing charged, and the run is not touched", async () => {
  const { sb, log } = fakeSb({ create: { error: { code: "P0001", message: "insufficient_credits" } } });
  const r = await startRunHooks(sb, { env: ENV }, { job: RUNJOB({ count: 1, mode: "surprise", per_hook: 90, hold: 90 }), made: MADE, collection_id: "c1" });
  assert.equal(r.started, false);
  assert.deepEqual(log.notes, ["No hooks were added: there were not enough credits left when the clips were done. Nothing was charged for them."]);
  const thrown = fakeSb(); thrown.sb.rpc = async () => { throw new Error("database away"); };
  assert.equal((await startRunHooks(thrown.sb, { env: ENV }, { job: RUNJOB({ count: 1, mode: "surprise", per_hook: 90, hold: 90 }), made: MADE, collection_id: "c1" })).started, false, "never throws into the run");
});

test("a picked hook that happens to a person: the look is asked about that hook and the job is told it touches someone", async () => {
  // (Dec 10 2026) the mark travels with the event from the run to the job, like a big hook's wider limit
  const { sb } = fakeSb(), { calls, hooks, deps } = packFakes({ sky: {} });
  const seen: Record<string, any> = { [A(1)]: IDEAS(["sparrow"], "room"), [A(2)]: IDEAS(["purple"], "room"), [A(3)]: { candidate: false, why: "open sky, and the pick is an indoor hook", scene: "sky", zone: null, ideas: [] } };
  const asked: any[] = [], made: any[] = [], make = deps.make;
  deps.ideas = async (_sb: any, _d: any, _u: string, id: string, opt: any) => { asked.push(opt.kinds); calls.looked.push(id); return seen[id]; };
  deps.kept = async () => null;
  deps.make = async (a: any, b: any, c: any) => { made.push([c.input.asset_id, c.input.scene, c.input.touch ?? null, c.input.wide ?? null]); return make(a, b, c); };
  const pack = { run: "", from: "page", collection_id: null, clips: [A(1), A(2), A(3)], count: 3, picks: { [A(1)]: "sparrow", [A(2)]: "purple", [A(3)]: "plane" } };
  assert.equal(await runClipHookPack(sb, deps, PACKJOB(pack), hooks), "done");
  assert.deepEqual(asked, [["sparrow"], ["purple"], ["plane"]]);
  assert.deepEqual(made, [[A(1), "room", true, null], [A(2), "room", null, null]], "only the hook that touches a person carries the mark; the outdoor clip gets none and is not charged");
  const items = calls.renew.filter((r: any) => r.items).at(-1).items;
  assert.deepEqual(items.map((i: any) => [i.state, i.kind ?? null]), [["made", "sparrow"], ["made", "purple"], ["skipped", null]]);
  assert.match(items[2].why, /the hook you picked does not fit this clip/);
});

// ---- the pack job --------------------------------------------------------------------------------------
function packFakes(o: { sky: Record<string, string[] | null>; make?: Record<string, "ok" | "rejected" | "refused" | "outage" | "engine_no"> }) {
  const calls: any = { looked: [] as string[], made: [] as any[], renew: [] as any[], fail: [] as any[] };
  const hooks = { renew: async (p: any) => { calls.renew.push(p); }, fail: async (code: string, retry: boolean, detail?: any) => { calls.fail.push({ code, retry, detail: String(detail?.message ?? detail ?? "") }); return retry ? "requeued" : "failed"; }, hf: async () => ({ status: 200, body: {} }) };
  const deps: any = { env: ENV, log: () => undefined,
    ideas: async (_sb: any, _d: any, _u: string, id: string, opt: any) => { assert.equal(opt.run, true, "a run's looks are not the person's ideas for the day"); calls.looked.push(id); const k = o.sky[id]; if (k === undefined) throw new ClipHookError("hook_cut", "This clip changes shot at 1.2 s."); return k ? IDEAS(k) : { candidate: false, why: "a room", zone: null, ideas: [] }; },
    load: async (_sb: any, _u: string, id: string) => ({ asset: { id }, project: { id: `p-${id}` }, title: `Clip ${id[0]}` }),
    make: async (_sb: any, _d: any, c: any) => { calls.made.push({ clip: c.input.asset_id, event: c.input.event, base: c.base, idem: c.idem }); await c.renew({ stage: "making", message: "Making the hook", attempt: 1, request: "r1" });
      const how = o.make?.[c.input.asset_id] ?? "ok";
      if (how === "rejected") throw new ClipHookError("hook_take_rejected", "The hook did not come out right twice.", 422);
      if (how === "refused") throw new ClipHookError("hook_engine_refused", "The engine refused this clip or this idea.", 422);
      if (how === "engine_no") throw new ClipHookError("hook_engine_twice", HOOK_ENGINE_TWICE, 422);
      if (how === "outage") throw new RecastError("recast_unreachable", "engine away", true);
      return { asset_id: `out-${c.input.asset_id[0]}`, output: { kind: "video", asset_id: `out-${c.input.asset_id[0]}`, source_asset: c.input.asset_id } }; } };
  return { calls, hooks, deps };
}
const PACKJOB = (pack: any, extra: any = {}) => ({ id: "pack1", user_id: UID, tool: "instrument", lease_token: "lease1", credits_reserved: pack.count * 90, attempts: 1, progress: {}, created_at: new Date().toISOString(),
  options: { clip_hook_pack: { run: RUN, collection_id: "c1", per_hook: 90, mode: "surprise", ...pack } }, ...extra });
const complete = (log: any) => log.rpc.find((r: any) => r.fn === "studio_complete")?.args;

test("the pack goes down the clips best first, skips the ones without sky, stops at the number asked, and charges for the hooks made", async () => {
  const { sb, log } = fakeSb(), { calls, hooks, deps } = packFakes({ sky: { [A(1)]: null, [A(2)]: ["explosion", "meteor", "rocket"], [A(3)]: ["explosion", "meteor", "rocket"], [A(4)]: ["explosion"] } });
  const out = await runClipHookPack(sb, deps, PACKJOB({ clips: [A(1), A(2), A(3), A(4)], count: 2 }), hooks);
  assert.equal(out, "done");
  assert.deepEqual(calls.looked, [A(1), A(2), A(3)], "the fourth clip is never looked at: the hooks asked for are placed");
  assert.deepEqual(calls.made.map((m: any) => m.clip), [A(2), A(3)]);
  assert.match(calls.made[0].event, /explosion/); assert.match(calls.made[1].event, /meteor/, "Surprise me does not repeat itself");
  assert.notEqual(calls.made[0].base, calls.made[1].base); assert.notEqual(calls.made[0].idem, calls.made[1].idem, "each clip has its own files and its own engine key");
  const done = complete(log); assert.equal(done.p_credits_charged, 180); assert.deepEqual(done.p_outputs.map((x: any) => [x.index, x.asset_id]), [[1, "out-2"], [2, "out-3"]]);
  const last = calls.renew.filter((r: any) => r.items).at(-1);
  assert.deepEqual(last.items.map((i: any) => [i.asset_id, i.state]), [[A(1), "skipped"], [A(2), "made"], [A(3), "made"]]);
  assert.equal(calls.fail.length, 0);
});
test("a mixed run on Surprise me: the writer says outdoors or indoors per clip and each clip gets a hook of its own scene", async () => {
  const { sb, log } = fakeSb(), { calls, hooks, deps } = packFakes({ sky: {} });
  const seen: Record<string, any> = { [A(1)]: IDEAS(["explosion", "jetpack"]), [A(2)]: IDEAS(["purple", "face"], "room"), [A(3)]: { candidate: false, why: "gameplay", scene: null, zone: null, ideas: [] }, [A(4)]: IDEAS(["face", "purple"], "room") };
  const asked: any[] = [], scenes: any[] = [], make = deps.make;
  deps.ideas = async (_sb: any, _d: any, _u: string, id: string, opt: any) => { asked.push(opt.kinds); calls.looked.push(id); return seen[id]; };
  deps.make = async (a: any, b: any, c: any) => { scenes.push([c.input.asset_id, c.input.scene]); return make(a, b, c); };
  assert.equal(await runClipHookPack(sb, deps, PACKJOB({ clips: [A(1), A(2), A(3), A(4)], count: 3 }), hooks), "done");
  assert.deepEqual(asked, [undefined, undefined, undefined, undefined], "Surprise me lets the writer choose from every hook that can be made");
  assert.deepEqual(scenes, [[A(1), "sky"], [A(2), "room"], [A(4), "room"]], "the scene goes with the event to the engine and the finishing");
  const items = calls.renew.filter((r: any) => r.items).at(-1).items;
  assert.deepEqual(items.map((i: any) => [i.state, i.kind ?? null, i.scene ?? null]), [["made", "explosion", "sky"], ["made", "purple", "room"], ["skipped", null, null], ["made", "face", "room"]]);
  assert.match(items[2].why, /no open sky, no steady room/);
  assert.equal(complete(log).p_credits_charged, 270);
});
test("a run with picks: the writer is asked about the picks only, and a clip none of them fits is skipped, not given something else", async () => {
  const { sb, log } = fakeSb(), { calls, hooks, deps } = packFakes({ sky: {} });
  const asked: any[] = [];
  const seen: Record<string, any> = { [A(1)]: { candidate: false, why: "open sky, but only room hooks were picked", scene: null, zone: null, ideas: [] }, [A(2)]: IDEAS(["hands"], "room") };
  deps.ideas = async (_sb: any, _d: any, _u: string, id: string, opt: any) => { asked.push(opt.kinds); calls.looked.push(id); return seen[id]; };
  assert.equal(await runClipHookPack(sb, deps, PACKJOB({ clips: [A(1), A(2)], count: 2, mode: "kind", kind: "purple", kinds: ["purple", "hands"] }), hooks), "done");
  assert.deepEqual(asked, [["purple", "hands"], ["purple", "hands"]]);
  const items = calls.renew.filter((r: any) => r.items).at(-1).items;
  assert.deepEqual(items.map((i: any) => [i.state, i.kind ?? null]), [["skipped", null], ["made", "hands"]]);
  assert.match(items[0].why, /none of the hooks you picked fits this clip/);
  assert.equal(complete(log).p_credits_charged, 90, "one hook made, one charged");
});
test("a clip that cannot take a hook (a cut, too short) is skipped with its reason and costs the person nothing", async () => {
  const { sb, log } = fakeSb(), { calls, hooks, deps } = packFakes({ sky: { [A(2)]: ["meteor"] } }); // A(1) is unknown to the look: it throws the plain reason
  await runClipHookPack(sb, deps, PACKJOB({ clips: [A(1), A(2)], count: 1 }), hooks);
  const items = calls.renew.filter((r: any) => r.items).at(-1).items;
  assert.deepEqual([items[0].state, items[0].why], ["skipped", "This clip changes shot at 1.2 s."]); assert.equal(complete(log).p_credits_charged, 90);
});
test("no clip with sky: the pack stops after twice the hooks asked plus two looks, fails with the reason, and everything goes back", async () => {
  const clips = [1, 2, 3, 4, 5, 6, 7].map(A), { sb, log } = fakeSb(), { calls, hooks, deps } = packFakes({ sky: Object.fromEntries(clips.map((c) => [c, null])) });
  const out = await runClipHookPack(sb, deps, PACKJOB({ clips, count: 1 }), hooks);
  assert.equal(maxLooks(1), 4); assert.equal(calls.looked.length, 4, "each look is ours to pay");
  assert.equal(out, "failed"); assert.deepEqual([calls.fail[0].code, calls.fail[0].retry], ["hook_none_made", false]); assert.match(calls.fail[0].detail, /No hook could be added/);
  assert.equal(complete(log), undefined, "nothing is charged");
});
test("a hook that does not come out is marked failed, the pack moves on, and only the hooks made are charged", async () => {
  const sky = { [A(1)]: ["explosion"], [A(2)]: ["explosion"], [A(3)]: ["explosion"] };
  const { sb, log } = fakeSb(), { calls, hooks, deps } = packFakes({ sky, make: { [A(1)]: "rejected", [A(2)]: "refused" } });
  await runClipHookPack(sb, deps, PACKJOB({ clips: [A(1), A(2), A(3)], count: 2 }), hooks);
  const items = calls.renew.filter((r: any) => r.items).at(-1).items;
  assert.deepEqual(items.map((i: any) => i.state), ["failed", "failed", "made"]); assert.equal(complete(log).p_credits_charged, 90, "one made of two asked: one charged");
});
test("a restart picks the clip in hand up where it was: no second look, the same engine request", async () => {
  const { sb, log } = fakeSb(), { calls, hooks, deps } = packFakes({ sky: { [A(3)]: ["rocket"] } });
  const input = { asset_id: A(2), project_id: "p", event: "Far away, the meteor happens behind the towers and is gone.", sound: "s", zone: null, title: "Clip 2", from_ideas: true };
  const job = PACKJOB({ clips: [A(1), A(2), A(3)], count: 2 }, { attempts: 2, progress: { looks: 2, items: [{ asset_id: A(1), state: "made", kind: "explosion", out: "out-1", output: { asset_id: "out-1" } }], cur: { asset_id: A(2), input, kind: "meteor", attempt: 1, request: "r-kept" } } });
  let seen: any = null; const make0 = deps.make; deps.make = async (s: any, d: any, c: any) => { seen = { ...c.st }; return make0(s, d, c); };
  await runClipHookPack(sb, deps, job, hooks);
  assert.deepEqual(calls.looked, [], "the first is settled, the second is in hand, and with it the two asked for are placed");
  assert.equal(seen.request, "r-kept"); assert.deepEqual(calls.made.map((m: any) => m.clip), [A(2)]);
  assert.equal(complete(log).p_credits_charged, 180); assert.deepEqual(complete(log).p_outputs.map((x: any) => x.asset_id), ["out-1", "out-2"]);
});
test("an outage sends the whole pack back to the queue; on its last try the hooks already made are charged and the rest goes back", async () => {
  const sky = { [A(1)]: ["explosion"], [A(2)]: ["meteor"] };
  const first = packFakes({ sky, make: { [A(2)]: "outage" } }), a = fakeSb();
  assert.equal(await runClipHookPack(a.sb, first.deps, PACKJOB({ clips: [A(1), A(2)], count: 2 }), first.hooks), "requeued");
  assert.deepEqual([first.calls.fail[0].code, first.calls.fail[0].retry], ["recast_unreachable", true]); assert.equal(complete(a.log), undefined);
  const last = packFakes({ sky, make: { [A(2)]: "outage" } }), b = fakeSb();
  assert.equal(await runClipHookPack(b.sb, last.deps, PACKJOB({ clips: [A(1), A(2)], count: 2 }, { attempts: 3 }), last.hooks), "done");
  assert.equal(complete(b.log).p_credits_charged, 90); assert.equal(last.calls.fail.length, 0);
});

// ---- what the run page is told ---------------------------------------------------------------------------
test("the run page: nothing asked, waiting for the clips, being made, and over with each clip's outcome", async () => {
  const run = (status: string, hooks?: any) => ({ id: RUN, user_id: UID, status, options: { ...(hooks ? { hooks } : {}) } });
  const asked = { count: 2, mode: "surprise", per_hook: 90, hold: 180 };
  assert.equal((await runHooksStatus(fakeSb({ jobs: [run("done")] }).sb, UID, RUN)).state, "none");
  assert.deepEqual([(await runHooksStatus(fakeSb({ jobs: [run("running", asked)] }).sb, UID, RUN)).state, (await runHooksStatus(fakeSb({ jobs: [run("running", asked)] }).sb, UID, RUN)).asked], ["waiting", 2]);
  const pack = (status: string, progress: any, charged: number | null = null) => ({ id: "pack1", user_id: UID, tool: "instrument", status, progress, credits_charged: charged, options: { clip_hook_pack: { run: RUN } } });
  const making = await runHooksStatus(fakeSb({ jobs: [run("done", asked), pack("running", { message: "Making the hook · hook 1 of 2", items: [{ asset_id: A(1), state: "skipped", why: "no open sky" }] })] }).sb, UID, RUN);
  assert.deepEqual([making.state, making.message, making.made], ["making", "Making the hook · hook 1 of 2", 0]);
  const over = await runHooksStatus(fakeSb({ jobs: [run("done", asked), pack("done", { items: [{ asset_id: A(1), state: "skipped", why: "no open sky" }, { asset_id: A(2), state: "made", out: "out-2", output: { secret: 1 } }] }, 90)] }).sb, UID, RUN);
  assert.deepEqual([over.state, over.made, (over as any).charged], ["done", 1, 90]); assert.match(over.message!, /1 hook added of the 2 asked for/); assert.equal((over.items[1] as any).output, undefined, "only what the page needs");
  await assert.rejects(runHooksStatus(fakeSb().sb, UID, "nope"), (e: any) => e.code === "hook_bad_request");
});

// ---- started by the person on the Viral Hook page: chosen clips, a hook per clip (Dec 7 2026) ---------------------
test("a job from the page: every chosen clip is tried, each with the hook picked for it; a pick that does not fit is skipped and not charged", async () => {
  const { sb, log } = fakeSb(), { calls, hooks, deps } = packFakes({ sky: {} });
  const asked: any[] = [], made: any[] = [], make = deps.make;
  const seen: Record<string, any> = { [A(1)]: IDEAS(["meteor"]), [A(2)]: IDEAS(["purple", "dust"], "room"), [A(3)]: { candidate: false, why: "a room, and the pick is a sky hook", scene: null, zone: null, ideas: [] }, [A(4)]: IDEAS(["explosion", "rocket"]) };
  deps.ideas = async (_sb: any, _d: any, _u: string, id: string, opt: any) => { assert.equal(opt.run, true); asked.push(opt.kinds); calls.looked.push(id); return seen[id]; };
  deps.make = async (a: any, b: any, c: any) => { made.push([c.input.asset_id, c.input.event, c.input.scene]); return make(a, b, c); };
  // the page showed a look for clips 1 and 3: clip 1's holds its pick (meteor, with the words shown); clip 3's does not hold "rocket"
  const shownLook: Record<string, any> = { [A(1)]: { ...IDEAS(["explosion", "meteor"]), ideas: [{ kind: "explosion", title: "x", event: "An explosion far away.", sound: "boom" }, { kind: "meteor", title: "m", event: "The meteor exactly as the page showed it.", sound: "whoosh" }] }, [A(3)]: IDEAS(["purple"], "room") };
  const keptAsked: string[] = []; deps.kept = async (_sb: any, _d: any, _u: string, id: string) => { keptAsked.push(id); return shownLook[id] ?? null; };
  const pack = { run: "", from: "page", collection_id: null, clips: [A(1), A(2), A(3), A(4)], count: 4, picks: { [A(1)]: "meteor", [A(3)]: "rocket" } };
  assert.equal(await runClipHookPack(sb, deps, PACKJOB(pack), hooks), "done");
  assert.deepEqual(keptAsked, [A(1), A(3)], "only picked clips have a look to reuse");
  assert.deepEqual(asked, [undefined, ["rocket"], undefined], "clip 1 is not looked at again; clip 3's pick was not in what the page saw, so it is looked at for that pick; the others for whatever fits");
  assert.equal(made[0][1], "The meteor exactly as the page showed it.", "the event made is the one the person was shown");
  assert.deepEqual(made.map((m) => [m[0], m[2]]), [[A(1), "sky"], [A(2), "room"], [A(4), "sky"]]);
  assert.equal(calls.renew.filter((r: any) => r.looks != null).at(-1).looks, 3, "a reused look is not counted as a look");
  const items = calls.renew.filter((r: any) => r.items).at(-1).items;
  assert.deepEqual(items.map((i: any) => [i.asset_id, i.state, i.kind ?? null]), [[A(1), "made", "meteor"], [A(2), "made", "purple"], [A(3), "skipped", null], [A(4), "made", "explosion"]]);
  assert.match(items[2].why, /the hook you picked does not fit this clip/);
  assert.equal(complete(log).p_credits_charged, 270, "three made, three charged; the fourth's hold goes back");
  assert.equal(calls.fail.length, 0);
});
test("a job from the page with a clip's own words: made as typed on an outdoor clip, left out and not charged on an indoor one", async () => {
  // owner, Dec 8 2026: "what happened to the option to make their own hook" (it was left on the Find clips form)
  const { sb, log } = fakeSb(), { calls, hooks, deps } = packFakes({ sky: {} });
  const asked: string[] = [], made: any[] = [], make = deps.make;
  const seen: Record<string, any> = { [A(2)]: IDEAS(["purple"], "room"), [A(3)]: { candidate: false, why: "the camera pans", scene: null, zone: null, ideas: [] }, [A(4)]: IDEAS(["explosion"]) };
  deps.ideas = async (_sb: any, _d: any, _u: string, id: string, opt: any) => { assert.equal(opt.run, true); assert.equal(opt.kinds, undefined, "their own words: the writer is not asked about any pick"); asked.push(id); return seen[id]; };
  deps.make = async (a: any, b: any, c: any) => { made.push([c.input.asset_id, c.input.event, c.input.sound, c.input.from_ideas, c.input.scene]); return make(a, b, c); };
  // the page looked at clip 1 (outdoors): that look gives the sky zone, and is not paid for again
  deps.kept = async (_sb: any, _d: any, _u: string, id: string) => (id === A(1) ? IDEAS(["meteor"]) : null);
  const own = (n: number) => ({ event: `A hot-air balloon shaped like a duck rises far away, take ${n}.`, sound: "a far whoosh" });
  const pack = { run: "", from: "page", collection_id: null, clips: [A(1), A(2), A(3), A(4)], count: 4, mode: "surprise", events: { [A(1)]: own(1), [A(2)]: own(2), [A(3)]: { event: own(3).event, sound: "" } }, picks: { [A(1)]: "meteor" } };
  assert.equal(await runClipHookPack(sb, deps, PACKJOB(pack), hooks), "done");
  assert.deepEqual(asked, [A(2), A(3), A(4)], "clip 1 is not looked at again");
  assert.deepEqual(made, [[A(1), own(1).event, "a far whoosh", false, "sky"], [A(4), made[1]?.[1], made[1]?.[2], true, "sky"]], "their words as typed, not one of ours; own words win over a pick for the same clip");
  const items = calls.renew.filter((r: any) => r.items).at(-1).items;
  assert.deepEqual(items.map((i: any) => [i.asset_id, i.state, i.kind ?? null]), [[A(1), "made", "own"], [A(2), "skipped", null], [A(3), "skipped", null], [A(4), "made", "explosion"]]);
  assert.equal(items[1].why, OWN_NEEDS_SKY); assert.match(items[2].why, /needs open sky in the first 3 seconds/);
  assert.equal(complete(log).p_credits_charged, 180, "two made, two charged");
});
test("every outcome carries its clip's name: a hook that failed after the clip was read, and a clip left out before it was", async () => {
  // Dec 8 2026, the first real job from the page: the failed clip read "A clip" on the result list
  const { sb } = fakeSb(), { calls, hooks, deps } = packFakes({ sky: { [A(2)]: ["explosion"], [A(3)]: null, [A(4)]: ["meteor"] }, make: { [A(2)]: "rejected" } }); // A(1): the look throws (a cut)
  const asked: string[] = []; deps.name = async (_sb: any, _u: string, id: string) => { asked.push(id); return id === A(3) ? undefined : `Named ${id[0]}`; };
  await runClipHookPack(sb, deps, PACKJOB({ run: "", from: "page", collection_id: null, clips: [A(1), A(2), A(3), A(4)], count: 4 }), hooks);
  const items = calls.renew.filter((r: any) => r.items).at(-1).items;
  assert.deepEqual(items.map((i: any) => [i.state, i.title ?? null]), [["skipped", "Named 1"], ["failed", "Clip 2"], ["skipped", null], ["made", "Clip 4"]]);
  assert.deepEqual(asked, [A(1), A(3)], "asked only for a clip that was never read; no name is no name, never a failure");
  // the read itself: the clip's own title, and a failing read is no name
  const one = (data: any, boom = false): any => ({ from: () => { const q: any = { select: () => q, eq: () => q, maybeSingle: async () => { if (boom) throw new Error("db away"); return { data, error: null }; } }; return q; } });
  assert.equal(await nameOfClip(one({ name: "a.mp4", title: "Speed hears a voice" }), UID, A(1)), "Speed hears a voice");
  assert.equal(await nameOfClip(one({ name: "speed-voice.mp4", title: null }), UID, A(1)), "speed-voice");
  assert.equal(await nameOfClip(one(null), UID, A(1)), undefined); assert.equal(await nameOfClip(one(null, true), UID, A(1)), undefined);
});
test("a clip the engine failed twice: its outcome says so plainly, and the next clip is hook 2 of 2", async () => {
  // Dec 8 2026, the third real job from the page: after the first clip failed, the second read "hook 1 of 2"
  const { sb, log } = fakeSb(), { calls, hooks, deps } = packFakes({ sky: { [A(1)]: ["explosion"], [A(2)]: ["meteor"] }, make: { [A(1)]: "engine_no" } });
  assert.equal(await runClipHookPack(sb, deps, PACKJOB({ run: "", from: "page", collection_id: null, clips: [A(1), A(2)], count: 2 }), hooks), "done");
  const items = calls.renew.filter((r: any) => r.items).at(-1).items;
  assert.deepEqual(items.map((i: any) => [i.state, i.why ?? null]), [["failed", HOOK_ENGINE_TWICE], ["made", null]]);
  const said = calls.renew.map((r: any) => r.message).filter(Boolean);
  assert.ok(said.includes("Making the hook · hook 1 of 2") && said.includes("Looking at the clip · hook 2 of 2") && said.includes("Making the hook · hook 2 of 2"), JSON.stringify(said));
  assert.equal(complete(log).p_credits_charged, 90, "only the hook that was made");
  // a run (spare clips) still counts the hooks made: after a skipped clip the next one is still hook 1
  const r = packFakes({ sky: { [A(1)]: null, [A(2)]: ["meteor"] } });
  await runClipHookPack(fakeSb().sb, r.deps, PACKJOB({ clips: [A(1), A(2)], count: 1 }), r.hooks);
  assert.ok(r.calls.renew.map((q: any) => q.message).includes("Making the hook · hook 1 of 1"));
});
test("a job from the page with nothing to go on is refused as incomplete; a run's job still needs its run", async () => {
  const { sb } = fakeSb(), a = packFakes({ sky: {} }), b = packFakes({ sky: {} });
  assert.equal(await runClipHookPack(sb, a.deps, PACKJOB({ run: "", from: "page", clips: [], count: 0 }), a.hooks), "failed");
  assert.equal(a.calls.fail[0].code, "hook_bad_request");
  assert.equal(await runClipHookPack(sb, b.deps, PACKJOB({ run: "", clips: [A(1)], count: 1 }), b.hooks), "failed");
  assert.equal(b.calls.fail[0].code, "hook_bad_request"); assert.equal(b.calls.looked.length, 0);
});
