// The tracker's runs and features (src/tracker-runs.ts), the Google Sheet's tabs (src/tracker-sheet.ts) and the writer
// (src/google-sheets.ts), Nov 29 2026.
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createVerify } from "node:crypto";
import { featureOfRun, featureStats, runOf, runsOf, supplierOf } from "../src/tracker-runs.js";
import { computeDay } from "../src/daily-metrics.js";
import { buildTabs, refreshTrackerSheet, settingsState, type SheetInput } from "../src/tracker-sheet.js";
import { formatRequests, serviceAccount, writeWorkbook, type Tab } from "../src/google-sheets.js";
import { creditValueFloor } from "../src/studio-pricing.js";
import { PLANS } from "../src/studio.js";

const U1 = "aaaaaaaa-0000-4000-8000-000000000001", U2 = "bbbbbbbb-0000-4000-8000-000000000002";
const FLOOR = creditValueFloor(PLANS);
let seq = 0;
const job = (over: any = {}) => ({ id: `0000000${++seq}-1111-4111-8111-111111111111`, user_id: U1, tool: "clips", status: "done", options: { via: "tool" }, credits_reserved: 100, credits_charged: 100, attempts: 1,
  progress: {}, outputs: [], error_code: null, created_at: "2026-11-27T20:00:00.000Z", started_at: "2026-11-27T20:00:10.000Z", finished_at: "2026-11-27T20:06:10.000Z", ...over });

test("a run is named as the person saw it", () => {
  const f = (tool: string, options: any = {}) => featureOfRun({ tool, options });
  assert.deepEqual([f("clips"), f("clips", { stream: { id: 1 } }), f("kage_motion", { story: {} }), f("kage_motion", { story: { engine: "premium" } }), f("kage_motion", { story: { engine: "premium", style: "blocky" } }),
    f("kage_motion", { story: { engine: "premium", style: "blocky", byo: true } }), f("kage_motion", { motivation: {} }), f("kage_motion"), f("instrument"), f("instrument", { preset: "p" }), f("restyle"), f("post_captions"), f("new_tool")],
  ["Clips", "Live Clips", "Stories Express", "Stories Signature", "In This Town", "Signature in own Claude", "Motivation", "Kage", "Instruments", "Presets", "Restyle", "Post captions", "new_tool"]);
  assert.deepEqual(["anthropic", "elevenlabs_scribe", "aws", "youtube_proxy", "higgsfield", "render", "groq_whisper"].map(supplierOf), ["anthropic", "elevenlabs", "aws", "proxy", "higgsfield", "worker", "other"]);
});

test("one run: cost by supplier, how much is estimated, margin both ways, whose side a failure was on", () => {
  const j = job();
  const r = runOf(j, [{ job_id: j.id, provider: "anthropic", basis: "metered", usd: 0.2 }, { job_id: j.id, provider: "youtube_proxy", basis: "estimated", usd: 0.3 }, { job_id: j.id, provider: "elevenlabs_scribe", basis: "estimated", usd: "0.1" }],
    { user_id: U1, plan_id: "none", status: "canceled" });
  assert.deepEqual([r.feature, r.person, r.day, r.time, r.status, r.minutes], ["Clips", "aaaaaaaa", "2026-11-27", "12:00", "done", 6]);
  assert.deepEqual([r.cost.anthropic, r.cost.proxy, r.cost.elevenlabs, r.cost_usd, r.cost_estimated_usd, r.basis], [0.2, 0.3, 0.1, 0.6, 0.4, "part estimated"]);
  assert.equal(r.value_floor, Math.round(100 * FLOOR * 1e4) / 1e4); assert.equal(r.value_paid, r.value_floor, "no plan now: the cheapest credit");
  assert.equal(r.margin_floor, Math.round(((100 * FLOOR - 0.6) / (100 * FLOOR)) * 1e4) / 1e4);
  // a retry that finished is a success; a bad link is the person's; anything else failed is ours and its credits went back
  assert.equal(runOf(job({ attempts: 2 }), [], undefined).retried, true);
  const theirs = runOf(job({ status: "failed", error_code: "link_no_media", credits_charged: 0 }), [], undefined), ours = runOf(job({ status: "failed", error_code: "worker_error", credits_charged: 0 }), [], undefined);
  assert.deepEqual([theirs.fault, ours.fault, ours.credits_returned, ours.margin_floor, ours.basis], ["theirs", "ours", 100, null, "nothing spent"]);
  // no ledger rows: the job's own figure, said to be an estimate; a finished run with nothing anywhere has no margin
  const inst = runOf(job({ tool: "instrument", options: { cost_usd: 0.5, priced_by: "table" } }), [], undefined);
  assert.deepEqual([inst.basis, inst.cost.higgsfield, inst.cost_estimated_usd], ["job's own estimate", 0.5, 0.5]);
  const bare = runOf(job({ tool: "captions" }), [], undefined);
  assert.deepEqual([bare.basis, bare.cost_usd, bare.margin_floor], ["none recorded", null, null]);
});

