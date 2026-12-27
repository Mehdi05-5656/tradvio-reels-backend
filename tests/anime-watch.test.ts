import test from "node:test";
import assert from "node:assert/strict";
import { SCRIPT_STUCK_MS, WATCHED, animeMessage, animeTold, filmLimitMs, isAnimeRow, noteAnime, noteAnimeOrder, resetAnimeWatchForTests, stoppedSomeone, watchAnime } from "../src/anime-watch.js";
import { failureTick } from "../src/failure-watch.js";
import { OWNER_ID } from "../src/run-health.js";
import { resetAlertsForTests } from "../src/vendor-alerts.js";
import { creditMessage, engineOutOfCredit, resetEngineCreditForTests } from "../src/engine-credit.js";
import { accountRefusal } from "../src/studio-recast.js";
import { mendTiming, screenplayFrom, beatTimingFaults } from "../src/studio-anime-screenplay.js";
import { askDirector } from "../src/studio-anime-director.js";

const NOW = Date.parse("2026-12-24T11:00:00Z"), ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
/** A small in-memory database: the filters these reads use, inserts and updates. */
function db(tables: Record<string, any[]>, emails: Record<string, string> = {}) {
  const at = (x: any, path: string) => path.split(/->>?/).reduce((v, k) => v?.[k], x);
  const from = (t: string) => { let r = tables[t] ??= []; const b: any = {};
    const keep = (f: (x: any) => boolean) => { r = r.filter(f); return b; };
    Object.assign(b, { select: () => b, order: () => b, limit: () => b, maybeSingle: () => Promise.resolve({ data: r[0] ?? null, error: null }),
      eq: (k: string, v: any) => keep((x) => String(at(x, k)) === String(v)), neq: (k: string, v: any) => keep((x) => at(x, k) !== v), is: (k: string, v: any) => keep((x) => (at(x, k) ?? null) === v),
      not: (k: string) => keep((x) => at(x, k) != null), in: (k: string, v: any[]) => keep((x) => v.includes(at(x, k))), gte: (k: string, v: any) => keep((x) => at(x, k) >= v), lt: (k: string, v: any) => keep((x) => at(x, k) < v),
      insert: (row: any) => { tables[t].push({ id: tables[t].length + 1, at: new Date(NOW).toISOString(), alerted_at: null, fix_status: "open", attempt: null, ...row }); return Promise.resolve({ error: null }); },
      update: (patch: any) => ({ in: (_k: string, ids: any[]) => { for (const x of tables[t]) if (ids.includes(x.id)) Object.assign(x, patch); return Promise.resolve({ error: null }); } }),
      then: (f: any, g: any) => Promise.resolve({ data: r, error: null, count: r.length }).then(f, g) }); return b; };
  return { from, auth: { admin: { getUserById: async (id: string) => ({ data: { user: { email: emails[id] ?? null } } }) } } } as any;
}
const env = { RESEND_API_KEY: "k", TELEGRAM_BOT_TOKEN: "t", SENDBLUE_API_KEY_ID: "a", SENDBLUE_API_SECRET: "b", SENDBLUE_FROM_NUMBER: "+15550001111" };
const web = (o: { mail?: boolean; text?: boolean } = {}) => { const mails: any[] = [], texts: any[] = [];
  const fetchFn: any = async (u: string, init: any) => { const b = JSON.parse(init.body);
    if (u.includes("resend")) { if (o.mail === false) return new Response("{}", { status: 500 }); mails.push(b); return new Response('{"id":"m"}'); }
    if (o.text === false) return new Response('{"ok":false}', { status: 500 }); texts.push({ u, b }); return new Response('{"ok":true,"status":"QUEUED","result":{}}'); };
  return { fetchFn, mails, texts }; };
const links = [{ user_id: OWNER_ID, channel: "telegram", chat_id: "77", status: "linked", last_used_at: "2026-11-25" }, { user_id: OWNER_ID, channel: "imessage", chat_id: "+15550002222", status: "linked", last_used_at: "2026-12-13" }];
const quiet = () => undefined;
const fresh = () => { resetAlertsForTests(); resetAnimeWatchForTests(); resetEngineCreditForTests(); };

