// The daily tracker as a Google Sheet (owner, Nov 29 2026): everything we track, day by day, in his Drive, written
// again every hour (daily-metrics.ts calls refreshTrackerSheet through `after` on each hourly check, after the night's
// own numbers when they are due).
// Nothing is collected here: the tabs are read from studio_daily_metrics, studio_tests, studio_jobs and studio_costs.
//
//   Overview   today so far, yesterday, the last 7 and 30 days side by side
//   Daily      one line per day since Nov 12, newest first
//   Features   one block per feature: all time, then each day
//   Runs       every run, one line each, with a filter
//   Tests      each A/B test: groups, sizes, result, verdict
//
// Settings: TRACKER_SHEET_ID (the id in the sheet's link) and GOOGLE_SHEETS_KEY (google-sheets.ts). Without both, off.
// Our own accounts and test re-runs are left out. A person is the first 8 characters of their account id: no emails,
// no names, no keys go into the sheet.
import type { SupabaseClient } from "@supabase/supabase-js";
import { TRACKER_START, computeDay, loadDay, type Row } from "./daily-metrics.js";
import { ptDay } from "./proxy-reconcile.js";
import { readTracker } from "./tracker-routes.js";
import { FEATURES, SUPPLIERS, SUPPLIER_NAME, byFeature, featureStats, isTestRerun, runsOf, type CostRow, type Run, type Stats } from "./tracker-runs.js";
import { serviceAccount, writeWorkbook, type Cell, type Fmt, type SheetsDeps, type Tab } from "./google-sheets.js";