test("a feature's numbers: retries count as done, the person's failures stay out of the rate, failed runs' cost is in the margin", () => {
  const jobs = [job(), job({ attempts: 3 }), job({ user_id: U2, status: "failed", error_code: "worker_error", credits_charged: 0 }), job({ user_id: U2, status: "failed", error_code: "link_no_media", credits_charged: 0 }),
    job({ credits_charged: 0, options: { via: "remake", remake_of: "x" } }), job({ options: { via: "test-rerun" } })];
  const costs = jobs.slice(0, 5).map((j, i) => ({ job_id: j.id, provider: "anthropic", basis: "metered", usd: [0.4, 0.8, 0.2, 0, 0.3][i] }));
  const runs = runsOf(jobs, costs, []);
  assert.equal(runs.length, 5, "the test re-run is not a run");
  const s = featureStats(runs);
  assert.deepEqual([s.runs, s.people, s.done, s.done_on_retry, s.failed_ours, s.failed_theirs, s.success_rate], [5, 2, 3, 1, 1, 1, 0.75]);
  assert.deepEqual([s.credits, s.refunded, s.credits_returned, s.on_us_runs, s.on_us_cost_usd, s.cost_usd], [200, 2, 200, 1, 0.3, 1.4]);
  const value = 200 * FLOOR;
  assert.equal(s.margin_floor, Math.round(((value - 1.4) / value) * 1e4) / 1e4);
  const m = (c: number) => Math.round(((100 * FLOOR - c) / (100 * FLOOR)) * 1e4) / 1e4;
  assert.equal(s.margin_lowest, m(0.8)); assert.equal(s.margin_median, Math.round(((m(0.4) + m(0.8)) / 2) * 1e4) / 1e4);
  assert.equal(s.minutes_avg, 6);
});

test("the tracker's day gets a line per feature, its runners, all money in and the estimated part of its cost", () => {
  const jobs = [job(), job({ user_id: U2, options: { stream: {} } }), job({ user_id: U2, status: "failed", error_code: "link_no_media", credits_charged: 0 })];
  const rows = computeDay({ day: "2026-11-27", people: [], events: [], paidAt: new Map(), activity: { invoices: [], dayEvents: [], jobs,
    costs: [{ provider: "anthropic", usd: 1, basis: "metered" }, { provider: "youtube_proxy", usd: 2, basis: "estimated" }, { provider: "render", usd: 3, basis: "list" }, { provider: "elevenlabs", usd: 4, basis: "invoice" }],
    jobCosts: [{ job_id: jobs[0].id, provider: "anthropic", basis: "metered", usd: 0.5 }], customers: [],
    payments: [{ at: "", user_id: null, kind: "new_plan", usd: 29, ref: "a" }, { at: "", user_id: null, kind: "topup", usd: 10, ref: "b" }, { at: "", user_id: null, kind: "auto_topup", usd: 5, ref: "c" }, { at: "", user_id: null, kind: "seat", usd: 4, ref: "d" }] } });
  const m = rows.find((r) => r.cut === "all")!.metrics;
  assert.deepEqual([m.runners, m.runs_done, m.runs_failed_ours, m.runs_failed_theirs, m.cost_usd, m.cost_estimated_usd, m.revenue_usd, m.topups_usd, m.topups_paid, m.seats_usd], [2, 2, 0, 1, 10, 5, 48, 15, 2, 4]);
  const f = Object.fromEntries(rows.filter((r) => r.cut === "feature").map((r) => [r.value, r.metrics]));
  assert.deepEqual(Object.keys(f).sort(), ["Clips", "Live Clips"]);
  assert.deepEqual([f.Clips.runs, f.Clips.done, f.Clips.failed_theirs, f.Clips.cost_usd, f["Live Clips"].runs, f["Live Clips"].cost_unknown_runs], [2, 1, 1, 0.5, 1, 1]);
});

