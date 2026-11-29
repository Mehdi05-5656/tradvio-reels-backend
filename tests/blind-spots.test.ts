// The daily tracker's three blind spots (src/blind-spots.ts), Nov 28 2026: clone8.io visits, campaign names, "why" answers.
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { campaignOf, cancelContext, registerBlindSpots, sourceOf, visitInput, whyInput } from "../src/blind-spots.js";
import { computeDay, firstDayToWrite, TRACKER_START, type DayInput, type Person, type Visit } from "../src/daily-metrics.js";
import { flushEvents, initEvents, resetEventsForTests } from "../src/studio-events.js";

test("a visit and a sign-up get the same source name; our own site is not a source", () => {
  assert.equal(sourceOf({ utm_source: "ig" }), "instagram"); assert.equal(sourceOf({ ref: "l.instagram.com" }), "instagram");
  assert.equal(sourceOf({ ref: "m.youtube.com" }), "youtube"); assert.equal(sourceOf({ ref: "t.co" }), "x"); assert.equal(sourceOf({ ref: "google.co.uk" }), "google"); assert.equal(sourceOf({ ref: "com.google.android.googlequicksearchbox" }), "google", "the Google app on Android");
  assert.equal(sourceOf({ ref: "search.yahoo.com" }), "yahoo");
  assert.equal(sourceOf({ utm_source: "chatgpt.com" }), "chatgpt"); assert.equal(sourceOf({ ref: "clone8.io" }), "direct"); assert.equal(sourceOf(null), "direct");
  assert.equal(sourceOf({ ref: "someblog.net" }), "someblog.net"); assert.equal(sourceOf({ utm_source: "ig", ref: "google.com" }), "instagram", "the tag wins over the referrer");
  assert.equal(campaignOf({ utm_source: "ig", utm_campaign: "Clone8Clips", utm_content: "link_in_bio" }), "instagram · clone8clips · link_in_bio");
  assert.equal(campaignOf({ utm_source: "tt" }), "tiktok · - · -"); assert.equal(campaignOf({ ref: "instagram.com" } as any), null, "no tag: no campaign");
});

test("the beacon's body: only a known event, a plain path and clean tags are kept", () => {
  assert.deepEqual(visitInput(JSON.stringify({ event: "view", entry: true, path: "/pricing.html", ref: "www.Instagram.com", utm_source: "ig", utm_content: "post<12>", aff: "kai-clips", extra: "x" })),
    { event: "view", entry: true, path: "/pricing", ref: "instagram.com", utm_source: "ig", utm_medium: null, utm_campaign: null, utm_content: "post12", aff: "kai-clips" });
  assert.equal(visitInput({ event: "to_app", entry: true, path: "/" })!.entry, false, "a press into the app is never an entry");
  assert.equal(visitInput({ event: "view", path: "/tools/" })!.path, "/tools");
  for (const bad of ["nope", { event: "buy", path: "/" }, { event: "view", path: "/?q=1" }, { event: "view", path: "https://x.io" }, null]) assert.equal(visitInput(bad), null);
  assert.equal(visitInput({ event: "view", path: "/", ref: "a b" })!.ref, null);
});

test("a why answer: a known moment and one of its answers; typed words are trimmed to 280", () => {
  assert.deepEqual(whyInput({ moment: "plans_exit", answer: "price", text: "  too much\nfor me " }), { moment: "plans_exit", answer: "price", text: "too much for me" });
  assert.equal(whyInput({ moment: "topup", answer: "skipped" })!.text, null);
  assert.equal(whyInput({ moment: "topup", answer: "price" }), null, "an answer of another question"); assert.equal(whyInput({ moment: "cancel", answer: "other" }), null);
  assert.equal(whyInput({ moment: "extra_account", answer: "other", text: "x".repeat(400) })!.text!.length, 280);
});

const person = (n: number, country: string, attribution: any): Person => ({ user_id: `00000000-0000-4000-8000-00000000000${n}`, created_at: "2026-11-27T18:00:00.000Z", country, role: "clipper", heard: "instagram", source: sourceOf(attribution), campaign: campaignOf(attribution) });
const visit = (over: Partial<Visit>): Visit => ({ event: "view", entry: true, path: "/", country: "US", ref: null, utm_source: null, utm_campaign: null, utm_content: null, ...over });

