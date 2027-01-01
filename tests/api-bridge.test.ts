import test from "node:test";
import assert from "node:assert/strict";
import { apiDb, ANN, OWNER } from "./helpers/api-db.js";
import { hashKey, newKey } from "../src/api/keys.js";
import { checkRequest, publicJob, requestHash } from "../src/api/jobs.js";
import { ADAPTERS, bridgeTick, presentJob, type BridgeDeps } from "../src/api/bridge.js";
import { deliverDue } from "../src/api/dispatcher.js";

const USD = 1_000_000;
const CAPTIONS = { source_url: "https://files.example.com/talk.mp4", duration_seconds: 95 };
const CLIPS = { source_url: "https://files.example.com/show.mp4", duration_seconds: 3600, count: 10 };

/** A workspace with money and a live key, and the three things the bridge reaches outside for, faked:
 *  the link importer (a library row, as the real one leaves), the Clips tool's own options, and signed links. */
async function world(t: any, o: { fund?: number; realSeconds?: number; owner?: string } = {}) {
  const x = await apiDb(t), owner = o.owner ?? ANN;
  const ws = (await x.db.query<any>("INSERT INTO api_workspaces(owner_user_id) VALUES($1) RETURNING id", [owner])).rows[0].id as string;
  const k = newKey("live");
  const key = (await x.db.query<any>("INSERT INTO api_keys(workspace_id,name,mode,prefix,secret_hash) VALUES($1,'k','live',$2,$3) RETURNING id", [ws, k.prefix, hashKey(k.key)])).rows[0].id as string;
  if (o.fund !== 0) await x.rpc("api_grant", { p_workspace: ws, p_micros: (o.fund ?? 50) * USD, p_reason: "topup", p_ref: "pi_1", p_note: null });
  const imports: string[] = [], logs: string[] = [];
  let failImport: Error | null = null;
  const deps: BridgeDeps = {
    log: (l) => logs.push(l), worker: "test-bridge",
    importFile: async (_sb, u, url, col) => {
      if (failImport) throw failImport;
      imports.push(url);
      const id = (await x.db.query<any>("INSERT INTO studio_assets(user_id,kind,name,object_key,bytes,probe,collection_id) VALUES($1::uuid,'video','in.mp4',$1::uuid::text||'/src-'||gen_random_uuid()::text||'.mp4',1000,$2,$3) RETURNING id", [u, JSON.stringify({ duration: o.realSeconds ?? 95 }), col])).rows[0].id;
      return { asset_id: id };
    },
    quoteClips: async (_owner, asset, options) => ({ options: { platform: "upload", format: options.format, length: options.length, count: options.count, seconds: Math.round(asset.probe.duration), source: { platform: "upload", asset_id: asset.id, title: "The show" }, price: { analysis: 99, per_clip: 9 } } }),
    signedUrl: async (_sb, bucket, key, seconds) => `https://signed.test/${bucket}/${key}?s=${seconds}`,
  };
  const submit = async (endpoint: string, input: any, extra: { hook?: string } = {}) => {
    const c = checkRequest(endpoint, input);
    return (await x.rpc("api_create_job", { p_workspace: ws, p_key: key, p_mode: "live", p_endpoint: endpoint, p_request: c.input, p_quote_micros: c.quote.amount_micros, p_idempotency_key: null, p_request_hash: requestHash(endpoint, c.input, null), p_webhook_url: extra.hook ?? null })).job;
  };
  const job = async (id: string) => (await x.db.query<any>("SELECT to_jsonb(j.*) r FROM api_jobs j WHERE id=$1", [id])).rows[0].r;
  const studio = async (apiJob: string) => { const j = await job(apiJob); return j.studio_job_id ? (await x.db.query<any>("SELECT to_jsonb(s.*) r FROM studio_jobs s WHERE id=$1", [j.studio_job_id])).rows[0]?.r ?? null : null; };
  const balance = async () => Number(await x.rpc("api_balance", { p_workspace: ws }));
  /** What the Studio's Captions worker leaves behind for a finished run. */
  const captionsWorkerDone = async (apiJob: string, seconds = 95) => {
    const s = await studio(apiJob);
    const out = (await x.db.query<any>("INSERT INTO studio_assets(user_id,kind,name,object_key,bytes,probe) VALUES($1::uuid,'video','in (captions).mp4',$1::uuid::text||'/out-'||gen_random_uuid()::text||'.mp4',2000,$2) RETURNING id", [s.user_id, JSON.stringify({ duration: seconds })])).rows[0].id;
    await x.db.query("UPDATE studio_jobs SET status='done', credits_charged=0, finished_at=now(), progress=$2 WHERE id=$1", [s.id, JSON.stringify({ stage: "done", made: [{ asset_id: out, source: s.options.items[0].asset_id, credits: 0 }] })]);
    return out as string;
  };
  return { ...x, ws, key, owner, deps, imports, logs, submit, job, studio, balance, captionsWorkerDone, tick: () => bridgeTick(x.sb, deps), failImportWith: (e: Error | null) => { failImport = e; } };
}