// ---------------------------------------------------------------------------------------------------
// The tabs
// ---------------------------------------------------------------------------------------------------
const all = (day: string, m: any) => ({ day, cut: "all", value: "", metrics: { signups: 0, paid: 0, runs: {}, cost_usd: 0, ...m } });
function input(): SheetInput {
  const jobs = [job({ created_at: "2026-11-29T09:00:00.000Z" }), job({ user_id: U2, created_at: "2026-11-28T20:00:00.000Z", status: "failed", error_code: "worker_error", credits_charged: 0 }), job({ user_id: U2, tool: "kage_motion", options: { story: { engine: "premium" } }, credits_charged: 400, created_at: "2026-11-27T20:00:00.000Z" })];
  const costs = [{ job_id: jobs[0].id, provider: "anthropic", basis: "metered", usd: 0.4 }, { job_id: jobs[2].id, provider: "aws", basis: "estimated", usd: 2 }];
  return {
    rows: [all("2026-11-27", { signups: 100, paid: 2, new_subs: 2, new_subs_usd: 58, renewals_usd: 29, cost_usd: 20, revenue_usd: 97, cost_by_supplier: { anthropic: 12, render: 8 }, runs: { kage_motion: 1 }, cancels: 1, cancel_reasons: { too_expensive: 1 } }),
      all("2026-11-28", { signups: 200, paid: 1, new_subs: 1, new_subs_usd: 29, cost_usd: 40, cost_estimated_usd: 10, payers_now: 54, payers_set_to_cancel: 18, comped_plans: 2, cost_by_supplier: { anthropic: 30, render: 10 }, runs: { clips: 1 }, runners: 1, runs_done: 0, runs_failed_ours: 1, runs_failed_theirs: 0 }),
      { day: "2026-11-28", cut: "valued", value: "yes", metrics: { signups: 50, paid: 1 } }, { day: "2026-11-27", cut: "valued", value: "yes", metrics: { signups: 20, paid: 2 } },
      { day: "2026-11-28", cut: "source", value: "google", metrics: { signups: 120, paid: 1 } }, { day: "2026-11-28", cut: "source", value: "direct", metrics: { signups: 70, paid: 0 } },
      { day: "2026-11-28", cut: "test:t1", value: "control", metrics: { signups: 99, checkout: 9, paid: 0 } }, { day: "2026-11-28", cut: "test:t1", value: "new", metrics: { signups: 101, checkout: 12, paid: 1 } }],
    tests: [{ id: "t1", name: "Walk-through", status: "running", started_at: "2026-11-24T06:35:00Z", ended_at: null, needed_per_side: 4000, decision: null, what_changes: "=IMPORTXML(\"x\")", hypothesis: "more pay",
      result: { days: 6, per_side_now: 3100, needed_per_side: 4000, progress: 0.775, verdict: "too early", all: { groups: { control: { signups: 3124, checkout: 271, paid: 10 }, new: { signups: 3133, checkout: 284, paid: 13 } }, p: 0.6771, ahead: "new" }, valued: { groups: {}, p: null, ahead: null }, focus: null } },
      { id: "t2", name: "Planned one", status: "planned", result: null }],
    runs: runsOf(jobs, costs, []), todayDay: "2026-11-29", asOf: "to 1:05 AM Pacific, Nov 29",
    today: [all("2026-11-29", { signups: 30, new_subs: 1, new_subs_usd: 29, revenue_usd: 29, cost_usd: 3, payers_now: 55, payers_set_to_cancel: 18, comped_plans: 2 }), { day: "2026-11-29", cut: "valued", value: "yes", metrics: { signups: 10, paid: 1 } }],
  };
}

