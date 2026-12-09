import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { writeFileSync } from "node:fs";
import { cleanDirections, cleanSteps, guideAss, guideSound, registerUgcSkills, skillUgcView, wav } from "../src/studio-ugc-skills.js";
import { hookCheck, quoteUgc, runUgcJob, UgcError } from "../src/studio-ugc.js";
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { resetCutGate } from "../src/studio-capacity.js";
import { resolveTemplate, stepFrames, templateFromRow, UGC_TEMPLATES, type SkillTemplateRow } from "../src/studio-ugc-templates.js";
import { lineUp, SYNC_RATE } from "../src/ugc-sync.js";
import { TALK_RULES } from "../src/ugc-talk.js";

const OWNER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", CREATOR = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", STRANGER = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const SKILL = "11111111-1111-4111-8111-111111111111", T1 = "22222222-2222-4222-8222-222222222222";
const HOOK = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", BODY = "cccccccc-cccc-4ccc-8ccc-cccccccccccc", EX = "dddddddd-dddd-4ddd-8ddd-dddddddddddd", SCREEN = "99999999-9999-4999-8999-999999999999";
const ON = { STUDIO_UGC_ENABLED: "true" };

const row = (o: Partial<SkillTemplateRow> = {}): SkillTemplateRow => ({
  id: T1, skill_id: SKILL, name: "Clipping, stopwatch", line: "", layout: "stopwatch", state: "live", position: 0,
  example_key: `ugc/skills/${T1}/example.mp4`, example_poster_key: null, example_seconds: 30.8, hook_seconds: 4.37,
  screen_key: `ugc/skills/${T1}/screen.mp4`, guide_key: `ugc/skills/${T1}/guide.mp4`, body_frames: 793,
  steps: [{ name: "Step 1", at: 0 }, { name: "Step 2", at: 3 }, { name: "Ending|comment CLIPS", at: 23.7 }],
  directions: [{ id: "d1", line: "Sit at a desk", more: null, at: 2, pic_key: null, must: false }, { id: "d2", line: "Type when it types", more: "Play the guide", at: 13, pic_key: "p.jpg", must: true }],
  reference_hooks: ["How to make $5k-10k / month clipping streams"], ...o,
});

// ------------------------------------------------------------------ a small in-memory database
function db(seed: Record<string, any[]>) {
  const t: Record<string, any[]> = JSON.parse(JSON.stringify(seed)), rpc: any[] = [], uploads: any[] = [];
  const table = (name: string) => (t[name] ??= []);
  const sb: any = {
    rpc: async (name: string, args: any) => {
      rpc.push({ name, args });
      if (name === "studio_create_skill_job") {
        const s = table("studio_skills").find((x) => x.id === args.p_skill);
        const member = table("studio_skill_members").some((m) => m.skill_id === args.p_skill && m.user_id === args.p_user && m.status === "active");
        if (!s) return { data: null, error: { message: "skill_not_found" } };
        if (s.user_id !== args.p_user && !member) return { data: null, error: { message: "not_a_member" } };
        if ((seed as any).__owner_credits === 0 && s.user_id !== args.p_user) return { data: null, error: { message: "owner_out_of_credits" } };
        const j = { id: "job-1", user_id: args.p_user, tool: "ugc_video", options: args.p_options, credits_reserved: args.p_credits, payer_id: s.user_id === args.p_user ? null : s.user_id };
        table("studio_jobs").push(j); return { data: j, error: null };
      }
      return { data: true, error: null };
    },
    from: (name: string) => {
      let rows = table(name), op: "select" | "update" | "insert" | "upsert" = "select", patch: any = null, head = false, filters: Array<(r: any) => boolean> = [];
      const q: any = {
        select: (_c?: string, o?: any) => { if (o?.head) head = true; return q; },
        eq: (k: string, v: any) => { filters.push((r) => r[k] === v); return q; },
        neq: (k: string, v: any) => { filters.push((r) => r[k] !== v); return q; },
        in: (k: string, v: any[]) => { filters.push((r) => v.includes(r[k])); return q; },
        gte: (k: string, v: any) => { filters.push((r) => r[k] >= v); return q; },
        contains: (k: string, v: any) => { filters.push((r) => Object.entries(v).every(([a, b]) => r[k]?.[a] === b)); return q; },
        order: () => q, limit: () => q,
        update: (p: any) => { op = "update"; patch = p; return q; },
        insert: (p: any) => { op = "insert"; patch = p; return q; },
        upsert: (p: any) => { op = "upsert"; patch = p; return q; },
        maybeSingle: async () => { const r = await q; return { data: r.data?.[0] ?? null, error: r.error }; },
        single: async () => { const r = await q; return { data: r.data?.[0] ?? null, error: r.error }; },
        then: (res: any, rej: any) => {
          try {
            const hit = () => rows.filter((r) => filters.every((f) => f(r)));
            let data: any[];
            if (op === "insert") { const list = Array.isArray(patch) ? patch : [patch]; list.forEach((p: any) => rows.push({ id: p.id ?? `id-${rows.length + 1}`, ...p })); data = list; }
            else if (op === "upsert") { const key = name === "studio_skill_members" ? (r: any) => r.skill_id === patch.skill_id && r.user_id === patch.user_id : (r: any) => r.id === patch.id; const i = rows.findIndex(key); if (i >= 0) rows[i] = { ...rows[i], ...patch }; else rows.push({ ...patch }); data = [rows.find(key)]; }
            else if (op === "update") { data = hit(); data.forEach((r) => Object.assign(r, patch)); }
            else data = hit();
            return Promise.resolve(head ? { count: data.length, data: null, error: null } : { data, error: null }).then(res, rej);
          } catch (e) { return Promise.reject(e).then(res, rej); }
        },
      };
      return q;
    },
    storage: { from: (bucket: string) => ({
      createSignedUrl: async (key: string) => ({ data: { signedUrl: `https://signed.example/${bucket}/${key}` }, error: null }),
      createSignedUrls: async (keys: string[]) => ({ data: keys.map((k) => ({ path: k, signedUrl: `https://signed.example/${bucket}/${k}` })), error: null }),
      download: async (key: string) => { const u = [...uploads].reverse().find((x) => x.key === key && x.body); return u ? { data: { text: async () => u.body }, error: null } : { data: null, error: { message: "none" } }; },
      upload: async (key: string, body: Buffer, opt: any) => { uploads.push({ bucket, key, bytes: body.length, type: opt?.contentType, ...(key.includes("/ugc/talk/") ? { body: body.toString() } : {}) }); return { data: {}, error: null }; },
    }) },
  };
  return { sb, t, rpc, uploads };
}
const seed = (extra: Record<string, any[]> = {}) => ({
  studio_skills: [{ id: SKILL, slug: "clone8-clipping", user_id: OWNER, author_name: "Mehdi", state: "live", visibility: "private", ugc_payer: "owner", ugc_cap: 300 }],
  studio_skill_templates: [row()], studio_skill_members: [], studio_skill_invites: [], studio_jobs: [],
  studio_assets: [
    { id: HOOK, user_id: CREATOR, kind: "video", name: "hook.mov", object_key: `${CREATOR}/hook.mov`, status: "ready", probe: { duration: 6.2, width: 1920, height: 1080 } },
    { id: BODY, user_id: CREATOR, kind: "video", name: "body.mov", object_key: `${CREATOR}/body.mov`, status: "ready", probe: { duration: 42, width: 1920, height: 1080 } },
    { id: EX, user_id: OWNER, kind: "video", name: "example.mp4", object_key: `${OWNER}/ex.mp4`, status: "ready", probe: { duration: 31 } },
    { id: SCREEN, user_id: OWNER, kind: "video", name: "screen.mov", object_key: `${OWNER}/sc.mov`, status: "ready", probe: { duration: 120 } },
  ],
  ...extra,
});

