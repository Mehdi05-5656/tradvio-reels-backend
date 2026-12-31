// "Make all" (src/studio-show-make.ts; owner, Dec 30 2026): the characters and places of a project made in one run. On a
// real Postgres with the real migrations, so credits, leases and the cast are what production would do; the engines' answers
// are given here.
import test from "node:test";
import assert from "node:assert/strict";
import { MAKE, pack, quoteAnimeMake, runAnimeMakeJob, unpack } from "../src/studio-show-make.js";
import { addNote, notesOf } from "../src/studio-show-room.js";
import { readShow } from "../src/studio-cartoon.js";
import { RecastError } from "../src/studio-recast.js";
import { creditValueFloor } from "../src/studio-pricing.js";
import { placesConfig, placeUsd } from "../src/studio-show-place.js";
import { featureOf } from "../src/margin-watch.js";
import { failedWhy, jobNoun } from "../src/studio-notices.js";
import { pageMake, PLANS } from "../src/studio.js";
import { ANN, animeShow, BOB, pgSb, studioDb } from "./helpers/pg-sb.js";

const ENV: any = { ANTHROPIC_API_KEY: "a", FAL_KEY: "f", HIGGSFIELD_API_KEY: "h", STUDIO_ANIME_ENABLED: "true", STUDIO_ANIME_OPEN: "true", STUDIO_ANIME_ROOM: "on", STUDIO_ANIME_FAN: "off" }, FLOOR = creditValueFloor(PLANS), O = { admin: false, env: ENV, deps: { log: () => undefined, fetch: (async () => new Response("down", { status: 400 })) as any } };
let db: any; test.after(() => db?.close());
async function start() {
  db ??= await studioDb(); await db.exec("TRUNCATE studio_shows, studio_episodes, studio_jobs, studio_projects, studio_assets, studio_customers, studio_credit_ledger, studio_failures CASCADE");
  const sb = pgSb(db, {}), show = await animeShow(sb); await sb.from("studio_customers").insert({ user_id: ANN, plan_id: "starter", status: "active", parallel_jobs: 1, period_start: "2026-12-01", period_end: "2027-02-01" });
  const g = await sb.rpc("studio_grant", { p_user: ANN, p_credits: 5000, p_ref: `in_${Math.random()}`, p_expire_previous: true, p_note: null }); assert.equal(g.error, null);
  const note = async (kind: any, name: string, body: string) => (await addNote(sb, ANN, show.id, { kind, name, body }, "you")).id;
  const ids = { tower: await note("place", "Bell tower", "Leans toward the sea."), boats: await note("place", "Boathouse", "A shed on stilts over black water."), rafi: await note("person", "Rafi", "A thin boy of nineteen."), sana: await note("person", "Sana", "A tall woman in a grey coat.") };
  await addNote(sb, ANN, show.id, { kind: "look", body: `Only black, white and one warm colour, ${"with ink lines of an even weight ".repeat(4)}`, always: true }, "you");
  const items = [{ note_id: ids.tower }, { note_id: ids.boats }, { note_id: ids.rafi, name: "Rafi", describe: "A thin boy of nineteen in a patched orange work jacket." }, { note_id: ids.sana, name: "Sana", describe: "A tall woman in a long grey coat with silver hair." }];
  return { sb, id: show.id as string, ids, items };
}
/** The engines: every picture asked for is kept; `lose` names those whose picture never comes. */
const engines = (lose: RegExp | null = null) => { let n = 0; const sent: Array<{ n: number; prompt: string; url: string }> = []; return { sent, fetch: (async (u: string, i: any = {}) => {
  if (/anthropic/.test(u)) return new Response(JSON.stringify({ model: "m", usage: {}, stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ look: "A grey stone tower left.", rules: [1], keep: [1], numbers: [1] }) }] }), { status: 200 });
  if (i.method === "POST") { const k = ++n; sent.push({ n: k, prompt: String(JSON.parse(i.body).prompt), url: u }); return new Response(JSON.stringify({ request_id: `r${k}`, status_url: `https://q/${k}/status`, response_url: `https://q/${k}` }), { status: 200 }); }
  const k = Number(/q\/(\d+)/.exec(u)?.[1]); if (/\/status/.test(u)) return new Response(JSON.stringify({ status: "COMPLETED" }), { status: 200 });
  if (/^https:\/\/q\//.test(u)) return new Response(JSON.stringify(lose?.test(sent.find((x) => x.n === k)!.prompt) ? { images: [] } : { images: [{ url: `https://img/${k}.jpg` }], image: { url: `https://img/${k}.png` } }), { status: 200 });
  return new Response(Buffer.from(`jpg ${u}`), { status: 200 }); }) as any }; };
