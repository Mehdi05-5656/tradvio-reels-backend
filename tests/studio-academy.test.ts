import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { ACADEMY_IDS, MORE_RUNS, STEPS, academyOfRun, progressFrom, registerAcademy } from "../src/studio-academy.js";

const U = "00000000-0000-4000-8000-0000000000a1";

test("a run belongs to the academy whose tool made it", () => {
  assert.equal(academyOfRun({ id: "1", tool: "clips" }), "clipping");
  assert.equal(academyOfRun({ id: "2", tool: "longform" }), "films");
  assert.equal(academyOfRun({ id: "3", tool: "kage_motion", story: "{}" }), "faceless");
  assert.equal(academyOfRun({ id: "4", tool: "kage_motion", motivation: "{}" }), "motivation");
  assert.equal(academyOfRun({ id: "5", tool: "kage_motion" }), null, "a Kage remix is no academy's");
  assert.equal(academyOfRun({ id: "6", tool: "instrument", shop: "{}" }), "tiktok-shop");
  assert.equal(academyOfRun({ id: "7", tool: "instrument", endpoint: "clone8/shorts" }), "ai-shorts");
  assert.equal(academyOfRun({ id: "8", tool: "instrument", endpoint: "clone8/shorts", show: "s1" }), "cartoon");
  assert.equal(academyOfRun({ id: "9", tool: "instrument", endpoint: "clone8/ad" }), null);
});

test("every academy has four Clone8 steps; only Clone8 things tick themselves", () => {
  for (const a of ACADEMY_IDS) { assert.equal(STEPS[a].length, 4, a); assert.deepEqual([STEPS[a][0].id, STEPS[a][1].id, STEPS[a][3].id], ["make", "post", "more"], a); }
  assert.equal(STEPS.clipping[2].auto, null, "tracking is ticked by hand");
  assert.equal(STEPS["tiktok-shop"][2].auto, null, "the winner is the person's own mark (no Shop sales data)");
  assert.equal(STEPS["ai-shorts"][2].auto, "creator");
});

test("progress: runs tick make and more, a sent post of that tool's run ticks post, joining ticks earn, hand ticks add", () => {
  const shorts = Array.from({ length: MORE_RUNS }, (_, i) => ({ id: `s${i}`, tool: "instrument", endpoint: "clone8/shorts" }));
  const p = progressFrom({ runs: [...shorts, { id: "c1", tool: "clips" }], postedJobIds: ["s2", "nope"], creator: true, ticks: [{ academy: "clipping", step: "track" }, { academy: "clipping", step: "made-up" }, { academy: "nope", step: "make" }] });
  assert.deepEqual(p["ai-shorts"], { done: ["make", "post", "earn", "more"], auto: ["make", "post", "earn", "more"] });
  assert.deepEqual(p.clipping, { done: ["make", "track"], auto: ["make"] }, "a clip not posted from Clone8 leaves post open");
  assert.deepEqual(p.faceless, { done: ["earn"], auto: ["earn"] }, "the Creator Program is one membership for every views academy");
  assert.deepEqual(p.films, { done: [], auto: [] });
  assert.deepEqual(progressFrom({ runs: shorts.slice(0, MORE_RUNS - 1), postedJobIds: [], creator: false, ticks: [] })["ai-shorts"].done, ["make"]);
});