// ------------------------------------------------------------------ the template from its row
test("a skill's template: steps become label frames, directions with a moment in the body become the guide's cues", () => {
  assert.deepEqual(stepFrames([{ name: "a", at: 0 }, { name: "b", at: 3 }], 793), [0, 90, 793]);
  assert.deepEqual(stepFrames([{ name: "b", at: 3 }, { name: "a", at: 3 }], 600), [0, 90, 600], "a first label always starts at 0; two on one frame count once");
  const t = templateFromRow(row())!;
  assert.equal(t.id, `skill:${T1}`); assert.equal(t.body.frames, 793); assert.deepEqual(t.body.step_frames, [0, 90, 711, 793]);
  assert.deepEqual(t.body.captions, ["Step 1", "Step 2", "Ending|comment CLIPS"]);
  assert.deepEqual(t.body.creator_box, UGC_TEMPLATES[0].body.creator_box, "the stopwatch layout");
  assert.deepEqual(t.cues.map((c) => [c.t, c.cue]), [[8.63, "TYPE WHEN IT TYPES"]], "a moment in the hook is not a cue; one in the body is counted from the body's start");
  assert.equal(t.media.screen, `ugc/skills/${T1}/screen.mp4`);
  assert.equal(templateFromRow(row({ screen_key: null })), null, "no screen yet: nothing to render");
  assert.equal(templateFromRow(row({ layout: "selfie" })), null);
});

test("resolveTemplate: Clone8's by name, a skill's by skill:<uuid>, a removed one is gone", async () => {
  const { sb, t } = db(seed());
  assert.equal((await resolveTemplate(sb, "clipping_stopwatch"))!.row, null);
  assert.equal((await resolveTemplate(sb, `skill:${T1}`))!.tpl.id, `skill:${T1}`);
  assert.equal(await resolveTemplate(sb, "skill:nope"), null);
  t.studio_skill_templates[0].state = "removed";
  assert.equal(await resolveTemplate(sb, `skill:${T1}`), null);
});

// ------------------------------------------------------------------ the guide built for an owner's screen
test("the guide's sound is the one the line-up listens for: a take of it lines up at the body's start", () => {
  const bodyS = 26.43, g = guideSound(bodyS, SYNC_RATE);
  assert.equal(g.body0, 9); assert.ok(Math.abs(g.total - (9 + bodyS + 2.6)) < 0.01);
  // a phone hears it quietly, two seconds after it started recording, over some noise
  const x = new Float64Array(g.x.length + 2 * SYNC_RATE); let seed = 3;
  for (let i = 0; i < x.length; i++) { seed = (seed * 1664525 + 1013904223) >>> 0; x[i] = (seed / 2 ** 32 - 0.5) * 0.006; }
  for (let i = 0; i < g.x.length; i++) x[i + 2 * SYNC_RATE] += 0.25 * g.x[i];
  const r: any = lineUp(x, UGC_TEMPLATES[0].guide, bodyS);
  assert.equal(r.ok, true, JSON.stringify(r)); assert.ok(Math.abs(r.body_start_s - 11) < 0.01, `body at ${r.body_start_s}`);
  const w = wav(new Float64Array([0, 1, -1]), 48000);
  assert.equal(w.toString("ascii", 0, 4), "RIFF"); assert.equal(w.readUInt32LE(24), 48000); assert.equal(w.readInt16LE(46), 32767);
});
test("the guide's words: start filming, 3-2-1, what to do now and next, done", () => {
  const a = guideAss(row(), 793 / 30);
  assert.match(a, /Start filming on your phone now/); assert.match(a, /,Big,,0,0,0,,3/); assert.match(a, /,Now,,0,0,0,,TYPE WHEN IT TYPES/); assert.match(a, /Done\. Keep filming/);
  assert.match(guideAss(row({ directions: [] }), 26.4), /,Now,,0,0,0,,GO/, "with no moments, one plain cue");
});

test("steps and directions as the page sends them are bounded", () => {
  assert.deepEqual(cleanSteps([{ name: " Step 2 / paste ", at: 50 }, { name: "", at: 1 }, { name: "Step 1", at: -3 }], 26.4), [{ name: "Step 1", at: 0 }, { name: "Step 2|paste", at: 25.9 }]);
  const d = cleanDirections([{ id: "bad id!", line: "x".repeat(90), at: "4.123", must: "yes" }, { line: "  " }, { id: "d2", line: "Look", at: null, must: true }], 30);
  assert.equal(d.length, 2); assert.equal(d[0].line.length, 60); assert.equal(d[0].at, 4.12); assert.equal(d[0].must, false); assert.match(d[0].id, /^d-/);
  assert.equal(d[1].at, null); assert.equal(d[1].must, true);
});

