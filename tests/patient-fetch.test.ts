import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { askDirector } from "../src/studio-anime-director.js";
import { scriptWaitMs } from "../src/studio-anime-episode.js";
import { patientPost } from "../src/patient-fetch.js";

const serve = async (h: http.RequestListener) => { const s = http.createServer(h); await new Promise<void>((r) => s.listen(0, "127.0.0.1", r)); return { url: `http://127.0.0.1:${(s.address() as any).port}/`, end: () => { s.closeAllConnections(); s.close(); } }; };
const ask = (ms = 5000, body = "{}") => ({ headers: { authorization: "Key x", "content-type": "application/json" }, body, signal: AbortSignal.timeout(ms) });

test("patientPost: sends what fetch would and gives back the same answer, letters outside English included", async () => {
  let seen: any; const s = await serve((q, r) => { let b = ""; q.setEncoding("utf8"); q.on("data", (x) => (b += x)); q.on("end", () => { seen = { method: q.method, auth: q.headers.authorization, type: q.headers["content-type"], b }; r.setHeader("content-type", "application/json"); r.write('{"a":"世'); setTimeout(() => r.end('界"}'), 50); }); });
  try { const r = await patientPost(s.url, ask(5000, '{"q":"写し"}')); assert.equal(r.ok, true); assert.deepEqual(await r.json(), { a: "世界" }); assert.deepEqual(seen, { method: "POST", auth: "Key x", type: "application/json", b: '{"q":"写し"}' }); } finally { s.end(); }
});
test("patientPost: an error answer is an answer (not ok), a redirect is refused", async () => {
  const s = await serve((q, r) => { if (q.url === "/go") { r.writeHead(302, { location: "/" }); return r.end(); } r.writeHead(503); r.end("{}"); });
  try { const r = await patientPost(s.url, ask()); assert.equal(r.ok, false); assert.equal(r.status, 503); await assert.rejects(patientPost(s.url + "go", ask()), /redirect/); } finally { s.end(); }
});
test("patientPost: ends at its own limit, also halfway through an answer; a dropped connection is an error, never a hang", async () => {
  const s = await serve((q, r) => { if (q.url === "/half") return void r.write("{"); if (q.url === "/drop") { r.write("{"); setTimeout(() => r.destroy(), 30); } });
  try { for (const p of ["", "half"]) { const t = Date.now(); await assert.rejects(patientPost(s.url + p, ask(200)), /timeout/i); assert.ok(Date.now() - t < 1500); } await assert.rejects(patientPost(s.url + "drop", ask())); } finally { s.end(); }
  await assert.rejects(patientPost("http://127.0.0.1:1/", ask()), /ECONNREFUSED/);
});
test("a script allowed longer than fetch waits is asked for with patientPost; every other question still with fetch", async () => {
  const asked: string[] = [], was = { https: https.request, fetch: globalThis.fetch }, answer = JSON.stringify({ choices: [{ message: { content: '{"ok":1}' }, finish_reason: "stop" }], usage: { completion_tokens: 3, cost: 0 } });
  const s = await serve((_q, r) => { r.setHeader("content-type", "application/json"); r.end(answer); });
  (https as any).request = (u: string, o: any, cb: any) => { asked.push("patient " + new URL(u).host + " " + o.headers.authorization); return http.request(s.url, o, cb); }; syncBuiltinESMExports();
  globalThis.fetch = (async () => { asked.push("fetch"); return new Response(answer); }) as any;
  try {
    const d = { env: { FAL_KEY: "k" }, log: () => undefined }, a = { system: "s", user: "u", schema: {}, max_tokens: 100, fan: true };
    assert.deepEqual(await askDirector(d, { ...a, attempt_ms: 420_000 }, "anime_screenplay", null), { ok: 1 });
    await askDirector(d, a, "anime_screenplay", null); await askDirector(d, { ...a, attempt_ms: 90_000 }, "anime_cold_read", null);
    await askDirector({ ...d, fetch: globalThis.fetch }, { ...a, attempt_ms: 420_000 }, "anime_screenplay", null);
    assert.deepEqual(asked, ["patient fal.run Key k", "fetch", "fetch", "fetch"]);
  } finally { (https as any).request = was.https; syncBuiltinESMExports(); globalThis.fetch = was.fetch; s.end(); }
});
test("a try at a script has the time its film's length takes; up to a minute and a half as before", () => {
  assert.deepEqual([10, 60, 90, 91, 180, 181, 300].map(scriptWaitMs), [240, 240, 240, 420, 420, 600, 600].map((x) => x * 1000));
});
