// The Features page (owner, Dec 20 2026: "a page in the admin panel near Content that tracks sales that come from WHAT
// feature ... and a library of videos from each feature"). Built from the Content page's own summary, so every number
// agrees with it: views gained (suspicious spikes left out), the share of each new buyer the videos most likely brought
// (studio-content-sales.ts), and the buyers' own word: what they said they came for at sign-up and the first thing they made.
// Two sides on purpose: "brought by" is an estimate from the videos; "came for" and "first made" are what buyers said and did.
import type { Summary, VideoOut } from "./studio-content-perf.js";
import { GROUPS, groupOf, type Group } from "./studio-content-features.js";
import { TOOL_GROUP, themeOfIntent } from "./studio-content-sales.js";

export type ReportGroupId = Group | "other" | "none" | "unlabelled";
export type VideoBrief = {
  id: string; handle: string; platform: string; url: string; caption: string | null; thumb_key: string | null; thumb_url?: string | null; posted_at: string | null;
  views: number; views_total: number | null; likely_sales: number; likely_usd: number; signups: number; feature: string | null; spiked: boolean;
  label: VideoOut["label"];
};
export type ReportGroup = {
  id: ReportGroupId; label: string; about: string;
  videos: number; videos_posted: number; views: number; share: number;
  likely_sales: number; likely_usd: number; rpm_usd: number | null; views_per_sale: number | null; signups_named: number;
  came_for: number; first_made: number; buyers: number; buyers_usd: number;
  accounts: Array<{ handle: string; platform: string; views: number }>;
  top: VideoBrief[];
};
export type FeatureReport = {
  range: Summary["range"];
  totals: { views: number; likely_sales: number; likely_usd: number; new_buyers: number; new_usd: number; sales_ready: boolean };
  groups: ReportGroup[];
  coverage: { videos: number; sure: number; likely: number; unsure: number; pending: number; owner: number; by_method: Record<string, number>; views_labelled: number; views_share_labelled: number };
  buyers: { total: number; said: number; made: number; neither: number };
};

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
/** What a buyer said (came_for) or first made, as a group. */
export function buyerGroups(b: { came_for?: string | null; first_tools?: string[] }): { said: Group | null; made: Group | null } {
  const said = themeOfIntent(b.came_for ?? null);
  const made = (b.first_tools ?? []).map((t) => TOOL_GROUP[t]).find(Boolean) ?? null;
  return { said, made };
}

