// Money into the Clone8 API's dollar balance, the way Higgsfield's API does it (owner, Dec 27 2026): a prepaid balance
// in US dollars, added to by card from $5, separate from the app's credits. One Stripe Checkout payment per top-up;
// the balance grows by exactly the dollars paid when Stripe says the payment went through.
//
//   startTopUp        makes the Checkout session for a workspace (called by the portal's route)
//   applyApiTopUp     the Stripe webhook's part: credits the workspace, once per session (api_grant is unique per ref)
//
// Not built yet: automatic top-ups, and the 12-month expiry of unused funds (PLAN.md 6.2). Both are named in STATUS.md.
import type { SupabaseClient } from "@supabase/supabase-js";
import { MICROS, TOPUP_MAX_USD, TOPUP_MIN_USD, usdText } from "./pricing.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type StripeCheckout = { checkout: { sessions: { create: (p: any) => Promise<{ id: string; url: string | null }> } } };

/** A whole-dollar amount a top-up may be, or null. */
export const topUpUsd = (v: unknown): number | null => { const n = Number(v); return Number.isInteger(n) && n >= TOPUP_MIN_USD && n <= TOPUP_MAX_USD ? n : null; };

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
  const g = await sb.rpc("api_grant", { p_workspace: workspace, p_micros: usd * MICROS, p_reason: "topup", p_ref: String(session.id), p_note: `Card top-up $${usd}` });
  if (g.error) throw g.error;
  return `api top-up → ${g.data?.granted ? "added" : "already added"} $${usd} (balance $${usdText(Number(g.data?.balance_micros ?? 0))})`;
}
