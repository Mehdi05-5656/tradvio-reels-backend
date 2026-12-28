import test from "node:test";
import assert from "node:assert/strict";
import { apiDb, ANN, OWNER } from "./helpers/api-db.js";
import { applyApiTopUp, startTopUp, topUpReturn, topUpUsd } from "../src/api/billing.js";

const USD = 1_000_000;
async function world(t: any) {
  const x = await apiDb(t);
  const ws = (await x.db.query<any>("INSERT INTO api_workspaces(owner_user_id) VALUES($1) RETURNING id", [ANN])).rows[0].id as string;
  const balance = async (w = ws) => Number(await x.rpc("api_balance", { p_workspace: w }));
  const session = (o: Record<string, any> = {}) => ({ id: "cs_1", mode: "payment", payment_status: "paid", amount_total: 2500, metadata: { user_id: ANN, api_topup: "1", api_workspace: ws, usd: "25" }, ...o });
  return { ...x, ws, balance, session };
}

test("a top-up is a whole number of dollars from $5 to $5,000", () => {
  assert.deepEqual([5, 25, 5000, "50"].map(topUpUsd), [5, 25, 5000, 50]);
  assert.deepEqual([4, 0, -5, 12.5, 5001, "abc", null, undefined].map(topUpUsd), [null, null, null, null, null, null, null, null]);
});

test("the checkout is for the dollars asked, names the workspace, and keeps the card for later", async () => {
  let sent: any = null;
  const stripe = { checkout: { sessions: { create: async (p: any) => { sent = p; return { id: "cs_x", url: "https://checkout.test/cs_x" }; } } } };
  const s = await startTopUp(stripe, { workspace: "w1", user: ANN, usd: 25, customer: "cus_1", returnUrl: "https://app.clone8.io/" });
  assert.deepEqual([sent.success_url, sent.cancel_url], ["https://app.clone8.io/?api_topup=success#api/billing", "https://app.clone8.io/?api_topup=canceled#api/billing"], "back to the console's Billing page");
  assert.equal(s.url, "https://checkout.test/cs_x");
  assert.deepEqual([sent.mode, sent.line_items[0].price_data.unit_amount, sent.line_items[0].price_data.currency, sent.customer, sent.client_reference_id], ["payment", 2500, "usd", "cus_1", ANN]);
  assert.deepEqual(sent.metadata, { user_id: ANN, api_topup: "1", api_workspace: "w1", usd: "25" });
  assert.equal(sent.payment_intent_data.setup_future_usage, "off_session");
  assert.ok(!("topup" in sent.metadata), "never mistaken for a Studio credit top-up");
  await startTopUp(stripe, { workspace: "w1", user: ANN, usd: 5, email: "a@synthetic.invalid", returnUrl: "x" });
  assert.deepEqual([sent.customer, sent.customer_email, sent.customer_creation], [undefined, "a@synthetic.invalid", "always"]);
  await assert.rejects(startTopUp(stripe, { workspace: "w1", user: ANN, usd: 3, returnUrl: "x" }), /invalid_amount/);
});

test("after the card page, a person goes back to the Clone8 address they paid from, and nowhere else", () => {
  const env = { DASHBOARD_URL: "https://app.clone8.io" };
  // the console lives at two addresses; each gets its own people back
  assert.equal(topUpReturn("https://dev.clone8.io", env), "https://dev.clone8.io/");
  assert.equal(topUpReturn("https://app.clone8.io", env), "https://app.clone8.io/");
  assert.equal(topUpReturn("https://DEV.Clone8.io", env), "https://dev.clone8.io/");
  // anything that is not Clone8's own address over https goes to the app
  for (const o of [undefined, null, "", "not a url", "http://dev.clone8.io", "https://clone8.io.evil.example", "https://evilclone8.io", "https://dev.clone8.io.evil.example",
    "https://someone.vercel.app", "http://localhost:5173", "https://user:pw@dev.clone8.io", "https://dev.clone8.io:8443", "https://dev.clone8.io/path", "https://dev.clone8.io/?next=https://evil.example", "javascript:alert(1)"])
    assert.equal(topUpReturn(o as any, env), "https://app.clone8.io/", String(o));
  // the app's own address comes from the server's setting, tidied
  assert.equal(topUpReturn(undefined, { DASHBOARD_URL: "https://app.clone8.io///" }), "https://app.clone8.io/");
  assert.equal(topUpReturn(undefined, {}), "https://app.clone8.io/");
});

test("a paid top-up adds its dollars once; anything else adds nothing", async (t) => {
  const w = await world(t);
  assert.equal(await applyApiTopUp(w.sb, { mode: "payment", metadata: { topup: "1" } }), null, "a Studio credit top-up is not ours: the caller handles it");
  assert.equal(await applyApiTopUp(w.sb, { mode: "subscription", metadata: { api_topup: "1" } }), null);
  assert.match(String(await applyApiTopUp(w.sb, w.session())), /added \$25 \(balance \$25\.00\)/);
  assert.equal(await w.balance(), 25 * USD);
  assert.match(String(await applyApiTopUp(w.sb, w.session())), /already added/, "Stripe sending the event again adds nothing");
  assert.equal(await w.balance(), 25 * USD);
  for (const [o, why] of [
    [{ id: "cs_2", payment_status: "unpaid" }, /unpaid/],
    [{ id: "cs_3", amount_total: 500 }, /not granted/],                                                   // paid less than it says
    [{ id: "cs_4", metadata: { user_id: ANN, api_topup: "1", api_workspace: w.ws, usd: "2" } }, /not granted/], // under the minimum
    [{ id: "cs_5", metadata: { user_id: ANN, api_topup: "1", api_workspace: "nope", usd: "25" } }, /not granted/],
    [{ id: "cs_6", metadata: { user_id: OWNER, api_topup: "1", api_workspace: w.ws, usd: "25" } }, /not the payer's/], // someone else's workspace
  ] as const) assert.match(String(await applyApiTopUp(w.sb, w.session(o as any))), why);
  assert.equal(await w.balance(), 25 * USD);
  // it counts toward "jobs at once" as money added
  assert.equal((await w.rpc("api_capacity", { p_workspace: w.ws })).limit, 5);
});

test("the Stripe webhook sends an API top-up to the API's balance and leaves every other payment to the Studio", async (t) => {
  const { applyStripeEvent } = await import("../src/studio.js");
  const w = await world(t);
  await w.db.exec("CREATE TABLE public.studio_customers(user_id uuid PRIMARY KEY, stripe_customer_id text, updated_at timestamptz)");
  const event = (object: any) => ({ type: "checkout.session.completed", data: { object } });
  const said = await applyStripeEvent(w.sb, {} as any, event(w.session({ customer: "cus_9" })));
  assert.match(said, /api top-up → added \$25/);
  assert.equal(await w.balance(), 25 * USD);
  assert.equal((await w.db.query<any>("SELECT stripe_customer_id FROM studio_customers WHERE user_id=$1", [ANN])).rows[0].stripe_customer_id, "cus_9", "the card's customer is remembered, as for any checkout");
  // a Studio credit top-up is not taken by the API's branch: it goes on to the Studio's own grant (absent in this test database)
  await assert.rejects(applyStripeEvent(w.sb, {} as any, event({ id: "cs_studio", mode: "payment", payment_status: "paid", amount_total: 2500, customer: "cus_9", metadata: { user_id: ANN, topup: "1", usd: "25", credits: "625" } })), (e: any) => /studio_grant/.test(String(e?.message ?? e)));
  assert.equal(await w.balance(), 25 * USD, "and adds nothing to the API balance");
});
