import test from "node:test";
import assert from "node:assert/strict";
import { unsellablePrices, checkSellable, noteCheckoutRefused, isUnsellableError } from "../src/stripe-sellable-watch.js";

const ENV = { STRIPE_PRICE_STARTER_MONTH: "price_ok", STRIPE_PRICE_CREATOR_MONTH: "price_cr", STRIPE_PRICE_CREATOR_YEAR: "price_cry", STRIPE_PRICE_PACK_500: "price_gone", STRIPE_PRICE_STUDIO_MONTH: "price_old", OTHER: "x" };
// the Dec 7-16 2026 state: Creator's prices active, its product archived; plus a missing and an archived price
const stripe = { prices: { retrieve: async (id: string, opts: any) => {
  assert.deepEqual(opts, { expand: ["product"] });
  if (id === "price_gone") { const e: any = new Error("No such price: 'price_gone'"); e.code = "resource_missing"; throw e; }
  const creator = { id: "prod_cr", name: "Clone8 Creator", active: false };
  if (id === "price_cr" || id === "price_cry") return { id, active: true, product: creator };
  if (id === "price_old") return { id, active: false, product: { id: "prod_st", name: "Clone8 Studio", active: true } };
  return { id, active: true, product: { id: "prod_ok", name: "Clone8 Starter", active: true } };
} } };
const quiet = () => undefined;

test("an archived product makes its active prices unsellable; a missing or archived price too", async () => {
  const bad = await unsellablePrices(stripe, ENV);
  assert.deepEqual(bad.map((b) => [b.setting, b.reason]), [
    ["STRIPE_PRICE_CREATOR_MONTH", "product_archived"], ["STRIPE_PRICE_CREATOR_YEAR", "product_archived"],
    ["STRIPE_PRICE_PACK_500", "not_a_price"], ["STRIPE_PRICE_STUDIO_MONTH", "price_archived"]]);
  assert.equal(bad[0].name, "Clone8 Creator");
});

test("the reading emails the owner once with every unsellable setting; all sellable sends nothing", async () => {
  const sent: any[] = [];
  const alert = (async (key: string, subject: string, text: string, every: number) => { sent.push({ key, subject, text, every }); return true; }) as any;
  const origErr = console.error; console.error = quiet;
  try { await checkSellable(stripe, ENV, quiet, { alert }); } finally { console.error = origErr; }
  assert.equal(sent.length, 1);
  assert.equal(sent[0].key, "stripe_unsellable");
  assert.match(sent[0].subject, /4 Clone8 prices cannot be bought/);
  assert.match(sent[0].text, /STRIPE_PRICE_CREATOR_MONTH .*ARCHIVED product/);
  assert.equal(sent[0].every, 6 * 3_600_000);
  const lines: string[] = [];
  const none = await checkSellable(stripe, { STRIPE_PRICE_STARTER_MONTH: "price_ok" }, (l) => lines.push(l), { alert });
  assert.equal(none.length, 0); assert.equal(sent.length, 1);
  assert.match(lines[0], /all found and sellable/);
});

test("Stripe not answering is logged, not emailed", async () => {
  const sent: any[] = [];
  const down = { prices: { retrieve: async () => { throw new Error("connect ETIMEDOUT"); } } };
  const origErr = console.error; console.error = quiet;
  try { await checkSellable(down, { STRIPE_PRICE_STARTER_MONTH: "p" }, quiet, { alert: (async (...a: any[]) => { sent.push(a); return true; }) as any }); } finally { console.error = origErr; }
  assert.equal(sent.length, 0);
});

test("a checkout refused for an archived product emails at once; other errors do not", () => {
  const sent: any[] = [];
  const alert = (async (key: string, subject: string) => { sent.push({ key, subject }); return true; }) as any;
  const refusal = new Error("Price `price_cr` is not available to be purchased because its product is not active.");
  assert.ok(isUnsellableError(refusal));
  noteCheckoutRefused(refusal, "the Creator plan (monthly)", {}, quiet, { alert });
  noteCheckoutRefused(new Error("Your card was declined"), "the Creator plan (monthly)", {}, quiet, { alert });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].key, "stripe_checkout_refused");
  assert.match(sent[0].subject, /Creator plan \(monthly\) checkout was refused/);
});
