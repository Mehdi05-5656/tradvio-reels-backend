// The "Live right now" list (Dec 27 2026: visitors waited 3.5 to 11 minutes for it): one rebuild shared by everyone, the
// last copy shown at once while a new one loads, Twitch never waiting for Kick, and nobody waiting past the limit.
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { discoverStreams, LIVE_LIST, registerLiveClips, resetDiscovery } from "../src/studio-live-clips.js";
import { KICK_PACE, resetKickPace, resetTwitchToken } from "../src/live-sources.js";

const was = { ...LIVE_LIST }, gap = KICK_PACE.gap_ms;
const env = { ANTHROPIC_API_KEY: "x", ELEVENLABS_API_KEY: "x", TWITCH_CLIENT_ID: "a", TWITCH_CLIENT_SECRET: "b", STUDIO_LIVE_CLIPS_ENABLED: "true", STUDIO_LIVE_CLIPS_OPEN: "true" };
const sleep = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));
function world(o: { kickMs?: number } = {}) {
  const w = { kick: 0, twitch: 0, kickUp: true, twitchUp: true, kickMs: o.kickMs ?? 1, viewers: 100 };
  const deps: any = { env,
    fetch: async (u: any) => {
      if (String(u).includes("oauth2/token")) return new Response(JSON.stringify({ access_token: "t", expires_in: 9999 }));
      if (!String(u).includes("streams?")) return new Response(JSON.stringify({ data: [] }));
      w.twitch++; if (!w.twitchUp) return new Response("{}", { status: 500 });
      return new Response(JSON.stringify({ data: [{ user_login: "tw_one", user_name: "tw_one", user_id: "1", viewer_count: w.viewers, game_name: "IRL", language: "en" }] }));
    },
    kickCurl: async () => {
      w.kick++; await sleep(w.kickMs); if (!w.kickUp) return { code: 0, so: "{}\n500", se: "" };
      return { code: 0, so: `${JSON.stringify({ data: [{ viewer_count: 50, channel: { slug: "kk_one", id: 2, user: { username: "kk_one" } }, categories: [{ name: "IRL" }] }], next_page_url: null })}\n200`, se: "" };
    } };
  return { w, deps };
}
test.beforeEach(() => { Object.assign(LIVE_LIST, was); KICK_PACE.gap_ms = 1; resetKickPace(); resetTwitchToken(); resetDiscovery(); });
test.after(() => { Object.assign(LIVE_LIST, was); KICK_PACE.gap_ms = gap; resetKickPace(); resetDiscovery(); });
const names = (r: { streams: Array<{ login: string }> }) => r.streams.map((s) => s.login);

test("visitors at once share one rebuild", async () => {
  const one = world(); await discoverStreams(one.deps, env); const alone = one.w.kick;
  resetDiscovery();
  const { w, deps } = world({ kickMs: 5 });
  const all = await Promise.all(Array.from({ length: 13 }, (_, i) => discoverStreams(deps, env, ([null, "twitch", "kick"] as const)[i % 3])));
  assert.equal(w.kick, alone, "13 visitors cost Kick what one does");
  assert.deepEqual(names(all[0]), ["tw_one", "kk_one"]);
});

test("Twitch's list does not wait for Kick's", async () => {
  const { deps, w } = world({ kickMs: 400 });
  const both = discoverStreams(deps, env); const t = Date.now();
  assert.deepEqual(names(await discoverStreams(deps, env, "twitch")), ["tw_one"]);
  assert.ok(Date.now() - t < 200); assert.ok(w.kick > 0);
  assert.deepEqual(names(await both), ["tw_one", "kk_one"]);
});

test("an older copy is answered at once while its rebuild runs behind it", async () => {
  const { w, deps } = world(); const first = await discoverStreams(deps, env, "twitch");
  LIVE_LIST.fresh_ms = 0; LIVE_LIST.retry_ms = 0; w.viewers = 999;
  const old = await discoverStreams(deps, env, "twitch");
  assert.equal(old.streams[0].viewers, 100); assert.equal(old.at, first.at, "says how old it is");
  await sleep(30);
  assert.equal((await discoverStreams(deps, env, "twitch")).streams[0].viewers, 999);
});

test("a copy too old to show at once waits for the new one", async () => {
  const { w, deps } = world(); await discoverStreams(deps, env, "twitch");
  Object.assign(LIVE_LIST, { fresh_ms: 0, stale_ms: 0, retry_ms: 0 }); w.viewers = 999;
  assert.equal((await discoverStreams(deps, env, "twitch")).streams[0].viewers, 999);
});

test("nobody waits past the limit: what is in is shown, the rest is named as missing", async () => {
  LIVE_LIST.wait_ms = 60; const { deps } = world({ kickMs: 300 }); const t = Date.now();
  const r = await discoverStreams(deps, env);
  assert.ok(Date.now() - t < 250); assert.deepEqual(names(r), ["tw_one"]); assert.deepEqual(r.missing, ["kick"]);
});

test("a platform that fails keeps its last list, and is not hammered", async () => {
  const { w, deps } = world(); await discoverStreams(deps, env);
  LIVE_LIST.fresh_ms = 0; LIVE_LIST.retry_ms = 0; w.kickUp = false; w.twitchUp = false;
  await discoverStreams(deps, env); await sleep(100);
  assert.deepEqual(names(await discoverStreams(deps, env)), ["tw_one", "kk_one"]);
  await sleep(100); LIVE_LIST.retry_ms = 30_000; const before = w.kick;
  for (let i = 0; i < 5; i++) await discoverStreams(deps, env);
  assert.equal(w.kick, before);
});

test("the route: same answer as before; a list not in yet is a 503 that says so, never an empty list", async (t) => {
  const { w, deps } = world(); const app = express();
  app.use((req: any, _res, next) => { req.auth = { user_id: "u1" }; next(); });
  registerLiveClips(app, () => ({}) as any, deps);
  const srv = app.listen(0); t.after(() => { srv.close(); });
  await new Promise((ok) => srv.once("listening", ok));
  const get = async (q: string) => { const r = await fetch(`http://127.0.0.1:${(srv.address() as any).port}/api/studio/live/streams?${q}`); return { status: r.status, body: (await r.json()) as any }; };
  const all = await get("");
  assert.equal(all.status, 200);
  assert.deepEqual(Object.keys(all.body), ["niches", "streams", "counts", "fresh_at", "open", "live_mode"]);
  assert.equal(all.body.counts.twitch.irl, 1); assert.equal(all.body.counts.kick.irl, 1);
  assert.deepEqual((await get("platform=kick")).body.streams.map((s: any) => s.login), ["kk_one"]);
  assert.equal((await get("platform=twitch&niche=games")).body.streams.length, 0);
  resetDiscovery(); w.kickUp = false;
  const kick = await get("platform=kick");
  assert.equal(kick.status, 503); assert.equal(kick.body.error, "live_list_loading"); assert.match(kick.body.detail, /Kick's live list/);
  assert.equal((await get("platform=twitch")).status, 200);
  assert.equal((await get("")).status, 200);
});