export function featureReport(summary: Summary, opts: { top?: number } = {}): FeatureReport {
  const topN = opts.top ?? 8;
  const since = Date.parse(summary.range.since), until = Date.parse(summary.range.until);
  const sv = new Map((summary.sales?.videos ?? []).map((x) => [x.id, x]));
  const ids: ReportGroupId[] = [...GROUPS.map((g) => g.id), "other", "none", "unlabelled"];
  const by = new Map<ReportGroupId, VideoOut[]>(ids.map((g) => [g, []]));
  for (const v of summary.videos) by.get(groupOfVideo(v))!.push(v);
  const totalViews = summary.videos.reduce((s, v) => s + v.gain.views, 0);
  const newBuyers = (summary.sales?.buyers ?? []).filter((b) => b.kind === "new");
  const brief = (v: VideoOut): VideoBrief => ({
    id: v.id, handle: v.handle, platform: v.platform, url: v.url, caption: v.caption, thumb_key: v.thumb_key, thumb_url: v.thumb_url ?? null, posted_at: v.posted_at,
    views: v.gain.views, views_total: v.latest.views, likely_sales: round2(sv.get(v.id)?.likely_sales ?? v.likely_sales ?? 0), likely_usd: round2(sv.get(v.id)?.likely_usd ?? v.likely_usd ?? 0),
    signups: v.signups_stated + v.signups_link, feature: v.feature, spiked: (v.views_excluded ?? 0) > 0, label: v.label ?? null,
  });
  const groups: ReportGroup[] = ids.map((id) => {
    const vs = by.get(id)!;
    const views = vs.reduce((s, v) => s + v.gain.views, 0);
    const likely_sales = vs.reduce((s, v) => s + (sv.get(v.id)?.likely_sales ?? v.likely_sales ?? 0), 0);
    const likely_usd = vs.reduce((s, v) => s + (sv.get(v.id)?.likely_usd ?? v.likely_usd ?? 0), 0);
    const acc = new Map<string, { handle: string; platform: string; views: number }>();
    for (const v of vs) { const k = `${v.platform}:${v.handle}`; const a = acc.get(k) ?? { handle: v.handle, platform: v.platform, views: 0 }; a.views += v.gain.views; acc.set(k, a); }
    const gid = id as Group;
    const said = id === "other" || id === "none" || id === "unlabelled" ? [] : newBuyers.filter((b) => buyerGroups(b).said === gid);
    const made = id === "other" || id === "none" || id === "unlabelled" ? [] : newBuyers.filter((b) => buyerGroups(b).made === gid);
    const own = id === "other" || id === "none" || id === "unlabelled" ? [] : newBuyers.filter((b) => { const x = buyerGroups(b); return (x.said ?? x.made) === gid; });
    const meta = GROUPS.find((g) => g.id === id) ?? EXTRA[id as keyof typeof EXTRA];
    return {
      id, label: meta.label, about: meta.about,
      videos: vs.length, videos_posted: vs.filter((v) => v.posted_at && Date.parse(v.posted_at) >= since && Date.parse(v.posted_at) < until).length,
      views, share: totalViews > 0 ? views / totalViews : 0,
      likely_sales: round2(likely_sales), likely_usd: round2(likely_usd),
      rpm_usd: views > 0 ? round2((likely_usd / views) * 1000) : null, views_per_sale: likely_sales >= 0.5 ? Math.round(views / likely_sales) : null,
      signups_named: vs.reduce((s, v) => s + v.signups_stated + v.signups_link, 0),
      came_for: said.length, first_made: made.length, buyers: own.length, buyers_usd: round2(own.reduce((s, b) => s + b.usd, 0)),
      accounts: [...acc.values()].sort((a, b) => b.views - a.views).slice(0, 4),
      top: [...vs].sort((a, b) => b.gain.views - a.gain.views || (sv.get(b.id)?.likely_usd ?? 0) - (sv.get(a.id)?.likely_usd ?? 0)).filter((v) => v.gain.views > 0 || (sv.get(v.id)?.likely_sales ?? 0) > 0).slice(0, topN).map(brief),
    };
  });
  const status = (v: VideoOut) => (v.label ? v.label.status : "pending");
  const by_method: Record<string, number> = {};
  for (const v of summary.videos) if (v.label && v.label.status !== "unsure") by_method[v.label.method] = (by_method[v.label.method] ?? 0) + 1;
  const viewsLabelled = summary.videos.filter((v) => groupOfVideo(v) !== "unlabelled").reduce((s, v) => s + v.gain.views, 0);
  const said = newBuyers.filter((b) => buyerGroups(b).said).length, made = newBuyers.filter((b) => buyerGroups(b).made).length;
  return {
    range: summary.range,
    totals: { views: totalViews, likely_sales: round2(groups.reduce((s, g) => s + g.likely_sales, 0)), likely_usd: round2(groups.reduce((s, g) => s + g.likely_usd, 0)), new_buyers: newBuyers.length, new_usd: round2(newBuyers.reduce((s, b) => s + b.usd, 0)), sales_ready: !!summary.sales?.ready },
    groups,
    coverage: {
      videos: summary.videos.length, sure: summary.videos.filter((v) => status(v) === "sure").length, likely: summary.videos.filter((v) => status(v) === "likely").length,
      unsure: summary.videos.filter((v) => status(v) === "unsure").length, pending: summary.videos.filter((v) => status(v) === "pending").length,
      owner: summary.videos.filter((v) => v.label?.method === "owner").length, by_method, views_labelled: viewsLabelled, views_share_labelled: totalViews > 0 ? viewsLabelled / totalViews : 0,
    },
    buyers: { total: newBuyers.length, said, made, neither: newBuyers.filter((b) => { const x = buyerGroups(b); return !x.said && !x.made; }).length },
  };
}
