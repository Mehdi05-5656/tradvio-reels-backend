// Money into the Clone8 API's dollar balance, the way Higgsfield's API does it (owner, Dec 27 2026): a prepaid balance
// in US dollars, added to by card from $5, separate from the app's credits. One Stripe Checkout payment per top-up;
// the balance grows by exactly the dollars paid when Stripe says the payment went through.
//
//   startTopUp         makes the Checkout session for a workspace (called by the portal's route)
//   applyApiTopUp      the Stripe webhook's part: credits the workspace, once per session (api_grant is unique per ref)
//   applyApiMoneyBack  the webhook's other part: a top-up refunded to its card, or disputed, leaves the balance again
//   expireFunds        writes off money left 12 months after it was added (the API Terms, 3.6); run once an hour
//
// The rules are the API Terms' (docs/api/API_TERMS_DRAFT.md; the owner decided them on Dec 27 2026): funds last 12
// months and the ones that end soonest are spent first; refunded or disputed money leaves the balance, never below
// zero; a disputed payment pauses the account until someone looks.
// Not built yet: automatic top-ups. Named in STATUS.md.
import type { SupabaseClient } from "@supabase/supabase-js";
import { MICROS, TOPUP_MAX_USD, TOPUP_MIN_USD, usdText } from "./pricing.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type StripeCheckout = { checkout: { sessions: { create: (p: any) => Promise<{ id: string; url: string | null }> } } };

/** A whole-dollar amount a top-up may be, or null. */
export const topUpUsd = (v: unknown): number | null => { const n = Number(v); return Number.isInteger(n) && n >= TOPUP_MIN_USD && n <= TOPUP_MAX_USD ? n : null; };

/** Where Stripe sends the person back after the card page: the address they paid from, when it is one of Clone8's own
 *  (clone8.io or a name under it, over https), otherwise the app. The console lives at two addresses (app.clone8.io
 *  #api and dev.clone8.io) and a sign-in belongs to one address, so someone who paid from dev.clone8.io and was sent
 *  back to app.clone8.io could land signed out, looking at no balance (found Dec 27 2026, before either was live).
 *  `origin` is the browser's Origin header: never trusted beyond this check, and never anything but an origin. */
export function topUpReturn(origin: string | undefined | null, env: Record<string, string | undefined> = process.env): string {
  const app = `${(env.DASHBOARD_URL || "https://app.clone8.io").replace(/\/+$/, "")}/`;
  if (!origin) return app;
  let u: URL;
  try { u = new URL(origin); } catch { return app; }
  if (u.protocol !== "https:" || u.username || u.password || u.port || u.pathname !== "/" || u.search || u.hash) return app;
  const host = u.hostname.toLowerCase();
  return host === "clone8.io" || host.endsWith(".clone8.io") ? `https://${host}/` : app;
}

/** The Checkout session for one top-up. The card is kept on the Stripe customer so a later automatic top-up can use it. */
export async function startTopUp(stripe: StripeCheckout, o: { workspace: string; user: string; usd: number; customer?: string | null; email?: string | null; returnUrl: string }): Promise<{ id: string; url: string | null }> {
  if (topUpUsd(o.usd) === null) throw new Error("invalid_amount");
  return stripe.checkout.sessions.create({
    mode: "payment",
    line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: o.usd * 100, product_data: { name: `Clone8 API balance: $${o.usd}`, description: "Prepaid funds for the Clone8 API. Used only by jobs that finish; a failed job costs nothing." } } }],
    ...(o.customer ? { customer: o.customer } : { ...(o.email ? { customer_email: o.email } : {}), customer_creation: "always" }),
    payment_intent_data: { setup_future_usage: "off_session", metadata: { user_id: o.user, api_topup: "1", api_workspace: o.workspace } },
    client_reference_id: o.user,
    metadata: { user_id: o.user, api_topup: "1", api_workspace: o.workspace, usd: String(o.usd) },
    success_url: `${o.returnUrl}?api_topup=success#api/billing`,
    cancel_url: `${o.returnUrl}?api_topup=canceled#api/billing`,
  });
}

/** The webhook's part. Returns a line for the log when the session was an API top-up, or null when it is not ours
 *  (the caller then goes on to its own kinds of payment). Nothing is added unless Stripe says it was paid in full. */
export async function applyApiTopUp(sb: SupabaseClient, session: any): Promise<string | null> {
  if (session?.mode !== "payment" || session?.metadata?.api_topup !== "1") return null;
  const workspace = String(session.metadata?.api_workspace ?? ""), usd = topUpUsd(session.metadata?.usd), user = String(session.metadata?.user_id ?? "");
  if (!UUID.test(workspace) || usd === null) return "api top-up without a workspace or an amount: not granted";
  if (session.payment_status && session.payment_status !== "paid") return `api top-up checkout ${session.payment_status}`;
  if (session.amount_total != null && Number(session.amount_total) + 1 < usd * 100) return `api top-up paid ${session.amount_total} for $${usd}: not granted`;
  // the workspace must be the payer's own: a session's metadata is ours, but this keeps one account's payment off another's balance
  const ws = await sb.from("api_workspaces").select("id,owner_user_id").eq("id", workspace).maybeSingle();
  if (ws.error) throw ws.error;
  if (!ws.data || ws.data.owner_user_id !== user) return "api top-up for a workspace that is not the payer's: not granted";
  // the Stripe payment is kept beside the money, so a refund or a dispute of it can find this workspace later
  const payment = typeof session.payment_intent === "string" ? session.payment_intent : typeof session.payment_intent?.id === "string" ? session.payment_intent.id : null;
  const g = await sb.rpc("api_grant", { p_workspace: workspace, p_micros: usd * MICROS, p_reason: "topup", p_ref: String(session.id), p_note: `Card top-up $${usd}`, p_payment: payment, p_expires: null });
  if (g.error) throw g.error;
  return `api top-up → ${g.data?.granted ? "added" : "already added"} $${usd} (balance $${usdText(Number(g.data?.balance_micros ?? 0))})`;
}

