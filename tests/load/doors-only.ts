// Doors on Render (docs/clip-cutter/SLOWNESS_PLAN_2026-12-28.md, step 1): does Linux on Render share a port between
// several listening sockets, and do they shorten the line when the main loop is busy? Uses the live server's own
// src/doors.ts and src/door-watch.ts; no customer data, no database, no paid service.
// The parent keeps a front server running on PORT; POST /ctl (header x-load-token) restarts it with other settings.
import http from "node:http";
import { fork } from "node:child_process";
import { openDoors } from "../../src/doors.js";
import { startDoorWatch } from "../../src/door-watch.js";

const env = process.env, PORT = Number(env.PORT) || 10000, TOKEN = env.LOAD_TOKEN ?? "";
if (TOKEN.length < 16) { console.log("LOAD_TOKEN missing"); process.exit(2); }

if (env.DOORS_FRONT !== "1") {
  let set: Record<string, string> = { STUDIO_DOORS: "1", STUDIO_KEEPALIVE_S: "", HOLD_MS: "0" };
  const start = () => {
    const c = fork(process.argv[1], [], { env: { ...env, ...set, DOORS_FRONT: "1" } });
    c.on("message", (m: any) => { set = m; console.log("[test] now", JSON.stringify(set)); c.kill("SIGKILL"); });
    c.on("exit", () => setTimeout(start, 300));
  };
  start(); process.on("SIGTERM", () => process.exit(0));
} else {
  const hold = Math.min(150, Math.max(0, Number(env.HOLD_MS) || 0)); const looks: any[] = [];
  const num = (v: string | null, max: number) => String(Math.min(max, Math.max(0, Math.round(Number(v) || 0))));
  const s = http.createServer((q, r) => {
    const u = new URL(q.url ?? "/", "http://x");
    if (q.method === "POST" && u.pathname === "/ctl") {
      if (q.headers["x-load-token"] !== TOKEN) { r.statusCode = 403; return void r.end(); }
      const keep = num(u.searchParams.get("keep"), 600);
      r.end("ok"); setTimeout(() => process.send!({ STUDIO_DOORS: num(u.searchParams.get("doors"), 32), STUDIO_KEEPALIVE_S: keep === "0" ? "" : keep, HOLD_MS: num(u.searchParams.get("hold"), 150) }), 200); return;
    }
    if (u.pathname === "/look") { r.setHeader("content-type", "application/json"); return void r.end(JSON.stringify({ doors: d?.count, hold, keep: env.STUDIO_KEEPALIVE_S || "5 (default)", node: process.version, uv: process.versions.uv, looks })); }
    r.end("ok");
  });
  let d: Awaited<ReturnType<typeof openDoors>> | null = null;
  d = await openDoors(s, PORT, "0.0.0.0");
  // one row per look: the watch records every 30th, so it is asked to look 30 times as often
  startDoorWatch(s, PORT, d.count, { everyMs: 250, record: ((e: any) => { looks.push(e.props); console.log("[look]", JSON.stringify(e.props)); }) as any });
  if (hold) { const turn = () => { const e = performance.now() + hold; while (performance.now() < e); setImmediate(turn); }; turn(); } // (one hold a turn)
}