test("the five tabs: periods side by side, days newest first, a block per feature, a line per run, the tests", () => {
  const [over, daily, feats, runs, tests] = buildTabs(input());
  assert.deepEqual([over.title, daily.title, feats.title, runs.title, tests.title], ["Overview", "Daily", "Features", "Runs", "Tests"]);
  const o = (label: string) => over.rows.find((r) => String(r[0]).startsWith(label))!.slice(1);
  assert.deepEqual(o("Sign-ups (all countries)"), [30, 200, 300, 300]);
  assert.deepEqual(o("Sign-up to paid (valued"), [0.1, 0.02, 0.0429, 0.0429]);
  assert.deepEqual(o("Paying now"), [55, 54, "", ""], "a count on a date: no sum over a period, and no change without both ends");
  assert.deepEqual(o("Revenue (all payments)"), [29, 29, 126, 126], "a day from before all payments were counted: its plan invoices");
  assert.deepEqual(o("Overall margin"), [0.8966, -0.3793, 0.5238, 0.5238]);
  assert.deepEqual(o("Runs failed, our side"), [0, 1, 1, 1]); assert.deepEqual(o("People who ran something"), [1, 1, 1, 1]);
  assert.ok(over.header[1].includes("1:05 AM") && over.note.startsWith("How to read this"));
  const marginRow = over.rows.findIndex((r) => String(r[0]).startsWith("Overall margin"));
  assert.equal(over.rowFmt![marginRow], "pct"); assert.ok(over.colour!.some((c) => c.row === marginRow && c.kind === "margin"));
  // Daily
  const d = (name: string) => daily.header.indexOf(name);
  assert.deepEqual(daily.rows.map((r) => r[0]), ["2026-11-28", "2026-11-27"]);
  assert.deepEqual([daily.rows[0][d("Sign-ups")], daily.rows[0][d("Sign-ups from google")], daily.rows[0][d("Sign-ups from other sources")], daily.rows[1][d("Sign-ups from other sources")], daily.rows[0][d("Paying now (will renew)")], daily.rows[1][d("Paying now (will renew)")]], [200, 120, 10, null, 54, null]);
  assert.deepEqual([daily.rows[1][d("Revenue $ (all payments)")], daily.rows[1][d("Top cancel reason")], daily.rows[0][d("Cost: anthropic $")], daily.rows[0][d("Test \"Walk-through\": new, paid")], daily.rows[0][d("Success rate")]], [97, "too_expensive", 30, 1, 0]);
  assert.equal(daily.cols.length, daily.header.length); assert.ok(daily.rows.every((r) => r.length === daily.header.length));
  // Features
  const band = (name: string) => feats.rows.findIndex((r) => r[0] === name);
  assert.ok(feats.bands!.includes(band("Clips")) && feats.bands!.includes(band("Stories Signature")));
  assert.deepEqual(feats.rows[band("Clips") + 1].slice(0, 4), ["All time", 2, 2, 1]); assert.deepEqual(feats.rows.slice(band("Clips") + 2, band("Clips") + 4).map((r) => r[0]), ["2026-11-29", "2026-11-28"]);
  assert.equal(feats.rows[band("Swap") + 1][0], "No customer runs yet"); assert.match(String(feats.rows[band("Skills") + 1][0]), /^Not collected/);
  assert.equal(feats.rows.at(-1)![1 + feats.header.slice(1).indexOf("Our cost $")], 57.6, "the tracker's 60 less the 2.40 on runs");
  assert.ok(feats.rows.every((r) => r.length === feats.header.length));
  // Runs: newest first, a short id for the person, nothing that looks like an email anywhere in the workbook
  assert.deepEqual(runs.rows.map((r) => [r[0], r[2], r[3], r[4]]), [["2026-11-29", "Clips", "aaaaaaaa", "done"], ["2026-11-28", "Clips", "bbbbbbbb", "failed"], ["2026-11-27", "Stories Signature", "bbbbbbbb", "done"]]);
  assert.equal(runs.filter, true); assert.equal(runs.rows[1][runs.header.indexOf("Whose side the failure was")], "ours");
  assert.doesNotMatch(JSON.stringify(buildTabs(input())), /[\w.+-]+@[\w-]+\.[a-z]{2,}/i);
  // Tests
  assert.deepEqual(tests.rows.map((r) => r.slice(0, 9)), [["Walk-through", "running", "everyone", "control", 3124, 271, 10, 0.0032, ""], ["", "", "everyone", "new", 3133, 284, 13, 0.0041, "ahead"], ["Planned one", "planned", "", "no numbers yet", null, null, null, null, ""]]);
  assert.equal(tests.rows[0][tests.header.indexOf("Verdict")], "too early");
});