/** Whether a Stripe event is one this file answers for money going back (the Studio's webhook asks before anything else). */
export const isMoneyBackEvent = (type: string) => type === "charge.refunded" || type === "charge.dispute.created";

/** A top-up that went back to its card. `charge.refunded` carries everything refunded on that payment so far, so a
 *  second part of a refund takes only the new part and a replayed event takes nothing. `charge.dispute.created` takes
 *  the disputed amount and pauses the account (the API Terms, 3.9): the bank has the money until the dispute ends.
 *  The balance never goes below zero; what could not be taken is said in the log line.
 *  Returns null when the payment was not an API top-up, so the caller can treat the event as not ours. */
export async function applyApiMoneyBack(sb: SupabaseClient, event: any): Promise<string | null> {
  const type = String(event?.type ?? ""), obj = event?.data?.object ?? {};
  if (!isMoneyBackEvent(type)) return null;
  const payment = typeof obj.payment_intent === "string" ? obj.payment_intent : typeof obj.payment_intent?.id === "string" ? obj.payment_intent.id : null;
  if (!payment) return null;
  const top = await sb.from("api_ledger").select("workspace_id,delta_micros").eq("reason", "topup").eq("payment_ref", payment).limit(1);
  if (top.error) throw top.error;
  const row = (top.data ?? [])[0] as { workspace_id: string; delta_micros: number } | undefined;
  if (!row) return null;
  const dispute = type === "charge.dispute.created";
  const cents = Math.floor(Number(dispute ? obj.amount : obj.amount_refunded));
  if (!(cents > 0)) return `api ${dispute ? "dispute" : "refund"} of nothing: balance unchanged`;
  // never more than that top-up added: a refund in another currency or with a fee on top cannot take other money
  const total = Math.min(cents * (MICROS / 100), Number(row.delta_micros));
  const ref = dispute ? `dispute:${String(obj.id)}` : `refund:${payment}`;
  // a dispute pauses the account first: that stops its waiting jobs and gives their holds back, so the disputed money
  // is taken from everything the balance holds, not from what is left beside those holds
  let paused = "";
  if (dispute) {
    const s = await sb.rpc("api_set_status", { p_workspace: row.workspace_id, p_status: "suspended", p_note: "A card payment on this account was disputed. Write to support@clone8.io and we will sort it out." });
    if (s.error) throw s.error;
    paused = `, account paused (${Number(s.data?.stopped ?? 0)} waiting jobs stopped)`;
  }
  const t = await sb.rpc("api_take_back", { p_workspace: row.workspace_id, p_ref: ref, p_total_micros: total, p_note: dispute ? "Card payment disputed" : "Refunded to the card", p_strict: false });
  if (t.error) throw t.error;
  const short = Number(t.data?.short_micros ?? 0);
  return `api ${dispute ? "dispute" : "refund"} → took $${usdText(Number(t.data?.removed_micros ?? 0))} from the balance${short > 0 ? `, $${usdText(short)} was already spent` : ""} (balance $${usdText(Number(t.data?.balance_micros ?? 0))})${paused}`;
}

/** Write off money left past its date, for every workspace that has any. Safe to run as often as wanted. */
export async function expireFunds(sb: SupabaseClient): Promise<{ workspaces: number; usd: string }> {
  const r = await sb.rpc("api_expire_funds", {});
  if (r.error) throw new Error(String(r.error.message ?? r.error));
  return { workspaces: Number(r.data?.workspaces ?? 0), usd: usdText(Number(r.data?.micros ?? 0)) };
}

/** The hourly write-off. Off unless the API is switched on. The first run comes a minute after the server starts. */
export function startApiFundsLoop(sbFn: () => SupabaseClient, deps: { env?: Record<string, string | undefined>; log?: (l: string) => void } = {}, tickMs = 3600_000): (() => void) | null {
  const env = deps.env ?? process.env;
  if (env.STUDIO_API_ENABLED !== "true") return null;
  const log = deps.log ?? ((l: string) => console.log(l));
  let busy = false;
  const run = () => {
    if (busy) return;
    busy = true;
    expireFunds(sbFn()).then((r) => { if (r.workspaces) log(`[api] funds: $${r.usd} written off in ${r.workspaces} workspace(s), unused by its end date`); })
      .catch((e) => log(`[api] funds: ${String(e?.message ?? e).slice(0, 200)}`)).finally(() => { busy = false; });
  };
  const first = setTimeout(run, Math.min(60_000, tickMs)), timer = setInterval(run, tickMs);
  first.unref?.(); timer.unref?.();
  log("[api] funds loop on");
  return () => { clearTimeout(first); clearInterval(timer); };
}
