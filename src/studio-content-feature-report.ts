// The Features page (owner, Dec 20 2026: "a page in the admin panel near Content that tracks sales that come from WHAT
// feature ... and a library of videos from each feature"). Built from the Content page's own summary, so every number
// agrees with it: views gained (suspicious spikes left out), the share of each new buyer the videos most likely brought
// (studio-content-attribution.ts: matched sign-up by sign-up, so not simply the most viewed), and the buyers' own word: what they said they came for at sign-up and the first thing they made.
// Two sides on purpose: "brought by" is an estimate from the videos; "came for" and "first made" are what buyers said and did.
import type { Summary, VideoOut } from "./studio-content-perf.js";
import { GROUPS, groupOf, type Group } from "./studio-content-features.js";
import { kindOfTool, themeOfIntent, type Places } from "./studio-content-sales.js";

export type ReportGroupId = Group | "other" | "none" | "unlabelled";
export type VideoBrief = {
  id: string; handle: string; platform: string; url: string; caption: string | null; thumb_key: string | null; thumb_url?: string | null; posted_at: string | null;
  views: number; likes: number; comments: number; views_total: number | null; likely_signups: number; likely_sales: number; likely_usd: number; signups: number;
  /** likely sign-ups per 1,000 views; null under MIN_RATE_VIEWS views or MIN_RATE_SIGNUPS likely sign-ups (too few to say) */
  signups_per_1k: number | null;
  /** what it gained in each step of the range, and the sign-ups and sales matched to it there (report.steps) */
  timeline: Array<{ views: number; signups: number; sales: number }>;
  feature: string | null; spiked: boolean;
  label: VideoOut["label"];
};
export type ReportGroup = {
  id: ReportGroupId; label: string; about: string;
  videos: number; videos_posted: number; views: number; share: number;
  likely_signups: number; signups_per_1k: number | null; likely_sales: number; likely_usd: number; rpm_usd: number | null; views_per_sale: number | null; signups_named: number;
  /** new buyers by what they said, pressed before signing up and made first; buyers: by the best of these (buyerGroups own) */
  came_for: number; pressed: number; first_made: number; buyers: number; buyers_usd: number;
  /** what the feature sold: every payment in the range (new plans, top-ups, upgrades, renewals; refunds out) by the people who
   *  came for it, whether or not a tracked video brought them; more_usd: the part that is not a first plan. "other" holds the
   *  people who came for something else or left no sign, so the groups add up to totals.sales_usd. credited_usd: the part of it
   *  credited to our videos, whatever they show (all of it, but for a partner's link and people from before our first video;
   *  owner, Dec 24 2026: "all sales can ONLY be coming from the connected accounts"). likely_usd is the other side: the money
   *  this feature's own videos brought, from everyone. */
  sales_usd: number; more_usd: number; credited_usd: number;
  /** the accounts this feature's money is credited to, most first */
  paid_by: Array<{ handle: string; platform: string; usd: number }>;
  /** the accounts behind it, by likely sign-ups */
  accounts: Array<{ handle: string; platform: string; views: number; likely_signups: number }>;
  top: VideoBrief[];
};
export type FeatureReport = {
  range: Summary["range"];
  /** the steps of the timelines: their start, and how long one is */
  steps: { starts: string[]; hours: number };
  /** waves the views of our connected accounts are far too small to explain: most likely a video or an account we do not
   *  follow (Dec 23 2026: @kutflow's "clone8 tutorial" brought about 300 people before anyone knew of it). Their credit still
   *  goes to the nearest connected account, so it is only as good as the list of accounts. */
  missing: Array<{ group: Group | null; place: string; signups: number; unexplained: number; usd: number; accounts: string[]; since: string | null }>;
  /** where people most likely came from, beside what they answered: everyone, and those who came for each feature */
  sources: Array<{ id: "all" | Group; signups: number; buyers: number; usd: number; rows: SourceRow[] }>;
  /** how often people whose platform we know name it when asked (0 to 1), and how many links prove it */
  answers: Array<{ place: string; right: number; proven: number }>;
  totals: { views: number; signups: number; likely_signups: number; likely_sales: number; likely_usd: number; new_buyers: number; new_usd: number; sales_usd: number; sales_ready: boolean };
  groups: ReportGroup[];
  coverage: { videos: number; sure: number; likely: number; unsure: number; pending: number; owner: number; by_method: Record<string, number>; views_labelled: number; views_share_labelled: number };
  buyers: { total: number; said: number; pressed: number; opened: number; made: number; neither: number };
  /** the new buyers one by one, newest first: every step we know, beside the videos their sign-up was matched to */
  journeys: BuyerJourney[];
};
/** One place. said: sign-ups who answered it; likely: how many are credited to our videos there, and of those the ones the
 *  views at that moment do not explain (weak); buyers and usd (every payment) by the same split. */