test("visits sit on the same lines as the sign-ups they led to; answers and what cancellers had sit on the all row", () => {
  const a = person(1, "US", { utm_source: "ig", utm_campaign: "clone8clips", utm_content: "post7" }), b = person(2, "IN", { ref: "instagram.com" }), c = person(3, "US", null);
  const inp: DayInput = { day: "2026-11-27", people: [a, b, c], events: [], paidAt: new Map([[a.user_id, "2026-11-27T18:09:00.000Z"]]), activity: { invoices: [], jobs: [], costs: [],
    visits: [visit({ utm_source: "ig", utm_campaign: "clone8clips", utm_content: "post7" }), visit({ utm_source: "ig", utm_campaign: "clone8clips", utm_content: "post7" }), visit({ country: "IN", ref: "l.instagram.com" }),
      visit({ entry: false, path: "/pricing" }), visit({ event: "to_app", entry: false, path: "/pricing", utm_source: "ig", utm_campaign: "clone8clips", utm_content: "post7" }), visit({ ref: "reddit.com", country: "DE" })],
    dayEvents: [
      { user_id: a.user_id, kind: "feature", name: "why_plans_exit", created_at: "2026-11-27T19:00:00Z", props: { answer: "price" } }, { user_id: b.user_id, kind: "feature", name: "why_plans_exit", created_at: "2026-11-27T19:01:00Z", props: { answer: "price", text: "too much" } },
      { user_id: c.user_id, kind: "feature", name: "why_plans_exit", created_at: "2026-11-27T19:02:00Z", props: { answer: "skipped" } }, { user_id: a.user_id, kind: "feature", name: "why_topup", created_at: "2026-11-27T19:03:00Z", props: { answer: "finish_project" } },
      { user_id: a.user_id, kind: "feature", name: "plan_cancel", created_at: "2026-11-27T20:00:00Z", props: { started: "2026-11-26T20:00:00Z", credits_left: 0, last_tool: "live_clips", runs_30d: 9 } },
      { user_id: c.user_id, kind: "feature", name: "plan_cancel", created_at: "2026-11-27T21:00:00Z", props: { started: "2026-11-20T20:00:00Z", credits_left: 812, last_tool: null, runs_30d: 0 } },
      { user_id: b.user_id, kind: "feature", name: "plan_cancel", created_at: "2026-11-27T22:00:00Z", props: { started: "2026-11-20T20:00:00Z" } }] } };
  const rows = computeDay(inp); const get = (cut: string, value = "") => rows.find((r) => r.cut === cut && r.value === value)?.metrics;
  const all = get("all")!;
  assert.deepEqual([all.site_views, all.site_visits, all.site_to_app, all.signups], [5, 4, 1, 3]);
  assert.deepEqual([get("valued", "yes")!.site_visits, get("valued", "no")!.site_visits, get("geo", "south")!.site_visits], [3, 1, 1]);
  const ig = get("source", "instagram")!;
  assert.deepEqual([ig.site_visits, ig.site_to_app, ig.signups, ig.paid], [3, 1, 2, 1], "tagged and untagged Instagram are one source");
  assert.deepEqual([get("valued_source", "instagram")!.site_visits, get("valued_source", "instagram")!.signups], [2, 1]);
  const camp = get("campaign", "instagram · clone8clips · post7")!;
  assert.deepEqual([camp.site_visits, camp.site_to_app, camp.signups, camp.paid], [2, 1, 1, 1], "a sale traces to the post");
  assert.deepEqual([get("source", "reddit")!.site_visits, get("source", "reddit")!.signups], [1, 0], "visits with no sign-up still get a line");
  assert.deepEqual([get("source", "direct")!.site_visits ?? 0, get("source", "direct")!.signups], [0, 1]);
  assert.deepEqual([get("site_page", "/pricing")!.site_views, get("site_page", "/pricing")!.site_to_app, get("site_page", "/")!.site_visits], [1, 1, 4]);
  assert.deepEqual(all.why, { plans_exit: { price: 2, skipped: 1 }, topup: { finish_project: 1 } });
  assert.deepEqual(all.cancel_credits_left, [0, 812]); assert.deepEqual(all.cancel_last_tool, { live_clips: 1, none: 1 }, "a cancel recorded before step 3 has neither");
});