test("what counts as stopping someone: our side, a refusal, a limit; not a wrong field, a plan, the notice or a closed tool", () => {
  const e = (code: string, status: number) => stoppedSomeone({ code, status });
  assert.deepEqual([e("episode_failed", 502), e("anime_director_busy", 503), e("shorts_busy", 503), e("anime_refused", 422), e("episode_busy", 429)], [true, true, true, true, true]);
  assert.deepEqual([e("tool_not_open", 503), e("fan_notice", 409), e("episode_plan", 403), e("short_seconds", 400), e("cast_unknown", 404)], [false, false, false, false, false]);
});

test("a script that failed before any job, on the owner's own account: a text to the chat used last and an email, once", async () => {
  fresh(); const t: any = { studio_failures: [], studio_text_links: links, studio_jobs: [], studio_events: [] }, sb = db(t, { [OWNER_ID]: "support@clone8.io" }), w = web();
  noteAnime(() => sb, { code: "episode_failed", stage: "episode", user_id: OWNER_ID, detail: "episode: beat 31 lasts 0.2 s" }, quiet); await new Promise((r) => setTimeout(r, 5));
  assert.equal(t.studio_failures.length, 1);
  const r = await failureTick(sb, { env, fetch: w.fetchFn, log: quiet, now: () => NOW } as any);
  assert.deepEqual(r, { looked: 1, emailed: 1 });
  assert.equal(w.texts.length, 1); assert.match(w.texts[0].u, /sendblue/); assert.equal(w.texts[0].b.number, "+15550002222");
  assert.match(w.texts[0].b.content, /a script could not be written in three drafts/); assert.match(w.texts[0].b.content, /Who: you\. Nothing charged/); assert.match(w.texts[0].b.content, /beat 31 lasts 0\.2 s/);
  assert.match(w.mails[0].subject, /^Anime needs a look: a script could not be written/);
  assert.deepEqual(await failureTick(sb, { env, fetch: w.fetchFn, log: quiet, now: () => NOW } as any), { looked: 0, emailed: 0 });
});

test("kept, never told: a refused drawing or film, a film waiting for its person, a retry; a broken one is told by name, no address in the text", async () => {
  fresh(); const base = { at: ago(1), alerted_at: null, fix_status: "open", attempt: 1, user_id: "u1", tool: "kage_motion", stage: "anime" };
  const t: any = { studio_events: [], studio_text_links: links, studio_jobs: [{ id: "j1", options: { cartoon_cast: { studio: "anime", name: "Rell" } }, status: "failed" }, { id: "j2", options: { anime_episode: { title: "Night Duel" } }, status: "failed" }, { id: "j3", options: {}, status: "failed" }],
    studio_failures: [{ ...base, id: 1, job_id: "j1", tool: "instrument", kind: "failed", code: "recast_nsfw", stage: "draw", detail: "x" }, { ...base, id: 2, job_id: "j2", kind: "failed", code: "anime_engine_refused", detail: "Kling said no" },
      { ...base, id: 3, job_id: "j2", kind: "retry", code: "anime_engine_busy", detail: "502" }, { ...base, id: 4, job_id: "j2", kind: "retry", code: WATCHED.waiting, detail: "waits" }, { ...base, id: 5, job_id: "j3", tool: "instrument", kind: "failed", code: "recast_nsfw", stage: "draw", detail: "not anime" }] }, sb = db(t, { u1: "jo@example.com" });
  const w = web(), go = (min: number) => failureTick(sb, { env, fetch: w.fetchFn, log: quiet, now: () => NOW + min * 60_000 } as any);
  await go(0); assert.deepEqual([w.mails.length, w.texts.length], [0, 0]); assert.ok(t.studio_failures.every((x: any) => x.alerted_at), "kept, and not looked at again");
  t.studio_failures.push({ ...base, id: 6, job_id: "j2", kind: "lost", code: "worker_lost", detail: "its server died" }); await go(2);
  assert.equal(w.mails.length, 1); assert.match(w.mails[0].subject, /^Anime needs a look: "Night Duel": a run was lost/); assert.match(w.mails[0].text, /jo@example\.com/);
  assert.equal(w.texts.length, 1); assert.doesNotMatch(w.texts[0].b.content, /jo@example/); assert.match(w.texts[0].b.content, /Credits refunded/);
});

