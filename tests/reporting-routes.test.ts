import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import {createServer} from "node:http";
import {registerReportingRoutes} from "../src/reporting.js";
import {accountAccess} from "../src/account-access.js";

async function fixture(t:any){
  const scopes:any[]=[];
  const slots=Array.from({length:18},(_,i)=>({phone_slot:`library_${i}`,handle:`account_${i}`,provider:"instagram",owner_user_id:i<2?"customer":"operator",paused:false,daily_target:8}));
  const sb:any={from(table:string){
    const q:any={select(){return q},order(){return q},gte(){return q},lte(){return q},
      in(_key:string,ids:string[]){scopes.push(ids);return q},
      range(){return Promise.resolve({data:[],error:null})},
      then(resolve:any){return Promise.resolve({data:table==="publer_slot_config"?slots:[],error:null}).then(resolve)}};
    return q;
  },async rpc(_name:string,args:any){scopes.push(args.p_slots);return {data:[],error:null}}};
  const app=express();
  app.use((req:any,_res,next)=>{
    if(req.headers["x-test-user"]){req.auth={user_id:req.headers["x-test-user"]};req.profile={role:req.headers["x-test-role"]??"user"};}next();
  });
  app.use(accountAccess(()=>sb));registerReportingRoutes(app,()=>sb);
  const server=createServer(app);await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  t.after(()=>{server.closeAllConnections();server.close()});
  return {scopes,async get(user?:string,role?:string,query=""){
    const r=await fetch(`http://127.0.0.1:${(server.address() as any).port}/api/v2/report?from=2026-10-10&to=2026-10-11${query}`,
      {headers:{...(user?{"x-test-user":user}:{}),...(role?{"x-test-role":role}:{})}});
    return {status:r.status,body:await r.json()};
  }};
}
test("report admin sees all 18 accounts without device registry",async t=>{
  const f=await fixture(t),r=await f.get("operator","admin");
  assert.equal(r.status,200);assert.equal(r.body.accounts.length,18);
});
test("report customer sees only their two accounts and every DB read is scoped",async t=>{
  const f=await fixture(t),r=await f.get("customer");
  assert.equal(r.status,200);assert.equal(r.body.accounts.length,2);
  assert.ok(f.scopes.every(ids=>ids.length===2&&ids.every((s:string)=>["library_0","library_1"].includes(s))));
});
test("unowned selectors, anonymous requests and unassigned customers fail closed",async t=>{
  const f=await fixture(t);
  assert.equal((await f.get()).status,401);
  assert.equal((await f.get("customer","user","&accounts=library_3")).status,403);
  assert.equal((await f.get("stranger")).body.accounts.length,0);
  assert.equal(f.scopes.length,0);
});
test("identical report requests are served from the per-app cache; ?fresh=1 recomputes",async t=>{
  const f=await fixture(t);
  const before=f.scopes.length;
  const a=await f.get("operator","admin");assert.equal(a.status,200);
  const reads=f.scopes.length-before;assert.ok(reads>0);
  const b=await f.get("operator","admin");assert.equal(b.status,200);
  assert.equal(f.scopes.length-before,reads,"second identical request did not touch the database");
  assert.ok(b.body.cached_at,"cached responses say when they were computed");
  const c=await f.get("operator","admin","&fresh=1");assert.equal(c.status,200);
  assert.ok(f.scopes.length-before>reads,"fresh=1 recomputed");
  assert.equal(c.body.cached_at,undefined);
});

test("publerThumbnail accepts the compact raw.thumbnail projection and the full media shape", async () => {
  const { publerThumbnail } = await import("../src/reporting.js");
  assert.equal(publerThumbnail({ thumbnail: "https://cdn.publer.com/uploads/photos/thumb_a.jpg" }), "https://cdn.publer.com/uploads/photos/thumb_a.jpg");
  assert.equal(publerThumbnail({ thumbnail: "https://evil.example/x.jpg" }), null);
  assert.equal(publerThumbnail({ media: [{ default_thumbnail: 1, thumbnails: [{ small: "https://cdn.publer.com/a.jpg" }, { small: "https://cdn.publer.com/b.jpg" }] }] }), "https://cdn.publer.com/b.jpg");
  assert.equal(publerThumbnail({ id: "x" }), null);
});

