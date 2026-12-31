// More than one door for visitors (Dec 28 2026).
//
// WHY: Node lets in ONE new connection per turn of its main loop (libuv 1.51 uv__server_io accepts once). When turns
// are slow, new connections wait outside in arrival order while requests on open ones are answered at once: Dec 28
// 13:48 PT, requests that need no work waited a steady 6.4-7.2 s beside others answered in 12-450 ms
// (docs/clip-cutter/SLOWNESS_PLAN_2026-12-28.md). With N listening sockets on the same port the system shares new
// connections between them and N are let in per turn.
//
// HOW: Linux SO_REUSEPORT (Node's `reusePort`). The web server listens on the first; the others hand every connection
// to it, so routes, limits and timeouts are the same. Where the system refuses, the server opens one plain door.
// STUDIO_DOORS=16 turns it on (unset or 1 = one door, as before). STUDIO_KEEPALIVE_S=120 keeps idle connections open
// that long (unset = Node's own 5 s).
import net from "node:net";
import type { Server } from "node:http";

type Env = Record<string, string | undefined>;
export const DOORS_MAX = 32;
export function doorCount(env: Env = process.env): number {
  const n = Math.round(Number(env.STUDIO_DOORS)); return Number.isFinite(n) && n >= 1 ? Math.min(n, DOORS_MAX) : 1;
}
/** Seconds an idle connection is kept (5 to 600), or null to leave Node's default. */
export function keepAliveSeconds(env: Env = process.env): number | null {
  const n = Number(env.STUDIO_KEEPALIVE_S); return env.STUDIO_KEEPALIVE_S && Number.isFinite(n) && n > 0 ? Math.min(600, Math.max(5, n)) : null;
}

export type Doors = {
  count: number;
  /** Stops letting anyone in at every door; calls back once every connection of every door has ended. */
  close(cb?: (e?: any) => void): void;
  closeIdleConnections(): void;
};

const listen = (s: net.Server, o: net.ListenOptions) => new Promise<void>((ok, no) => {
  const bad = (e: Error) => { s.off("listening", good); no(e); }, good = () => { s.off("error", bad); ok(); };
  s.once("error", bad); s.once("listening", good); s.listen(o);
});

/** Opens the server on `port`: with several doors where asked and possible, else with one. */
export async function openDoors(http: Server, port: number, host: string, o: { env?: Env; log?: (l: string) => void } = {}): Promise<Doors> {
  const env = o.env ?? process.env, log = o.log ?? ((l: string) => console.log(l)), want = doorCount(env), keep = keepAliveSeconds(env);
  if (keep) { http.keepAliveTimeout = keep * 1000; http.headersTimeout = Math.max(http.headersTimeout, keep * 1000 + 5000); }
  const extra: net.Server[] = [];
  if (want > 1) {
    try {
      await listen(http, { port, host, reusePort: true } as net.ListenOptions);
      const at = (http.address() as net.AddressInfo).port; // (port 0 in tests: the others take the one that was given)
      for (let i = 1; i < want; i++) {
        // the options node:http gives its own listening socket
        const d = net.createServer({ allowHalfOpen: true, noDelay: true }, (c) => { http.emit("connection", c); });
        try { await listen(d, { port: at, host, reusePort: true } as net.ListenOptions); } catch (e: any) { log(`[doors] door ${i + 1} did not open: ${String(e?.code ?? e?.message ?? e).slice(0, 80)}`); break; }
        d.on("error", (e: any) => log(`[doors] a door failed: ${String(e?.code ?? e?.message ?? e).slice(0, 80)}`));
        extra.push(d);
      }
    } catch (e: any) {
      if (e?.code === "EADDRINUSE") throw e;
      log(`[doors] this system does not share a port (${String(e?.code ?? e?.message ?? e).slice(0, 80)}): one door`);
      await listen(http, { port, host });
    }
  } else await listen(http, { port, host });
  const all: net.Server[] = [http, ...extra];
  log(`[doors] ${all.length} open${keep ? `, idle connections kept ${keep} s` : ""}`);
  return {
    count: all.length,
    close(cb) { let left = all.length, err: any; for (const s of all) s.close((e) => { err ??= e; if (--left === 0) cb?.(err); }); },
    closeIdleConnections() { http.closeIdleConnections(); },
  };
}