// ------------------------------------------------------------------ who may use a skill's template
test("the quote takes a skill's template only through its skill's own route", async () => {
  const { sb } = db(seed());
  const raw = { template: `skill:${T1}`, hook: { asset_id: HOOK, in: 0.5, out: 4.9 }, body: { asset_id: BODY, timed: false, start: 2 }, hook_text: ["My own line about this"] };
  await assert.rejects(quoteUgc(sb, { env: { ...ON, STUDIO_UGC_OPEN: "true" } }, CREATOR, raw), (e: any) => e instanceof UgcError && e.code === "ugc_off", "not through the general job route, even when open");
  const q = await quoteUgc(sb, { env: ON }, CREATOR, raw, { skill: SKILL });
  assert.equal(q.options.template, `skill:${T1}`); assert.equal(q.options.skill_id, SKILL); assert.equal(q.options.skill_template, T1);
  assert.equal(q.options.hook.frames, 132);
  await assert.rejects(quoteUgc(sb, { env: ON }, CREATOR, { ...raw, hook_text: ["How to make $5k-10k / month clipping streams"] }, { skill: SKILL }), (e: any) => e.code === "ugc_hook_not_own", "the example's own line is refused");
});

test("the page's view: the owner sees every template and the counts; a creator only live ones; a stranger nothing", async () => {
  const { sb, t } = db(seed({ studio_skill_members: [{ skill_id: SKILL, user_id: CREATOR, role: "creator", status: "active" }] }));
  t.studio_skill_templates.push(row({ id: "33333333-3333-4333-8333-333333333333", name: "Draft one", state: "draft" }));
  const skill = t.studio_skills[0];
  const mine = await skillUgcView(sb, skill, OWNER, { admin: true, env: ON });
  assert.equal(mine.role, "owner"); assert.equal(mine.templates.length, 2); assert.equal(mine.creators, 1); assert.equal(mine.payer, "owner"); assert.equal(mine.cap, 300);
  const v = mine.templates[0];
  assert.match(v.example, /^https:\/\/signed/); assert.equal(v.render.body.frames, 793); assert.deepEqual(v.render.body.creator_box, UGC_TEMPLATES[0].body.creator_box); assert.equal(v.engine, `skill:${T1}`); assert.equal(v.parts.body.seconds, 26.43); assert.equal(v.directions[1].must, true); assert.match(v.directions[1].pic, /p\.jpg$/);
  const theirs = await skillUgcView(sb, skill, CREATOR, { admin: false, env: ON });
  assert.equal(theirs.role, "creator"); assert.deepEqual(theirs.templates.map((x: any) => x.name), ["Clipping, stopwatch"]); assert.equal(theirs.creators, undefined);
  assert.equal(await skillUgcView(sb, skill, STRANGER, { admin: false, env: ON }), null);
  assert.equal(await skillUgcView(sb, skill, OWNER, { admin: true, env: {} }), null, "off with UGC Skills");
});

