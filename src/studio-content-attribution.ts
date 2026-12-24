// Which video brought which sign-up, and so which sale (owner, Dec 24 2026: "how many views were gotten from each video in
// between snapshots and based off of that during those snapshots, how many sales did we get ... it shouldn't just be based
// on who has the most overall views on what video").
//
// Before: every new buyer was split over the videos that gained views in the 48 hours before, by views, and always in
// full. Three faults, all seen in the data of Dec 10-24 2026: (1) the biggest video won whatever it promoted; (2) buyers
// from places we do not track (YouTube, a friend) were still put on our TikToks and Reels; (3) when almost nothing moved, a
// video with 37 views took half a sale.
//
// Now every SIGN-UP is matched, not only the buyers (about 40 times as many, so it can be learned from), and a buyer
// carries their sign-up's match:
//   1. They named an account or a video, or came by its link: it is that one.
//   2. Else each video that was moving is weighed by what it gained before the sign-up (between its readings), how fresh
//      that gain was, how well its account turns interest into sign-ups, and how well what it promotes fits what the
//      person said they came for.
//   3. "No tracked video" is always one of the answers, so a sale nothing explains is not pushed onto a video.
// The conversion rates, the fit table and the share nothing explains are learned from the sign-ups themselves
// (expectation-maximisation on a self-exciting point process: each gain raises the sign-up rate, which fades).
//
// What was measured on the sign-ups of Dec 17-24 (docs/content-performance/ATTRIBUTION.md): likes gained predict sign-ups
// better than views gained, on both platforms (and bought views bring few likes); what people came for is the strongest
// signal; a video's own conversion rate cannot be told from its account's, so rates are per account.
import type { Theme } from "./studio-content-sales.js";

const HOUR = 3600_000, DAY = 24 * HOUR;
/** A gain's pull on sign-ups fades by e in this long (24 h fitted best with what people came for). */
export const FADE_MS = 24 * HOUR;
/** A gain is counted in likes, plus this much a view (so a video whose likes did not move still weighs a little). */
export const VIEW_WEIGHT = 0.005;
/** Likes hidden by the platform: this many likes a view stands in. */
const LIKE_RATE = 0.03;
/** An account converts at most this many times what its platform would if our videos had brought everyone who names it.
 *  A small account that happens to post during a wave of sign-ups from elsewhere would otherwise take the wave (Dec 23
 *  2026, learning from one week only: 3 sign-ups per LIKE for an account with 2,400 views). When a small video and an
 *  outside wave explain the same people equally well, the answer leans to "no tracked video". */
export const RATE_CAP = 3;
/** The rate nothing explains is worked out per this long, so a wave from an untracked video shows as such. */
const BLOCK_MS = 12 * HOUR;
/** An unknown account starts at its platform's rate; this many sign-ups' worth of belief in that. */
const PRIOR = 3;
const THEMES: Theme[] = ["clips", "anime", "swap", "stories"];
const ITERATIONS = 40;
/** Shares under this are left out of a match (they stay in the total nothing explains). */
const MIN_SHARE = 0.005;

export type AttrReading = { t: number; views: number | null; likes: number | null };
export type AttrSource = {
  id: string; account_id: string; platform: string; handle: string; post_id: string | null; theme: Theme | null;
  /** posts that do not promote Clone8 bring no one, unless the person named the account */
  promotes: boolean;
  posted_at: number | null; first_seen_at: number; base: { views: number | null; likes: number | null }; count_history: boolean;
  /** cleaned readings, oldest first (highest so far, suspicious views out) */
  readings: AttrReading[];
};
export type AttrPerson = {
  id: string; at: number; heard: string | null; heard_account: string | null; heard_video: string | null; utm_source: string | null;
  came_for: Theme | null; wants: Theme[];
};
/** named: they said it or used its link. matched: worked out. elsewhere: they said a place we do not track.
 *  none: nothing of ours was moving. */
export type MatchBasis = "named" | "matched" | "elsewhere" | "none";
export type Match = { basis: MatchBasis; videos: Array<{ id: string; share: number }>; untracked: number };
export type Attribution = {
  match: Map<string, Match>;
  /** sign-ups per 1,000 views, by account (the learned rate times the account's own likes per view) */
  per_1k: Map<string, number>;
  fitted: { signups: number; videos: number };
};