test("neither the email nor a text went out: the row stays new, and the next look tells it", async () => {
  fresh(); const t: any = { studio_events: [], studio_jobs: [], studio_text_links: links, studio_failures: [{ id: 1, at: ago(1), alerted_at: null, kind: "failed", tool: "anime", code: "shorts_busy", stage: "cast", user_id: "u1", job_id: null, detail: "cast: busy", fix_status: "open" }] }, sb = db(t);
  await failureTick(sb, { env, fetch: web({ mail: false, text: false }).fetchFn, log: quiet, now: () => NOW } as any); assert.equal(t.studio_failures[0].alerted_at, null);
  const w = web(); await failureTick(sb, { env, fetch: w.fetchFn, log: quiet, now: () => NOW + 120_000 } as any);
  assert.equal(w.mails.length, 1); assert.equal(w.texts.length, 1); assert.ok(t.studio_failures[0].alerted_at);
});

test("the same trouble again within the hour: kept, no second email or text; the next alert says how many; another trouble is told at once", async () => {
  fresh(); const row = (id: number, code = "shorts_busy") => ({ id, at: ago(1), alerted_at: null, kind: "failed", tool: "anime", code, stage: "cast", user_id: "u1", job_id: null, detail: "busy", fix_status: "open" });
  const t: any = { studio_events: [], studio_jobs: [], studio_text_links: links, studio_failures: [row(1)] }, sb = db(t), w = web(), go = (min: number) => failureTick(sb, { env, fetch: w.fetchFn, log: quiet, now: () => NOW + min * 60_000 } as any), n = () => [w.mails.length, w.texts.length];
  await go(0); t.studio_failures.push(row(2), row(3)); await go(4); assert.deepEqual(n(), [1, 1]); assert.ok(t.studio_failures.every((x: any) => x.alerted_at));
  t.studio_failures.push(row(4, "episode_failed")); await go(6); assert.deepEqual(n(), [2, 2]);
  t.studio_failures.push(row(5)); await go(65); assert.deepEqual(n(), [3, 3]); assert.match(w.texts[2].b.content, /2 more of the same since the last alert/);
});

test("nothing failed, but someone is left waiting: a lost script, a paused film and a far too slow one, each kept once", async () => {
  const film = (id: string, o: any) => ({ id, tool: "kage_motion", user_id: "u1", status: "running", options: { anime_episode: { seconds: 60 } }, progress: { label: "Filming part 2 of 6" }, started_at: ago(20), ...o });
  const t: any = { studio_failures: [], studio_jobs: [film("ok", {}), film("slow", { started_at: ago(90) }), film("held", { status: "queued", progress: { parked: true, hold: { n: 1, who: [{ name: "Saitama" }], made_s: 20, total_s: 60 } } }), film("line", { status: "queued", started_at: null })],
    studio_events: [["a", "start", 30], ["a", "end", 26], ["lost", "start", 12], ["new", "start", 3]].map(([id, phase, m]) => ({ kind: "vendor", name: "anime_script", user_id: "u1", props: { id, phase }, created_at: ago(m as number) })) };
  const sb = db(t); assert.equal(await watchAnime(sb, { now: NOW, log: quiet }), 3);
  assert.deepEqual(t.studio_failures.map((x: any) => [x.code, x.job_id]), [[WATCHED.script, null], [WATCHED.slow, "slow"], [WATCHED.waiting, "held"]]);
  assert.ok(t.studio_failures.every((x: any) => x.kind === "retry" && animeTold(x) === (x.code !== WATCHED.waiting) && isAnimeRow(x, new Set())));
  assert.equal(await watchAnime(sb, { now: NOW + 120_000, log: quiet }), 0, "each once");
  assert.match(t.studio_failures[2].detail, /Kling kept refusing "Saitama"; we could not draw a replacement/);
  assert.ok(SCRIPT_STUCK_MS >= 8 * 60_000 && filmLimitMs(166) > 90 * 60_000 && filmLimitMs(166) < 180 * 60_000);
});

test("a film that waited for its person is not slow for the hours it waited", async () => {
  const film = (id: string, answered: number, o: any = {}) => ({ id, tool: "kage_motion", user_id: "u1", status: "running", options: { anime_episode: { seconds: 60 } }, progress: { label: "Mixing", hold_answer: { n: 1, choice: "stop", at: ago(answered) } }, started_at: ago(881), ...o });
  const t: any = { studio_failures: [], studio_jobs: [film("just answered", 2), film("really slow", 90), film("no date", 0, { progress: { label: "Mixing", hold_answer: { n: 1, choice: "own" } } })], studio_events: [] };
  assert.equal(await watchAnime(db(t), { now: NOW, log: quiet }), 2); assert.deepEqual(t.studio_failures.map((x: any) => x.job_id), ["really slow", "no date"]); assert.match(t.studio_failures[0].detail, /going for 90 minutes/);
});

