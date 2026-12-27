// Runs beside the load test, on the Mac: reads the LIVE Clips line (read only) every 20 s. No customer waiting: tells the
// test it may go on. A customer waiting over 20 s: stops the test. If this program dies, the test stops by itself in 3 min.
//   LOAD_TOKEN=... node tests/load/watch.mjs https://<test server>
import fs from "node:fs";
let key; for (const l of fs.readFileSync("/Users/mehdidebbagh/tradvio/ops/.env", "utf8").split("\n")) { const m = l.match(/^\s*SUPABASE_SERVICE_ROLE_KEY\s*=\s*(.*)\s*$/); if (m) key = m[1].replace(/^["']|["']$/g, ""); }
const base = process.argv[2], h = { "x-load-token": process.env.LOAD_TOKEN }, say = (s) => console.log(new Date().toLocaleTimeString(), s); let last = "";
const line = async () => { const r = await fetch("https://gzvxqzguthrpvjtflxcx.supabase.co/rest/v1/studio_jobs?select=created_at&tool=eq.clips&status=eq.queued", { headers: { apikey: key, Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000) }); if (!r.ok) throw new Error("db " + r.status); return (await r.json()).filter((j) => Date.now() - Date.parse(j.created_at) > 20_000).length; };
if (process.argv[3] === "once") { console.log("customers waiting now:", await line()); process.exit(0); }
for (;;) {
  try { const n = await line(); const r = await fetch(base + (n ? "/stop?why=customers+waiting" : "/clear"), { headers: h, signal: AbortSignal.timeout(10_000) }); const s = n ? `STOPPED THE TEST: ${n} customer(s) waiting` : `clear (${r.status})`; if (s !== last) say(last = s); }
  catch (e) { say("could not look: " + e.message); }
  await new Promise((r) => setTimeout(r, 20_000));
}