// ------------------------------------------------------------------ the routes
async function serve(s: ReturnType<typeof db>, who: string, deps: any = {}, admin = true) {
  const app = express(); app.use(express.json({ limit: "2mb" }));
  registerUgcSkills(app, { sbFn: () => s.sb, env: deps.env ?? ON, log: (l: string) => { if (process.env.SHOW_LOG) console.error(l); }, requireUser: () => who, isOwner: async () => admin }, deps);
  const srv = app.listen(0); const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, body?: unknown) => { const r = await fetch(`${base}${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, json: await r.json() as any }; };
  return { post: (p: string, b: unknown) => call("POST", p, b), del: (p: string) => call("DELETE", p), close: () => srv.close() };
}
const media = { prepExample: async (_u: string, v: string, p: string) => { writeFileSync(v, "mp4"); writeFileSync(p, "jpg"); return 31; }, prepScreen: async (_u: string, from: number, to: number, out: string) => { writeFileSync(out, "mp4"); return to - from; }, buildGuide: async (_s: string, _r: any, out: string) => { writeFileSync(out, "mp4"); }, frame: async () => Buffer.from([0xff, 0xd8, ...new Array(200).fill(1)]), heard: async () => [{ text: "Nobody", start: 0.4, end: 0.8 }, { text: "believes", start: 0.8, end: 1.2 }, { text: "later", start: 10, end: 10.4 }] };

test("save: a new template cuts the screen, builds the guide, hears the example's hook, cuts pictures; only its owner may", async () => {
  const s = db(seed({ studio_skill_templates: [] })); let guides = 0;
  const api = await serve(s, OWNER, { ...media, buildGuide: async (_s: string, _r: any, out: string) => { guides++; writeFileSync(out, "mp4"); } });
  try {
    const body = { template: { name: "My clipping", line: "one line", layout: "stopwatch", state: "live", steps: [{ name: "Open YouTube", at: 0 }, { name: "Paste", at: 9 }],
      directions: [{ id: "d1", line: "Sit at your desk", at: 3 }, { id: "d2", line: "Say \"CLIPS\"", at: 20, must: true, pic: `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, ...new Array(300).fill(2)]).toString("base64")}` }] },
      example_asset_id: EX, screen_asset_id: SCREEN, screen_from: 10, screen_to: 36 };
    const r = await api.post("/api/studio/skills/clone8-clipping/templates", body);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const saved = s.t.studio_skill_templates[0];
    assert.equal(saved.body_frames, 780); assert.equal(saved.hook_seconds, 5); assert.deepEqual(saved.reference_hooks, ["Nobody believes"], "the words before the body: the example's hook");
    assert.equal(guides, 1); assert.ok(saved.guide_key);
    assert.equal(saved.directions.length, 2); assert.ok(saved.directions[0].pic_key, "cut from the example at its moment"); assert.ok(saved.directions[1].pic_key, "the page's own picture");
    assert.ok(s.uploads.some((u) => u.key.endsWith("/screen.mp4")) && s.uploads.some((u) => u.key.endsWith("/example.mp4")));
    assert.equal(r.json.template.engine, `skill:${saved.id}`); assert.equal(r.json.template.parts.body.seconds, 26);
    // the same again with only a new name: nothing is cut again, the guide stays
    const n = s.uploads.length;
    const r2 = await api.post("/api/studio/skills/clone8-clipping/templates", { template: { ...body.template, id: saved.id, name: "Renamed", directions: r.json.template.directions } });
    assert.equal(r2.status, 200); assert.equal(s.t.studio_skill_templates[0].name, "Renamed"); assert.equal(guides, 1); assert.equal(s.uploads.length, n, "no file written again");
    // a screen part too long is refused with what to do
    const long = await api.post("/api/studio/skills/clone8-clipping/templates", { ...body, screen_from: 0, screen_to: 120 });
    assert.equal(long.status, 400); assert.equal(long.json.error, "screen_too_long");
    const soon = await api.post("/api/studio/skills/clone8-clipping/templates", { ...body, template: { ...body.template, layout: "selfie" } });
    assert.equal(soon.json.error, "layout_soon");
  } finally { api.close(); }
  const not = await serve(s, CREATOR, media);
  try { assert.equal((await not.post("/api/studio/skills/clone8-clipping/templates", { template: { name: "x" } })).json.error, "skill_not_yours"); } finally { not.close(); }
  const notAdmin = await serve(s, OWNER, media, false);
  try { assert.equal((await notAdmin.post("/api/studio/skills/clone8-clipping/templates", { template: { name: "x" } })).json.error, "ugc_off", "admins only until open"); } finally { notAdmin.close(); }
});

test("invite and join: the owner makes a link and says who pays; a creator joins once; a bad or spent link is refused", async () => {
  const s = db(seed());
  const own = await serve(s, OWNER);
  let url = "";
  try {
    const r = await own.post("/api/studio/skills/clone8-clipping/invite", { payer: "owner", cap: 200 });
    assert.equal(r.status, 200); url = r.json.url; assert.match(url, /#studio\/join\?code=[A-Za-z0-9_-]{20,}$/);
    assert.equal(s.t.studio_skills[0].ugc_cap, 200); assert.ok(!JSON.stringify(s.t.studio_skill_invites).includes(url.split("code=")[1]), "only the hash is kept");
  } finally { own.close(); }
  const code = url.split("code=")[1];
  const c = await serve(s, CREATOR, {}, false);
  try {
    const j = await c.post("/api/studio/skills/join", { code });
    assert.equal(j.status, 200); assert.equal(j.json.slug, "clone8-clipping"); assert.equal(s.t.studio_skill_members.length, 1);
    await c.post("/api/studio/skills/join", { code });
    assert.equal(s.t.studio_skill_members.length, 1); assert.equal(s.t.studio_skill_invites[0].uses_left, 99, "joining again uses nothing");
    assert.equal((await c.post("/api/studio/skills/join", { code: "x".repeat(24) })).status, 404);
  } finally { c.close(); }
  s.t.studio_skill_invites[0].expires_at = new Date(Date.now() - 1000).toISOString();
  const late = await serve(s, STRANGER, {}, false);
  try { assert.equal((await late.post("/api/studio/skills/join", { code })).json.error, "invite_expired"); } finally { late.close(); }
});

test("who pays: the owner chooses (their credits, with or without a monthly limit, or each creator's); only the owner; the link no longer changes it", async () => {
  const s = db(seed());
  const own = await serve(s, OWNER);
  try {
    let r = await own.post("/api/studio/skills/clone8-clipping/payer", { payer: "creator", cap: 500 });
    assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(s.t.studio_skills[0].ugc_payer, "creator"); assert.equal(s.t.studio_skills[0].ugc_cap, null, "no limit when creators pay");
    r = await own.post("/api/studio/skills/clone8-clipping/payer", { payer: "owner", cap: null });
    assert.equal(s.t.studio_skills[0].ugc_payer, "owner"); assert.equal(s.t.studio_skills[0].ugc_cap, null, "the owner pays, no limit");
    r = await own.post("/api/studio/skills/clone8-clipping/payer", { payer: "owner", cap: 400 });
    assert.equal(r.json.cap, 400); assert.equal(s.t.studio_skills[0].ugc_cap, 400);
    assert.equal((await own.post("/api/studio/skills/clone8-clipping/payer", { payer: "owner", cap: 5 })).json.error, "payer_invalid", "a limit below one video is refused");
    assert.equal((await own.post("/api/studio/skills/clone8-clipping/payer", { payer: "someone" })).status, 400);
    assert.equal(s.t.studio_skills[0].ugc_cap, 400, "a refused change changes nothing");
    // a link made now leaves who pays alone
    const inv = await own.post("/api/studio/skills/clone8-clipping/invite", {});
    assert.equal(inv.status, 200); assert.equal(inv.json.payer, "owner"); assert.equal(inv.json.cap, 400); assert.equal(s.t.studio_skills[0].ugc_cap, 400);
  } finally { own.close(); }
  const c = await serve(s, CREATOR, {}, false);
  try { assert.equal((await c.post("/api/studio/skills/clone8-clipping/payer", { payer: "creator" })).status, 403); } finally { c.close(); }
  assert.equal(s.t.studio_skills[0].ugc_payer, "owner");
});

test("what the owner paid this month: creators' videos on the owner's credits, not failed ones, not their own, not last month", async () => {
  const now = new Date(), month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 2)).toISOString(), before = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 20)).toISOString();
  const job = (o: any) => ({ tool: "ugc_video", options: { skill_id: SKILL }, credits_reserved: 20, payer_id: OWNER, status: "done", created_at: month, ...o });
  const s = db(seed({ studio_jobs: [job({ id: "a" }), job({ id: "b", status: "running" }), job({ id: "c", status: "failed" }), job({ id: "d", payer_id: null }), job({ id: "e", created_at: before }), job({ id: "f", options: { skill_id: "other" } })], studio_skill_members: [{ skill_id: SKILL, user_id: CREATOR, role: "creator", status: "active" }] }));
  const v: any = await skillUgcView(s.sb, s.t.studio_skills[0], OWNER, { admin: true, env: ON });
  assert.equal(v.spent_month, 40);
  const cv: any = await skillUgcView(s.sb, s.t.studio_skills[0], CREATOR, { admin: false, env: ON });
  assert.equal(cv.role, "creator"); assert.equal(cv.spent_month, undefined, "a creator never sees the owner's spending");
});

test("make: a creator's video goes to the skill's job function (the owner pays); a stranger cannot; the owner's empty wallet is said plainly", async () => {
  const s = db(seed({ studio_skill_members: [{ skill_id: SKILL, user_id: CREATOR, role: "creator", status: "active" }] }));
  const body = { template_id: T1, hook: { asset_id: HOOK, in: 0.5, out: 4.9 }, body: { asset_id: BODY, timed: false, start: 2 }, hook_text: ["My own line about this"] };
  const c = await serve(s, CREATOR, {}, false);
  try {
    const r = await c.post("/api/studio/skills/clone8-clipping/make", body);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const call = s.rpc.find((x) => x.name === "studio_create_skill_job");
    assert.equal(call.args.p_user, CREATOR); assert.equal(call.args.p_skill, SKILL); assert.equal(call.args.p_credits, 20); assert.equal(call.args.p_options.skill_template, T1);
    assert.equal(r.json.job.payer_id, OWNER);
  } finally { c.close(); }
  const x = await serve(s, STRANGER, {}, false);
  try { assert.equal((await x.post("/api/studio/skills/clone8-clipping/make", body)).status, 404); } finally { x.close(); }
  const broke = db({ ...seed({ studio_skill_members: [{ skill_id: SKILL, user_id: CREATOR, role: "creator", status: "active" }] }), __owner_credits: 0 } as any);
  const b = await serve(broke, CREATOR, {}, false);
  try { const r = await b.post("/api/studio/skills/clone8-clipping/make", body); assert.equal(r.status, 402); assert.match(r.json.message, /Mehdi has no credits left/); } finally { b.close(); }
});

test("suggest and frame: owner only; suggestions come back with pictures", async () => {
  const s = db(seed());
  const fakeClaude = async () => new Response(JSON.stringify({ model: "claude-haiku-5-5", usage: { input_tokens: 1500, output_tokens: 120 }, stop_reason: "end_turn",
    content: [{ type: "text", text: JSON.stringify({ directions: [{ line: "Sit at your desk with the laptop in frame", more: "Your own room", at: 4 }, { line: "Look at the screen", more: "", at: 99 }] }) }] }), { status: 200 });
  const api = await serve(s, OWNER, { ...media, strip: async () => Buffer.from([0xff, 0xd8, 1, 2]), fetch: fakeClaude as any, env: { ...ON, ANTHROPIC_API_KEY: "test" } });
  try {
    const r = await api.post("/api/studio/skills/clone8-clipping/suggest", { asset_id: EX });
    assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.directions.length, 2);
    assert.equal(r.json.directions[1].at, 31, "a moment past the end is pulled in"); assert.equal(r.json.directions[1].more, null); assert.match(r.json.directions[0].pic, /^data:image\/jpeg;base64,/);
    const f = await api.post("/api/studio/skills/clone8-clipping/frame", { template_id: T1, at: 5 });
    assert.equal(f.status, 200); assert.match(f.json.pic, /^data:image\/jpeg/);
  } finally { api.close(); }
  const c = await serve(s, CREATOR, media);
  try { assert.equal((await c.post("/api/studio/skills/clone8-clipping/frame", { template_id: T1, at: 5 })).status, 403); } finally { c.close(); }
});

test("make for the chat: price only first (who pays, nothing started), then by the template's id alone; the list of a creator's skills", async () => {
  const s = db(seed({ studio_skill_members: [{ skill_id: SKILL, user_id: CREATOR, role: "creator", status: "active" }] }));
  const body = { template_id: `skill:${T1}`, hook: { asset_id: HOOK, in: 0.5, out: 4.9 }, body: { asset_id: BODY, timed: false, start: 2 }, hook_text: [] };
  const app = express(); app.use(express.json());
  registerUgcSkills(app, { sbFn: () => s.sb, env: ON, log: () => undefined, requireUser: () => CREATOR, isOwner: async () => false }, {});
  const srv = app.listen(0); const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const go = async (m: string, p: string, b?: unknown) => { const r = await fetch(`${base}${p}`, { method: m, headers: { "content-type": "application/json" }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json() as any }; };
  try {
    const dry = await go("POST", "/api/studio/ugc/skill-make", { ...body, dry: true });
    assert.equal(dry.status, 200, JSON.stringify(dry.json)); assert.equal(dry.json.payer, "owner"); assert.equal(dry.json.owner_name, "Mehdi"); assert.equal(dry.json.credits, 20); assert.equal(dry.json.started, false);
    assert.equal(s.rpc.length, 0, "nothing started");
    const real = await go("POST", "/api/studio/ugc/skill-make", body);
    assert.equal(real.status, 200); assert.equal(s.rpc[0].name, "studio_create_skill_job"); assert.equal(real.json.payer, "owner");
    assert.equal((await go("POST", "/api/studio/ugc/skill-make", { ...body, template_id: "skill:nope" })).status, 404);
    const list = await go("GET", "/api/studio/ugc/skills");
    assert.equal(list.json.skills.length, 1); assert.equal(list.json.skills[0].slug, "clone8-clipping"); assert.equal(list.json.skills[0].role, "creator"); assert.equal(list.json.skills[0].templates[0].parts.hook.ideal, 7);
  } finally { srv.close(); }
});

// ------------------------------------------------------------------ the talking layout ("Clipping style 2")
const T2 = "33333333-3333-4333-8333-333333333333", TALKTAKE = "77777777-7777-4777-8777-777777777777";
const FX = JSON.parse(readFileSync("tests/fixtures/ugc-talk-example.json", "utf8"));
const talkRow = () => ({ ...row({ id: T2, name: "Clipping style 2", layout: "talk" as any, screen_key: null, guide_key: null, body_frames: null, example_seconds: 42.63, directions: [], reference_hooks: [] }),
  steps: FX.beats.map((b: any) => ({ id: b.id, name: b.name, say: b.say, keys: b.keys, at: b.at, end: b.end === true, ...(b.clip ? { clip_key: `ugc/skills/${T2}/clips/${b.id}.mp4`, clip_w: b.clip.w, clip_h: b.clip.h, clip_s: b.clip.seconds } : {}) })),
  config: { open_line: "deleting in 12 hours!!", close_line: 'comment "clip"', vocab: FX.vocab, opening_say: "Your opening.", opening_seconds: 11.5 } });
const talkSeed = (o: any = {}) => { const base = seed({ studio_skill_members: [{ skill_id: SKILL, user_id: CREATOR, role: "creator", status: "active" }] });
  return { ...base, studio_skill_templates: [row(), talkRow()], studio_assets: [...base.studio_assets, { id: TALKTAKE, user_id: CREATOR, kind: "video", name: "me talking.mov", object_key: `${CREATOR}/talk.mov`, status: "ready", probe: { duration: 42.63, width: 1920, height: 1080 }, ...o }] }; };
const heard = async () => FX.words.map((w: any) => ({ text: w.w, start: w.t0, end: w.t1 }));

test("a talking template on the skill's page: its moments with their clips, one take, no hook or body parts", async () => {
  const s = db(talkSeed());
  const v: any = await skillUgcView(s.sb, s.t.studio_skills[0], CREATOR, { admin: false, env: ON });
  const t = v.templates.find((x: any) => x.id === T2);
  assert.equal(t.layout, "talk"); assert.equal(t.ready, true); assert.equal(t.parts.hook, null); assert.equal(t.talk.beats.length, 12);
  assert.match(t.talk.beats[0].clip.src, /signed\.example.*clips\/site\.mp4/); assert.equal(t.talk.beats.at(-1).end, true); assert.equal(t.talk.beats.at(-1).clip, null);
  assert.equal(t.talk.open_line, "deleting in 12 hours!!"); assert.equal(t.talk.look, "night"); assert.equal(t.talk.sound, "headset"); assert.equal(t.talk.look_spec.target, 56); assert.equal(v.templates.find((x: any) => x.id === T1).layout, "stopwatch");
});

test("a talking take, made: heard once, every moment found, priced, the owner pays; the example's line and a silent take are refused first", async () => {
  const s = db(talkSeed()); let measured = 0;
  const c = await serve(s, CREATOR, { heard, moments: async (_w: any, _b: any, h: any) => h, redos: async () => null, quiet: async () => { measured++; return null; }, luma: async () => { measured++; return null; } }, false);
  try {
    const dry = await c.post("/api/studio/skills/clone8-clipping/make", { template_id: T2, take: { asset_id: TALKTAKE }, open_line: "nobody shows you this part", dry: true });
    assert.equal(dry.status, 200, JSON.stringify(dry.json)); assert.equal(dry.json.started, false); assert.equal(dry.json.credits, 20); assert.equal(dry.json.payer, "owner");
    assert.equal(dry.json.quote.options.layout, "talk"); assert.equal(dry.json.quote.options.found, 12); assert.equal(dry.json.quote.options.frames, 1279); assert.match(dry.json.quote.options.note, /43 s: a 11 s hook, then 12 of 12 points heard\./); assert.ok(Math.abs(dry.json.quote.options.hook_s - 11.4) < 0.2);
    assert.equal(s.rpc.filter((x) => x.name === "studio_create_skill_job").length, 0);
    const copy = await c.post("/api/studio/skills/clone8-clipping/make", { template_id: T2, take: { asset_id: TALKTAKE }, open_line: "deleting in 12 hours" });
    assert.equal(copy.json.error, "ugc_hook_not_own", JSON.stringify(copy.json));
    const real = await c.post("/api/studio/skills/clone8-clipping/make", { template_id: T2, take: { asset_id: TALKTAKE }, open_line: "nobody shows you this part" });
    assert.equal(real.status, 200, JSON.stringify(real.json));
    const call = s.rpc.find((x) => x.name === "studio_create_skill_job")!;
    assert.equal(call.args.p_asset, TALKTAKE); assert.equal(call.args.p_options.layout, "talk"); assert.equal(call.args.p_options.take.asset_id, TALKTAKE); assert.deepEqual(call.args.p_options.talk.body, [TALKTAKE]); assert.equal(call.args.p_options.talk.hook, null);
    assert.equal(call.args.p_options.talk.look, "night", "the template's look, unless the creator turned it off");
    assert.equal(call.args.p_options.talk.sound, "headset", "and the template's sound");
    const plainLook = await c.post("/api/studio/skills/clone8-clipping/make", { template_id: T2, take: { asset_id: TALKTAKE }, look: "none", dry: true });
    assert.equal(plainLook.json.quote.options.talk.look, "none"); assert.equal(plainLook.json.quote.options.talk.sound, "headset", "each is its own switch");
    const plainSound = await c.post("/api/studio/skills/clone8-clipping/make", { template_id: T2, take: { asset_id: TALKTAKE }, sound: "none", dry: true });
    assert.equal(plainSound.json.quote.options.talk.sound, "none"); assert.equal(plainSound.json.quote.options.talk.look, "night"); assert.deepEqual(call.args.p_options.hook_text, ["nobody shows you this part"]);
    assert.ok(s.uploads.some((u) => u.key.startsWith(`${CREATOR}/ugc/talk/`)), "the reading is kept");
    // kept with the version of the cutting rules it was made by: a reading from before a rule changed is made again
    const kept = JSON.parse(String(s.uploads.filter((u) => u.key.startsWith(`${CREATOR}/ugc/talk/`)).pop()!.body)); assert.equal(kept.v, 5); assert.equal(kept.rules, TALK_RULES); assert.deepEqual(kept.redos, []); assert.equal(kept.redo_by, null);
    // the kept reading is used as it is; one made under older rules is cut again from the words, but the take's
    // picture and sound are not measured again (minutes on a 4K take): they do not depend on the rules
    const talkUploads = () => s.uploads.filter((u) => u.key.startsWith(`${CREATOR}/ugc/talk/`));
    assert.equal(talkUploads().length, 1, "read once for the four calls above"); assert.equal(measured, 2, "its sound and its brightness, once");
    talkUploads()[0].body = JSON.stringify({ ...kept, rules: TALK_RULES - 1, lumas: [77], hits: [] });
    const again = await c.post("/api/studio/skills/clone8-clipping/make", { template_id: T2, take: { asset_id: TALKTAKE }, dry: true });
    assert.equal(again.json.quote.options.found, 12, "the steps are found again under today's rules"); assert.equal(measured, 2, "nothing measured again");
    const remade = JSON.parse(String(talkUploads().pop()!.body)); assert.equal(talkUploads().length, 2); assert.equal(remade.rules, TALK_RULES); assert.deepEqual(remade.lumas, [77]);
  } finally { c.close(); }
  const quiet = db(talkSeed());
  const q = await serve(quiet, CREATOR, { heard: async () => [], quiet: async () => null, luma: async () => null }, false);
  try { const r = await q.post("/api/studio/skills/clone8-clipping/make", { template_id: T2, take: { asset_id: TALKTAKE } }); assert.equal(r.json.error, "ugc_no_speech"); assert.match(r.json.message, /No talking was heard/); } finally { q.close(); }
  // said without half the steps: refused with which ones, before any credit
  const half = db(talkSeed());
  const hc = await serve(half, CREATOR, { heard: async () => (await heard()).slice(0, 62), moments: async (_w: any, _b: any, h: any) => h, redos: async () => null, quiet: async () => null, luma: async () => null }, false);
  try { const r = await hc.post("/api/studio/skills/clone8-clipping/make", { template_id: T2, take: { asset_id: TALKTAKE } }); assert.equal(r.json.error, "ugc_moments_missing", JSON.stringify(r.json)); assert.match(r.json.message, /Only 1 of the 10 steps were heard/); } finally { hc.close(); }
});

test("a talking job: the take and its ten clips in one render, the closing line, every frame counted, the flat price charged", async () => {
  resetCutGate();
  const s = db(talkSeed());
  const deps: any = { env: ON, log: () => undefined, heard, moments: async (_w: any, _b: any, h: any) => h, redos: async () => null, quiet: async () => null, luma: async () => 130, probe: async () => ({ w: 1920, h: 1080, fps: 30, seconds: 42.63, hasAudio: true }) };
  const q = await quoteUgc(s.sb, deps, CREATOR, { template: `skill:${T2}`, take: { asset_id: TALKTAKE }, open_line: "nobody shows you this part" }, { skill: SKILL });
  let args: string[] = [], ass = "";
  const job: any = { id: "job-t", user_id: CREATOR, lease_token: "tok", asset_id: TALKTAKE, options: q.options, credits_reserved: q.credits, progress: {}, attempts: 1 };
  const out = await runUgcJob(s.sb, { ...deps, render: async (a: string[]) => { args = a; ass = readFileSync(/ass=([^:]+text\.ass)/.exec(a[a.indexOf("-filter_complex") + 1])![1].replace(/\\/g, ""), "utf8"); await writeFile(a[a.length - 1], "video"); }, poster: async (_v: string, t: string) => writeFile(t, "jpg") }, job);
  assert.equal(out, "done", JSON.stringify(s.rpc.filter((r) => r.name === "studio_fail")));
  assert.ok(args.includes(`https://signed.example/studio-uploads/${CREATOR}/talk.mov`));
  assert.equal(args.filter((a) => /signed\.example\/studio-outputs\/ugc\/skills\/.*\/clips\//.test(a)).length, 10);
  assert.equal(args[args.indexOf("-frames:v") + 1], "1279");
  assert.match(args[args.indexOf("-filter_complex") + 1], /colorchannelmixer=rr=0\.8.*\*0\.377/, "the night look, darkened for this take's brightness (130)");
  assert.match(args[args.indexOf("-filter_complex") + 1], /lowshelf=f=280:g=-13.*anoisesrc.*asoftclip=type=tanh,aresample=11800,aformat=channel_layouts=stereo,aresample=48000/, "the headset sound on the voice");
  assert.match(ass, /nobody shows you this part/); assert.match(ass, /comment "clip"/);
  const done = s.rpc.find((r) => r.name === "studio_complete")!;
  assert.equal(done.args.p_credits_charged, 20); assert.equal(done.args.p_outputs[0].layout, "talk"); assert.equal(done.args.p_outputs[0].duration, 42.633, "1,279 whole frames"); assert.equal(done.args.p_outputs[0].moments, 12);
  await assert.rejects(() => quoteUgc(s.sb, deps, CREATOR, { template: `skill:${T2}`, take: { asset_id: TALKTAKE } }), (e: any) => e instanceof UgcError && e.code === "ugc_off", "only through its skill's route");
});