test("a refused character's picture and the voice limit are kept, never told; a check that did not answer still is", async () => {
  fresh(); const r = (id: number, code: string, detail: string) => ({ id, at: ago(1), alerted_at: null, kind: "failed", tool: "anime", code, stage: "cast", user_id: "u1", job_id: null, detail, fix_status: "open" });
  const t: any = { studio_events: [], studio_jobs: [], studio_text_links: links, studio_failures: [r(1, "shorts_reference_refused", "cast: Picture 1 shows a bloodied face"), r(2, "voices_many", "voice: a lot of voices")] }, sb = db(t), w = web(), go = (min: number) => failureTick(sb, { env, fetch: w.fetchFn, log: quiet, now: () => NOW + min * 60_000 } as any);
  assert.deepEqual(await go(0), { looked: 2, emailed: 0 }); assert.deepEqual([w.mails.length, w.texts.length], [0, 0]); assert.equal(t.studio_failures.length, 2); assert.ok(t.studio_failures.every((x: any) => x.alerted_at), "kept on the admin page, not looked at again");
  t.studio_failures.push(r(3, "shorts_busy", "cast: the check did not answer")); await go(2); assert.deepEqual([w.mails.length, w.texts.length], [1, 1]);
});

// ---- scripts that put themselves right -------------------------------------------------------------
const beats = (times: number[][]) => times.map(([from, to], i) => ({ from, to, camera: "wide", what: `the fighter moves ${i}`, sound: "wind", hit: false }));
const total = (b: any[]) => Math.round(b.reduce((n, x) => n + (x.to - x.from), 0) * 10) / 10;
test("timing alone never loses a script: a 0.2 s beat, a gap, a beat too long and an end a little off are put right", () => {
  for (const [times, s] of [[[[0, 3], [3, 3.2], [3.2, 6], [6, 10]], 10], [[[0, 2], [4, 6], [6, 9]], 10], [[[0, 9], [9, 12], [12, 15]], 15], [[[0, 3], [3, 6], [6, 11]], 12.5]] as Array<[number[][], number]>) {
    const b = beats(times) as any; assert.ok(beatTimingFaults(structuredClone(b), s).length, "the writer's own is off"); assert.equal(mendTiming(b, s), true, JSON.stringify(times));
    assert.deepEqual(beatTimingFaults(structuredClone(b), s), []); assert.equal(b[0].from, 0); assert.equal(b.at(-1).to, s); assert.equal(total(b), s);
  }
  assert.equal(mendTiming(beats([[0, 3], [3, 6]]) as any, 60), false, "a script for a tenth of the film is for the writer"); assert.equal(mendTiming([], 10), false);
});
test("60 beats of a 2:46 film with one of 0.2 s: sent back on the first draft, used on a later one", () => {
  const t: number[][] = []; let at = 0; for (let i = 0; i < 60; i++) { const d = i === 30 ? 0.2 : (166 - 0.2) / 59; t.push([Math.round(at * 10) / 10, Math.round((at + d) * 10) / 10]); at += d; }
  const out = { title: "", logline: "A duel at dusk", premise: "", world: "", cast: [{ id: "c1", label: "the tall fighter", look: "a tall man in a grey coat" }], places: [{ id: "p", look: "a salt flat at dusk" }], beats: beats(t).map((b) => ({ ...b, who: "c1" })) };
  const o = { seconds: 166, mode: "action" as const, language: "en" as const, cast: [{ id: "c1", name: "Rell", describe: "a tall man in a grey coat" }] as any, art: "art" };
  assert.ok(screenplayFrom(structuredClone(out), o).faults.some((f) => /beat 31 lasts/.test(f)));
  const r = screenplayFrom(structuredClone(out), { ...o, last: true }); assert.deepEqual(r.faults, []);
  assert.equal(r.title, "A duel at dusk"); assert.equal(r.screenplay.world, "a salt flat at dusk"); assert.equal(r.screenplay.beats.length, 60); assert.equal(r.screenplay.beats.at(-1)!.to, 166);
});
test("a writer whose host is down is given time between tries; a cut-off or unreadable answer is not waited on", async () => {
  const waits: number[] = []; let n = 0; const ask = (f: any) => askDirector({ env: { FAL_KEY: "k" }, fetch: f, sleep: async (ms: number) => { waits.push(ms); }, log: quiet } as any, { system: "s", user: "u", schema: {}, max_tokens: 1000, fan: true } as any, "t", null);
  const good = () => new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":1}' }, finish_reason: "stop" }], usage: { completion_tokens: 5 } }));
  assert.deepEqual(await ask(async () => (++n < 4 ? new Response("", { status: 503 }) : good())), { ok: 1 }); assert.deepEqual(waits, [3000, 10000, 20000]);
  waits.length = 0; n = 0; await ask(async () => (++n < 2 ? new Response(JSON.stringify({ choices: [{ message: { content: "{" }, finish_reason: "length" }], usage: { completion_tokens: 9 } })) : good())); assert.deepEqual(waits, []);
});

