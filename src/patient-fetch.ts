// A POST that waits as long as its own time limit says (Dec 28 2026). Node's fetch gives up by itself after 300 s when no
// answer has begun ("fetch failed", UND_ERR_HEADERS_TIMEOUT), whatever limit the caller set: a script for a film of over
// two minutes, allowed 420 s a try, was lost at 5 minutes because its writer sends nothing until it has finished. Used
// only by calls allowed longer than that; everything else keeps fetch.
import { request as httpsRequest } from "node:https";
import { request as httpRequest } from "node:http";

/** Node's own limit on waiting for an answer to begin. */
export const FETCH_GIVES_UP_MS = 300_000;

/** The same answer fetch would give, without its five-minute limit: only `signal` ends the wait. Redirects are refused. */
export function patientPost(url: string, o: { headers: Record<string, string>; body: string; signal: AbortSignal }): Promise<Response> {
  return new Promise((resolve, reject) => {
    if (o.signal.aborted) return reject(o.signal.reason);
    const body = Buffer.from(o.body), ask = url.startsWith("http:") ? httpRequest : httpsRequest;
    const req = ask(url, { method: "POST", agent: false, headers: { ...o.headers, "content-length": String(body.length) } }, (res) => {
      const parts: Buffer[] = [], status = res.statusCode ?? 502;
      res.on("data", (b: Buffer) => parts.push(b));
      res.on("error", fail);
      res.on("aborted", () => fail(new Error("the answer was cut off")));
      res.on("end", () => {
        o.signal.removeEventListener("abort", stop);
        if (status >= 300 && status < 400) return reject(new Error("redirect refused"));
        resolve(new Response([204, 205].includes(status) ? null : Buffer.concat(parts), { status, headers: { "content-type": String(res.headers["content-type"] ?? "application/json") } }));
      });
    });
    const fail = (e: unknown) => { o.signal.removeEventListener("abort", stop); reject(e); };
    const stop = () => { fail(o.signal.reason); req.destroy(); };
    o.signal.addEventListener("abort", stop, { once: true });
    req.on("error", fail);
    // (a quiet connection of several minutes is kept alive, so nothing between us and the writer drops it as idle)
    req.on("socket", (s) => s.setKeepAlive(true, 30_000));
    req.end(body);
  });
}
