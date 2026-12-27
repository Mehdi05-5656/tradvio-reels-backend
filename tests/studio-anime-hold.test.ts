// A film waiting for its person (Dec 24 2026, src/studio-anime-hold.ts and migrations/2026_12_24_anime_hold.sql): the
// question, the three answers and their credits on a real Postgres, the cancel button, the email, the 24 hours.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { cancelJob, stoppingOf, holdMail, holdOf, holdTick, holdView } from "../src/studio-anime-hold.js";
import { fanNotice } from "../src/studio-anime-fan.js";
import { parkTick } from "../src/byo-park-watch.js";

const ANN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", BOSS = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const HOLD = { kind: "famous", n: 1, piece: 5, made_s: 39, total_s: 90, offer: true, more: true, stop_credits: 311, own_credits: 311, who: [{ id: "a", name: "Redhorn", look: "a new red one", pic: `${ANN}/j/ask/own-1-1.jpg` }, { id: "b", name: "Stripe", look: "a new blue one", pic: "someone-else/x.jpg" }] };

async function setup(t: any) {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE SCHEMA auth; CREATE SCHEMA storage;
    CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb); CREATE TABLE storage.buckets(id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    INSERT INTO auth.users VALUES ('${ANN}','ann@synthetic.invalid','{}'),('${BOSS}','boss@synthetic.invalid','{}');`);
  for (const m of ["20261027000000_studio_foundation", "20261029000000_studio_referrals_notices", "20261030000000_studio_genjutsu_suite"]) await db.exec(await readFile(`migrations/${m}.sql`, "utf8"));
  // (teams, as live has them)
  await db.exec(`ALTER TABLE studio_jobs ADD COLUMN IF NOT EXISTS payer_id uuid; CREATE TABLE IF NOT EXISTS studio_team_members(owner_id uuid, user_id uuid, status text, monthly_cap integer);
    CREATE OR REPLACE FUNCTION studio_team_spent(p_wallet uuid, p_user uuid, p_since timestamptz) RETURNS integer LANGUAGE sql STABLE AS $f$ SELECT COALESCE(-SUM(l.delta), 0)::integer FROM studio_credit_ledger l JOIN studio_jobs j ON j.id = l.job_id WHERE l.user_id = p_wallet AND l.created_at >= p_since AND j.user_id = p_user $f$;
    CREATE OR REPLACE FUNCTION studio_ledger_to_wallet() RETURNS trigger LANGUAGE plpgsql AS $f$ DECLARE p uuid; BEGIN IF NEW.job_id IS NULL THEN RETURN NEW; END IF; SELECT j.payer_id INTO p FROM studio_jobs j WHERE j.id = NEW.job_id; IF p IS NOT NULL THEN NEW.user_id := p; END IF; RETURN NEW; END $f$;
    CREATE TRIGGER w BEFORE INSERT ON studio_credit_ledger FOR EACH ROW EXECUTE FUNCTION studio_ledger_to_wallet();
    ALTER TABLE studio_jobs DROP CONSTRAINT IF EXISTS studio_jobs_tool_check;`);
  const mig = await readFile("migrations/2026_12_24_anime_hold.sql", "utf8"); await db.exec(mig); await db.exec(mig); // twice: safe to run again
  const rpc = async (fn: string, args: any[]) => (await db.query<any>(`SELECT to_jsonb(${fn}(${args.map((_, i) => `$${i + 1}`).join(",")})) r`, args)).rows[0].r;
  const balance = async (u: string) => Number((await db.query<any>("SELECT studio_balance($1) b", [u])).rows[0].b);
  /** a film of 717 credits, filming, on a balance of 1000 */
  const film = async (hold: any = HOLD, payer: string | null = null) => { const w = payer ?? ANN; await rpc("studio_grant", [w, 1000, `in_${Math.random()}`, true, null]);
    const id = (await db.query<any>(`INSERT INTO studio_jobs(user_id,tool,options,credits_reserved,payer_id,status,lease_token,lease_until,attempts,progress) VALUES ($1,'kage_motion','{}',717,$2,'running',gen_random_uuid(),now()+interval '10 minutes',1,'{"step":2,"eta_at":"x"}') RETURNING id, lease_token`, [ANN, payer])).rows[0];
    await db.query("INSERT INTO studio_credit_ledger(user_id,delta,reason,job_id) VALUES ($1,-717,'reserve',$2)", [w, id.id]);
    const j = await rpc("studio_hold", [id.id, id.lease_token, JSON.stringify(hold), null]); return { id: id.id as string, token: id.lease_token as string, j }; };
  const again = async (id: string) => (await db.query<any>("UPDATE studio_jobs SET status='running', lease_token=gen_random_uuid(), attempts=attempts+1 WHERE id=$1 RETURNING lease_token", [id])).rows[0].lease_token as string;
  return { db, rpc, balance, film, again };
}

test("the question: held by no worker, no try used up, the lease checked", async (t) => {
  const { film, rpc } = await setup(t), f = await film();
  assert.equal(f.j.status, "queued"); assert.equal(f.j.lease_token, null); assert.equal(f.j.attempts, 0); assert.equal(f.j.progress.parked, true); assert.equal(f.j.progress.eta_at, undefined); assert.ok(Date.parse(f.j.progress.hold.asked_at)); assert.equal(f.j.progress.note, "Waiting for your choice"); assert.ok(holdOf(f.j));
  await assert.rejects(rpc("studio_hold", [f.id, f.token, JSON.stringify(HOLD), null]), /lease_lost/);
});

test("our characters: the filmed part is reserved again, and a film that then fails gives everything back", async (t) => {
  const { film, rpc, balance, again } = await setup(t), f = await film(); assert.equal(await balance(ANN), 283);
  await assert.rejects(rpc("studio_hold_answer", [f.id, ANN, 1, "own"]), /insufficient_credits/); assert.equal(await balance(ANN), 283);
  await rpc("studio_grant", [ANN, 100, "pack", false, null]); const j = await rpc("studio_hold_answer", [f.id, ANN, 1, "own"]);
  assert.equal(j.credits_reserved, 1028); assert.equal(await balance(ANN), 72); assert.equal(j.progress.parked, undefined); assert.equal(j.progress.hold, undefined); assert.deepEqual([j.progress.hold_answer.n, j.progress.hold_answer.choice, j.progress.hold_extra], [1, "own", 311]); assert.equal(holdOf(j), null);
  await assert.rejects(rpc("studio_hold_answer", [f.id, ANN, 1, "own"]), /hold_answered/, "two taps pay once"); assert.equal(await balance(ANN), 72);
  // refused again later: what they agreed to before stays counted
  const tk = await again(f.id); await rpc("studio_hold", [f.id, tk, JSON.stringify({ ...HOLD, n: 2, own_credits: 20 }), null]); const k = await rpc("studio_hold_answer", [f.id, ANN, 2, "own"]); assert.equal(k.progress.hold_extra, 331); assert.equal(k.credits_reserved, 1048);
  await rpc("studio_fail", [f.id, await again(f.id), "x", false]); assert.equal(await balance(ANN), 1100);
});

test("another design costs nothing; stop pays for the filmed seconds; someone else cannot answer", async (t) => {
  const { film, rpc, balance, again } = await setup(t), f = await film();
  await assert.rejects(rpc("studio_hold_answer", [f.id, BOSS, 1, "stop"]), /job_not_found/); await assert.rejects(rpc("studio_hold_answer", [f.id, ANN, 1, "free"]), /hold_choice_unknown/); await assert.rejects(rpc("studio_hold_answer", [f.id, ANN, 7, "stop"]), /hold_answered/);
  assert.equal((await rpc("studio_hold_answer", [f.id, ANN, 1, "another"])).status, "queued"); assert.equal(await balance(ANN), 283);
  await rpc("studio_hold", [f.id, await again(f.id), JSON.stringify({ ...HOLD, n: 2, more: false, offer: false }), null]); await assert.rejects(rpc("studio_hold_answer", [f.id, ANN, 2, "another"]), /hold_no_more/); await assert.rejects(rpc("studio_hold_answer", [f.id, ANN, 2, "own"]), /hold_no_offer/);
  const j = await rpc("studio_hold_answer", [f.id, ANN, 2, "stop"]); assert.equal(j.status, "queued", "the worker finishes what is filmed"); assert.equal(await balance(ANN), 283);
  await rpc("studio_complete", [f.id, await again(f.id), "[]", 311]); assert.equal(await balance(ANN), 1000 - 311);
  const g = await film({ ...HOLD, made_s: 0, stop_credits: 0, own_credits: 0 }); const c = await rpc("studio_hold_answer", [g.id, ANN, 1, "stop"]); assert.equal(c.status, "canceled"); assert.equal(c.credits_charged, 0); assert.equal(await balance(ANN), 1000, "nothing filmed: all of it back");
});

test("a team member's film: the pool pays, up to the member's own limit", async (t) => {
  const { film, rpc, balance, db } = await setup(t), f = await film(HOLD, BOSS); await rpc("studio_grant", [BOSS, 500, "pack", false, null]); await db.query("INSERT INTO studio_team_members VALUES ($1,$2,'active',900)", [BOSS, ANN]);
  await assert.rejects(rpc("studio_hold_answer", [f.id, ANN, 1, "own"]), /member_limit_reached/); await db.query("UPDATE studio_team_members SET monthly_cap=NULL"); await rpc("studio_hold_answer", [f.id, ANN, 1, "own"]); assert.equal(await balance(BOSS), 1500 - 1028); assert.equal(await balance(ANN), 0);
});

test("canceling a waiting film is their stop, never a full refund; any other queued job is canceled as before", async () => {
  const calls: any[] = [], sb = (row: any): any => ({ from: () => { const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: row, error: null }) }; return q; }, rpc: async (n: string, a: any) => { calls.push([n, a.p_choice, a.p_n]); return { data: {}, error: null }; } });
  await cancelJob(sb({ status: "queued", progress: { parked: true, hold: { ...HOLD, n: 3 } } }), ANN, "j"); await cancelJob(sb({ status: "queued", progress: {} }), ANN, "j"); await cancelJob(sb({ status: "queued", progress: { parked: true } }), ANN, "j"); await cancelJob(sb(null), ANN, "j");
  assert.deepEqual(calls, [["studio_hold_answer", "stop", 3], ["studio_cancel", undefined, undefined], ["studio_cancel", undefined, undefined], ["studio_cancel", undefined, undefined]]);
});

test("a second cancel never throws the filmed part away: the real database, one tap after another and two at once", async (t) => {
  const { db, film, rpc, balance, again } = await setup(t);
  // the client's calls, on this database
  const row = async (id: string) => (await db.query<any>("SELECT to_jsonb(j) r FROM studio_jobs j WHERE id=$1", [id])).rows[0]?.r ?? null;
  const client = (stale?: any): any => { let first = stale; return { from: () => { let id = ""; const q: any = { select: () => q, eq: (k: string, v: string) => { if (k === "id") id = v; return q; }, maybeSingle: async () => { const r = first ?? (await row(id)); first = null; return { data: r, error: null }; } }; return q; },
    rpc: async (n: string, a: any) => { try { return { data: await rpc(n, n === "studio_cancel" ? [a.p_user, a.p_job] : [a.p_job, a.p_user, a.p_n, a.p_choice]), error: null }; } catch (e: any) { return { data: null, error: { message: String(e.message) } }; } } }; };
  const f = await film(), one = await cancelJob(client(), ANN, f.id); assert.equal(one.error, null); assert.ok(stoppingOf(one.data));
  for (let i = 0; i < 3; i++) { const r = await cancelJob(client(), ANN, f.id); assert.equal(r.error, null); assert.equal(r.data.status, "queued"); assert.equal(r.data.id, f.id); assert.equal(r.data.credits_reserved, 717, "the whole row, as the page is given"); }
  assert.equal(await balance(ANN), 283, "nothing given back while it is being finished");
  // a worker has it: the same answer, and the film is finished and charged for its seconds only
  const tk = await again(f.id); assert.equal((await cancelJob(client(), ANN, f.id)).data.status, "running"); await rpc("studio_complete", [f.id, tk, "[]", 311]); assert.equal(await balance(ANN), 1000 - 311);
  assert.match((await cancelJob(client(), ANN, f.id)).error.message, /job_not_cancelable/, "a finished film cannot be canceled");
  // two taps at once: both read the question before either answered it
  const g = await film(), seen = await row(g.id); assert.equal((await cancelJob(client(seen), ANN, g.id)).error, null); const two = await cancelJob(client(seen), ANN, g.id); assert.equal(two.error, null); assert.ok(stoppingOf(two.data)); assert.ok(stoppingOf(await row(g.id)));
  // the same with nothing filmed: canceled once, all of it back once
  const e = await film({ ...HOLD, made_s: 0, stop_credits: 0, own_credits: 0 }), was = await row(e.id); await cancelJob(client(was), ANN, e.id); const twice = await cancelJob(client(was), ANN, e.id); assert.equal(twice.error, null); assert.equal(twice.data.status, "canceled"); assert.equal(await balance(ANN), 1000, "given back once (a new period's grant starts the balance at 1000)");
  // they said "use ours" in another tab: this tap is told so, and the film goes on
  const o = await film({ ...HOLD, own_credits: 5 }), asked = await row(o.id); await rpc("studio_hold_answer", [o.id, ANN, 1, "own"]); assert.match((await cancelJob(client(asked), ANN, o.id)).error.message, /hold_answered/); assert.equal((await row(o.id)).status, "queued");
  // a job that never waited is canceled as before
  const p = (await db.query<any>("INSERT INTO studio_jobs(user_id,tool,options,credits_reserved,status) VALUES ($1,'kage_motion','{}',0,'queued') RETURNING id", [ANN])).rows[0]; assert.equal((await cancelJob(client(), ANN, p.id)).data.status, "canceled");
});

test("the page and the email say what each choice costs; only the person's own pictures are signed", async () => {
  const j = { id: "j1", user_id: ANN, status: "queued", credits_reserved: 717, options: { anime_episode: { title: "Alley" } }, progress: { parked: true, hold: { ...HOLD, asked_at: "2026-12-24T00:00:00Z" } } };
  const v = (await holdView(j, async (k) => (k ? `signed:${k}` : null)))!; assert.equal(v.until, "2026-12-25T00:00:00.000Z"); assert.equal(v.who[0].url, `signed:${ANN}/j/ask/own-1-1.jpg`); assert.equal(v.who[1].url, null); assert.deepEqual([v.stop_credits, v.own_credits, v.reserved, v.made_seconds, v.seconds], [311, 311, 717, 39, 90]);
  assert.equal(await holdView({ ...j, status: "running" }, async () => null), null);
  const m = holdMail(j); assert.match(m.subject, /Redhorn and Stripe/); assert.match(m.text, /39 of 90 s are filmed/); assert.match(m.text, /311 credits more/); assert.match(m.text, /You keep the 39 s that are filmed, for 311 credits\. The other 406 credits come back/); assert.match(m.text, /24 hours/); assert.match(m.text, /#studio\/anime/);
  assert.match(holdMail({ ...j, progress: { hold: { ...HOLD, made_s: 0, stop_credits: 0, own_credits: 0 } } }).text, /Nothing was filmed, so all your credits come back/);
  const n = fanNotice("Redhorn"); assert.match(n.lines.join(" "), /pause and ask you/); assert.match(n.lines.join(" "), /pay only for the seconds already filmed/); assert.doesNotMatch(n.lines.join(" "), /our own version/);
});

test("the watch: one email after 3 minutes, the stop at 24 hours; the parked-chat watch leaves these films alone", async () => {
  const T0 = Date.parse("2026-12-24T00:00:00Z"), row: any = { id: "j1", user_id: ANN, status: "queued", credits_reserved: 717, options: { anime_episode: { title: "Alley" } }, progress: { parked: true, parked_at: "2026-12-24T00:00:00Z", hold: { ...HOLD, asked_at: "2026-12-24T00:00:00Z" } } }, rpcs: string[] = [], sent: any[] = [];
  const sb: any = { auth: { admin: { getUserById: async () => ({ data: { user: { email: "ann@synthetic.invalid" } } }) } }, rpc: async (n: string, a: any) => { rpcs.push(`${n}:${a.p_choice ?? ""}`); return { data: 0, error: null }; },
    from: () => { let up: any = null; const q: any = {}; for (const f of ["select", "eq", "not"]) q[f] = () => q; q.limit = async () => ({ data: [structuredClone(row)], error: null }); q.update = (v: any) => { up = v; return q; }; q.then = (r: any) => { if (up) Object.assign(row, up); return Promise.resolve({ data: [{ id: row.id }], error: null }).then(r); }; return q; } };
  const deps = (now: number): any => ({ now: () => now, log: () => undefined, env: { RESEND_API_KEY: "r", STUDIO_MAIL_FROM: "Clone8 <a@clone8.io>" }, fetch: async (_u: string, i: any) => { sent.push(JSON.parse(i.body)); return new Response('{"id":"1"}'); } });
  assert.deepEqual(await holdTick(sb, deps(T0 + 60_000)), { mailed: 0, stopped: 0 }); assert.deepEqual(await holdTick(sb, deps(T0 + 200_000)), { mailed: 1, stopped: 0 }); assert.deepEqual(await holdTick(sb, deps(T0 + 400_000)), { mailed: 0, stopped: 0 }); assert.equal(sent.length, 1);
  await parkTick(sb, deps(T0 + 4 * 3600_000)); assert.equal(sent.length, 1, "no 'open your chat' email"); rpcs.length = 0;
  assert.deepEqual(await holdTick(sb, deps(T0 + 24 * 3600_000)), { mailed: 0, stopped: 1 }); assert.deepEqual(rpcs, ["studio_hold_answer:stop"]);
});