test("a film that could not be started is kept; another tool's, a plan's no and a price asked while choosing are not", async () => {
  const t: any = { studio_failures: [] }, sb = db(t), film = { options: { anime_episode: { show_id: "s" } } }, go = (b: any, st: number, step: any) => noteAnimeOrder(() => sb, "u1", b, st, new Error("db down"), step);
  go(film, 500, "start"); go({ options: { cartoon_cast: { studio: "anime" } } }, 500, "price"); go(film, 402, "start"); go(film, 409, "start"); go(film, 422, "price"); go({ options: {} }, 500, "start"); go(undefined, 500, "start");
  await new Promise((r) => setTimeout(r, 5)); assert.deepEqual(t.studio_failures.map((x: any) => [x.code, x.stage]), [["anime_not_started", "start"], ["anime_not_started", "price"]]);
});

test("the six films told as far too slow on Dec 25 and 26 2026 were waiting for their person: none is told, and one that hangs after the answer still is", async () => {
  // [film, seconds, first start, the person's answer, when the alert went out]: the live rows (2abfb6a3 was asked twice, and the second question wrote over its first answer: when its worker took it up again)
  const real: Array<[string, number, string, string, string]> = [
    ["e789b352", 60, "2026-12-26T21:07:55Z", "2026-12-27T02:24:07Z", "2026-12-27T02:25:05Z"], ["6970afbd", 60, "2026-12-26T22:29:04Z", "2026-12-27T00:40:24Z", "2026-12-27T00:41:32Z"],
    ["e367eb41", 30, "2026-12-26T18:19:44Z", "2026-12-26T19:57:04Z", "2026-12-26T19:57:25Z"], ["2abfb6a3", 60, "2026-12-25T21:02:35Z", "2026-12-25T23:56:27Z", "2026-12-25T23:57:09Z"],
    ["80129344", 60, "2026-12-25T08:45:45Z", "2026-12-25T23:25:22Z", "2026-12-25T23:27:08Z"], ["15c107f3", 180, "2026-12-25T16:50:32Z", "2026-12-25T21:09:49Z", "2026-12-25T21:11:07Z"]];
  for (const [id, seconds, started_at, at, told] of real) {
    const t: any = { studio_failures: [], studio_events: [], studio_jobs: [{ id, tool: "kage_motion", user_id: "u1", status: "running", options: { anime_episode: { seconds } }, progress: { label: "Sharpening to 1080p", hold_answer: { n: 1, choice: "stop", at } }, started_at }] };
    assert.equal(await watchAnime(db(t), { now: Date.parse(told), log: quiet }), 0, `${id} was only waiting`);
    const hung = Date.parse(at) + filmLimitMs(seconds) + 60_000; assert.equal(await watchAnime(db(t), { now: hung, log: quiet }), 1, `${id} hangs after the answer`);
    assert.equal(await watchAnime(db(t), { now: hung + 300_000, log: quiet }), 0, "told once");
  }
  // a film nobody was asked about is watched from its start, as before
  const t: any = { studio_failures: [], studio_events: [], studio_jobs: [{ id: "never asked", tool: "kage_motion", user_id: "u1", status: "running", options: { anime_episode: { seconds: 60 } }, progress: { label: "Filming part 2 of 6" }, started_at: "2026-12-26T21:00:00Z" }] };
  assert.equal(await watchAnime(db(t), { now: Date.parse("2026-12-26T22:00:00Z"), log: quiet }), 0); assert.equal(await watchAnime(db(t), { now: Date.parse("2026-12-26T22:20:00Z"), log: quiet }), 1);
});