export type SourceRow = { place: string; said: number; likely: number; weak: number; buyers_said: number; buyers: number; usd: number };
export type BuyerJourney = {
  id: string; at: string; signed_up_at: string | null; usd: number; plan: string | null; country: string | null; heard: string | null;
  pressed: string | null; said: string | null; opened: string | null; made: string | null; tracked: number; fit: number; basis: string; places: Places; proven: boolean;
  videos: Array<{ id: string; share: number; handle: string; platform: string; url: string; group: ReportGroupId }>;
};
const JOURNEYS = 60;

const EXTRA: Record<"other" | "none" | "unlabelled", { label: string; about: string }> = {
  other: { label: "Other Clone8", about: "Clone8, but none of the four (TikTok Shop, product ads and the rest)" },
  none: { label: "Not Clone8", about: "Posts that do not promote Clone8" },
  unlabelled: { label: "Not labelled yet", about: "Waiting for a label, or the judge was unsure (see the review list)" },
};
const round2 = (x: number) => Math.round(x * 100) / 100;

export function groupOfVideo(v: Pick<VideoOut, "feature" | "label">): ReportGroupId {
  if (v.label?.status === "unsure") return "unlabelled";
  const g = groupOf(v.feature);
  if (g) return g;
  if (v.feature === "none") return "none";
  if (v.feature === "other" || v.feature) return "other";
  return "unlabelled";
}
/** What a buyer said they came for, pressed before signing up, opened first and made first, each as a group; and the best of
 *  them, in that order ("own": what this buyer counts under). An answer outside the four groups is an answer: it does not
 *  give way to the next one, unless what they pressed before and what they then made are both the same other feature (Dec 24
 *  2026: a buyer who ticked Clipping, but pressed SEKAI, made three SEKAI films and bought top-ups for them). */
export function buyerGroups(b: { came_for?: string | null; pressed?: string | null; opened?: string[]; first_tools?: string[] }): { said: Group | null; pressed: Group | null; opened: Group | null; made: Group | null; own: Group | null } {
  const four = (k: string | null | undefined): Group | null => (k && k !== "else" ? (k as Group) : null), first = (l: string[] | undefined) => (l ?? []).map(kindOfTool).find(Boolean) ?? null;
  const said = b.came_for ? themeOfIntent(b.came_for) ?? "else" : null, pressed = b.pressed ? kindOfTool(b.pressed) : null, opened = first(b.opened), made = first(b.first_tools);
  const did = four((b.first_tools ?? []).map(kindOfTool).find((k) => four(k)) ?? opened), both = pressed && four(pressed) === did ? did : null;
  return { said: four(said), pressed: four(pressed), opened: four(opened), made: four(made), own: both ?? four(said ?? pressed ?? opened ?? made) };
}

