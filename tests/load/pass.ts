// Hands a request on to another local server, body and answer as they come.
import http from "node:http";
export const pass = (origin: string) => (q: http.IncomingMessage, r: http.ServerResponse) => {
  const o = http.request(origin + (q.url ?? "/"), { method: q.method, headers: q.headers }, (a) => { r.writeHead(a.statusCode ?? 502, a.headers); a.pipe(r); });
  o.on("error", () => { if (!r.headersSent) r.statusCode = 502; r.end(); }); q.pipe(o);
};