test("what a canceller had: credits left, last tool, runs in 30 days; a failed read leaves it out", async () => {
  const sb: any = { rpc: async () => ({ data: 37, error: null }), from: () => { const q: any = { select: () => q, eq: () => q, gte: () => q, order: () => q, limit: async () => ({ data: [{ tool: "captions" }, { tool: "clips" }], error: null }) }; return q; } };
  assert.deepEqual(await cancelContext(sb, "u"), { credits_left: 37, last_tool: "captions", runs_30d: 2 });
  const broken: any = { rpc: async () => ({ data: null, error: { message: "x" } }), from: () => { throw new Error("down"); } };
  assert.deepEqual(await cancelContext(broken, "u"), {});
});

test("the routes: a visit is stored without an address or id, bots and floods are dropped; a why answer keeps typed words in our table only", async () => {
  const inserted: any[] = []; const events: any[] = [];
  const sb: any = { from: (t: string) => ({ insert: async (r: any) => { (t === "studio_site_visits" ? inserted : events).push(...(Array.isArray(r) ? r : [r])); return { error: null }; } }) };
  resetEventsForTests(); initEvents(() => sb);
  const app = express(); app.use(express.json());
  registerBlindSpots(app, () => sb, { env: {}, requireUser: (req: any, res: any) => { const u = req.headers["x-user"]; if (!u) { res.status(401).end(); return null; } return String(u); } });
  const server = app.listen(0); const base = `http://127.0.0.1:${(server.address() as any).port}`;
  try {
    const beacon = (body: any, headers: Record<string, string> = {}) => fetch(`${base}/api/public/site-visit`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "text/plain", "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile Instagram 350", "cf-ipcountry": "US", ...headers } });
    assert.equal((await beacon({ event: "view", entry: true, path: "/", utm_source: "ig", utm_content: "post7" })).status, 204);
    assert.equal((await beacon({ event: "view", entry: true, path: "/" }, { "user-agent": "Googlebot/2.1" })).status, 204);
    assert.equal((await beacon({ event: "hack", path: "/" })).status, 204);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(inserted.length, 1);
    assert.deepEqual(Object.keys(inserted[0]).sort(), ["aff", "browser", "country", "device", "entry", "event", "path", "ref", "utm_campaign", "utm_content", "utm_medium", "utm_source"], "no address, no visitor id");
    assert.deepEqual([inserted[0].country, inserted[0].device, inserted[0].browser, inserted[0].utm_content], ["US", "phone", "Instagram app", "post7"]);
    for (let i = 0; i < 60; i++) await beacon({ event: "view", path: "/" });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(inserted.length, 39, "at most 40 requests a minute from one address (the refused one above counted)");
    const U = "11111111-1111-4111-8111-111111111111";
    const why = (body: any, user: string | null = U) => fetch(`${base}/api/studio/why`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...(user ? { "x-user": user } : {}) } });
    assert.equal((await why({ moment: "plans_exit", answer: "price", text: "half the price and I am in" })).status, 202);
    assert.equal((await why({ moment: "plans_exit", answer: "free" })).status, 400);
    assert.equal((await why({ moment: "plans_exit", answer: "price" }, null)).status, 401);
    await flushEvents();
    assert.deepEqual(events.map((e) => [e.user_id, e.kind, e.name, e.props]), [[U, "feature", "why_plans_exit", { answer: "price", text: "half the price and I am in" }]]);
  } finally { server.close(); resetEventsForTests(); }
});

test("a run writes the nightly window, or everything once when the table is empty or its oldest day lacks the source lines", () => {
  assert.equal(firstDayToWrite(null, null, "2026-11-21"), TRACKER_START, "empty table");
  assert.equal(firstDayToWrite("2026-11-12", "2026-11-20", "2026-11-21"), TRACKER_START, "source lines start later than the table: refill once");
  assert.equal(firstDayToWrite("2026-11-12", null, "2026-11-21"), TRACKER_START, "no source line at all");
  assert.equal(firstDayToWrite("2026-11-12", "2026-11-12", "2026-11-21"), "2026-11-21", "complete: the window only");
  assert.equal(firstDayToWrite("2026-11-12", undefined, "2026-11-21"), "2026-11-21", "the check could not be read: never a surprise full rewrite");
});
