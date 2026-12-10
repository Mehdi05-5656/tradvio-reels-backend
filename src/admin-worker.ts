// The worker thread the Admin page's numbers are read and worked out in (admin-thread.ts). Built to
// dist/admin-worker.cjs. It has its own database client (the same settings as the server's) and keeps what it read for
// a minute (studio-admin.ts adminAnswerer); the server lets it go after three quiet minutes.
import { parentPort } from "node:worker_threads";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { adminAnswerer, loadAdminData, type AdminCall } from "./studio-admin.js";

let sb: SupabaseClient | null = null;
const getSb = () => {
  if (!sb) {
    const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new Error("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set");
    sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false }, realtime: { params: { eventsPerSecond: 0 } } });
  }
  return sb;
};
const answer = adminAnswerer(async () => loadAdminData(getSb()), process.env);

parentPort!.on("message", (m: { id: number; call: AdminCall }) => {
  answer(m.call).then(
    (body) => parentPort!.postMessage({ id: m.id, ok: true, body }),
    (e: any) => parentPort!.postMessage({ id: m.id, ok: false, error: String(e?.message ?? e).slice(0, 2000) }),
  );
});