type Env = Record<string, string | undefined>;
type M = Record<string, any>;
const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r2 = (x: number) => Math.round(x * 100) / 100;
const ratio = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 10000) / 10000 : null);
const median = (v: number[]) => { if (!v.length) return null; const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const dayBefore = (day: string, k: number) => new Date(Date.parse(`${day}T12:00:00Z`) - k * 86400_000).toISOString().slice(0, 10);
const nice = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const top = (o: Record<string, number> | undefined) => Object.entries(o ?? {}).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
/** What came in on a day: every payment once the tracker counts them (step 5), else the plan invoices it always had. */
const revenue = (m: M) => (m.revenue_usd != null ? n(m.revenue_usd) : n(m.new_subs_usd) + n(m.renewals_usd) + n(m.plan_changes_usd));

export type SheetInput = {
  /** the tracker's rows since TRACKER_START */ rows: Row[]; tests: any[]; /** every customer run, newest first */ runs: Run[];
  /** today's rows so far (not stored) */ today: Row[]; todayDay: string; /** when this was read, in words */ asOf: string;
};

// ---------------------------------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------------------------------
export function overviewTab(inp: SheetInput): Tab {
  const allBy = new Map<string, M>(), valuedBy = new Map<string, M>();
  for (const r of [...inp.rows, ...inp.today]) { if (r.cut === "all") allBy.set(String(r.day), r.metrics); if (r.cut === "valued" && r.value === "yes") valuedBy.set(String(r.day), r.metrics); }
  const yesterday = dayBefore(inp.todayDay, 1), span = (k: number) => Array.from({ length: k }, (_, i) => dayBefore(inp.todayDay, i + 1)).filter((d) => d >= TRACKER_START);
  const periods = [{ name: `Today so far (${inp.asOf})`, days: [inp.todayDay] }, { name: `Yesterday (${nice(yesterday)})`, days: [yesterday] },
    { name: "Last 7 days", days: span(7) }, { name: span(30).length < 30 ? `Last 30 days (tracking began ${nice(TRACKER_START)}: ${span(30).length} days)` : "Last 30 days", days: span(30) }];
  const sum = (by: Map<string, M>, days: string[], f: (m: M) => number) => days.reduce((s, d) => s + (by.has(d) ? f(by.get(d)!) : 0), 0);
  const rows: Cell[][] = [], rowFmt: Record<number, Fmt> = {}, bands: number[] = [], colour: Tab["colour"] = [];
  const band = (t: string) => { bands.push(rows.length); rows.push([t, "", "", "", ""]); };
  const line = (label: string, fmt: Fmt, f: (days: string[], i: number) => Cell, kind?: "margin" | "success") => { rowFmt[rows.length] = fmt; if (kind) colour.push({ row: rows.length, kind }); rows.push([label, ...periods.map((p, i) => { const v = f(p.days, i); return typeof v === "number" ? Math.round(v * 10000) / 10000 : v; })]); };
  const all = (k: string) => (days: string[]) => sum(allBy, days, (m) => n(m[k])), val = (k: string) => (days: string[]) => sum(valuedBy, days, (m) => n(m[k]));
  const runsIn = (days: string[]) => { const s = new Set(days); return featureStats(inp.runs.filter((r) => s.has(r.day))); };
  const stat = periods.map((p) => runsIn(p.days));
  // paying now is a count on a date, not a sum: today's is live, yesterday's is the night's; a period shows its change
  const point = (k: string) => (days: string[], i: number): Cell => {
    if (i <= 1) return allBy.get(days[0])?.[k] ?? "";
    const end = allBy.get(days[0])?.[k], start = allBy.get(days[days.length - 1])?.[k];
    return end != null && start != null ? `${end - start >= 0 ? "+" : ""}${end - start} since ${nice(days[days.length - 1])}` : "";
  };
  band("Sign-ups and paying");
  line("Sign-ups (all countries)", "int", all("signups"));
  line("Sign-ups (valued countries)", "int", val("signups"));
  line("Of those sign-ups, paid so far (valued countries)", "int", val("paid"));
  line("Sign-up to paid (valued countries)", "pct", (d) => ratio(val("paid")(d), val("signups")(d)));
  line("New plans bought (any country, any sign-up date)", "int", all("new_subs"));
  line("Paying now (Stripe or Apple subscription that will renew)", "int", point("payers_now"));
  line("Plans set to cancel (paid, ending)", "int", point("payers_set_to_cancel"));
  line("Comped plans (no subscription behind them)", "int", point("comped_plans"));
  line("Cancels", "int", all("cancels"));
  line("Cancels undone", "int", all("cancels_undone"));
  band("Money");
  const rev = (d: string[]) => sum(allBy, d, revenue), cost = all("cost_usd");
  line("Revenue (all payments)", "usd", rev);
  line("  new plans", "usd", all("new_subs_usd"));
  line("  renewals", "usd", all("renewals_usd"));
  line("  plan changes", "usd", all("plan_changes_usd"));
  line("  top-ups and credit packs", "usd", all("topups_usd"));
  line("  extra social accounts (already inside the plan lines)", "usd", all("seats_usd"));
  line("Our total costs", "usd", cost);
  line("  of which estimated, not metered", "usd", all("cost_estimated_usd"));
  line("Overall margin (revenue less costs, over revenue)", "pct", (d) => (rev(d) > 0 ? ratio(rev(d) - cost(d), rev(d)) : null), "margin");
  band("Usage");
  const st = (f: (s: Stats) => Cell) => (_d: string[], i: number) => f(stat[i]);
  line("Runs", "int", st((s) => s.runs));
  line("People who ran something", "int", st((s) => s.people));
  line("Runs done", "int", st((s) => s.done));
  line("Runs failed, our side", "int", st((s) => s.failed_ours));
  line("Runs failed, the person's side (bad link, refused video)", "int", st((s) => s.failed_theirs));
  line("Success rate (done over done plus our failures)", "pct", st((s) => s.success_rate), "success");
  line("Credits charged", "int", st((s) => s.credits));
  line("Margin on runs at the cheapest credit", "pct", st((s) => s.margin_floor), "margin");
  return { title: "Overview", header: ["", ...periods.map((p) => p.name)], rows, cols: ["text", "text", "text", "text", "text"], rowFmt, bands, colour, widths: { 0: 380, 1: 190, 2: 150, 3: 150, 4: 230 },
    note: `How to read this: each column is a period, each line a number. Rates use the valued countries only (US, Canada, UK, Australia, New Zealand, Ireland, Western and Northern Europe). "Today so far" stops at the last refresh (${inp.asOf}); the sheet is written again every hour, and yesterday's final numbers come in after 1 AM Pacific. Our own accounts and test re-runs are left out. Recent days' "paid" keeps growing as people pay later.` };
}

// ---------------------------------------------------------------------------------------------------
// Daily
// ---------------------------------------------------------------------------------------------------
export function dailyTab(inp: SheetInput): Tab {
  const days = [...new Set(inp.rows.filter((r) => r.cut === "all").map((r) => String(r.day)))].sort().reverse();
  const get = (day: string, cut: string, value: string): M => inp.rows.find((r) => String(r.day) === day && r.cut === cut && r.value === value)?.metrics ?? {};
  const totals = (cut: string) => { const t: Record<string, number> = {}; for (const r of inp.rows) if (r.cut === cut) t[r.value] = (t[r.value] ?? 0) + n(r.metrics.signups); return Object.entries(t).sort((a, b) => b[1] - a[1]).map(([k]) => k); };
  const sources = totals("source").slice(0, 6);
  const suppliers = (() => { const t: Record<string, number> = {}; for (const r of inp.rows) if (r.cut === "all") for (const [k, v] of Object.entries(r.metrics.cost_by_supplier ?? {})) t[k] = (t[k] ?? 0) + n(v); return Object.entries(t).sort((a, b) => b[1] - a[1]).map(([k]) => k); })();
  const tests = inp.tests.filter((t) => inp.rows.some((r) => r.cut === `test:${t.id}`));
  const groups = (id: string) => [...new Set(inp.rows.filter((r) => r.cut === `test:${id}`).map((r) => r.value))].sort();
  const head: string[] = [], cols: Fmt[] = [], colour: Tab["colour"] = [];
  const make: Array<(day: string, a: M, v: M) => Cell> = [];
  const col = (name: string, fmt: Fmt, f: (day: string, a: M, v: M) => Cell, kind?: "margin" | "success") => { if (kind) colour.push({ col: head.length, kind }); head.push(name); cols.push(fmt); make.push(f); };
  col("Day (Pacific)", "text", (d) => d);
  col("Sign-ups", "int", (_d, a) => n(a.signups));
  col("Sign-ups (valued countries)", "int", (_d, _a, v) => n(v.signups));
  col("Opened a tool", "int", (_d, a) => n(a.opened_tool));
  col("Saw the plans", "int", (_d, a) => n(a.saw_plans));
  col("Opened checkout", "int", (_d, a) => n(a.checkout));
  col("Card declined", "int", (_d, a) => n(a.declined));
  col("Paid (of that day's sign-ups)", "int", (_d, a) => n(a.paid));
  col("Paid within 15 minutes", "int", (_d, a) => n(a.paid_15m));
  col("Paid the same day", "int", (_d, a) => n(a.paid_day0));
  col("Paid (valued countries)", "int", (_d, _a, v) => n(v.paid));
  col("Sign-up to paid (valued countries)", "pct", (_d, _a, v) => ratio(n(v.paid), n(v.signups)));
  col("Came back the next day", "int", (_d, a) => n(a.back_next_day));
  col("clone8.io visits", "int", (_d, a) => a.site_visits ?? null);
  col("Site presses into the app", "int", (_d, a) => a.site_to_app ?? null);
  for (const s of sources) { col(`Sign-ups from ${s}`, "int", (d) => n(get(d, "source", s).signups)); col(`Paid from ${s}`, "int", (d) => n(get(d, "source", s).paid)); }
  col("Sign-ups from other sources", "int", (d, a) => (inp.rows.some((r) => String(r.day) === d && r.cut === "source") ? n(a.signups) - sources.reduce((s, k) => s + n(get(d, "source", k).signups), 0) : null));
  col("New plans", "int", (_d, a) => n(a.new_subs)); col("New plans $", "usd", (_d, a) => n(a.new_subs_usd));
  col("Renewals", "int", (_d, a) => n(a.renewals)); col("Renewals $", "usd", (_d, a) => n(a.renewals_usd));
  col("Plan changes", "int", (_d, a) => n(a.plan_changes)); col("Plan changes $", "usd", (_d, a) => n(a.plan_changes_usd));
  col("Top-ups and packs $", "usd", (_d, a) => a.topups_usd ?? null);
  col("Top-up credits bought", "int", (_d, a) => n(a.topup_credits));
  col("Revenue $ (all payments)", "usd", (_d, a) => revenue(a));
  col("Checkouts opened", "int", (_d, a) => n(a.checkouts_opened));
  col("Payments declined", "int", (_d, a) => n(a.declines));
  col("Cancels", "int", (_d, a) => n(a.cancels));
  col("Cancels undone", "int", (_d, a) => n(a.cancels_undone));
  col("Top cancel reason", "text", (_d, a) => top(a.cancel_reasons));
  col("Hours from paying to cancel (median)", "int", (_d, a) => median((a.cancel_hours_after_paying ?? []).map(n)));
  col("Credits left at cancel (median)", "int", (_d, a) => median((a.cancel_credits_left ?? []).map(n)));
  col("Last tool before cancelling (most common)", "text", (_d, a) => top(a.cancel_last_tool));
  col("Top answer: why they left the plans", "text", (_d, a) => top(Object.fromEntries(Object.entries(a.why?.plans_exit ?? {}).filter(([k]) => k !== "skipped")) as Record<string, number>));
  col("Paying now (will renew)", "int", (_d, a) => a.payers_now ?? null);
  col("Set to cancel", "int", (_d, a) => a.payers_set_to_cancel ?? null);
  col("Comped plans", "int", (_d, a) => a.comped_plans ?? null);
  const runs = (a: M): number => (Object.values(a.runs ?? {}) as unknown[]).reduce<number>((s, x) => s + n(x), 0);
  col("Runs", "int", (_d, a) => runs(a));
  col("People who ran something", "int", (_d, a) => a.runners ?? null);
  col("Runs done", "int", (_d, a) => a.runs_done ?? null);
  col("Failed, our side", "int", (_d, a) => a.runs_failed_ours ?? null);
  col("Failed, the person's side", "int", (_d, a) => a.runs_failed_theirs ?? null);
  col("Success rate", "pct", (_d, a) => (a.runs_done != null ? ratio(n(a.runs_done), n(a.runs_done) + n(a.runs_failed_ours)) : null), "success");
  col("Credits charged", "int", (_d, a) => n(a.credits_charged));
  col("Our costs $", "usd", (_d, a) => n(a.cost_usd));
  col("of which estimated $", "usd", (_d, a) => a.cost_estimated_usd ?? null);
  col("Margin (revenue less costs)", "pct", (_d, a) => (revenue(a) > 0 ? ratio(revenue(a) - n(a.cost_usd), revenue(a)) : null), "margin");
  for (const s of suppliers) col(`Cost: ${s.replace(/_/g, " ")} $`, "usd", (_d, a) => n(a.cost_by_supplier?.[s]));
  for (const t of tests) for (const g of groups(t.id)) {
    col(`Test "${t.name}": ${g}, sign-ups`, "int", (d) => n(get(d, `test:${t.id}`, g).signups));
    col(`Test "${t.name}": ${g}, opened checkout`, "int", (d) => n(get(d, `test:${t.id}`, g).checkout));
    col(`Test "${t.name}": ${g}, paid`, "int", (d) => n(get(d, `test:${t.id}`, g).paid));
  }
  return { title: "Daily", header: head, cols, colour, widths: { 0: 110 }, rows: days.map((d) => { const a = get(d, "all", ""), v = get(d, "valued", "yes"); return make.map((f) => f(d, a, v)); }),
    note: `How to read this: one line per Pacific day, newest at the top, complete days only. The first block follows the people who signed up that day (so "paid" keeps growing for a week as they pay later); sales, cancels, runs and costs are what happened on the day itself. A blank means that number was not collected on that day. Costs include our own testing and the fixed monthly bills, spread by day. "Estimated" costs are priced at a list price or our own rate, not a supplier's metered bill.` };
}

// ---------------------------------------------------------------------------------------------------
// Features
// ---------------------------------------------------------------------------------------------------
const FEATURE_COLS: Array<[string, Fmt, (s: Stats) => Cell, ("margin" | "success")?]> = [
  ["Runs", "int", (s) => s.runs], ["People", "int", (s) => s.people], ["Done", "int", (s) => s.done], ["of which finished on a retry", "int", (s) => s.done_on_retry],
  ["Failed, our side", "int", (s) => s.failed_ours], ["Failed, the person's side", "int", (s) => s.failed_theirs], ["Cancelled", "int", (s) => s.canceled], ["Still running", "int", (s) => s.in_progress],
  ["Success rate", "pct", (s) => s.success_rate, "success"], ["Runs refunded", "int", (s) => s.refunded], ["Credits returned", "int", (s) => s.credits_returned], ["Credits charged", "int", (s) => s.credits],
  ["Revenue at our cheapest credit $", "usd", (s) => s.value_floor_usd], ["Revenue at each person's plan rate $", "usd", (s) => s.value_paid_usd], ["Our cost $", "usd", (s) => s.cost_usd], ["of which estimated $", "usd", (s) => s.cost_estimated_usd],
  ["Margin at the cheapest credit", "pct", (s) => s.margin_floor, "margin"], ["Margin at the plan rate", "pct", (s) => s.margin_paid, "margin"], ["Median run's margin", "pct", (s) => s.margin_median, "margin"], ["Lowest run's margin", "pct", (s) => s.margin_lowest, "margin"],
  ["Average run time (minutes)", "min", (s) => s.minutes_avg], ["Runs made on us (free remakes)", "int", (s) => s.on_us_runs], ["Cost of runs on us $", "usd", (s) => s.on_us_cost_usd], ["Finished runs with no cost on record", "int", (s) => s.cost_unknown_runs],
  ...SUPPLIERS.map((k): [string, Fmt, (s: Stats) => Cell] => [`${SUPPLIER_NAME[k]} $`, "usd", (s) => s.cost_by_supplier[k]]),
];
export function featuresTab(inp: SheetInput): Tab {
  const rows: Cell[][] = [], bands: number[] = [], blank = FEATURE_COLS.map(() => "" as Cell);
  const groups = new Map(byFeature(inp.runs)), names = [...new Set([...FEATURES, ...groups.keys()])];
  const line = (label: string, list: Run[]) => rows.push([label, ...FEATURE_COLS.map(([, , f]) => f(featureStats(list)))]);
  bands.push(rows.length); rows.push(["All features", ...blank]); line("All time", inp.runs);
  for (const name of names) {
    const list = groups.get(name) ?? [];
    rows.push(["", ...blank]); bands.push(rows.length); rows.push([name, ...blank]);
    if (name === "Skills") { rows.push(["Not collected: a run does not record which skill started it. Skill runs are counted under the tool they used.", ...blank]); continue; }
    if (!list.length) { rows.push(["No customer runs yet", ...blank]); continue; }
    line("All time", list);
    for (const d of [...new Set(list.map((r) => r.day))].sort().reverse()) line(d, list.filter((r) => r.day === d));
  }
  // what the runs do not carry: the tracker's whole cost since it began, less the cost of the runs made since then
  const since = inp.runs.filter((r) => r.day >= TRACKER_START), all = inp.rows.filter((r) => r.cut === "all").reduce((s, r) => s + n(r.metrics.cost_usd), 0);
  const onRuns = since.reduce((s, r) => s + (r.cost_usd ?? 0), 0);
  rows.push(["", ...blank]); bands.push(rows.length); rows.push([`Costs not tied to a customer's run (since ${nice(TRACKER_START)})`, ...blank]);
  const rest: Cell[] = ["Fixed monthly bills, payment fees, account scraping, our own testing, calls that named no run", ...blank]; rest[1 + FEATURE_COLS.findIndex(([h]) => h === "Our cost $")] = r2(Math.max(0, all - onRuns)); rows.push(rest);
  return { title: "Features", header: ["Feature, then day (Pacific)", ...FEATURE_COLS.map(([h]) => h)], cols: ["text", ...FEATURE_COLS.map(([, f]) => f)], rows, bands, widths: { 0: 250 },
    colour: FEATURE_COLS.flatMap(([, , , kind], i) => (kind ? [{ col: i + 1, kind }] : [])),
    note: `How to read this: one block per feature: all time first, then each day it was used, newest first. A run that finished on a retry is a success. Success rate = done over done plus failures that were ours; a bad link or a refused video is the person's side and shown apart. Revenue is credits charged, valued two ways: at our cheapest credit, and at the rate each person's current plan pays. Margin counts what failed runs cost; free remakes ("on us") and finished runs with no cost on record are left out of it and shown in their own columns. "Estimated" cost is a list price or our own rate per unit, not a metered bill; before Nov 11 every cost is the job's own estimate.` };
}

// ---------------------------------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------------------------------
export function runsTab(inp: SheetInput): Tab {
  const C: Array<[string, Fmt, (r: Run) => Cell, ("margin" | "success")?]> = [
    ["Date (Pacific)", "text", (r) => r.day], ["Time (Pacific)", "text", (r) => r.time], ["Feature", "text", (r) => r.feature], ["Person (short id)", "text", (r) => r.person], ["Status", "text", (r) => r.status],
    ["Whose side the failure was", "text", (r) => r.fault ?? ""], ["Error code", "text", (r) => (r.status === "failed" || r.status === "canceled" ? r.error_code ?? "" : "")], ["Finished on a retry", "text", (r) => (r.retried ? "yes" : "")], ["On us (free remake)", "text", (r) => (r.on_us ? "yes" : "")],
    ["Credits charged", "int", (r) => r.credits], ["Credits returned", "int", (r) => r.credits_returned || null], ["Revenue at cheapest credit $", "usd", (r) => r.value_floor], ["Revenue at plan rate $", "usd", (r) => r.value_paid],
    ["Our cost $", "usd4", (r) => r.cost_usd], ...SUPPLIERS.map((k): [string, Fmt, (r: Run) => Cell] => [`${SUPPLIER_NAME[k]} $`, "usd4", (r) => r.cost[k] || null]),
    ["Cost is", "text", (r) => r.basis], ["Margin at cheapest credit", "pct", (r) => r.margin_floor, "margin"], ["Margin at plan rate", "pct", (r) => r.margin_paid, "margin"], ["Run time (minutes)", "min", (r) => r.minutes], ["Run (short id)", "text", (r) => r.id.slice(0, 8)],
  ];
  return { title: "Runs", header: C.map(([h]) => h), cols: C.map(([, f]) => f), rows: inp.runs.map((r) => C.map(([, , f]) => f(r))), filter: true, frozenCols: 3, widths: { 0: 105, 1: 80, 2: 170, 3: 110, 4: 95 },
    colour: C.flatMap(([, , , kind], i) => (kind ? [{ col: i, kind }] : [])),
    note: `How to read this: every customer run, one line each, newest first; use the filter arrows on the column names. "Cost is" says where the cost comes from: metered (a supplier's own count), estimated or part estimated (a list price or our rate per unit), the job's own estimate (not in the cost ledger), or none recorded. Other suppliers = Groq, Modal, fal, ScrapeCreators. A person is the start of their account id; there are no emails here.` };
}

// ---------------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------------
export function testsTab(inp: SheetInput): Tab {
  const head = ["Test", "Status", "Who is counted", "Group", "Sign-ups", "Opened checkout", "Paid", "Paid rate", "Ahead", "Chance the gap is luck", "Days running", "People per side now", "People needed per side", "Progress", "Verdict", "Decision", "Started", "Ended", "What changes", "What we expect"];
  const cols: Fmt[] = ["text", "text", "text", "text", "int", "int", "int", "pct", "text", "pct", "int", "int", "int", "pct", "text", "text", "text", "text", "text", "text"];
  const rows: Cell[][] = [];
  for (const t of inp.tests) {
    const res = t.result ?? null, meta = (first: boolean): Cell[] => (first ? [res?.days ?? null, res?.per_side_now ?? null, t.needed_per_side ?? res?.needed_per_side ?? null, res?.progress ?? null, res?.verdict ?? "", t.decision ?? "", String(t.started_at ?? "").slice(0, 10), String(t.ended_at ?? "").slice(0, 10), t.what_changes ?? "", t.hypothesis ?? ""] : ["", "", "", "", "", "", "", "", "", ""]);
    const scopes: Array<[string, any]> = res ? [["everyone", res.all], ["valued countries", res.valued], ["the test's focus group", res.focus]] : [];
    let first = true;
    for (const [who, sc] of scopes) for (const [g, tally] of Object.entries((sc?.groups ?? {}) as Record<string, any>).sort()) {
      rows.push([first ? t.name : "", first ? t.status : "", who, g, n(tally.signups), n(tally.checkout), n(tally.paid), ratio(n(tally.paid), n(tally.signups)), sc.ahead === g ? "ahead" : "", sc.p ?? null, ...meta(first)]); first = false;
    }
    if (first) rows.push([t.name, t.status, "", "no numbers yet", null, null, null, null, "", null, ...meta(true)]);
  }
  return { title: "Tests", header: head, cols, rows, widths: { 0: 240, 2: 160, 3: 130, 14: 260, 15: 200, 18: 320, 19: 320 },
    note: `How to read this: each A/B test takes a few lines: its groups, counted for everyone, for the valued countries, and for the group the test is aimed at. "Chance the gap is luck" is Fisher's exact test: under 5% means the gap is unlikely to be chance. A verdict is only worth acting on once "people per side now" has reached "people needed per side".` };
}

export const buildTabs = (inp: SheetInput): Tab[] => [overviewTab(inp), dailyTab(inp), featuresTab(inp), runsTab(inp), testsTab(inp)];

// ---------------------------------------------------------------------------------------------------
// Reading, and the nightly write
// ---------------------------------------------------------------------------------------------------
async function pages<T>(make: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>, max = 500_000): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < max; from += 1000) { const r = await make(from, from + 999); if (r.error) throw r.error; out.push(...(r.data ?? [])); if ((r.data ?? []).length < 1000) break; }
  return out;
}
export async function loadSheetInput(sb: SupabaseClient, internal: Set<string>, deps: { env?: Env; now?: () => number } = {}): Promise<SheetInput> {
  const env = deps.env ?? process.env, now = (deps.now ?? Date.now)(), todayDay = ptDay(now);
  const [tracker, jobsAll, costs] = await Promise.all([
    readTracker(sb, TRACKER_START),
    pages<any>((a, b) => sb.from("studio_jobs").select("id,user_id,tool,status,options,credits_reserved,credits_charged,attempts,progress,outputs,error_code,created_at,started_at,finished_at").order("created_at").range(a, b)),
    pages<CostRow>((a, b) => sb.from("studio_costs").select("job_id,provider,basis,usd").not("job_id", "is", null).order("id").range(a, b)),
  ]);
  const jobs = jobsAll.filter((j) => !internal.has(String(j.user_id)) && !isTestRerun(j));
  const users = [...new Set(jobs.map((j) => String(j.user_id)))], customers: any[] = [];
  for (let i = 0; i < users.length; i += 80) customers.push(...await pages<any>((a, b) => sb.from("studio_customers").select("user_id,plan_id,status,billing_interval,owner_pass").in("user_id", users.slice(i, i + 80)).range(a, b)));
  const today = computeDay(await loadDay(sb, todayDay, internal, { latest: true, env }), env);
  const asOf = `to ${new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" }).format(new Date(now))} Pacific, ${nice(todayDay)}`;
  return { rows: tracker.rows as Row[], tests: tracker.tests, runs: runsOf(jobs, costs, customers, env), today, todayDay, asOf };
}