const begin = async (sb: any, q: any) => { const made = await sb.rpc("studio_create_job", { p_user: ANN, p_tool: "instrument", p_asset: null, p_options: q.options, p_credits: q.credits }); assert.equal(made.error, null, made.error?.message); return claim(sb, made.data.id); };
const claim = async (sb: any, id: string) => { await db.exec(`UPDATE studio_jobs SET status='running', lease_token=gen_random_uuid(), lease_until=now()+interval '9 min' WHERE id='${id}'`); return (await sb.from("studio_jobs").select("*").eq("id", id).maybeSingle()).data; };
/** As studio-instruments.ts gives them. */
const hooks = (sb: any, job: any, seen: any[] = []) => ({ renew: async (p: any) => { seen.push(p); const r = await sb.rpc("studio_renew", { p_job: job.id, p_token: job.lease_token, p_progress: { ...(job.progress ?? {}), ...p } }); if (r.data !== true) throw new RecastError("lease_lost"); job.progress = { ...(job.progress ?? {}), ...p }; },
  fail: async (code: string) => { const r = await sb.rpc("studio_fail", { p_job: job.id, p_token: job.lease_token, p_reason: code, p_retry: false }); assert.equal(r.error, null, r.error?.message); return "failed"; } });
const deps = (e: any) => ({ env: ENV, fetch: e.fetch, sleep: async () => undefined, log: () => undefined, small: async (b: Buffer) => b, trim: async (b: Buffer) => b }) as any;
const jobOf = async (sb: any, id: string) => (await sb.from("studio_jobs").select("*").eq("id", id).maybeSingle()).data, balance = async (sb: any) => (await sb.from("studio_credit_ledger").select("delta").eq("user_id", ANN)).data.reduce((s: number, x: any) => s + x.delta, 0);

test("one run on a plan with one run at a time: every character joins the cast, every place gets its picture, for the sum of their prices", async () => {
  const { sb, id, ids, items } = await start(), q: any = await quoteAnimeMake(sb, ANN, { show_id: id, items }, PLANS, O), had = await balance(sb), a = q.options.anime_make;
  assert.equal(q.credits, a.items.reduce((s: number, x: any) => s + x.credits, 0)); assert.equal(a.items.filter((x: any) => x.kind === "place").every((x: any) => x.credits === placesConfig(FLOOR).one), true); assert.deepEqual(a.left, []);
  assert.ok(q.credits * FLOOR >= q.options.usd * 2 - 1e-9, "half of it is margin at the cheapest credit"); assert.ok(placeUsd(1) < q.options.usd);
  // the show's look is kept once, not with each of them
  assert.equal(JSON.stringify(q.options).split("with ink lines of an even weight with ink lines").length - 1 <= 3, true, "the look is kept once"); assert.match(unpack(a.items[0].ask, a.shared).anime_place.from.looks, /one warm colour/);
  const job = await begin(sb, q), e = engines(), said: any[] = []; assert.equal(await runAnimeMakeJob(sb, deps(e), job, hooks(sb, job, said)), "done");
  const show = await readShow(sb, ANN, id, "anime"), mine = show.cast.filter((c) => c.job_id === job.id); assert.deepEqual(mine.map((c) => c.name).sort(), ["Rafi", "Sana"]); assert.equal(new Set(mine.map((c) => c.job_item)).size, 2); assert.equal(new Set(mine.map((c) => c.asset_id)).size, 2); assert.equal(show.cast.length, 4);
  for (const n of (await notesOf(sb, ANN, id)).filter((x) => x.kind === "place")) { assert.equal(n.pictures.length, 1, n.name); assert.equal(n.chosen, n.pictures[0].id); }
  const done = await jobOf(sb, job.id); assert.deepEqual([done.status, done.credits_charged], ["done", q.credits]); assert.equal(await balance(sb), had - q.credits); assert.equal(new Set(done.outputs.map((o: any) => o.key)).size, done.outputs.length); assert.equal(done.outputs.length, 6, "two places, two characters, their two poses");
  assert.equal(said.at(-1).note, "4 of 4 ready"); void ids;
});