// a small fake of the parts of Supabase the routes use
function fakeSb(tables: Record<string, any[]>, missing: string[] = []) {
  return {
    from(table: string) {
      const filters: ((r: any) => boolean)[] = []; let op: any = null, maybe = false;
      const q: any = {
        select() { return q; }, order() { return q; }, limit() { return q; }, maybeSingle() { maybe = true; return q; },
        eq(k: string, v: any) { filters.push((r) => r[k] === v); return q; }, in(k: string, v: any[]) { filters.push((r) => v.includes(r[k])); return q; },
        upsert(v: any) { op = { kind: "upsert", v }; return q; }, delete() { op = { kind: "delete" }; return q; },
        then(res: any, rej: any) {
          if (missing.includes(table)) return Promise.resolve({ data: null, error: { message: `relation "public.${table}" does not exist` } }).then(res, rej);
          const rows = (tables[table] ??= []);
          if (op?.kind === "upsert") { if (!rows.some((r) => r.user_id === op.v.user_id && r.academy === op.v.academy && r.step === op.v.step)) rows.push(op.v); return Promise.resolve({ data: null, error: null }).then(res, rej); }
          if (op?.kind === "delete") { tables[table] = rows.filter((r) => !filters.every((f) => f(r))); return Promise.resolve({ data: null, error: null }).then(res, rej); }
          const out = rows.filter((r) => filters.every((f) => f(r)));
          return Promise.resolve({ data: maybe ? out[0] ?? null : out, error: null }).then(res, rej);
        },
      };
      return q;
    },
  } as any;
}
async function serve(sb: any, env: Record<string, string>, admin = false, user: string | null = U) {
  const app = express(); app.use(express.json());
  app.use((req: any, _res, next) => { req.auth = user ? { user_id: user, email: "x@synthetic.invalid" } : null; next(); });
  registerAcademy(app, () => sb, { env, admin: async () => admin });
  const server = app.listen(0); const port = (server.address() as any).port;
  const call = async (method: string, body?: any) => { const r = await fetch(`http://127.0.0.1:${port}/api/studio/academy/progress`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json() }; };
  return { call, close: () => server.close() };
}
const OPEN = { STUDIO_ACADEMY_ENABLED: "true", STUDIO_ACADEMY_OPEN: "true" };

test("routes: off = not found; admins only while enabled; open to everyone signed in; hand ticks save and clear", async () => {
  const tables = { studio_jobs: [{ id: "j1", user_id: U, status: "done", tool: "clips" }], studio_social_posts: [], studio_creator_members: [], studio_academy_progress: [] as any[] };
  let s = await serve(fakeSb(tables), {});
  assert.equal((await s.call("GET")).status, 404); s.close();
  s = await serve(fakeSb(tables), { STUDIO_ACADEMY_ENABLED: "true" });
  assert.equal((await s.call("GET")).status, 404, "enabled only: not for a customer"); s.close();
  s = await serve(fakeSb(tables), { STUDIO_ACADEMY_ENABLED: "true" }, true);
  assert.equal((await s.call("GET")).status, 200, "enabled only: an admin sees it"); s.close();
  s = await serve(fakeSb(tables), OPEN, false, null);
  assert.equal((await s.call("GET")).status, 401, "signed out: nothing to save"); s.close();
  s = await serve(fakeSb(tables), OPEN);
  const g = await s.call("GET");
  assert.equal(g.status, 200); assert.equal(g.body.saved, true); assert.deepEqual(g.body.academies.clipping.done, ["make"]);
  assert.equal((await s.call("POST", { academy: "clipping", step: "nope" })).status, 400);
  const t = await s.call("POST", { academy: "clipping", step: "track", done: true });
  assert.deepEqual(t.body.academies.clipping.done, ["make", "track"]);
  const c = await s.call("POST", { academy: "clipping", step: "track", done: false });
  assert.deepEqual(c.body.academies.clipping.done, ["make"]); s.close();
});

test("routes: before the migration, progress still reads (automatic ticks) and a hand tick says it cannot be saved yet", async () => {
  const tables = { studio_jobs: [{ id: "j1", user_id: U, status: "done", tool: "longform" }], studio_social_posts: [{ user_id: U, job_id: "j1", status: "posted" }], studio_creator_members: [] };
  const s = await serve(fakeSb(tables, ["studio_academy_progress"]), OPEN);
  const g = await s.call("GET");
  assert.equal(g.status, 200); assert.equal(g.body.saved, false); assert.deepEqual(g.body.academies.films.done, ["make", "post"]);
  assert.equal((await s.call("POST", { academy: "films", step: "track" })).status, 503); s.close();
});