// ------------------------------------------------------------------ hook examples
const HOOKS = [{ id: "deadline", title: "A deadline", line: "deleting in 12 hours!!", why: "It will be gone.", key: `ugc/skill-hooks/${SKILL}/hook1.mp4`, poster_key: `ugc/skill-hooks/${SKILL}/hook1.jpg`, seconds: 11.44 },
  { id: "prop", title: "Something in your hands", line: "Laziest way to make 1k in a day", why: "A prop.", key: `ugc/skill-hooks/${SKILL}/hook3.mp4`, poster_key: null, seconds: 20.06 }];

test("hook examples: on the skill, shown to its owner and creators with links; a skill without any has none", async () => {
  const s = db(talkSeed()); s.t.studio_skills[0].ugc_hook_examples = HOOKS;
  const v: any = await skillUgcView(s.sb, s.t.studio_skills[0], CREATOR, { admin: false, env: ON });
  assert.equal(v.hook_examples.length, 2); assert.equal(v.hook_examples[0].title, "A deadline"); assert.match(v.hook_examples[0].url, /signed\.example.*skill-hooks.*hook1\.mp4/); assert.match(v.hook_examples[0].poster, /hook1\.jpg/); assert.equal(v.hook_examples[1].poster, null);
  assert.equal(v.hook_examples[0].key, undefined, "no storage keys leave the server");
  const none = db(talkSeed());
  assert.deepEqual((await skillUgcView(none.sb, none.t.studio_skills[0], CREATOR, { admin: false, env: ON }) as any).hook_examples, []);
});