test("what cannot be made is left out with its reason before anything is charged; nobody else's project; nothing twice", async () => {
  const { sb, id, ids, items } = await start(); await sb.from("studio_show_notes").update({ pictures: [{ id: "x", key: "k", bucket: "studio-outputs", how: "words", at: "2026-12-30" }] }).eq("id", ids.tower);
  const q: any = await quoteAnimeMake(sb, ANN, { show_id: id, items: [...items.slice(0, 2), { ...items[2], describe: "short" }, items[3], items[3], { note_id: "99999999-9999-4999-8999-999999999999", name: "Gone" }] }, PLANS, O), a = q.options.anime_make;
  assert.deepEqual(a.items.map((x: any) => [x.n, x.name]), [[0, "Boathouse"], [1, "Sana"]]); assert.deepEqual(a.left.map((x: any) => x.name), ["Bell tower", "Rafi", "Gone"]); assert.ok(a.left.every((x: any) => x.text.length > 10));
  await assert.rejects(quoteAnimeMake(sb, BOB, { show_id: id, items }, PLANS, O)); await assert.rejects(quoteAnimeMake(sb, ANN, { show_id: id, items: [items[0]] }, PLANS, O), (e: any) => e.code === "make_none" && e.status === 422); await assert.rejects(quoteAnimeMake(sb, ANN, { show_id: id, items: [] }, PLANS, O), /nothing to make/);
  await assert.rejects(quoteAnimeMake(sb, ANN, { show_id: id, items: Array.from({ length: MAKE.most + 1 }, (_, i) => ({ note_id: `99999999-9999-4999-8999-${String(i).padStart(12, "0")}` })) }, PLANS, O), /in one go/); await assert.rejects(quoteAnimeMake(sb, ANN, { show_id: id, items }, PLANS, { ...O, env: { ...ENV, STUDIO_ANIME_ROOM: "" } }), /opens soon/);
  const q3: any = await quoteAnimeMake(sb, ANN, { show_id: id, items: [{ note_id: "p:Aki", name: "Aki", describe: "A boy of twelve in a yellow raincoat." }] }, PLANS, O); assert.deepEqual(q3.options.anime_make.items.map((x: any) => [x.kind, x.note_id, x.name]), [["person", "p:Aki", "Aki"]], "someone the writer proposed has no entry");
  // pressed again while the first press is still going: those are not made twice
  await begin(sb, q); const again: any = await quoteAnimeMake(sb, ANN, { show_id: id, items: items.slice(1) }, PLANS, O); assert.deepEqual([again.options.anime_make.items.map((x: any) => x.name), again.options.anime_make.left.map((x: any) => x.code)], [["Rafi"], ["make_busy", "make_busy"]]);
});

test("one that does not come out costs nothing, says so, and does not stop the others; none at all fails the run whole", async () => {
  const { sb, id, ids, items } = await start(), q: any = await quoteAnimeMake(sb, ANN, { show_id: id, items }, PLANS, O), had = await balance(sb), job = await begin(sb, q), e = engines(/Boathouse/); assert.equal(await runAnimeMakeJob(sb, deps(e), job, hooks(sb, job)), "done");
  const done = await jobOf(sb, job.id), lost = q.options.anime_make.items.find((x: any) => x.note_id === ids.boats); assert.equal(done.credits_charged, q.credits - lost.credits); assert.equal(await balance(sb), had - done.credits_charged); assert.equal(done.progress.items[lost.n].state, "failed"); assert.equal((await readShow(sb, ANN, id, "anime")).cast.length, 4);
  // (kept for the owner's watch, as any drawing that stops)
  await new Promise((r) => setTimeout(r, 60)); const kept = (await sb.from("studio_failures").select("*")).data; assert.equal(kept.length, 1); assert.match(kept[0].detail, /Boathouse/);
  // the page gets who, where and how far; not what the painters were told
  const seen = pageMake(done); assert.deepEqual(seen.progress.items[lost.n], { state: "failed", code: done.progress.items[lost.n].code }); assert.ok(!/shared|ask|one warm colour/.test(JSON.stringify([seen.options, seen.progress]))); assert.equal(pageMake(kept), kept);
  const s2 = await start(), q2: any = await quoteAnimeMake(s2.sb, ANN, { show_id: s2.id, items: s2.items.slice(0, 2) }, PLANS, O), before = await balance(s2.sb), j2 = await begin(s2.sb, q2); assert.equal(await runAnimeMakeJob(s2.sb, deps(engines(/./)), j2, hooks(s2.sb, j2)), "failed"); assert.equal((await jobOf(s2.sb, j2.id)).status, "failed"); assert.equal(await balance(s2.sb), before);
});

