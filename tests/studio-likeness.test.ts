import test from "node:test";
import assert from "node:assert/strict";
import { registerLikenessApprovals, endOfDayLA } from "../src/studio-likeness.js";
import { clearAdminCacheForTests } from "../src/studio-admin-auth.js";

const ADMIN = "11111111-1111-4111-8111-111111111111", PIC = "22222222-2222-4222-8222-222222222222", OWNER = "33333333-3333-4333-8333-333333333333";
const ENV = { STUDIO_ADMIN_EMAILS: "boss@clone8.io" };
function setup() {
  const PIC2 = "44444444-4444-4444-8444-444444444444";
  const rows: any[] = [], asset = { id: PIC, user_id: OWNER, object_key: `${OWNER}/${PIC}.jpg`, sha256: "abc", bytes: 1000, kind: "image", status: "ready" };
  const asset2 = { ...asset, id: PIC2, object_key: `${OWNER}/${PIC2}.jpg` };
  const sb: any = {
    auth: { admin: { getUserById: async (id: string) => ({ data: { user: id === ADMIN ? { email: "boss@clone8.io", email_confirmed_at: "2026-01-01" } : id === OWNER ? { email: "maker@x.io" } : null } }),
      listUsers: async () => ({ data: { users: [{ id: OWNER, email: "maker@x.io" }] } }) } },
    storage: { from: () => ({ createSignedUrl: async (k: string) => ({ data: { signedUrl: `https://signed/${k}` }, error: null }) }) },
    from: (table: string) => {
      const f: Array<(r: any) => boolean> = []; let patch: any = null, ins: any = null;
      const run = () => {
        if (table === "studio_assets") return [asset, asset2].filter((r) => f.every((t) => t(r)));
        if (ins) { const r = { id: `a${rows.length}`, revoked_at: null, ...ins }; rows.push(r); return [r]; }
        const hit = rows.filter((r) => f.every((t) => t(r))); if (patch) hit.forEach((r) => Object.assign(r, patch)); return hit;
      };
      const q: any = { select: () => q, order: () => q, limit: () => q, update: (p: any) => { patch = p; return q; }, insert: (r: any) => { ins = r; return q; },
        eq: (k: string, v: any) => { f.push((r) => r[k] === v); return q; }, is: (k: string, v: any) => { f.push((r) => (r[k] ?? null) === v); return q; },
        in: (k: string, v: any[]) => { f.push((r) => v.includes(r[k])); return q; }, not: (k: string) => { f.push((r) => (r[k] ?? null) !== null); return q; },
        maybeSingle: async () => ({ data: run()[0] ?? null, error: null }), then: (ok: any, bad: any) => Promise.resolve({ data: run(), error: null }).then(ok, bad) };
      return q;
    },
  };
  const routes: Record<string, any> = {};
  const app: any = { get: (p: string, h: any) => { routes[`GET ${p}`] = h; }, post: (p: string, h: any) => { routes[`POST ${p}`] = h; }, delete: (p: string, h: any) => { routes[`DELETE ${p}`] = h; } };
  registerLikenessApprovals(app, () => sb, { env: ENV });
  const call = async (key: string, req: any) => { let code = 200, body: any; const res: any = { setHeader: () => undefined, status: (c: number) => { code = c; return res; }, json: (b: any) => { body = b; return res; } }; await routes[key](req, res); return { code, body }; };
  return { rows, call, PIC2 };
}
const admin = (extra: any = {}) => ({ auth: { user_id: ADMIN, email: "boss@clone8.io" }, body: {}, params: {}, query: {}, ...extra });

test("likeness approvals: the owner approves, lists and revokes; anyone else gets 404", async () => {
  clearAdminCacheForTests();
  const { rows, call } = setup();
  assert.equal((await call("POST /api/studio/admin/likeness", { auth: { user_id: OWNER, email: "x@y.z" }, body: { asset_id: PIC } })).code, 404, "not an admin");
  assert.equal((await call("POST /api/studio/admin/likeness", admin({ body: { asset_id: PIC } }))).code, 400, "no documented authorization: refused");
  const ok = await call("POST /api/studio/admin/likeness", admin({ body: { asset_id: PIC, authorization_ref: "Signed release #2026-014, Drive/releases", note: "creator partner" } }));
  assert.equal(ok.code, 200); assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].asset_id, rows[0].user_id, rows[0].object_key, rows[0].sha256, rows[0].bytes, rows[0].approved_by], [PIC, OWNER, `${OWNER}/${PIC}.jpg`, "abc", 1000, "boss@clone8.io"], "the file's identity is kept");
  assert.equal(rows[0].authorization_ref, "Signed release #2026-014, Drive/releases");
  const list = (await call("GET /api/studio/admin/likeness", admin({ query: { status: "live" } }))).body.approvals;
  assert.equal(list.length, 1); assert.equal(list[0].email, "maker@x.io"); assert.equal(list[0].state, "approved"); assert.match(list[0].thumb, /^https:\/\/signed\//);
  const pics = (await call("GET /api/studio/admin/likeness/pictures", admin({ query: { q: "maker@x.io" } }))).body;
  assert.equal(pics.user.id, OWNER); assert.equal(pics.pictures[0].state, "approved", "found by email");
  await call("POST /api/studio/admin/likeness", admin({ body: { asset_id: PIC, authorization_ref: "Signed release #2026-014 (renewed)" } }));
  assert.equal(rows.filter((r) => !r.revoked_at).length, 1, "approving again replaces, never two live rows");
  const gone = await call("DELETE /api/studio/admin/likeness/:asset_id", admin({ params: { asset_id: PIC } }));
  assert.equal(gone.body.revoked, 1); assert.equal(rows.filter((r) => !r.revoked_at).length, 0, "revoked");
  assert.equal((await call("POST /api/studio/admin/likeness", admin({ body: { asset_id: "nope", authorization_ref: "Signed release #1" } }))).code, 400);
  const hist = (await call("GET /api/studio/admin/likeness", admin({ query: { status: "all" } }))).body.approvals;
  assert.equal(hist.length, 2, "history keeps every approval"); assert.ok(hist.every((h: any) => h.state === "revoked"));
  assert.equal((await call("GET /api/studio/admin/likeness", admin({ query: { q: "2026-014 (renewed)" } }))).body.approvals.length, 1, "search");
});