/** Under these a rate says nothing. */
export const MIN_RATE_VIEWS = 500, MIN_RATE_SIGNUPS = 3;
const perK = (signups: number, views: number) => (views >= MIN_RATE_VIEWS && signups >= MIN_RATE_SIGNUPS ? round2((signups / views) * 1000) : null);
/** Fewer sign-ups than this that our views do not explain, or a smaller part of a kind, are ordinary noise: no warning. */
export const MISSING_MIN = 20, MISSING_PART = 0.7;
const NETWORKS = new Set(["tiktok", "instagram", "youtube"]);
const HOUR = 3600_000, DAY = 24 * HOUR;
/** The range cut in at most about 31 steps: 2 hours for a day, 6 hours up to 4 days, whole days after that. */
function stepsOf(since: number, until: number): { starts: number[]; ms: number } {
  const days = (until - since) / DAY, ms = days <= 1.1 ? 2 * HOUR : days <= 4.1 ? 6 * HOUR : Math.ceil(days / 31) * DAY;
  const starts: number[] = []; for (let t = since; t < until; t += ms) starts.push(t);
  return { starts, ms };
}
export type TopSort = "sales" | "signups" | "rate" | "views";
/** The orders the page offers. Sales first; people signed up settles a tie, since most videos have a part of a sale or two. */
export const TOP_SORTS: Record<TopSort, (v: Pick<VideoBrief, "likely_sales" | "likely_signups" | "signups_per_1k" | "views">) => [number, number]> = {
  sales: (v) => [v.likely_sales, v.likely_signups], signups: (v) => [v.likely_signups, v.likely_sales], rate: (v) => [v.signups_per_1k ?? -1, v.likely_signups], views: (v) => [v.views, v.likely_signups],
};