// ---------------------------------------------------------------------------------------------------
// The writer
// ---------------------------------------------------------------------------------------------------
test("the sheet is written as the service account: a signed token, the tabs made, emptied, filled as plain values, laid out", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const key = JSON.stringify({ client_email: "sheet@p.iam.gserviceaccount.com", private_key: privateKey });
  assert.equal(serviceAccount({ GOOGLE_SHEETS_KEY: Buffer.from(key).toString("base64") })?.client_email, "sheet@p.iam.gserviceaccount.com", "base64 works too");
  assert.equal(serviceAccount({ GOOGLE_SHEETS_KEY: "nonsense" }), null);
  const calls: Array<{ method: string; url: string; body: any }> = []; let sheets: any[] = [{ properties: { sheetId: 0, title: "Sheet1" } }, { properties: { sheetId: 7, title: "Runs" }, conditionalFormats: [{}, {}], basicFilter: {} }];
  const f = (async (url: any, init: any = {}) => {
    const u = String(url), body = init.body && String(init.headers?.["content-type"]).includes("json") ? JSON.parse(init.body) : init.body;
    calls.push({ method: init.method ?? "GET", url: u, body });
    const json = (j: any) => new Response(JSON.stringify(j), { status: 200, headers: { "content-type": "application/json" } });
    if (u.includes("oauth2.googleapis.com")) return json({ access_token: "tok" });
    if (u.endsWith(":batchUpdate") && !u.includes("/values")) for (const r of body.requests) if (r.addSheet) sheets.push({ properties: { sheetId: 100 + sheets.length, title: r.addSheet.properties.title } });
    return json(u.includes("?fields=") ? { sheets } : {});
  }) as any;
  const tabs = buildTabs(input());
  const out = await writeWorkbook("SHEET", tabs, { env: { GOOGLE_SHEETS_KEY: key }, fetch: f, now: () => 1_795_000_000_000 });
  assert.equal(out.tabs, 5); assert.equal(out.rows, tabs.reduce((n, t) => n + t.rows.length, 0));
  // the token request carries a JWT signed with the account's key
  const jwt = new URLSearchParams(calls[0].body).get("assertion")!.split(".");
  const claim = JSON.parse(Buffer.from(jwt[1], "base64url").toString());
  assert.deepEqual([claim.iss, claim.scope, claim.exp - claim.iat], ["sheet@p.iam.gserviceaccount.com", "https://www.googleapis.com/auth/spreadsheets", 3600]);
  assert.ok(createVerify("RSA-SHA256").update(`${jwt[0]}.${jwt[1]}`).verify(publicKey, Buffer.from(jwt[2], "base64url")));
  // the four missing tabs are added; Sheet1 is never touched
  const batches = calls.filter((c) => c.url.endsWith(":batchUpdate") && !c.url.includes("/values"));
  assert.deepEqual(batches[0].body.requests.map((r: any) => r.addSheet.properties.title), ["Overview", "Daily", "Features", "Tests"]);
  const reset = batches[1].body.requests, touched = new Set<number>(JSON.stringify(batches.slice(1).map((b) => b.body)).match(/"sheetId":\d+/g)!.map((s) => Number(s.split(":")[1])));
  assert.ok(!touched.has(0), "the tab we did not make is left alone");
  assert.equal(reset.filter((r: any) => r.deleteConditionalFormatRule?.sheetId === 7).length, 2); assert.ok(reset.some((r: any) => r.clearBasicFilter?.sheetId === 7));
  const size = reset.find((r: any) => r.updateSheetProperties?.properties.sheetId === 7).updateSheetProperties.properties;
  assert.deepEqual([size.index, size.gridProperties.rowCount, size.gridProperties.frozenRowCount, size.gridProperties.frozenColumnCount], [3, 5, 2, 3]);
  // values: RAW (a cell that starts with "=" stays text), note in A1, names in row 2, blanks for missing numbers
  const values = calls.filter((c) => c.url.endsWith("/values:batchUpdate"));
  assert.equal(values.length, 5); assert.ok(values.every((v) => v.body.valueInputOption === "RAW"));
  const testsBody = values[4].body.data[0];
  assert.equal(testsBody.range, "'Tests'!A1"); assert.deepEqual([testsBody.values[0][0], String(testsBody.values[0][1]).slice(0, 20)], ["How to read this", "each A/B test takes "]); assert.equal(values[3].body.data[0].values[0].length, 4, "Runs freezes 3 columns: its note starts in the 4th"); assert.equal(testsBody.values[1][0], "Test"); assert.ok(testsBody.values[2].includes("=IMPORTXML(\"x\")"));
  assert.ok(values[1].body.data[0].values[3].includes(""), "a number not collected that day is an empty cell, not a zero");
  // layout: the filter and the red-to-green columns on Runs
  const fmt = batches[2].body.requests;
  assert.ok(fmt.some((r: any) => r.setBasicFilter?.filter.range.sheetId === 7 && r.setBasicFilter.filter.range.startRowIndex === 1));
  assert.equal(fmt.filter((r: any) => r.addConditionalFormatRule?.rule.ranges[0].sheetId === 7).length, 2);
  // Google saying no is an error the caller sees (so the night's write is tried again)
  const no = (async (url: any) => (String(url).includes("oauth2") ? new Response(JSON.stringify({ access_token: "t" }), { status: 200 }) : new Response(JSON.stringify({ error: { message: "The caller does not have permission" } }), { status: 403 }))) as any;
  await assert.rejects(writeWorkbook("SHEET", tabs, { env: { GOOGLE_SHEETS_KEY: key }, fetch: no }), /403: The caller does not have permission/);
});