// ---------------------------------------------------------------------------------------------------
// What a video gained, and when
// ---------------------------------------------------------------------------------------------------
export type Gain = { from: number; to: number; g: number };
/** The gains between readings. A reading is written only when a count changed and most accounts are read at least every
 *  6 hours, so a gain after a shorter silence sits in the last 6 hours; after a day or more it is spread over the gap. */
export function gainsOf(v: AttrSource): Gain[] {
  const out: Gain[] = [];
  const worth = (dv: number, dl: number | null) => (dl == null ? dv * LIKE_RATE : dl) + dv * VIEW_WEIGHT;
  const add = (from: number, to: number, dv: number, dl: number | null) => { const g = worth(Math.max(0, dv), dl == null ? null : Math.max(0, dl)); if (g > 0) out.push({ from: Math.min(from, to - 60_000), to, g }); };
  let views = v.base.views ?? 0, likes = v.base.likes, t = v.first_seen_at;
  // what it had at the first reading: known to fall between the post and that reading; used when that is a day or less, or
  // when the account counts its history
  if (v.posted_at != null && v.posted_at < v.first_seen_at && (v.first_seen_at - v.posted_at <= DAY || v.count_history)) add(v.posted_at, v.first_seen_at, views, likes);
  for (const r of v.readings) {
    if (r.t <= t && r.views === v.base.views) continue;
    const dv = (r.views ?? views) - views, dl = r.likes == null ? null : likes == null ? null : r.likes - likes;
    if (dv > 0 || (dl ?? 0) > 0) { add(r.t - t < 20 * HOUR ? Math.max(t, r.t - 6 * HOUR) : t, r.t, dv, dl); }
    t = Math.max(t, r.t); if (r.views != null) views = Math.max(views, r.views); if (r.likes != null) likes = Math.max(likes ?? 0, r.likes);
  }
  return out;
}
/** How strongly a video's gains pull at each instant (per hour, instants oldest first). */
function pullAt(gains: Gain[], at: number[]): Float64Array {
  const out = new Float64Array(at.length); let closed = 0, tc = 0, i = 0;
  for (let k = 0; k < at.length; k++) {
    const t = at[k];
    while (i < gains.length && gains[i].to <= t) { const s = gains[i], len = s.to - s.from; closed = closed * Math.exp(-(s.to - tc) / FADE_MS) + (s.g / len) * FADE_MS * (1 - Math.exp(-len / FADE_MS)); tc = s.to; i++; }
    let x = closed > 0 ? closed * Math.exp(-(t - tc) / FADE_MS) : 0;
    if (i < gains.length && gains[i].from < t) { const s = gains[i]; x += (s.g / (s.to - s.from)) * FADE_MS * (1 - Math.exp(-(t - s.from) / FADE_MS)); }
    out[k] = x / (FADE_MS / HOUR);
  }
  return out;
}
/** The pull added up over a period: what the sign-ups there are measured against. */
function pullOver(gains: Gain[], from: number, to: number): number {
  const upTo = (s: Gain, T: number) => { if (T <= s.from) return 0; const c = Math.min(s.to, T); return (s.g / (s.to - s.from)) * (c - s.from - FADE_MS * (Math.exp(-(T - c) / FADE_MS) - Math.exp(-(T - s.from) / FADE_MS))); };
  return gains.reduce((a, s) => a + upTo(s, to) - upTo(s, from), 0);
}

