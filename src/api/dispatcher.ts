// Sends the Clone8 API's webhooks (docs/api/PLAN.md 6.3). api_settle_job lines a delivery up for every address that
// should hear about a finished job; this loop signs and sends them, and retries for about a day.
//
// Safe with more than one server: a delivery is taken by moving its next attempt a minute ahead, and only the server
// whose update lands sends it. A receiver can still see a repeat (a slow answer we gave up on), which is why every
// delivery carries the same webhook-id on each try.
import type { SupabaseClient } from "@supabase/supabase-js";
import { presentJob } from "./bridge.js";
import { apiEnabled } from "./router.js";
import { liveSecrets, newWebhookSecret, nextStep, signedHeaders } from "./webhooks.js";

type Env = Record<string, string | undefined>;
export type DispatchDeps = {
  env?: Env; now?: () => number; fetch?: typeof fetch; log?: (line: string) => void;
  /** Refuses an address that is not https or not on the public internet (checked again at every send). */
  safeUrl?: (url: string) => Promise<unknown>;
  /** A job as the receiver sees it (default: the public shape, with links to its files). */
  present?: (job: any) => Promise<Record<string, unknown>>;
};
const SEND_TIMEOUT_MS = 10_000, BATCH = 20;

/** The JSON a receiver gets. */
export function webhookBody(delivery: { id: string; event: string; created_at: string }, shownJob: Record<string, unknown>): string {
  return JSON.stringify({ id: delivery.id, type: delivery.event, created_at: delivery.created_at, data: { job: shownJob } });
}

/** One pass: every delivery that is due is tried once. Returns how many were sent, retried and given up on. */
export async function deliverDue(sb: SupabaseClient, deps: DispatchDeps = {}): Promise<{ delivered: number; retried: number; failed: number }> {
  const now = deps.now ?? Date.now, f = deps.fetch ?? fetch, log = deps.log ?? ((l: string) => console.log(l));
  const safeUrl = deps.safeUrl ?? (async (url: string) => (await import("../studio-library.js")).safeTarget(url));
  const out = { delivered: 0, retried: 0, failed: 0 };
  const due = await sb.from("api_webhook_deliveries").select("*").eq("status", "pending").lte("next_attempt_at", new Date(now()).toISOString()).order("next_attempt_at", { ascending: true }).limit(BATCH);
  if (due.error) throw due.error;
  for (const d of (due.data ?? []) as any[]) {
    // take it: only one server's update matches the attempts it read
    const taken = await sb.from("api_webhook_deliveries").update({ next_attempt_at: new Date(now() + 60_000).toISOString(), attempts: d.attempts + 1 }).eq("id", d.id).eq("status", "pending").eq("attempts", d.attempts).select("id");
    if (taken.error || !taken.data?.length) continue;
    const attempts = d.attempts + 1;
    let status: number | null = null, error: string | null = null;
    try {
      const [job, ws] = await Promise.all([
        sb.from("api_jobs").select("*").eq("id", d.job_id).maybeSingle(),
        sb.from("api_workspaces").select("id,webhook_secret,webhook_secret_prev,webhook_secret_prev_until").eq("id", d.workspace_id).maybeSingle(),
      ]);
      if (job.error) throw job.error; if (ws.error) throw ws.error;
      if (!job.data || !ws.data) { status = 410; error = "job_gone"; }
      else {
        let w = ws.data as any;
        if (!w.webhook_secret) {
          // every delivery is signed: a workspace that never asked for its secret gets one now, to read in the portal
          await sb.from("api_workspaces").update({ webhook_secret: newWebhookSecret() }).eq("id", w.id).is("webhook_secret", null);
          const again = await sb.from("api_workspaces").select("id,webhook_secret,webhook_secret_prev,webhook_secret_prev_until").eq("id", w.id).single();
          if (again.error) throw again.error;
          w = again.data;
        }
        await safeUrl(d.url);
        const body = webhookBody(d, await (deps.present ?? ((j: any) => presentJob(sb, j, { now })))(job.data));
        const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), SEND_TIMEOUT_MS);
        try {
          const r = await f(d.url, { method: "POST", body, redirect: "manual", signal: ctl.signal, headers: { "content-type": "application/json", "user-agent": "Clone8-Webhooks/1", ...signedHeaders(liveSecrets(w, now()), d.id, body, now()) } });
          status = r.status;
          if (status >= 300 && status < 400) { status = 400; error = "redirects_are_not_followed"; }
        } finally { clearTimeout(timer); }
      }
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      // an address that is not public is final; anything else (timeout, refused connection) is retried
      if (/link_unsafe|not on the public internet|does not exist|Only https/i.test(msg) || e?.code === "link_unsafe") { status = 400; error = "address_not_public"; }
      else error = e?.name === "AbortError" ? "timeout" : msg.slice(0, 200);
    }
    const step = nextStep(attempts, status);
    const set: Record<string, unknown> = { last_status: status, last_error: step.state === "delivered" ? null : (error ?? (status ? `http_${status}` : "no_answer")) };
    if (step.state === "delivered") { set.status = "delivered"; set.delivered_at = new Date(now()).toISOString(); out.delivered++; }
    else if (step.state === "retry") { set.next_attempt_at = new Date(now() + step.after_seconds * 1000).toISOString(); out.retried++; }
    else { set.status = "failed"; out.failed++; }
    const saved = await sb.from("api_webhook_deliveries").update(set).eq("id", d.id);
    if (saved.error) log(`[api] webhook save failed ${d.id}: ${String(saved.error.message ?? saved.error).slice(0, 200)}`);
  }
  return out;
}

/** The loop. Off unless the API is switched on. */
export function startApiWebhookLoop(sbFn: () => SupabaseClient, deps: DispatchDeps = {}, tickMs = 5000): (() => void) | null {
  const env = deps.env ?? process.env;
  if (!apiEnabled(env)) return null;
  const log = deps.log ?? ((l: string) => console.log(l));
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    deliverDue(sbFn(), deps).catch((e) => log(`[api] webhook loop: ${String(e?.message ?? e).slice(0, 200)}`)).finally(() => { busy = false; });
  }, tickMs);
  timer.unref?.();
  log("[api] webhook loop on");
  return () => clearInterval(timer);
}