test("layout requests for a tab: number formats by column and by row, block titles, widths", () => {
  const tab: Tab = { title: "T", note: "n", header: ["a", "b", "c"], rows: [["x", 1, 2], ["Band", "", ""], ["y", 0.5, 0.25]], cols: ["text", "int", "int"], rowFmt: { 2: "pct" }, bands: [1], colour: [{ row: 2, kind: "margin" }, { col: 1, kind: "success" }] };
  const reqs = formatRequests(9, tab);
  const fmts = reqs.filter((r) => r.repeatCell?.cell.userEnteredFormat.numberFormat).map((r) => [r.repeatCell.range.startRowIndex, r.repeatCell.range.endRowIndex, r.repeatCell.range.startColumnIndex, r.repeatCell.range.endColumnIndex, r.repeatCell.cell.userEnteredFormat.numberFormat.pattern]);
  assert.deepEqual(fmts, [[2, 5, 1, 3, "#,##0"], [4, 5, 1, 3, "0.0%"]]);
  assert.ok(reqs.some((r) => r.repeatCell?.range.startRowIndex === 3 && r.repeatCell.cell.userEnteredFormat.textFormat?.bold));
  assert.equal(reqs.filter((r) => r.updateDimensionProperties?.range.dimension === "COLUMNS").length, 3);
  assert.deepEqual(reqs.filter((r) => r.mergeCells).map((r) => [r.mergeCells.range.startColumnIndex, r.mergeCells.range.endColumnIndex]), [[1, 3]], "the note's merge never crosses the frozen column");
  assert.deepEqual(reqs.filter((r) => r.addConditionalFormatRule).map((r) => r.addConditionalFormatRule.rule.gradientRule.midpoint.value), ["0.3", "0.9"]);
});

test("without the sheet's id or the key, nothing is read or sent", async () => {
  const sb: any = new Proxy({}, { get() { throw new Error("the database was read"); } });
  const logs: string[] = [];
  assert.equal(await refreshTrackerSheet(sb, new Set(), { env: {}, log: (l) => logs.push(l), fetch: (() => { throw new Error("sent"); }) as any }), null);
  assert.equal(await refreshTrackerSheet(sb, new Set(), { env: { TRACKER_SHEET_ID: "x", GOOGLE_SHEETS_KEY: "{}", STUDIO_TRACKER_SHEET: "off" } }), null);
  assert.equal(logs.length, 1); assert.equal(logs[0], "[tracker-sheet] off: TRACKER_SHEET_ID missing; GOOGLE_SHEETS_KEY missing");
  assert.equal(settingsState({ TRACKER_SHEET_ID: "abc", GOOGLE_SHEETS_KEY: '{"type":"service_account","client_email":"a@b"}' }), 'TRACKER_SHEET_ID set (3 characters); GOOGLE_SHEETS_KEY set, JSON, but without private_key (type "service_account")');
  assert.match(settingsState({ GOOGLE_SHEETS_KEY: '{"type": "service_acc' }), /set \(21 characters\) but not a service account key file: it starts like JSON but does not parse/);
});