// ---- our engine account is empty (engine-credit.ts) ------------------------------------------------
test("our engine account is empty: told at once by name, whatever tool met it and whatever was told before; once an hour while it lasts", async () => {
  const LIVE = 'higgsfield /kling-video/v4.5-preview/finalize-draft 403 {"detail":"not_enough_credits"}'; // (as kept on Dec 24 2026)
  const yes: any[] = [["anime_engine", LIVE], ["anime_picture", 'higgsfield /x/y 403 {"detail":"Forbidden"}'], ["recast_balance", accountRefusal(403, { detail: "not_enough_credits" })!.message], ["recast_balance", null], ["anime_route_error", "character: drawing host 403"]];
  const no: any[] = [["anime_engine", "kling failed"], ["anime_engine_busy", "higgsfield /requests/403/status 502 "], ["recast_balance", "picture host balance exhausted"], ["recast_auth", accountRefusal(401)!.message], ["audio_balance", "the audio service's balance is exhausted"], ["anime_engine", null]];
  for (const [code, detail] of yes) assert.equal(engineOutOfCredit({ code, detail }), true, `${code} ${detail}`); for (const [code, detail] of no) assert.equal(engineOutOfCredit({ code, detail }), false, `${code} ${detail}`);
  assert.deepEqual([401, 402, 403, 404, 422, 429, 500].map((s) => accountRefusal(s)?.code ?? null), ["recast_auth", "recast_balance", "recast_balance", null, null, null, null]);
  fresh(); const r = (id: number, detail: string, o: any = {}) => ({ id, at: ago(1), alerted_at: null, kind: "failed", tool: "kage_motion", code: "anime_engine", stage: "anime", user_id: "u1", job_id: "j1", detail, fix_status: "open", ...o });
  const t: any = { studio_events: [], studio_customers: [], studio_text_links: links, studio_jobs: [{ id: "j1", options: { anime_episode: { title: "Night Duel" } }, status: "failed" }, { id: "j2", options: {}, status: "failed" }], studio_failures: [r(1, "kling failed")] };
  const sb = db(t, { u1: "jo@example.com", [OWNER_ID]: "support@clone8.io" }), w = web(), go = (min: number) => failureTick(sb, { env, fetch: w.fetchFn, log: quiet, now: () => NOW + min * 60_000 } as any), n = () => [w.mails.length, w.texts.length];
  await go(0); assert.deepEqual(n(), [1, 1]); assert.match(w.mails[0].subject, /Night Duel/);
  // the same code within the hour, and a swap of our own: one alert, its own words
  t.studio_failures.push(r(2, LIVE), r(3, "Higgsfield balance exhausted (403)", { tool: "swap", code: "recast_balance", stage: null, job_id: "j2", user_id: OWNER_ID })); assert.deepEqual(await go(2), { looked: 2, emailed: 2 }); assert.deepEqual(n(), [2, 2]);
  assert.equal(w.mails[1].subject, "Higgsfield is out of credit: top up now"); assert.match(w.mails[1].text, /refused 2 runs[\s\S]*open\.higgsfield\.ai[\s\S]*kage_motion · jo@example\.com · job j1\n[\s\S]*swap/); assert.match(w.texts[1].b.content, /out of credit/); assert.doesNotMatch(w.texts[1].b.content, /jo@example/);
  t.studio_failures.push(r(4, LIVE)); await go(10); assert.deepEqual(n(), [2, 2], "within the hour: counted"); t.studio_failures.push(r(5, LIVE)); await go(63); assert.deepEqual(n(), [3, 3]); assert.match(w.mails[2].text, /refused 2 runs[\s\S]*1 more since the last alert/);
  assert.ok(t.studio_failures.every((x: any) => x.alerted_at));
  // neither went out: it stays new and is tried at the next look
  fresh(); t.studio_failures.push(r(6, LIVE)); await failureTick(sb, { env, fetch: web({ mail: false, text: false }).fetchFn, log: quiet, now: () => NOW + 200 * 60_000 } as any); assert.equal(t.studio_failures.at(-1).alerted_at, null); await go(202); assert.deepEqual(n(), [4, 4]); assert.ok(t.studio_failures.at(-1).alerted_at);
  assert.match(creditMessage([r(1, LIVE)] as any, new Map()).sms, /refused 1 run because/);
});