// ---------------------------------------------------------------------------------------------------
// The account or video a person named
// ---------------------------------------------------------------------------------------------------
const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
function edits(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let p = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { const q = [i]; for (let j = 1; j <= b.length; j++) q[j] = Math.min(p[j] + 1, q[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = q; }
  return p[b.length];
}
/** The tracked handle typed in "which account or video?". Exact words first; then, in a short answer, up to two wrong
 *  letters in a name of 7 or more ("Breghustles", "@alic1lips"). Two handles equally near: neither. */
export function typedHandle(text: string | null | undefined, handles: string[]): string | null {
  const s = String(text ?? "").toLowerCase();
  if (!s.trim()) return null;
  const words = (s.match(/@?[a-z0-9._]{3,}/g) ?? []).map((w) => w.replace(/^@/, "").replace(/\.+$/, ""));
  const low = [...new Set(handles.map((h) => h.toLowerCase().replace(/^@/, "")))];
  for (const w of words) if (low.includes(w)) return w;
  if (s.length > 40) return null;
  for (const w of words) { const hit = low.filter((h) => plain(h) === plain(w) && plain(w).length >= 6); if (hit.length) return hit[0]; }
  let best: string | null = null, bd = 99, tie = false;
  for (const w of words) { const n = plain(w); if (n.length < 7) continue; for (const h of low) { const d = edits(n, plain(h), 2); if (d > 2 || d / n.length > 0.25) continue; if (d < bd) { bd = d; best = h; tie = false; } else if (d === bd && best !== h) tie = true; } }
  return tie ? null : best;
}
type AccountKey = { id: string; platform: string; handle: string };
function namedOf(p: AttrPerson, accounts: AccountKey[], byPost: Map<string, number>): { accounts: Set<string> } | { video: number } | null {
  const h = p.heard_account;
  if (h) {
    if (accounts.some((a) => a.id === h)) return { accounts: new Set([h]) };
    if (h.includes(":")) { const [pl, hh] = h.toLowerCase().replace(":@", ":").split(":"); const a = accounts.find((x) => x.platform === pl && x.handle.toLowerCase() === hh); if (a) return { accounts: new Set([a.id]) }; }
  }
  const post = /(?:\/reel\/|\/reels\/|\/p\/|\/video\/|[?&]v=|youtu\.be\/|\/shorts\/)([A-Za-z0-9_-]{6,})/.exec(String(p.heard_video ?? ""))?.[1];
  if (post && byPost.has(post)) return { video: byPost.get(post)! };
  const typed = typedHandle(p.heard_video, accounts.map((a) => a.handle));
  const u = String(p.utm_source ?? "").toLowerCase().replace(/^@/, "");
  const linked = u ? accounts.find((a) => { const x = a.handle.toLowerCase(); return u === x || u === `${a.platform}-${x}` || u === `${a.platform}:${x}`; }) : undefined;
  if (typed) { const same = accounts.filter((a) => a.handle.toLowerCase().replace(/^@/, "") === typed); const on = same.filter((a) => a.platform === p.heard); return { accounts: new Set((on.length ? on : same).map((a) => a.id)) }; }
  return linked ? { accounts: new Set([linked.id]) } : null;
}
/** Answers to "where did you hear of us" that can still mean any of our videos. */
const ANYWHERE = new Set(["creator", "social", ""]);

// ---------------------------------------------------------------------------------------------------
// The match
// ---------------------------------------------------------------------------------------------------
type Input = { sources: AttrSource[]; people: AttrPerson[]; accounts: AccountKey[]; since: number; until: number };
/** The work in steps, so the server can answer others in between (attributeAsync); attribute runs it in one go. */
export function* attributeSteps(input: Input): Generator<void, Attribution> {
  const { since, until } = input;
  const match = new Map<string, Match>();
  const people = input.people.filter((p) => Number.isFinite(p.at)).sort((a, b) => a.at - b.at);
  const V = input.sources, gains = V.map(gainsOf), accountIx = new Map<string, number>();
  for (const v of V) if (!accountIx.has(v.account_id)) accountIx.set(v.account_id, accountIx.size);
  const A = accountIx.size, va = V.map((v) => accountIx.get(v.account_id)!), vt = V.map((v) => (v.theme ? THEMES.indexOf(v.theme) : 4));
  const byPost = new Map<string, number>(); V.forEach((v, i) => { if (v.post_id) byPost.set(v.post_id, i); });
  const platforms = [...new Set(input.accounts.map((a) => a.platform))], P = platforms.length;
  const vp = V.map((v) => platforms.indexOf(v.platform)), ap = new Int32Array(A); V.forEach((_, i) => { ap[va[i]] = vp[i]; });
  yield;

  // each person's candidates: the videos pulling when they signed up (on the platform they named, else on any)
  type Row = { p: AttrPerson; plat: number; block: number; theme: number; named: boolean; vi: number[]; x: number[] };
  const at = people.map((p) => p.at), rows: Array<Row | null> = people.map((p) => {
    const plat = platforms.indexOf(String(p.heard ?? "")), named = namedOf(p, input.accounts, byPost);
    if (!named && plat < 0 && !ANYWHERE.has(String(p.heard ?? ""))) { match.set(p.id, { basis: "elsewhere", videos: [], untracked: 1 }); return null; }
    return { p, plat, block: Math.floor((p.at - since) / BLOCK_MS), theme: p.came_for ? THEMES.indexOf(p.came_for) : -1, named: !!named, vi: [], x: [], ...(named ? { who: named } : {}) } as Row;
  });
  const whoOf = (r: Row) => (r as any).who as { accounts?: Set<string>; video?: number } | undefined;
  for (let i = 0; i < V.length; i++) {
    if (!gains[i].length) continue;
    const pull = pullAt(gains[i], at);
    for (let k = 0; k < rows.length; k++) {
      const r = rows[k]; if (!r || !(pull[k] > 1e-5)) continue;
      const w = whoOf(r);
      if (w ? !(w.video === i || w.accounts?.has(V[i].account_id)) : !V[i].promotes || (r.plat >= 0 && r.plat !== vp[i])) continue;
      r.vi.push(i); r.x.push(pull[k]);
    }
    if (i % 50 === 49) yield;
  }
  yield;

  // learn from the people who told us the platform, or the account, in the period the readings cover
  const exposure = new Float64Array(A), platExposure = new Float64Array(P);
  V.forEach((v, i) => { if (!v.promotes || !gains[i].length) return; const e = pullOver(gains[i], since, until); exposure[va[i]] += e; platExposure[vp[i]] += e; });
  const platOf = (r: Row) => (r.plat >= 0 ? r.plat : r.named && r.vi.length ? vp[r.vi[0]] : -1);
  const fit = rows.filter((r): r is Row => !!r && r.p.at >= since && r.p.at < until && platOf(r) >= 0);
  const blocks = Math.max(1, Math.ceil((until - since) / BLOCK_MS)), hours = (b: number) => Math.max(0.1, (Math.min(until, since + (b + 1) * BLOCK_MS) - (since + b * BLOCK_MS)) / HOUR);
  const n = new Float64Array(P); for (const r of fit) n[platOf(r)]++;
  const span = Math.max(1, (until - since) / HOUR);
  const rate = new Float64Array(A), start = platforms.map((_, p) => (0.7 * n[p]) / Math.max(platExposure[p], 1)); for (let a = 0; a < A; a++) rate[a] = start[ap[a]];
  // the platform's rate if our videos had brought everyone: fixed, so a cap built on it cannot pull the rates down together
  const ceiling = platforms.map((_, p) => n[p] / Math.max(platExposure[p], 1));
  const other = platforms.map((_, p) => new Float64Array(blocks).fill((0.3 * n[p] + 0.01) / span));
  const belief = (f: number, t: number): number => (f === 4 ? 0.25 : f === t ? 0.7 : 0.1);
  const fits = [0, 1, 2, 3, 4].map((f) => THEMES.map((_, t) => belief(f, t))), otherFits = platforms.map(() => THEMES.map(() => 0.25));
  // what they ticked as wanted (many boxes, most tick several) counts at half strength when they did not say what they came for
  const themeFactor = (table: number[], r: Row) => (r.theme >= 0 ? table[r.theme] : 1);
  const wantFactor = (table: number[], w: Theme[]) => (w.length ? 0.5 + (0.5 * w.reduce((a, t) => a + table[THEMES.indexOf(t)], 0)) / w.length / 0.25 : 1);
  const y: number[] = [];
  for (let it = 0; it < ITERATIONS; it++) {
    const got = new Float64Array(A), gotOther = platforms.map(() => new Float64Array(blocks)), gotFit = fits.map(() => [0, 0, 0, 0]), gotOtherFit = platforms.map(() => [0, 0, 0, 0]);
    for (const r of fit) {
      const p = platOf(r), w0 = r.named ? 0 : other[p][r.block] * themeFactor(otherFits[p], r); let z = w0;
      for (let j = 0; j < r.vi.length; j++) { const i = r.vi[j]; y[j] = rate[va[i]] * r.x[j] * themeFactor(fits[vt[i]], r); z += y[j]; }
      if (!(z > 0)) continue;
      gotOther[p][r.block] += w0 / z; if (r.theme >= 0) gotOtherFit[p][r.theme] += w0 / z;
      for (let j = 0; j < r.vi.length; j++) { const i = r.vi[j], s = y[j] / z; got[va[i]] += s; if (r.theme >= 0) gotFit[vt[i]][r.theme] += s; }
    }
    for (let p = 0; p < P; p++) {
      let sum = 0; for (let a = 0; a < A; a++) if (ap[a] === p) sum += got[a];
      const usual = (sum + 1) / (platExposure[p] + 1 / Math.max(start[p], 1e-9));
      for (let a = 0; a < A; a++) if (ap[a] === p) {
        rate[a] = Math.min((PRIOR + got[a]) / (PRIOR / usual + exposure[a]), RATE_CAP * ceiling[p]);
      }
      const avg = gotOther[p].reduce((a, b) => a + b, 0) / span + 1e-6;
      for (let b = 0; b < blocks; b++) other[p][b] = (1 + gotOther[p][b]) / (1 / avg + hours(b));
      const c = gotOtherFit[p].reduce((a, b) => a + b, 0); for (let t = 0; t < 4; t++) otherFits[p][t] = (gotOtherFit[p][t] + 1) / (c + 4);
    }
    for (let f = 0; f < 5; f++) { const c = gotFit[f].reduce((a, b) => a + b, 0); for (let t = 0; t < 4; t++) fits[f][t] = (gotFit[f][t] + 4 * belief(f, t)) / (c + 4); }
    yield;
  }

  // everyone's match with what was learned
  const total = V.map((_, i) => gains[i].reduce((a, g) => a + g.g, 0));
  for (let k = 0; k < rows.length; k++) {
    const r = rows[k]; if (k % 500 === 499) yield;
    if (!r) continue;
    const vi = r.vi, x = r.x;
    if (r.named && !vi.length) {
      // the account they named had gone quiet: its videos by everything they gained before
      const w = whoOf(r)!; V.forEach((v, i) => { if ((w.video === i || w.accounts?.has(v.account_id)) && (v.posted_at ?? v.first_seen_at) <= r.p.at && total[i] > 0) { vi.push(i); x.push(total[i]); } });
    }
    if (!vi.length) { match.set(r.p.id, { basis: "none", videos: [], untracked: 1 }); continue; }
    const w = vi.map((i, j) => rate[va[i]] * x[j] * (r.theme >= 0 ? fits[vt[i]][r.theme] : wantFactor(fits[vt[i]], r.p.wants)));
    const sum = w.reduce((a, b) => a + b, 0);
    let w0 = 0;
    if (!r.named) {
      const b = Math.max(0, Math.min(blocks - 1, r.block)), of = (p: number) => other[p][b] * (r.theme >= 0 ? otherFits[p][r.theme] : wantFactor(otherFits[p], r.p.wants));
      w0 = r.plat >= 0 ? of(r.plat) : platforms.reduce((a, _, p) => a + of(p), 0);
    }
    const z = sum + w0, videos = vi.map((i, j) => ({ id: V[i].id, share: w[j] / z })).filter((v) => v.share >= MIN_SHARE).sort((a, b) => b.share - a.share);
    if (r.named) { const k = videos.reduce((a, v) => a + v.share, 0) || 1; for (const v of videos) v.share /= k; }
    match.set(r.p.id, { basis: r.named ? "named" : "matched", videos, untracked: Math.max(0, 1 - videos.reduce((a, v) => a + v.share, 0)) });
  }
  yield;
  const per_1k = new Map<string, number>(), g = new Float64Array(A), views = new Float64Array(A);
  V.forEach((v, i) => { if (!v.promotes) return; g[va[i]] += total[i]; views[va[i]] += Math.max(0, (v.readings.at(-1)?.views ?? v.base.views ?? 0) - (v.base.views ?? 0)); });
  for (const [id, a] of accountIx) if (views[a] >= 500) per_1k.set(id, (rate[a] * g[a] * 1000) / views[a]);
  return { match, per_1k, fitted: { signups: fit.length, videos: gains.filter((x) => x.length).length } };
}
export function attribute(input: Input): Attribution { const g = attributeSteps(input); for (;;) { const s = g.next(); if (s.done) return s.value; } }
/** The same, letting other requests through between the steps (a frozen server is a known fault class, Dec 10 2026). */
export async function attributeAsync(input: Input): Promise<Attribution> { const g = attributeSteps(input); for (;;) { const s = g.next(); if (s.done) return s.value; await new Promise<void>((r) => setImmediate(r)); } }