test("ptMidnightBetween returns a Pacific midnight strictly inside the window", async () => {
  const { ptMidnightBetween } = await import("../src/reporting.js");
  const start = Date.parse("2026-09-25T07:00:00Z"), end = Date.parse("2026-10-25T07:00:00Z");
  const mid = ptMidnightBetween(start, end)!;
  assert.equal(mid, "2026-10-10T07:00:00.000Z");
  assert.equal(ptMidnightBetween(Date.parse("2026-10-10T07:00:00Z"), Date.parse("2026-10-11T07:00:00Z")), null);
});

test("the report warmer only works while the report is in use (Nov 28 2026: its 30-day builds held the database every 8 minutes, unopened for a week)", async () => {
  const { reportInUse, REPORT_WARM_IDLE_MS } = await import("../src/reporting.js");
  const now = Date.parse("2026-11-28T10:00:00Z");
  assert.equal(reportInUse(0, now), false, "never asked since boot: no warming");
  assert.equal(reportInUse(now - 60_000, now), true);
  assert.equal(reportInUse(now - REPORT_WARM_IDLE_MS - 1, now), false, "idle for two hours: stops");
});

test("heavy work waits in one line: one job at a time, the lightest waiting job next, and a failed job does not hold the line", async () => {
  const { oneAtATime } = await import("../src/reporting.js");
  const line = oneAtATime(), started: number[] = []; let active = 0, most = 0;
  const job = (w: number, fail = false) => line(w, async () => { started.push(w); most = Math.max(most, ++active); await new Promise((r) => setTimeout(r, 5)); active--; if (fail) throw new Error("no"); return w; });
  const all = [job(30), job(90), job(1, true), job(7), job(7)].map((p) => p.then((v) => v, () => "failed"));
  assert.deepEqual(await Promise.all(all), [30, 90, "failed", 7, 7]);
  assert.deepEqual(started, [30, 1, 7, 7, 90], "the one that came first runs; then by length");
  assert.equal(most, 1);
});

test("a warm range that was heavy or failed rests for an hour (Dec 9 2026: the 30-day build, redone every 8 minutes, kept the database at its limit)", async () => {
  const { warmDue, REPORT_HEAVY_REST_MS, REPORT_HEAVY_MS } = await import("../src/reporting.js");
  const now = Date.parse("2026-12-09T21:20:00Z");
  assert.equal(warmDue(undefined, now), true, "never heavy: warmed as before");
  assert.equal(warmDue(now + REPORT_HEAVY_REST_MS, now), false);
  assert.equal(warmDue(now + REPORT_HEAVY_REST_MS, now + REPORT_HEAVY_REST_MS), true);
  assert.equal(REPORT_HEAVY_MS, 8000, "the database's statement limit");
});

test("report requests for several ranges at once read the database one after another", async (t) => {
  // Dec 9 2026: the operator's first screen asked for seven ranges together, and their chains of 8-second calls ran side by side
  const slots = Array.from({ length: 3 }, (_, i) => ({ phone_slot: `library_${i}`, handle: `account_${i}`, provider: "instagram", owner_user_id: "operator", paused: false, daily_target: 8 }));
  let active = 0, most = 0; const order: string[] = [];
  const sb: any = { from(table: string) {
    const q: any = { select() { return q; }, order() { return q; }, gte() { return q; }, lte() { return q; }, in() { return q; },
      range() { return Promise.resolve({ data: [], error: null }); },
      then(resolve: any) { return Promise.resolve({ data: table === "publer_slot_config" ? slots : [], error: null }).then(resolve); } };
    return q;
  }, async rpc(name: string, args: any) {
    if (name !== "dashboard_report_snapshots") return { data: [], error: null };
    order.push(String(args.p_start).slice(0, 10)); most = Math.max(most, ++active);
    await new Promise((r) => setTimeout(r, 25)); active--;
    return { data: [], error: null };
  } };
  const app = express();
  app.use((req: any, _res, next) => { req.auth = { user_id: "operator" }; req.profile = { role: "admin" }; next(); });
  registerReportingRoutes(app, () => sb);
  const server = createServer(app); await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const get = (from: string, to: string) => fetch(`http://127.0.0.1:${(server.address() as any).port}/api/v2/report?from=${from}&to=${to}`).then((r) => r.status);
  assert.deepEqual(await Promise.all([get("2026-09-11", "2026-12-09"), get("2026-11-10", "2026-12-09"), get("2026-12-03", "2026-12-09"), get("2026-12-09", "2026-12-09")]), [200, 200, 200, 200]);
  assert.equal(order.length, 4);
  assert.equal(most, 1, "never two report reads at the same moment");
});
