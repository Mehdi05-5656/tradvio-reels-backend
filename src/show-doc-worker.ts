// The worker thread a show's documents are opened in (show-doc-thread.ts). Built to dist/show-doc-worker.cjs. No database,
// no keys, no network: a file's bytes in, its text out. A file that breaks the reader ends this thread, never the server.
import { parentPort } from "node:worker_threads";
import { DocError, pdfCut, readDoc } from "./show-docs.js";

export type DocCall = { do: "read"; name: string; data: Uint8Array } | { do: "cut"; data: Uint8Array; groups: number[][] };
parentPort!.on("message", (m: { id: number; call: DocCall }) => {
  const b = Buffer.from(m.call.data.buffer, m.call.data.byteOffset, m.call.data.byteLength);
  (m.call.do === "read" ? readDoc(b, m.call.name) : pdfCut(b, m.call.groups)).then(
    (out) => parentPort!.postMessage({ id: m.id, ok: true, out }),
    (e: any) => parentPort!.postMessage({ id: m.id, ok: false, code: e instanceof DocError ? e.code : null, error: String(e?.message ?? e).slice(0, 400) }),
  );
});