test("captions, end to end: fetched once, handed over with zero credits, settled for what was made", async (t) => {
  const w = await world(t);
  const j = await w.submit("captions", CAPTIONS, { hook: "https://hooks.example.com/job" });
  const held = Number(j.reserved_micros);
  assert.ok(held > 0 && (await w.balance()) === 50 * USD - held);
  assert.deepEqual(await w.tick(), { handed: 1, stopped: 0, settled: 0 });
  const s = await w.studio(j.id);
  assert.deepEqual([s.tool, s.user_id, s.status, s.credits_reserved], ["captions", w.owner, "queued", 0], "the workspace owner's job, with no credits involved");
  assert.ok(s.hidden_at && s.notified_at && s.push_notified_at, "kept out of the app's job list and its notices");
  assert.deepEqual([s.options.via, s.options.api_job_id, s.options.items.length, s.options.items[0].credits], ["api", j.id, 1, 0]);
  const folder = (await w.db.query<any>("SELECT name, kind, user_id FROM studio_collections")).rows;
  assert.deepEqual(folder, [{ name: "API", kind: "folder", user_id: w.owner }], "the file landed in the owner's API folder");
  assert.equal(s.options.items[0].collection_id, (await w.db.query<any>("SELECT id FROM studio_collections")).rows[0].id);
  // while the Studio's worker has it, ticks change nothing and fetch nothing again
  assert.deepEqual(await w.tick(), { handed: 0, stopped: 0, settled: 0 });
  assert.equal(w.imports.length, 1);
  assert.equal((await w.job(j.id)).status, "running");

  const out = await w.captionsWorkerDone(j.id, 95);
  assert.deepEqual(await w.tick(), { handed: 0, stopped: 0, settled: 1 });
  const done = await w.job(j.id);
  assert.deepEqual([done.status, done.units, done.result.files.map((f: any) => f.file_id)], ["done", { minute: 1.6 }, [out]]);
  assert.equal(done.charged_micros, held, "95 seconds were declared and 95 were captioned: charged exactly the quote");
  assert.equal(await w.balance(), 50 * USD - held);
  // the caller sees links, not our storage keys or anything internal
  const shown: any = await presentJob(w.sb, done, { signedUrl: w.deps.signedUrl });
  assert.match(shown.output.files[0].url, /^https:\/\/signed\.test\/studio-uploads\/.+\?s=86400$/);
  assert.ok(shown.output.files[0].url_expires_at);
  assert.ok(!("_file_id" in shown.input) && !JSON.stringify(shown).includes("studio_job"), "nothing internal is shown");
  assert.deepEqual(Object.keys(publicJob(done).input as object).sort(), ["duration_seconds", "language", "source_url", "style"]);
  // and the webhook carries the same view
  let body: any = null;
  await deliverDue(w.sb, { fetch: (async (_u: string, init: any) => { body = JSON.parse(init.body); return { status: 200 }; }) as any, safeUrl: async () => undefined, present: (job) => presentJob(w.sb, job, { signedUrl: w.deps.signedUrl }), log: () => undefined });
  assert.deepEqual([body.type, body.data.job.status, body.data.job.output.files.length], ["job.done", "done", 1]);
  assert.match(body.data.job.output.files[0].url, /^https:\/\/signed\.test\//);
});

test("a shorter result is charged less and the rest of the hold comes back", async (t) => {
  const w = await world(t, { realSeconds: 40 });
  const j = await w.submit("captions", { ...CAPTIONS, duration_seconds: 300 });
  await w.tick();
  await w.captionsWorkerDone(j.id, 40);
  await w.tick();
  const done = await w.job(j.id);
  assert.deepEqual(done.units, { minute: 1 });
  assert.ok(done.charged_micros < done.reserved_micros);
  assert.equal(await w.balance(), 50 * USD - done.charged_micros);
});

test("clips, end to end: the tool's own options, a collection for the run, charged per clip made", async (t) => {
  const w = await world(t, { realSeconds: 3600 });
  const j = await w.submit("clips", CLIPS);
  assert.deepEqual(await w.tick(), { handed: 1, stopped: 0, settled: 0 });
  const s = await w.studio(j.id);
  assert.deepEqual([s.tool, s.credits_reserved, s.options.platform, s.options.count, s.options.via], ["clips", 0, "upload", 10, "api"]);
  assert.ok(s.asset_id, "the source video rides on the job, as the Clips worker expects");
  const col = (await w.db.query<any>("SELECT id, kind, status, job_id, source FROM studio_collections WHERE kind='clips'")).rows[0];
  assert.deepEqual([col.id, col.status, col.job_id, col.source.api_job_id], [s.options.collection_id, "processing", s.id, j.id]);
  // the worker makes 7 of the 10 asked for
  for (let i = 0; i < 7; i++) await w.db.query("INSERT INTO studio_assets(user_id,kind,name,object_key,bytes,probe,collection_id,created_at) VALUES($1::uuid,'video',$2,$1::uuid::text||'/clip-'||gen_random_uuid()::text||'.mp4',500,$3,$4, now() + ($5 || ' seconds')::interval)", [w.owner, `clip ${i + 1}.mp4`, JSON.stringify({ duration: 30 + i, title: `Moment ${i + 1}`, score: 90 - i }), col.id, String(i)]);
  await w.db.query("INSERT INTO studio_assets(user_id,kind,name,object_key,bytes,probe,collection_id,status) VALUES($1::uuid,'video','half.mp4',$1::uuid::text||'/x.mp4',1,'{}',$2,'uploading')", [w.owner, col.id]);
  await w.db.query("UPDATE studio_jobs SET status='done', finished_at=now(), progress='{\"made_count\":7}' WHERE id=$1", [s.id]);
  assert.deepEqual(await w.tick(), { handed: 0, stopped: 0, settled: 1 });
  const done = await w.job(j.id);
  assert.deepEqual([done.status, done.units], ["done", { source_minute: 60, clip: 7 }]);
  assert.deepEqual(done.result.files.map((f: any) => [f.title, f.score]).slice(0, 2), [["Moment 1", 90], ["Moment 2", 89]]);
  const perClip = (Number(done.reserved_micros) - Number(done.charged_micros)) / 3;
  assert.ok(perClip > 0 && Number.isInteger(perClip), "the three clips that were not made are not charged");
  assert.equal(await w.balance(), 50 * USD - done.charged_micros);
});

test("a job the worker could not do costs nothing and says why", async (t) => {
  const w = await world(t);
  const a = await w.submit("captions", CAPTIONS), b = await w.submit("captions", CAPTIONS);
  await w.tick();
  await w.db.query("UPDATE studio_jobs SET status='failed', error_code='captions_no_speech', finished_at=now() WHERE id=$1", [(await w.studio(a.id)).id]);
  await w.db.query("UPDATE studio_jobs SET status='failed', error_code='recast_nsfw', finished_at=now() WHERE id=$1", [(await w.studio(b.id)).id]);
  assert.equal((await w.tick()).settled, 2);
  const fa = await w.job(a.id), fb = await w.job(b.id);
  assert.deepEqual([fa.status, fa.error_code, fa.charged_micros], ["failed", "captions_no_speech", 0]);
  assert.match(fa.error_message, /Nobody speaks.*Nothing was charged/);
  assert.deepEqual([fb.status, fb.error_code], ["refused", "recast_nsfw"]);
  assert.equal(await w.balance(), 50 * USD);
  // a finished job with nothing in it, and one whose Studio job vanished
  const c = await w.submit("captions", CAPTIONS), d = await w.submit("captions", CAPTIONS);
  await w.tick();
  await w.db.query("UPDATE studio_jobs SET status='done', finished_at=now(), progress='{\"made\":[]}' WHERE id=$1", [(await w.studio(c.id)).id]);
  await w.db.query("DELETE FROM studio_jobs WHERE id=$1", [(await w.studio(d.id)).id]);
  await w.tick();
  assert.deepEqual([(await w.job(c.id)).error_code, (await w.job(d.id)).error_code], ["nothing_made", "job_lost"]);
  assert.equal(await w.balance(), 50 * USD);
});

test("a file longer than declared, or one that cannot be fetched, stops before any work", async (t) => {
  const w = await world(t, { realSeconds: 400 });
  const j = await w.submit("captions", CAPTIONS); // says 95 seconds; the file is 400
  assert.deepEqual(await w.tick(), { handed: 0, stopped: 1, settled: 0 });
  const stopped = await w.job(j.id);
  assert.deepEqual([stopped.status, stopped.error_code, stopped.studio_job_id], ["failed", "longer_than_declared", null]);
  assert.equal((await w.db.query<any>("SELECT count(*)::int n FROM studio_jobs")).rows[0].n, 0);
  w.failImportWith(Object.assign(new Error("Only https links are fetched"), { code: "link_unsafe", retry: false }));
  const k = await w.submit("captions", CAPTIONS);
  await w.tick();
  assert.deepEqual([(await w.job(k.id)).status, (await w.job(k.id)).error_code], ["failed", "source_unreadable"]);
  assert.equal(await w.balance(), 50 * USD);
});

test("trouble while preparing is tried three times, without fetching a kept file again, then given up at no charge", async (t) => {
  const w = await world(t);
  w.failImportWith(new Error("socket hang up"));
  const j = await w.submit("captions", CAPTIONS);
  for (let i = 1; i <= 3; i++) {
    assert.deepEqual(await w.tick(), { handed: 0, stopped: 0, settled: 0 });
    assert.deepEqual([(await w.job(j.id)).status, (await w.job(j.id)).attempts], ["running", i]);
    assert.deepEqual(await w.tick(), { handed: 0, stopped: 0, settled: 0 }, "not retried before its minute is up");
    await w.db.query("UPDATE api_jobs SET lease_until = now() - interval '1 second' WHERE id=$1", [j.id]);
  }
  await w.tick();
  const dead = await w.job(j.id);
  assert.deepEqual([dead.status, dead.error_code, dead.charged_micros], ["failed", "could_not_start", 0]);
  assert.equal(await w.balance(), 50 * USD);
  // a crash after the file was fetched: the next attempt uses the kept file
  w.failImportWith(null);
  const k = await w.submit("captions", CAPTIONS);
  const real = ADAPTERS.captions, calls = { n: 0 };
  w.deps.adapters = { captions: { ...real, prepare: async (c) => { const p = await real.prepare(c); if (++calls.n === 1) throw new Error("crashed after the fetch"); return p; } } };
  await w.tick();
  assert.ok((await w.job(k.id)).request._file_id, "the fetched file is remembered on the job");
  await w.db.query("UPDATE api_jobs SET lease_until = now() - interval '1 second' WHERE id=$1", [k.id]);
  assert.equal((await w.tick()).handed, 1);
  assert.equal(w.imports.length, 1, "fetched once");
});

test("jobs at once: only as many as the workspace may run are handed over, oldest first; the next starts when one ends", async (t) => {
  const w = await world(t, { fund: 10 }); // under $25 added: two at once
  const ids: string[] = [];
  for (let i = 0; i < 4; i++) { ids.push((await w.submit("captions", CAPTIONS)).id); await w.db.query("UPDATE api_jobs SET created_at = now() - ($2 || ' seconds')::interval WHERE id=$1", [ids[i], String(100 - i)]); }
  assert.equal((await w.tick()).handed, 2);
  assert.deepEqual(await Promise.all(ids.map(async (id) => (await w.job(id)).status)), ["running", "running", "queued", "queued"]);
  assert.equal((await w.tick()).handed, 0);
  await w.captionsWorkerDone(ids[0]);
  assert.deepEqual(await w.tick(), { handed: 1, stopped: 0, settled: 1 }, "the place freed by the finished job is taken in the same pass");
  assert.deepEqual(await Promise.all(ids.map(async (id) => (await w.job(id)).status)), ["done", "running", "running", "queued"]);
  // another workspace's job is not held back by this one's line
  const ws2 = (await w.db.query<any>("INSERT INTO api_workspaces(owner_user_id) VALUES($1) RETURNING id", [OWNER])).rows[0].id;
  const k2 = newKey("live");
  const key2 = (await w.db.query<any>("INSERT INTO api_keys(workspace_id,name,mode,prefix,secret_hash) VALUES($1,'k','live',$2,$3) RETURNING id", [ws2, k2.prefix, hashKey(k2.key)])).rows[0].id;
  await w.rpc("api_grant", { p_workspace: ws2, p_micros: 5 * USD, p_reason: "topup", p_ref: "pi_2", p_note: null });
  const c2 = checkRequest("captions", CAPTIONS);
  const theirs = (await w.rpc("api_create_job", { p_workspace: ws2, p_key: key2, p_mode: "live", p_endpoint: "captions", p_request: c2.input, p_quote_micros: c2.quote.amount_micros, p_idempotency_key: null, p_request_hash: null, p_webhook_url: null })).job;
  assert.equal((await w.tick()).handed, 1);
  assert.equal((await w.job(theirs.id)).status, "running");
  assert.equal((await w.job(ids[3])).status, "queued", "the first workspace's fourth job still waits its turn");
});

test("test-key jobs and a suspended workspace never reach the Studio's queue", async (t) => {
  const w = await world(t);
  const tk = newKey("test");
  const testKey = (await w.db.query<any>("INSERT INTO api_keys(workspace_id,name,mode,prefix,secret_hash) VALUES($1,'t','test',$2,$3) RETURNING id", [w.ws, tk.prefix, tk.hash])).rows[0].id;
  await w.rpc("api_create_job", { p_workspace: w.ws, p_key: testKey, p_mode: "test", p_endpoint: "captions", p_request: CAPTIONS, p_quote_micros: 1000, p_idempotency_key: null, p_request_hash: null, p_webhook_url: null });
  assert.deepEqual(await w.tick(), { handed: 0, stopped: 0, settled: 0 });
  const j = await w.submit("captions", CAPTIONS);
  await w.db.query("UPDATE api_workspaces SET status='suspended' WHERE id=$1", [w.ws]);
  assert.deepEqual(await w.tick(), { handed: 0, stopped: 1, settled: 0 });
  assert.deepEqual([(await w.job(j.id)).error_code, (await w.db.query<any>("SELECT count(*)::int n FROM studio_jobs")).rows[0].n], ["workspace_suspended", 0]);
  assert.equal(await w.balance(), 50 * USD);
});