test("approvals (V2): several pictures in one action, each pinned to its own file; an end date in the future, or none", async () => {
  clearAdminCacheForTests();
  const { rows, call, PIC2 } = setup();
  const both = await call("POST /api/studio/admin/likeness", admin({ body: { asset_ids: [PIC, PIC2], authorization_ref: "Talent release TR-22, both photos", expires_at: "2099-06-30" } }));
  assert.equal(both.code, 200); assert.equal(both.body.approvals.length, 2);
  // "2099-06-30" runs through that whole day in Los Angeles (PDT): it ends at midnight PT, 07:00 UTC on July 1
  assert.deepEqual(rows.map((r) => [r.asset_id, r.object_key, r.expires_at]), [[PIC, `${OWNER}/${PIC}.jpg`, "2099-07-01T07:00:00.000Z"], [PIC2, `${OWNER}/${PIC2}.jpg`, "2099-07-01T07:00:00.000Z"]]);
  assert.equal((await call("POST /api/studio/admin/likeness", admin({ body: { asset_ids: [PIC], authorization_ref: "Talent release TR-22", expires_at: "2020-01-01" } }))).code, 400, "an end date in the past is refused");
  const todayLA = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date());
  const today = await call("POST /api/studio/admin/likeness", admin({ body: { asset_ids: [PIC2], authorization_ref: "Talent release TR-22", expires_at: todayLA } }));
  assert.equal(today.code, 200, "today is accepted: it runs until midnight PT");
  const ends = Date.parse(today.body.approvals[0].expires_at); assert.ok(ends > Date.now() && ends - Date.now() <= 25 * 3_600_000, "ends at the coming midnight PT");
  assert.equal((await call("POST /api/studio/admin/likeness", admin({ body: { asset_ids: [PIC], authorization_ref: "Talent release TR-22", expires_at: "2099-02-30" } }))).code, 400, "not a real date");
  assert.equal((await call("POST /api/studio/admin/likeness", admin({ body: { asset_ids: [PIC], authorization_ref: "Talent release TR-22", expires_at: "2099-06-30T12:00:00Z" } }))).code, 200, "a full timestamp is kept as sent");
  assert.ok(rows.some((r) => r.asset_id === PIC && r.expires_at === "2099-06-30T12:00:00.000Z"));
  assert.equal((await call("POST /api/studio/admin/likeness", admin({ body: { asset_ids: Array.from({ length: 51 }, () => PIC), authorization_ref: "Talent release TR-22" } }))).code, 200, "duplicates collapse");
  assert.equal((await call("POST /api/studio/admin/likeness", admin({ body: { asset_ids: [PIC, "55555555-5555-4555-8555-555555555555"], authorization_ref: "Talent release TR-22" } }))).code, 404, "an unknown picture: nothing approved");
  rows.forEach((r) => { if (r.asset_id === PIC2 && !r.revoked_at) r.expires_at = "2000-01-01T00:00:00Z"; });
  const list = (await call("GET /api/studio/admin/likeness", admin({ query: { status: "live" } }))).body.approvals;
  assert.equal(list.find((r: any) => r.asset_id === PIC2).state, "expired");
});

test("an end date runs through the whole chosen day in Los Angeles, daylight saving included", () => {
  assert.equal(endOfDayLA("2026-12-19"), "2026-12-20T08:00:00.000Z", "winter (PST): ends Dec 20 00:00 PT");
  assert.equal(endOfDayLA("2027-07-04"), "2027-07-05T07:00:00.000Z", "summer (PDT)");
  assert.equal(endOfDayLA("2027-03-13"), "2027-03-14T08:00:00.000Z", "the day before clocks go forward: midnight is still PST");
  assert.equal(endOfDayLA("2027-03-14"), "2027-03-15T07:00:00.000Z", "the 23-hour day: ends at PDT midnight");
  assert.equal(endOfDayLA("2027-11-06"), "2027-11-07T07:00:00.000Z", "the day before clocks go back: midnight is still PDT");
  assert.equal(endOfDayLA("2027-11-07"), "2027-11-08T08:00:00.000Z", "the 25-hour day: ends at PST midnight");
  assert.equal(endOfDayLA("2026-12-31"), "2027-01-01T08:00:00.000Z", "the year rolls over");
  assert.equal(endOfDayLA("2028-02-29"), "2028-03-01T08:00:00.000Z", "leap day");
  for (const bad of ["2026-02-30", "2027-02-29", "2026-13-01", "26-12-19", "2026-12-19T10:00", ""]) assert.equal(endOfDayLA(bad), null, bad);
  // every day of a year ends exactly 23, 24 or 25 hours after the one before (no day lost or doubled)
  let prev = Date.parse(endOfDayLA("2026-12-31")!);
  for (let i = 1; i <= 366; i++) { const d = new Date(Date.UTC(2027, 0, i)); const day = d.toISOString().slice(0, 10); if (!day.startsWith("2027")) break;
    const t = Date.parse(endOfDayLA(day)!); assert.ok([23, 24, 25].includes((t - prev) / 3_600_000), day); prev = t; }
});
