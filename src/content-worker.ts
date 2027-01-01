// The worker thread the Content page's numbers are read and worked out in (admin-thread.ts, contentThread). Built to
// dist/content-worker.cjs. It has its own database client (the same settings as the server's) and keeps what it read for
// a minute (studio-content-answer.ts contentAnswerer); the server lets it go after three quiet minutes.
import { parentPort } from "node:worker_threads";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { contentAnswerer, type ContentCall } from "./studio-content-answer.js";

let sb: SupabaseClient | null = null;
const getSb = () => {
  if (!sb) {
    const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new Error("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set");
    sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false }, realtime: { params: { eventsPerSecond: 0 } } });
  }
  return sb;
};
const answer = contentAnswerer(getSb);

parentPort!.on("message", (m: { id: number; call: ContentCall }) => {
  answer(m.call).then(
    (r) => parentPort!.postMessage({ id: m.id, ok: true, body: JSON.stringify(r) }),
    (e: any) => parentPort!.postMessage({ id: m.id, ok: false, error: String(e?.message ?? e).slice(0, 2000) }),
  );
});
