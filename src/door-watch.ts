// How slow the main loop's turns are, and how many visitors wait outside (Dec 28 2026).
// Every 10 s: the mean length of a turn, new connections, requests, connections waiting to be let in, and how much the
// system held the server back for using its whole CPU share. One event every 5 minutes with the worst of each
// (studio_events, name door_watch) and a log line, at most one a minute, when it is slow. It only looks.
// STUDIO_DOOR_WATCH=off turns it off.
import { readFile } from "node:fs/promises";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import type { Server } from "node:http";
import { recordEvent } from "./studio-events.js";

export const DOOR_WATCH = { every_ms: 10_000, per_event: 30, slow_turn_ms: 40, slow_waiting: 10 };

/** Connections waiting at the listening sockets of `port`, from /proc/net/tcp (state 0A: rx_queue is the line). */
export function waitingAt(tcp: string, port: number): number {
  const hex = port.toString(16).toUpperCase().padStart(4, "0"); let n = 0;
  for (const l of tcp.split("\n")) { const f = l.trim().split(/\s+/); if (f[3] === "0A" && f[1]?.endsWith(`:${hex}`)) n += parseInt(f[4]?.split(":")[1] ?? "0", 16) || 0; }
  return n;
}
/** Microseconds the container was held back at its CPU limit so far (cgroup v2 cpu.stat). */
export const heldUs = (stat: string): number | null => { const m = /^throttled_usec (\d+)$/m.exec(stat); return m ? Number(m[1]) : null; };

export type DoorLook = { turn_ms: number | null; delay_ms: number; conns: number; reqs: number; waiting: number | null; held_pct: number | null };
/** The 5 minutes in one row: means and the worst 10 s. */
export function sumLooks(l: DoorLook[]) {
  const max = (k: keyof DoorLook) => { const v = l.map((x) => x[k]).filter((x): x is number => x != null); return v.length ? Math.max(...v) : null; };
  const mean = (k: keyof DoorLook) => { const v = l.map((x) => x[k]).filter((x): x is number => x != null); return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null; };
  return { looks: l.length, turn_ms: mean("turn_ms"), turn_ms_max: max("turn_ms"), delay_ms_max: max("delay_ms"), conns: l.reduce((a, x) => a + x.conns, 0), reqs: l.reduce((a, x) => a + x.reqs, 0), waiting_max: max("waiting"), held_pct: mean("held_pct"), held_pct_max: max("held_pct") };
}

export function startDoorWatch(http: Server, port: number, doors: number, o: { env?: Record<string, string | undefined>; log?: (l: string) => void; record?: typeof recordEvent; everyMs?: number } = {}): (() => void) | null {
  const env = o.env ?? process.env, log = o.log ?? ((l: string) => console.log(l)), record = o.record ?? recordEvent;
  if (env.STUDIO_DOOR_WATCH === "off") return null;
  let conns = 0, reqs = 0, busy = false, said = 0, last = performance.now();
  http.on("connection", () => { conns++; }); http.on("request", () => { reqs++; });
  const delay = monitorEventLoopDelay({ resolution: 20 }); delay.enable();
  // (the meter forgets the pause it is reset in, the likeliest fate of a long one: how late this look is counts too)
  const every = o.everyMs ?? DOOR_WATCH.every_ms, loops = () => (performance.nodeTiming as any).uvMetricsInfo?.loopCount as number | undefined;
  let util = performance.eventLoopUtilization(), turns = loops(), held: number | null = null, looks: DoorLook[] = [];
  const tick = async () => {
    if (busy) return; busy = true;
    try {
      const now = performance.now(), over = now - last, u = performance.eventLoopUtilization(util), n = loops();
      const row: DoorLook = { turn_ms: n != null && turns != null && n > turns ? Math.round((u.active / (n - turns)) * 10) / 10 : null, delay_ms: Math.max(0, Math.round(delay.max / 1e6), Math.round(over - every)), conns, reqs, waiting: null, held_pct: null };
      last = now; util = performance.eventLoopUtilization(); turns = n; conns = 0; reqs = 0; delay.reset();
      const [tcp, cpu] = await Promise.all([readFile("/proc/net/tcp", "utf8").catch(() => null), readFile("/sys/fs/cgroup/cpu.stat", "utf8").catch(() => null)]);
      if (tcp) row.waiting = waitingAt(tcp, port);
      const h = cpu ? heldUs(cpu) : null; if (h != null && held != null) row.held_pct = Math.round((h - held) / 10 / over); held = h;
      looks.push(row);
      if (((row.turn_ms ?? 0) >= DOOR_WATCH.slow_turn_ms || (row.waiting ?? 0) >= DOOR_WATCH.slow_waiting) && Date.now() - said > 60_000) { said = Date.now(); log(`[doors] slow: ${JSON.stringify(row)}`); }
      if (looks.length >= DOOR_WATCH.per_event) { const l = looks; looks = []; record({ kind: "vendor", name: "door_watch", props: { instance: env.RENDER_INSTANCE_ID ?? null, doors, ...sumLooks(l) } }); }
    } catch (e: any) { log(`[doors] look failed: ${String(e?.message ?? e).slice(0, 120)}`); }
    finally { busy = false; }
  };
  const t = setInterval(tick, every); t.unref?.();
  return () => { clearInterval(t); delay.disable(); };
}