test("a restart in the middle goes on where it was: nothing drawn or paid for twice, nobody in the cast twice", async () => {
  const { sb, id, items } = await start(), q: any = await quoteAnimeMake(sb, ANN, { show_id: id, items }, PLANS, O), job = await begin(sb, q), e = engines(); let writes = 0; const h = hooks(sb, job);
  // the server goes away after a few steps: its lease is given to another
  const cut = { ...h, renew: async (p: any) => { if (++writes === 9) await db.exec(`UPDATE studio_jobs SET lease_token=gen_random_uuid() WHERE id='${job.id}'`); return h.renew(p); } };
  assert.equal(await runAnimeMakeJob(sb, deps(e), job, cut), "lease_lost"); const first = e.sent.length, mid = await jobOf(sb, job.id); assert.equal(mid.status, "running"); assert.ok(first > 0);
  const had = Object.values(mid.progress.items).filter((x: any) => x.request || x.requests || x.state).length; assert.ok(had > 0); const next = await claim(sb, job.id); assert.equal(await runAnimeMakeJob(sb, deps(e), next, hooks(sb, next)), "done");
  const show = await readShow(sb, ANN, id, "anime"); assert.deepEqual(show.cast.map((c) => c.name).sort(), ["Jun", "Kaoru", "Rafi", "Sana"]); for (const n of (await notesOf(sb, ANN, id)).filter((x) => x.kind === "place")) assert.equal(n.pictures.length, 1); assert.equal((await jobOf(sb, job.id)).credits_charged, q.credits);
  // four sheets or places and two poses; at most the one request whose id was not yet kept is asked for again
  assert.ok(e.sent.length <= 6 + 4, `${e.sent.length} pictures asked for`);
});

test("long texts are kept once and come back as they were; the run has its own name everywhere", () => {
  const look = "x".repeat(200), items: any[] = [0, 1].map((n) => ({ n, kind: "place", note_id: "a", name: "b", credits: 5, ask: { endpoint: "e", anime_place: { name: "b", count: 1, from: { looks: look, frame: look, body: look, style: null } } } })), p = pack(items);
  assert.equal(p.shared.length, 1); assert.deepEqual(p.items.map((x) => unpack(x.ask, p.shared)), items.map((x) => x.ask));
  const job = { tool: "instrument", options: { anime_make: { items: [] } }, outputs: [] }; assert.equal(featureOf(job as any), "SEKAI characters and places"); assert.equal(jobNoun(job), "set of characters and places"); assert.match(failedWhy(job)!, /Nothing was charged/);
});

test("a connection that drops while one is being made: the same order is asked about again, never a second one, and it is made", async () => {
  const { sb, id, items } = await start(), q: any = await quoteAnimeMake(sb, ANN, { show_id: id, items: items.slice(0, 3) }, PLANS, O), job = await begin(sb, q), e = engines(), lost = new Set<string>(), said: any[] = [];
  const shaky = (async (u: string, i: any = {}) => { if (i.method !== "POST" && /\/status/.test(u) && !lost.has(u)) { lost.add(u); throw new TypeError("fetch failed"); } return e.fetch(u, i); }) as any;
  assert.equal(await runAnimeMakeJob(sb, { ...deps(e), fetch: shaky }, job, hooks(sb, job, said)), "done"); const done = await jobOf(sb, job.id);
  assert.deepEqual([done.status, done.credits_charged], ["done", q.credits]); assert.ok(lost.size >= 3); assert.equal(e.sent.filter((x) => /seedream|text-to-image|nano/i.test(x.url)).length, new Set(e.sent.map((x) => x.prompt)).size, "nothing ordered twice");
});