test("a hook example's line may be used as it is; another reference still may not; one of their last three still may not", async () => {
  const refs = ["deleting in 12 hours", "How to make $5k-10k / month clipping streams"];
  assert.equal(hookCheck("deleting in 12 hours!!", refs).ok, false, "without examples the reference is refused");
  assert.equal(hookCheck("deleting in 12 hours!!", refs, [], undefined, ["deleting in 12 hours!!"]).ok, true);
  assert.equal(hookCheck("How to make $5k-10k a month clipping streams", refs, [], undefined, ["deleting in 12 hours!!"]).ok, false);
  assert.equal(hookCheck("deleting in 12 hours!!", refs, ["deleting in 12 hours"], undefined, ["deleting in 12 hours!!"]).ok, false, "their own last hook");
  // through the route: the talking template's own example line is one of the skill's hook examples
  const s = db(talkSeed()); s.t.studio_skills[0].ugc_hook_examples = HOOKS;
  const c = await serve(s, CREATOR, { heard, moments: async (_w: any, _b: any, h: any) => h, redos: async () => null, quiet: async () => null, luma: async () => null }, false);
  try {
    const r = await c.post("/api/studio/skills/clone8-clipping/make", { template_id: T2, take: { asset_id: TALKTAKE }, open_line: "deleting in 12 hours!!", dry: true });
    assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.quote.options.open_line, "deleting in 12 hours!!");
  } finally { c.close(); }
});