export function featureReport(summary: Summary, opts: { top?: number } = {}): FeatureReport {
  const topN = opts.top ?? 8;
  const since = Date.parse(summary.range.since), until = Date.parse(summary.range.until);
  const sv = new Map((summary.sales?.videos ?? []).map((x) => [x.id, x]));
  const ids: ReportGroupId[] = [...GROUPS.map((g) => g.id), "other", "none", "unlabelled"];
  const by = new Map<ReportGroupId, VideoOut[]>(ids.map((g) => [g, []]));
  for (const v of summary.videos) by.get(groupOfVideo(v))!.push(v);
  const totalViews = summary.videos.reduce((s, v) => s + v.gain.views, 0);
  const newBuyers = (summary.sales?.buyers ?? []).filter((b) => b.kind === "new");
  const steps = stepsOf(since, until), stepOf = (at: string) => Math.max(0, Math.min(steps.starts.length - 1, Math.floor((Date.parse(at) - since) / steps.ms)));
  const people = summary.sales?.signups ?? [], payments = summary.sales?.payments ?? [];
  const tl = new Map<string, Array<{ signups: number; sales: number }>>();
  const cell = (id: string, at: string) => { let l = tl.get(id); if (!l) { l = steps.starts.map(() => ({ signups: 0, sales: 0 })); tl.set(id, l); } return l[stepOf(at)]; };
  for (const p of people) for (const v of p.videos) cell(v.id, p.at).signups += v.share;
  for (const b of summary.sales?.buyers ?? []) for (const v of b.videos) cell(v.id, b.at).sales += v.share;
  const timeline = (id: string): VideoBrief["timeline"] => steps.starts.map((t, i) => ({ views: summary.gain_in?.(id, t, Math.min(t + steps.ms, until)).views ?? 0, signups: round2(tl.get(id)?.[i].signups ?? 0), sales: round2(tl.get(id)?.[i].sales ?? 0) }));
  const suOf = (v: VideoOut) => sv.get(v.id)?.likely_signups ?? v.likely_signups ?? 0;
  const brief = (v: VideoOut): VideoBrief => ({
    id: v.id, handle: v.handle, platform: v.platform, url: v.url, caption: v.caption, thumb_key: v.thumb_key, thumb_url: v.thumb_url ?? null, posted_at: v.posted_at,
    views: v.gain.views, likes: v.gain.likes, comments: v.gain.comments, views_total: v.latest.views, likely_signups: round2(suOf(v)), signups_per_1k: perK(suOf(v), v.gain.views), timeline: [], likely_sales: round2(sv.get(v.id)?.likely_sales ?? v.likely_sales ?? 0), likely_usd: round2(sv.get(v.id)?.likely_usd ?? v.likely_usd ?? 0),
    signups: v.signups_stated + v.signups_link, feature: v.feature, spiked: (v.views_excluded ?? 0) > 0, label: v.label ?? null,
  });
  // the best few in each of the page's orders, together (the page sorts them); by sales first
  const topOf = (vs: VideoOut[]): VideoBrief[] => {
    const all = vs.filter((v) => v.gain.views > 0 || suOf(v) >= 0.05 || (sv.get(v.id)?.likely_sales ?? 0) > 0).map(brief), pick = new Map<string, VideoBrief>();
    for (const k of Object.keys(TOP_SORTS) as TopSort[]) { const f = TOP_SORTS[k]; for (const v of [...all].sort((a, b) => { const x = f(a), y = f(b); return y[0] - x[0] || y[1] - x[1]; }).slice(0, topN)) pick.set(v.id, v); }
    return [...pick.values()].sort((a, b) => { const x = TOP_SORTS.sales(a), y = TOP_SORTS.sales(b); return y[0] - x[0] || y[1] - x[1] || b.views - a.views; }).map((v) => ({ ...v, timeline: timeline(v.id) }));
  };
  const byId = new Map(summary.videos.map((v) => [v.id, v]));
  const paidBy = (list: typeof payments): ReportGroup["paid_by"] => {
    const m = new Map<string, ReportGroup["paid_by"][number]>();
    for (const p of list) for (const x of p.videos ?? []) { const v = byId.get(x.id); if (!v) continue; const k = `${v.platform}:${v.handle}`, a = m.get(k) ?? { handle: v.handle, platform: v.platform, usd: 0 }; a.usd += p.usd * x.share; m.set(k, a); }
    return [...m.values()].map((a) => ({ ...a, usd: round2(a.usd) })).filter((a) => a.usd >= 0.5).sort((a, b) => b.usd - a.usd).slice(0, 5);
  };
  const groups: ReportGroup[] = ids.map((id) => {
    const vs = by.get(id)!;
    const views = vs.reduce((s, v) => s + v.gain.views, 0);
    const likely_signups = vs.reduce((s, v) => s + suOf(v), 0);
    const likely_sales = vs.reduce((s, v) => s + (sv.get(v.id)?.likely_sales ?? v.likely_sales ?? 0), 0);
    const likely_usd = vs.reduce((s, v) => s + (sv.get(v.id)?.likely_usd ?? v.likely_usd ?? 0), 0);
    const renewals = vs.reduce((s, v) => s + (sv.get(v.id)?.renewal_usd ?? 0), 0); // not won by the views of the range (owner, Dec 19 2026)
    const acc = new Map<string, { handle: string; platform: string; views: number; likely_signups: number }>();
    for (const v of vs) { const k = `${v.platform}:${v.handle}`; const a = acc.get(k) ?? { handle: v.handle, platform: v.platform, views: 0, likely_signups: 0 }; a.views += v.gain.views; a.likely_signups += suOf(v); acc.set(k, a); }
    const gid = id as Group;
    const said = id === "other" || id === "none" || id === "unlabelled" ? [] : newBuyers.filter((b) => buyerGroups(b).said === gid);
    const made = id === "other" || id === "none" || id === "unlabelled" ? [] : newBuyers.filter((b) => buyerGroups(b).made === gid);
    const own = id === "other" || id === "none" || id === "unlabelled" ? [] : newBuyers.filter((b) => buyerGroups(b).own === gid);
    const pressed = id === "other" || id === "none" || id === "unlabelled" ? [] : newBuyers.filter((b) => buyerGroups(b).pressed === gid);
    const paid = id === "none" || id === "unlabelled" ? [] : payments.filter((b) => (buyerGroups(b).own ?? "other") === id);
    const meta = GROUPS.find((g) => g.id === id) ?? EXTRA[id as keyof typeof EXTRA];
    return {
      id, label: meta.label, about: meta.about,
      videos: vs.length, videos_posted: vs.filter((v) => v.posted_at && Date.parse(v.posted_at) >= since && Date.parse(v.posted_at) < until).length,
      views, share: totalViews > 0 ? views / totalViews : 0,
      likely_signups: round2(likely_signups), signups_per_1k: perK(likely_signups, views), likely_sales: round2(likely_sales), likely_usd: round2(likely_usd),
      rpm_usd: views > 0 ? round2(((likely_usd - renewals) / views) * 1000) : null, views_per_sale: likely_sales >= 0.5 ? Math.round(views / likely_sales) : null,
      signups_named: vs.reduce((s, v) => s + v.signups_stated + v.signups_link, 0),
      came_for: said.length, pressed: pressed.length, first_made: made.length, buyers: own.length, buyers_usd: round2(own.reduce((s, b) => s + b.usd, 0)), sales_usd: round2(paid.reduce((s, b) => s + b.usd, 0)), credited_usd: round2(paid.reduce((s, b) => s + b.usd * (b.tracked ?? 0), 0)), paid_by: paidBy(paid), more_usd: round2(paid.reduce((s, b) => s + (b.first ? 0 : b.usd), 0)),
      accounts: [...acc.values()].map((a) => ({ ...a, likely_signups: round2(a.likely_signups) })).sort((a, b) => b.likely_signups - a.likely_signups || b.views - a.views).slice(0, 4),
      top: topOf(vs),
    };
  });
  /** Sign-ups by what they came for and where they said they heard of us, where the views moving on our accounts explain
   *  too few of them (MISSING_PART, MISSING_MIN). */
  const missingOf = (): FeatureReport["missing"] => {
    const m = new Map<string, { group: Group | null; place: string; signups: number; unexplained: number; usd: number; acc: Map<string, number>; at: number[] }>();
    const four = (w: string | null | undefined) => (GROUPS.some((g) => g.id === w) ? (w as Group) : null), k = (g: Group | null, h: string) => `${g}|${h}`;
    for (const p of people) {
      if (p.basis === "named" || !p.heard || !NETWORKS.has(p.heard)) continue;
      const g = four(p.want), x = m.get(k(g, p.heard)) ?? { group: g, place: p.heard, signups: 0, unexplained: 0, usd: 0, acc: new Map(), at: [] }; m.set(k(g, p.heard), x);
      x.signups++; x.unexplained += 1 - (p.fit ?? 1); if ((p.fit ?? 1) < 0.5) x.at.push(Date.parse(p.at));
      for (const v of p.videos) { const h = byId.get(v.id)?.handle; if (h) x.acc.set(h, (x.acc.get(h) ?? 0) + v.share); }
    }
    for (const p of payments) { const x = p.heard ? m.get(k(buyerGroups(p).own, p.heard)) : undefined; if (x) x.usd += p.usd; }
    return [...m.values()].filter((x) => x.group && x.unexplained >= MISSING_MIN && x.unexplained >= MISSING_PART * x.signups).sort((a, b) => b.unexplained - a.unexplained)
      .map((x) => ({ group: x.group, place: x.place, signups: x.signups, unexplained: Math.round(x.unexplained), usd: round2(x.usd), accounts: [...x.acc].sort((a, b) => b[1] - a[1]).slice(0, 2).map((e) => e[0]), since: x.at.length ? new Date(x.at.sort((a, b) => a - b)[Math.floor(x.at.length * 0.05)]).toISOString() : null }));
  };
  const sourcesOf = (id: "all" | Group): FeatureReport["sources"][number] => {
    const m = new Map<string, SourceRow>(), at = (place: string) => { const x = m.get(place) ?? { place, said: 0, likely: 0, weak: 0, buyers_said: 0, buyers: 0, usd: 0 }; m.set(place, x); return x; };
    // the platforms of the credited videos; a person from before our first video has none
    const split = (p: { places?: Places }): Places => { const l = p.places ?? [], z = l.reduce((a, x) => a + x.share, 0); return z > 0 ? l.map((x) => ({ place: x.place, share: x.share / z })) : [{ place: "before", share: 1 }]; };
    const su = people.filter((p) => id === "all" || p.want === id), pay = payments.filter((p) => id === "all" || buyerGroups(p).own === id), first = newBuyers.filter((b) => id === "all" || buyerGroups(b).own === id);
    for (const p of su) {
      at(p.heard ?? "not said").said++;
      for (const x of split(p)) { const r = at(x.place); r.likely += x.share; r.weak += x.share * (1 - (p.fit ?? 1)); }
    }
    for (const b of first) { at(b.heard ?? "not said").buyers_said++; for (const x of split(b)) at(x.place).buyers += x.share; }
    for (const p of pay) for (const x of split(p)) at(x.place).usd += p.usd * x.share;
    const rows = [...m.values()].map((x) => ({ ...x, likely: round2(x.likely), weak: round2(x.weak), buyers: round2(x.buyers), usd: round2(x.usd) })).sort((a, b) => b.likely - a.likely || b.usd - a.usd || b.said - a.said);
    return { id, signups: su.length, buyers: first.length, usd: round2(pay.reduce((a, p) => a + p.usd, 0)), rows };
  };
  const status = (v: VideoOut) => (v.label ? v.label.status : "pending");
  const by_method: Record<string, number> = {};
  for (const v of summary.videos) if (v.label && v.label.status !== "unsure") by_method[v.label.method] = (by_method[v.label.method] ?? 0) + 1;
  const viewsLabelled = summary.videos.filter((v) => groupOfVideo(v) !== "unlabelled").reduce((s, v) => s + v.gain.views, 0);
  const said = newBuyers.filter((b) => b.came_for).length, pressed = newBuyers.filter((b) => b.pressed).length, opened = newBuyers.filter((b) => b.opened?.length).length, made = newBuyers.filter((b) => b.first_tools?.length).length;
  const journeys: BuyerJourney[] = [...newBuyers].sort((a, b) => b.at.localeCompare(a.at)).slice(0, JOURNEYS).map((b) => ({
    id: b.id, at: b.at, signed_up_at: b.signed_up_at ?? null, usd: b.usd, plan: b.plan ?? null, country: b.country ?? null, heard: b.heard,
    pressed: b.pressed ?? null, said: b.came_for ?? null, opened: (b.opened ?? []).find((x) => kindOfTool(x)) ?? null, made: b.first_tools?.[0] ?? null, tracked: b.tracked, fit: b.fit ?? 0, basis: b.basis ?? "none", places: (b.places ?? []).map((x) => ({ place: x.place, share: round2(x.share) })), proven: !!b.proven,
    videos: b.videos.flatMap((x) => { const v = byId.get(x.id); return v ? [{ id: x.id, share: x.share, handle: v.handle, platform: v.platform, url: v.url, group: groupOfVideo(v) }] : []; }).slice(0, 3),
  }));
  return {
    range: summary.range, steps: { starts: steps.starts.map((t) => new Date(t).toISOString()), hours: steps.ms / HOUR }, missing: missingOf(), sources: (["all", ...GROUPS.map((g) => g.id)] as Array<"all" | Group>).map(sourcesOf), answers: summary.sales?.answers ?? [],
    totals: { views: totalViews, signups: people.length, likely_signups: round2(groups.reduce((s, g) => s + g.likely_signups, 0)), likely_sales: round2(groups.reduce((s, g) => s + g.likely_sales, 0)), likely_usd: round2(groups.reduce((s, g) => s + g.likely_usd, 0)), new_buyers: newBuyers.length, new_usd: round2(newBuyers.reduce((s, b) => s + b.usd, 0)), sales_usd: round2(payments.reduce((s, b) => s + b.usd, 0)), sales_ready: !!summary.sales?.ready },
    groups,
    coverage: {
      videos: summary.videos.length, sure: summary.videos.filter((v) => status(v) === "sure").length, likely: summary.videos.filter((v) => status(v) === "likely").length,
      unsure: summary.videos.filter((v) => status(v) === "unsure").length, pending: summary.videos.filter((v) => status(v) === "pending").length,
      owner: summary.videos.filter((v) => v.label?.method === "owner").length, by_method, views_labelled: viewsLabelled, views_share_labelled: totalViews > 0 ? viewsLabelled / totalViews : 0,
    },
    buyers: { total: newBuyers.length, said, pressed, opened, made, neither: newBuyers.filter((b) => !b.came_for && !b.pressed && !b.opened?.length && !b.first_tools?.length).length }, journeys,
  };
}
