// A show's documents opened off the server's main thread (Dec 29 2026), the way the Admin page's numbers are
// (admin-thread.ts): on Dec 8 to 10 2026 checks done on the main thread held every customer up to two minutes.
// One file at a time, each in a thread of its own with its own memory limit, ended when the file is done: a broken or
// hostile document can only end its own thread. Off with STUDIO_SHOW_DOC_THREAD=off; without the built worker file (a
// local run) it is opened here, said once in the log.
import { Worker } from "node:worker_threads";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { DocError, pdfCut, pdfPictures, readDoc, type DocRead, type PagePicture } from "./show-docs.js";
import type { DocCall } from "./show-doc-worker.js";

type Env = Record<string, string | undefined>;
export const DOC_THREAD = { patience_ms: 4 * 60_000, memory_mb: 768 };
export const docWorkerFile = (env: Env = process.env) => env.STUDIO_SHOW_DOC_WORKER || resolve(process.cwd(), "dist/show-doc-worker.cjs");
let line: Promise<unknown> = Promise.resolve(), told = false;

function once<T>(call: DocCall, env: Env): Promise<T> {
  return new Promise<T>((done, fail) => {
    const w = new Worker(docWorkerFile(env), { resourceLimits: { maxOldGenerationSizeMb: DOC_THREAD.memory_mb }, env: { NODE_ENV: "production" } as any });
    let over = false; const end = (f: () => void) => { if (over) return; over = true; clearTimeout(late); void w.terminate().catch(() => undefined); f(); };
    const late = setTimeout(() => end(() => fail(new DocError("doc_slow", "This file took too long to open. Split it into smaller ones."))), DOC_THREAD.patience_ms);
    w.on("message", (m: any) => end(() => (m.ok ? done(m.out) : fail(m.code ? new DocError(m.code, m.error) : new DocError("doc_broken", "This file could not be opened. Export it again and drop the new one.")))));
    w.on("error", () => end(() => fail(new DocError("doc_broken", "This file could not be opened. Export it again, or split it into smaller ones."))));
    w.on("exit", () => end(() => fail(new DocError("doc_broken", "This file could not be opened. Export it again, or split it into smaller ones."))));
    w.postMessage({ id: 1, call });
  });
}
function ask<T>(call: DocCall, here: () => Promise<T>, o: { env?: Env; log?: (l: string) => void }): Promise<T> {
  const env = o.env ?? process.env, off = env.STUDIO_SHOW_DOC_THREAD === "off" || !existsSync(docWorkerFile(env));
  if (off && !told) { told = true; (o.log ?? console.log)("[anime] a show's documents are opened on the main thread (no worker file, or switched off)"); }
  const next = line.then(() => (off ? here() : once<T>(call, env)));
  line = next.catch(() => undefined);
  return next;
}
const plain = (b: any): Buffer => (Buffer.isBuffer(b) ? b : Buffer.from(b));
export const openDoc = (b: Buffer, name: string, o: { env?: Env; log?: (l: string) => void } = {}): Promise<DocRead> =>
  ask<DocRead>({ do: "read", name, data: new Uint8Array(b) }, () => readDoc(b, name), o).then((d) => ({ ...d, ...(d.pictures ? { pictures: d.pictures.map((p) => ({ ...p, data: plain(p.data) })) } : {}) }));
export const cutDoc = (b: Buffer, groups: number[][], o: { env?: Env; log?: (l: string) => void } = {}): Promise<Array<Buffer | null>> =>
  ask<Array<Buffer | null>>({ do: "cut", data: new Uint8Array(b), groups }, () => pdfCut(b, groups), o).then((x) => x.map((y) => (y ? plain(y) : null)));
/** The pictures standing on some pages of a PDF. */
export const takePictures = (b: Buffer, pages: number[], o: { env?: Env; log?: (l: string) => void } = {}): Promise<PagePicture[]> =>
  ask<PagePicture[]>({ do: "pictures", data: new Uint8Array(b), pages }, () => pdfPictures(b, pages), o).then((x) => x.map((p) => ({ ...p, data: plain(p.data) })));