test("the hook as its own take and the body as two clips: read together, each point ticked, joined hook first", async () => {
  const HK = "88888888-8888-4888-8888-888888888888", B1 = "99999999-aaaa-4999-8999-999999999991", B2 = "99999999-aaaa-4999-8999-999999999992";
  const base = talkSeed(), mk = (id: string, name: string, seconds: number) => ({ id, user_id: CREATOR, kind: "video", name, object_key: `${CREATOR}/${name}`, status: "ready", probe: { duration: seconds, width: 1920, height: 1080 } });
  const s = db({ ...base, studio_assets: [...base.studio_assets, mk(HK, "hook.mov", 12), mk(B1, "IMG_0002.mov", 16), mk(B2, "IMG_0003.mov", 18)] });
  // the example's words split where its sentences end: the opening (to 11.4 s), steps 1-7 (to 26 s), the rest
  const all = FX.words as Array<{ w: string; t0: number; t1: number }>, cut = (a: number, b: number) => all.filter((w) => w.t0 >= a && w.t0 < b).map((w) => ({ text: w.w, start: Math.round((w.t0 - a + 0.5) * 100) / 100, end: Math.round((w.t1 - a + 0.5) * 100) / 100 }));
  const said: Record<string, any[]> = { [HK]: cut(0, 11.4), [B1]: cut(11.4, 26.1), [B2]: cut(26.1, 43) };
  const deps = { heard: async (_u: string, id: string) => said[id] ?? [], moments: async (_w: any, _b: any, h: any) => h, redos: async () => null, quiet: async () => null, luma: async () => null };
  const c = await serve(s, CREATOR, deps, false);
  try {
    const dry = await c.post("/api/studio/skills/clone8-clipping/make", { template_id: T2, hook: { asset_id: HK }, body: [{ asset_id: B1 }, { asset_id: B2 }], dry: true });
    assert.equal(dry.status, 200, JSON.stringify(dry.json));
    const o = dry.json.quote.options;
    assert.equal(o.found, 12); assert.equal(o.talk.hook, HK); assert.deepEqual(o.talk.body, [B1, B2]); assert.deepEqual(o.talk.takes.map((t: any) => t.role), ["hook", "body", "body"]); assert.equal(o.take.asset_id, B1);
    assert.match(o.note, /hook, then 12 of 12 points heard, 2 clips joined\./); assert.ok(o.hook_s > 10 && o.hook_s < 12, String(o.hook_s));
    // without the body nothing can be made; a hook that is also the body counts once
    assert.equal((await c.post("/api/studio/skills/clone8-clipping/make", { template_id: T2, hook: { asset_id: HK }, dry: true })).json.error, "video_not_found");
  } finally { c.close(); }
  resetCutGate();
  const d2: any = { env: ON, log: () => undefined, ...deps, probe: async () => ({ w: 1920, h: 1080, fps: 30, seconds: 20, hasAudio: true }) };
  const q = await quoteUgc(s.sb, d2, CREATOR, { template: `skill:${T2}`, hook: HK, body: [B1, B2] }, { skill: SKILL });
  let args: string[] = [];
  const job: any = { id: "job-m", user_id: CREATOR, lease_token: "tok", asset_id: B1, options: q.options, credits_reserved: q.credits, progress: {}, attempts: 1 };
  const out = await runUgcJob(s.sb, { ...d2, render: async (a: string[]) => { args = a; await writeFile(a[a.length - 1], "video"); }, poster: async (_v: string, t: string) => writeFile(t, "jpg") }, job);
  assert.equal(out, "done", JSON.stringify(s.rpc.filter((r) => r.name === "studio_fail")));
  const ins = args.filter((_, i) => args[i - 1] === "-i");
  assert.deepEqual(ins.slice(0, 3).map((x) => x.split("/").pop()), ["hook.mov", "IMG_0002.mov", "IMG_0003.mov"], "the hook, then the body's clips in order");
  assert.equal(ins.filter((x) => /\/clips\//.test(x)).length, 10);
  assert.match(args[args.indexOf("-filter_complex") + 1], /\[tv0\]\[tv1\]\[tv2\]concat=n=3/);
  assert.equal(s.rpc.find((r) => r.name === "studio_complete")!.args.p_outputs[0].takes, 3);
});