/** What is wrong with the two settings, in words that never show a value (only whether it is there and its shape). */
export function settingsState(env: Env): string {
  const id = (env.TRACKER_SHEET_ID ?? "").trim(), raw = (env.GOOGLE_SHEETS_KEY ?? "").trim();
  let key = "missing";
  if (raw) {
    key = `set (${raw.length} characters) but not a service account key file`;
    for (const text of [raw, Buffer.from(raw, "base64").toString("utf8")]) {
      try { const k = JSON.parse(text); if (k && typeof k === "object") { key = `set, JSON, but without ${["client_email", "private_key"].filter((f) => typeof k[f] !== "string").join(" and ") || "anything missing"}${k.type ? ` (type "${String(k.type).slice(0, 30)}")` : ""}`; break; } } catch { /* not JSON in this form */ }
    }
    if (serviceAccount(env)) key = "ok";
    else if (key.startsWith("set (") && raw.startsWith("{")) key += ": it starts like JSON but does not parse (cut short, or quotes changed on paste)";
  }
  return `TRACKER_SHEET_ID ${id ? `set (${id.length} characters)` : "missing"}; GOOGLE_SHEETS_KEY ${key}`;
}
let said = false;
/** Writes the sheet. Quietly does nothing until both settings are there. Throws when Google refuses, so the caller tries again. */
export async function refreshTrackerSheet(sb: SupabaseClient, internal: Set<string>, deps: SheetsDeps & { log?: (l: string) => void } = {}): Promise<{ tabs: number; rows: number; cells: number } | null> {
  const env = deps.env ?? process.env, log = deps.log ?? ((l: string) => console.log(l));
  if (env.STUDIO_TRACKER_SHEET === "off") return null;
  const id = (env.TRACKER_SHEET_ID ?? "").trim();
  if (!id || !serviceAccount(env)) { if (!said) { said = true; log(`[tracker-sheet] off: ${settingsState(env)}`); } return null; }
  const out = await writeWorkbook(id, buildTabs(await loadSheetInput(sb, internal, deps)), deps);
  log(`[tracker-sheet] ${JSON.stringify(out)}`);
  return out;
}
