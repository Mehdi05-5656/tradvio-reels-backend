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
//   2. Else each video that was moving when they first came is weighed by: what it gained between its readings, and how
//      fresh that is; how well its account, and then the video itself, turns interest into sign-ups; whether it shows what
//      the person wanted (their answer, else what they pressed before signing up, else the first tool they opened, else
//      the first they made something with); and whether its account's audience is where the person is.
//      The platform they answered is a hint, not a fact (77 in 100 are right), unless their link proves it: a video on
//      another platform stays possible, worth less by how rarely its people give that answer.
//   3. Everyone is credited in full to videos on connected accounts (owner, the same evening: "all sales can ONLY be coming
//      from the connected accounts"). While the rates are learned, "something we do not see" stays one of the answers, or a
//      wave from elsewhere would teach a small video a rate it never had; it is then taken out and the person shared over the
//      videos alone. How much of the person our views really explain is kept as `fit`: many low fits at once mean an account
//      is not connected (Dec 23 2026: @kutflow), and the Feature sales page says so.
// Every one of those rates and tables is learned from the sign-ups themselves (expectation-maximisation on a self-exciting
// point process: each gain raises the sign-up rate, which fades).
//
// Each part is there because it made sign-ups the model had not seen easier to predict, and because it put less credit in
// the wrong place on simulated sign-ups whose video was known (docs/content-performance/ATTRIBUTION.md has the numbers).
// Tried and left out because they did not help: comments, shares and saves on top of likes; a cap other than 3.
import type { Theme } from "./studio-content-sales.js";

const HOUR = 3600_000, DAY = 24 * HOUR;
/** A gain's pull on sign-ups fades by e in these times: some people sign up at once, some days later. How much of each is
 *  learned per platform (Dec 24 2026: about a third each, and better on held-out sign-ups than one fade of 24 h). */
export const FADES_MS = [3 * HOUR, 24 * HOUR, 96 * HOUR];
/** A gain is counted in likes, plus this much a view (so a video whose likes did not move still weighs a little). */
export const VIEW_WEIGHT = 0.005;
/** Likes hidden by the platform: this many likes a view stands in. */
const LIKE_RATE = 0.03;
/** An account converts at most this many times what its platform would if our videos had brought everyone who names it.
 *  A small account that happens to post during a wave of sign-ups from elsewhere would otherwise take the wave (Dec 23
 *  2026, learning from one week only: 3 sign-ups per LIKE for an account with 2,400 views). When a small video and an
 *  outside wave explain the same people equally well, the answer leans to the outside, which shows as a low fit. */
export const RATE_CAP = 3;
/** The rate nothing explains is worked out per this long, so a wave from an untracked video shows as such. */
const BLOCK_MS = 12 * HOUR;
/** An unknown account starts at its platform's rate; this many sign-ups' worth of belief in that. */
const PRIOR = 3;
/** A video starts at its account's rate and earns its own with this many likely sign-ups' worth of belief. */
const VIDEO_PRIOR = 3;
/** Each account's audience by country starts at the platform's; this many sign-ups' worth of belief in that. The people
 *  nothing explains have their own mix per block, held harder: left loose, it copied our accounts' audiences and took a
 *  quarter of their sign-ups (simulated sign-ups with a known source). */
/** What the people nothing explains came for, per block: a post we do not track going viral brings one kind of person for a
 *  day, and without this it was read as our own small videos of that kind (Dec 24 2026: 59 sign-ups on a TikTok with 508 views). */
const OTHER_KIND_PRIOR = 20;
const COUNTRY_PRIOR = 80, OTHER_COUNTRY_PRIOR = 300, COUNTRIES = 30;
const THEMES: Theme[] = ["clips", "anime", "swap", "stories"];
/** What a person wanted, as a group; "else" is a real answer too (a shop, an edit): it speaks against our clipping videos. */
export type WantKind = Theme | "else";
const KINDS: WantKind[] = [...THEMES, "else"];
/** How we know it, best first: their answer, what they pressed before signing up, the first tool they opened, the first
 *  they made something with. The first one there counts; the later ones follow from it. Each has its own table of how well
 *  it goes with what a video shows, so a weaker one counts for less by itself. */
export const WANT_BY = ["said", "pressed", "opened", "made"] as const;
export type Want = { by: (typeof WANT_BY)[number]; kind: WantKind };
const ITERATIONS = 30;
/** How often "where did you find Clone8?" is answered with the place they really came from. Measured on Dec 24 2026: of 109
 *  people whose link proves Instagram, 84 said Instagram (77 %), 12 TikTok, 4 YouTube, 9 something else; and of the people who
 *  came for SEKAI in the TikTok wave of that day 77 % said TikTok, 6 % Instagram, 6 % YouTube. So the answer is a strong hint,
 *  never a fact: every video stays possible, and the views moving at that moment decide together with it. */
const ANSWER_RIGHT = 0.77;
/** The people whose link proves a place set its table; this many answers' worth of the general belief beside them. The table
 *  is held to what was measured. Learning it from sign-ups that merely came at the same time predicted hidden sign-ups a
 *  little better, but it drifted: it had 10 % of Instagram's people answering YouTube, where the links prove 4 %, and wrote
 *  off half the YouTube answers (Dec 24 2026). With known sources, held is as good or better (platform totals 8 % off
 *  against 14 % for the answers as they are). */
const ANSWER_PRIOR = 30;
/** Shares under this are left out of a match (they stay in the total nothing explains). */
const MIN_SHARE = 0.005;
/** A pull this small (in likes) changes nothing and is most of the work: old videos at the end of the slow fade. */
const MIN_PULL = 0.02;
/** On a platform they did not name, a pull has to be this many times larger to matter (the answer weighs it down about tenfold). */
const OTHER_PLATFORM = 8;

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
  want: Want | null; country?: string | null;
  /** when they first came to the site, when that was before they signed up: the video that brought them was before that */
  first_at?: number | null;
  /** the page that sent them (its host), and the code of a partner's link: proof of the place, unlike the answer */
  ref?: string | null; aff?: string | null;
};
/** named: they said it or used its link. matched: worked out from the views that were moving. closest: nothing was moving
 *  enough, so the nearest of our videos (what it gained before, what it shows, the platform they said). elsewhere: a
 *  partner's link brought them. none: no video of ours existed yet. */
export type MatchBasis = "named" | "matched" | "closest" | "elsewhere" | "none";
/** videos: the whole person, shared over our connected accounts' videos (owner, Dec 24 2026: "all sales can ONLY be coming from
 *  the connected accounts"); it adds up to 1. fit: how much of the person the views moving at that moment explain (0 to 1). A
 *  low fit over many people means a video or an account we do not follow, so it is never taken off the credit, but shown.
 *  places: the platforms of the credited videos, best first; proven: their link shows it. */
export type Match = { basis: MatchBasis; videos: Array<{ id: string; share: number }>; fit: number; places?: Array<{ place: string; share: number }>; proven?: boolean };
export type Attribution = {
  match: Map<string, Match>;
  /** sign-ups per 1,000 views, by account (the learned rate times the account's own likes per view) */
  per_1k: Map<string, number>;
  /** how often each tracked platform's people name it when asked, and what they say otherwise (the measured table) */
  answers: Array<{ place: string; right: number; proven: number }>;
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
/** How strongly a video's gains pull at each instant (per hour, instants oldest first), from the first instant after a gain
 *  began to the one where the last has faded under what counts (outside first..end nothing is above MIN_PULL). */
function pullAt(gains: Gain[], at: Float64Array, FADE_MS: number): { pull: Float64Array; first: number; end: number } {
  const out = new Float64Array(at.length); let closed = 0, tc = 0, i = 0, start = Infinity, first = 0, end = at.length;
  for (const s of gains) if (s.from < start) start = s.from;
  for (let hi = at.length; first < hi; ) { const mid = (first + hi) >> 1; if (at[mid] > start) hi = mid; else first = mid + 1; }
  for (let k = first; k < at.length; k++) {
    const t = at[k];
    while (i < gains.length && gains[i].to <= t) { const s = gains[i], len = s.to - s.from; closed = closed * Math.exp(-(s.to - tc) / FADE_MS) + (s.g / len) * FADE_MS * (1 - Math.exp(-len / FADE_MS)); tc = s.to; i++; }
    let x = closed > 0 ? closed * Math.exp(-(t - tc) / FADE_MS) : 0;
    if (i < gains.length && gains[i].from < t) { const s = gains[i]; x += (s.g / (s.to - s.from)) * FADE_MS * (1 - Math.exp(-(t - s.from) / FADE_MS)); }
    out[k] = x / (FADE_MS / HOUR);
    if (i === gains.length && out[k] < MIN_PULL / 2) { end = k + 1; break; } // from here it only fades
  }
  return { pull: out, first, end };
}
/** The pull added up over a period: what the sign-ups there are measured against. */
function pullOver(gains: Gain[], from: number, to: number, FADE_MS: number): number {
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
/** The platform a person's own link proves. */
export function provenPlace(p: Pick<AttrPerson, "ref" | "utm_source">): string | null {
  const ref = String(p.ref ?? "").toLowerCase(), u = String(p.utm_source ?? "").toLowerCase();
  if (u === "ig" || u === "instagram" || /(^|\.)instagram\.com$/.test(ref) || ref === "com.instagram.android") return "instagram";
  if (u === "tiktok" || /(^|\.)tiktok\.com$/.test(ref) || ref.startsWith("com.zhiliaoapp.musically")) return "tiktok";
  if (u === "youtube" || /(^|\.)youtube\.com$/.test(ref) || ref === "youtu.be" || ref === "com.google.android.youtube") return "youtube";
  return null;
}

// ---------------------------------------------------------------------------------------------------
// The match
// ---------------------------------------------------------------------------------------------------
type Input = { sources: AttrSource[]; people: AttrPerson[]; accounts: AccountKey[]; since: number; until: number };
/** The work in steps, so the server can answer others in between (attributeAsync); attribute runs it in one go. */
export function* attributeSteps(input: Input): Generator<void, Attribution> {
  const { since, until } = input;
  const match = new Map<string, Match>();
  // the moment that counts is the first visit, when it was in the month before the sign-up
  const came = (p: AttrPerson) => (p.first_at != null && p.first_at < p.at && p.at - p.first_at < 30 * DAY ? p.first_at : p.at);
  const people = input.people.filter((p) => Number.isFinite(p.at)).sort((a, b) => came(a) - came(b));
  const V = input.sources, gains = V.map(gainsOf), accountIx = new Map<string, number>(), F = FADES_MS.length, K = KINDS.length, L = WANT_BY.length;
  for (const v of V) if (!accountIx.has(v.account_id)) accountIx.set(v.account_id, accountIx.size);
  const A = accountIx.size, va = V.map((v) => accountIx.get(v.account_id)!), vt = V.map((v) => (v.theme ? THEMES.indexOf(v.theme) : 4));
  const byPost = new Map<string, number>(); V.forEach((v, i) => { if (v.post_id) byPost.set(v.post_id, i); });
  const platforms = [...new Set(input.accounts.map((a) => a.platform))], P = platforms.length;
  // the places a person can come from: the platforms we track, then every other place someone named
  const said = (p: AttrPerson) => String(p.heard ?? ""), places = [...platforms, ...new Set(people.flatMap((p) => [said(p), provenPlace(p) ?? ""]).filter((h) => !ANYWHERE.has(h) && !platforms.includes(h)))], Q = places.length;
  const vp = V.map((v) => platforms.indexOf(v.platform)), ap = new Int32Array(A); V.forEach((_, i) => { ap[va[i]] = vp[i]; });
  // the countries with the most sign-ups each count on their own, the rest together; not known: says nothing
  const perCountry = new Map<string, number>(); for (const p of people) if (p.country) perCountry.set(p.country, (perCountry.get(p.country) ?? 0) + 1);
  const countryIx = new Map([...perCountry].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, COUNTRIES).map(([c], i) => [c, i])), C = COUNTRIES + 1;
  yield;

  // each person's candidates: the videos pulling when they came (on the platform they named, else on any), once per fade
  type Row = { p: AttrPerson; at: number; /** what they said, and what their link proves (places) */ said: number; sure: number; block: number; by: number; kind: number; country: number; who?: { accounts?: Set<string>; video?: number }; vi: number[] | Int32Array; x: number[] | Float32Array };
  const at = Float64Array.from(people, came), rows: Array<Row | null> = people.map((p, k) => {
    const named = namedOf(p, input.accounts, byPost), proof = provenPlace(p), sure = proof ? places.indexOf(proof) : -1;
    // a partner's link: the partner brought them, not one of our videos
    if (!named && p.aff && !input.accounts.some((a) => plain(a.handle) === plain(p.aff!))) { match.set(p.id, { basis: "elsewhere", videos: [], fit: 1, places: [{ place: "partner", share: 1 }], proven: true }); return null; }
    return { p, at: at[k], said: places.indexOf(said(p)), sure, block: Math.floor((at[k] - since) / BLOCK_MS), by: p.want ? WANT_BY.indexOf(p.want.by) : -1, kind: p.want ? KINDS.indexOf(p.want.kind) : -1, country: p.country ? countryIx.get(p.country) ?? COUNTRIES : -1, vi: [], x: [], ...(named ? { who: named } : {}) };
  });
  for (let i = 0; i < V.length; i++) {
    if (!gains[i].length) continue;
    for (let f = 0; f < F; f++) {
      const { pull, first, end } = pullAt(gains[i], at, FADES_MS[f]);
      for (let k = first; k < end; k++) {
        if (!(pull[k] > MIN_PULL)) continue;
        const r = rows[k]; if (!r || (r.said >= 0 && r.said !== vp[i] && !r.who && pull[k] < MIN_PULL * OTHER_PLATFORM)) continue;
        if (r.who ? !(r.who.video === i || r.who.accounts?.has(V[i].account_id)) : !V[i].promotes || (r.sure >= 0 && r.sure !== vp[i])) continue;
        (r.vi as number[]).push(i * F + f); (r.x as number[]).push(pull[k]);
      }
    }
    if (i % 20 === 19) yield;
  }
  for (const r of rows) if (r) { r.vi = Int32Array.from(r.vi); r.x = Float32Array.from(r.x); } // a third of the memory
  yield;

  // learn from the people who told us a place, or the account, in the period the readings cover
  const platExposure = new Float64Array(P), exposure = V.map((v, i) => (v.promotes && gains[i].length ? FADES_MS.map((ms) => pullOver(gains[i], since, until, ms)) : null));
  exposure.forEach((e, i) => { if (e) platExposure[vp[i]] += e.reduce((a, b) => a + b, 0) / F; });
  const platOf = (r: Row) => (r.who ? (r.vi.length ? vp[Math.floor(r.vi[0] / F)] : -1) : r.sure >= 0 ? r.sure : r.said);
  const fit = rows.filter((r): r is Row => !!r && r.at >= since && r.at < until && platOf(r) >= 0);
  const blocks = Math.max(1, Math.ceil((until - since) / BLOCK_MS)), hours = (b: number) => Math.max(0.1, (Math.min(until, since + (b + 1) * BLOCK_MS) - (since + b * BLOCK_MS)) / HOUR);
  const n = new Float64Array(Q); for (const r of fit) n[platOf(r)]++;
  const span = Math.max(1, (until - since) / HOUR);
  const start = platforms.map((_, p) => (0.7 * n[p]) / Math.max(platExposure[p], 1)), rate = new Float64Array(A).map((_, a) => start[ap[a]]);
  // the platform's rate if our videos had brought everyone: fixed, so a cap built on it cannot pull the rates down together
  const ceiling = platforms.map((_, p) => n[p] / Math.max(platExposure[p], 1));
  const own = new Float64Array(V.length).fill(1), speed = platforms.map(() => new Float64Array(F).fill(1 / F));
  const other = places.map((_, p) => new Float64Array(blocks).fill(((p < P ? 0.3 : 0.8) * n[p] + 0.01) / span));
  // what the people of each place say when asked: the measured share says it, the rest is spread as the other answers are;
  // the people whose link proves the place are the data
  const proven = places.map(() => new Float64Array(Q)); for (const p of people) { const q = places.indexOf(provenPlace(p) ?? ""), h = places.indexOf(said(p)); if (q >= 0 && h >= 0) proven[q][h]++; }
  const sayBelief = places.map((_, q) => { let rest = 0; for (let h = 0; h < Q; h++) if (h !== q) rest += n[h] + 1; const belief = Float64Array.from(places, (_x, h) => (Q === 1 ? 1 : h === q ? ANSWER_RIGHT : ((1 - ANSWER_RIGHT) * (n[h] + 1)) / rest)); return belief; });
  const zeros = (len: number) => new Float64Array(len), sumOf = (x: Float64Array) => { let s = 0; for (let i = 0; i < x.length; i++) s += x[i]; return s; };
  /** Counts turned into parts of one, starting from a belief worth `weight` people. */
  const settle = (got: Float64Array, belief: Float64Array, weight: number) => { const s = sumOf(got) + weight; return got.map((g, i) => (g + weight * belief[i]) / s); };
  const kindBelief = KINDS.map((_, f) => Float64Array.from(KINDS, (_x, t) => (f === 4 ? 0.2 : f === t ? 0.65 : 0.0875)));
  const usualKind = places.map((_, p) => WANT_BY.map((_x, l) => { const v = zeros(K); for (const r of fit) if (r.by === l && platOf(r) === p) v[r.kind]++; return settle(v, new Float64Array(K).fill(1 / K), K); }));
  const usualCountry = places.map((_, p) => { const v = zeros(C); for (const r of fit) if (r.country >= 0 && platOf(r) === p) v[r.country]++; return settle(v, new Float64Array(C).fill(1 / C), C); });
  const says = sayBelief.map((b, q) => settle(proven[q], b, ANSWER_PRIOR));
  let kindOf = KINDS.map((_, f) => WANT_BY.map(() => kindBelief[f])), otherKind = usualKind.map((x) => Array.from({ length: blocks * L }, (_, j) => x[j % L]));
  let audience = Array.from({ length: A }, (_, a) => usualCountry[ap[a]]), otherAudience = usualCountry.map((x) => Array.from({ length: blocks }, () => x));
  yield;

  const blockOf = (r: Row) => Math.max(0, Math.min(blocks - 1, r.block));
  // Dec 28 2026: what a candidate needs is looked up once per round, by its number (video x fade), not once per person: the
  // same products in the same order, so the same numbers to the last digit (27 s of the page's 120 s were this loop)
  const N = V.length * F, y = zeros(N), fits = zeros(5), away = zeros(Q), base = zeros(N), aud = zeros(C * A), sayAt = zeros(Q * P);
  const cv = new Int32Array(N), ca = new Int32Array(N), ct = new Int32Array(N), cp = new Int32Array(N), cf = new Int32Array(N);
  for (let c = 0; c < N; c++) { const i = Math.floor(c / F); cv[c] = i; ca[c] = va[i]; ct[c] = vt[i]; cp[c] = vp[i]; cf[c] = c % F; }
  for (let h = 0; h < Q; h++) for (let p = 0; p < P; p++) sayAt[h * P + p] = says[p][h];
  const learned = () => {
    for (let c = 0; c < N; c++) base[c] = rate[ca[c]] * own[cv[c]] * speed[cp[c]][cf[c]];
    for (let a = 0; a < A; a++) for (let c = 0; c < C; c++) aud[c * A + a] = audience[a][c];
  };
  /** The weight of each candidate (in y), of "no tracked video", and of that by place (in away). */
  const weigh = (r: Row): { rest: number; total: number } => {
    let rest = 0; away.fill(0);
    if (!r.who) { const b = blockOf(r); for (let p = 0; p < Q; p++) { away[p] = r.sure >= 0 && r.sure !== p ? 0 : other[p][b] * (r.said >= 0 ? says[p][r.said] : 1) * (r.by >= 0 ? otherKind[p][b * L + r.by][r.kind] : 1) * (r.country >= 0 ? otherAudience[p][b][r.country] : 1); rest += away[p]; } }
    for (let f = 0; f < 5; f++) fits[f] = r.by >= 0 ? kindOf[f][r.by][r.kind] : 1;
    let total = rest;
    const { vi, x } = r, len = vi.length, from = r.country * A, said = r.said >= 0 && !r.who ? r.said * P : -1;
    for (let j = 0; j < len; j++) {
      const c = vi[j]; let w = base[c] * x[j] * fits[ct[c]];
      if (from >= 0) w *= aud[from + ca[c]];
      if (said >= 0) w *= sayAt[said + cp[c]];
      y[j] = w; total += w;
    }
    return { rest, total };
  };
  for (let it = 0; it < ITERATIONS; it++) {
    learned();
    const got = zeros(A), gotOwn = zeros(V.length), gotSpeed = platforms.map(() => zeros(F)), gotOther = places.map(() => zeros(blocks)), gotKind = KINDS.map(() => WANT_BY.map(() => zeros(K))), gotOtherKind = places.map(() => Array.from({ length: blocks * L }, () => zeros(K)));
    const gotAudience = Array.from({ length: A }, () => zeros(C)), gotOtherAudience = places.map(() => Array.from({ length: blocks }, () => zeros(C)));
    for (let k = 0; k < fit.length; k++) {
      if (k % 3000 === 2999) yield;
      const r = fit[k], { total } = weigh(r); if (!(total > 0)) continue;
      const b = blockOf(r); for (let p = 0; p < Q; p++) { if (!(away[p] > 0)) continue; const s0 = away[p] / total; gotOther[p][b] += s0; if (r.by >= 0) gotOtherKind[p][b * L + r.by][r.kind] += s0; if (r.country >= 0) gotOtherAudience[p][b][r.country] += s0; }
      const { vi, by, kind, country } = r;
      for (let j = 0; j < vi.length; j++) {
        const c = vi[j], a = ca[c], s = y[j] / total;
        got[a] += s; gotOwn[cv[c]] += s; gotSpeed[cp[c]][cf[c]] += s;
        if (by >= 0) gotKind[ct[c]][by][kind] += s;
        if (country >= 0) gotAudience[a][country] += s;
      }
    }
    const seen = zeros(V.length), seenAccount = zeros(A); // what each was given the chance to bring, at the present speeds
    exposure.forEach((e, i) => { if (e) { for (let f = 0; f < F; f++) seen[i] += e[f] * speed[vp[i]][f]; seenAccount[va[i]] += seen[i] * own[i]; } });
    for (let p = 0; p < P; p++) {
      let g = 0, e = 0; for (let a = 0; a < A; a++) if (ap[a] === p) { g += got[a]; e += seenAccount[a]; }
      const usual = (g + 1) / (e + 1 / Math.max(start[p], 1e-9));
      for (let a = 0; a < A; a++) if (ap[a] === p) rate[a] = Math.min((PRIOR + got[a]) / (PRIOR / usual + seenAccount[a]), RATE_CAP * ceiling[p]);
    }
    for (let p = 0; p < Q; p++) { const avg = sumOf(gotOther[p]) / span + 1e-6; for (let b = 0; b < blocks; b++) other[p][b] = (1 + gotOther[p][b]) / (1 / avg + hours(b)); }
    for (let i = 0; i < V.length; i++) if (exposure[i]) own[i] = Math.min((VIDEO_PRIOR + gotOwn[i]) / (VIDEO_PRIOR + seen[i] * rate[va[i]]), (RATE_CAP * ceiling[vp[i]]) / Math.max(rate[va[i]], 1e-12)); // no video above the cap its account has
    for (let p = 0; p < P; p++) {
      const e = zeros(F); exposure.forEach((x, i) => { if (x && vp[i] === p) for (let f = 0; f < F; f++) e[f] += x[f] * rate[va[i]] * own[i]; });
      const m = gotSpeed[p].map((g, f) => (g + 1) / (e[f] + 1)), s = sumOf(m); speed[p] = m.map((v) => v / s);
    }
    kindOf = gotKind.map((x, f) => x.map((v) => settle(v, kindBelief[f], 4))); 
    otherKind = gotOtherKind.map((x, p) => { const mean = WANT_BY.map((_x, l) => { const all = zeros(K); for (let j = l; j < x.length; j += L) for (let t = 0; t < K; t++) all[t] += x[j][t]; return settle(all, usualKind[p][l], 4); }); return x.map((v, j) => settle(v, mean[j % L], OTHER_KIND_PRIOR)); });
    audience = gotAudience.map((v, a) => settle(v, usualCountry[ap[a]], COUNTRY_PRIOR));
    otherAudience = gotOtherAudience.map((x, p) => { const all = zeros(C); for (const v of x) for (let c = 0; c < C; c++) all[c] += v[c]; const mean = settle(all, usualCountry[p], 20); return x.map((v) => settle(v, mean, OTHER_COUNTRY_PRIOR)); });
    yield;
  }

  // everyone's match with what was learned. First the people no moving video reached: they get candidates too, from what our
  // videos gained before they came, however long ago (on the platform their link proves, when we have videos there)
  learned();
  const total = V.map((_, i) => gains[i].reduce((a, g) => a + g.g, 0));
  const quiet = new Set<Row>();
  for (let k = 0; k < rows.length; k++) {
    const r = rows[k]; if (!r || r.vi.length) continue;
    if (k % 200 === 199) yield;
    const ok = (i: number, place: boolean) => total[i] > 0 && (r.who ? r.who.video === i || !!r.who.accounts?.has(V[i].account_id) : V[i].promotes && !(place && r.sure >= 0 && r.sure < P && r.sure !== vp[i]));
    const vi: number[] = [], x: number[] = [];
    for (const place of [true, false]) {
      if (vi.length) break;
      V.forEach((v, i) => {
        if ((v.posted_at ?? v.first_seen_at) > r.at || !ok(i, place)) return;
        // each gain fades over a week here, never to nothing
        const w = r.who ? total[i] : gains[i].reduce((a, g) => (g.from < r.at ? a + g.g * Math.exp(-Math.max(0, r.at - g.to) / (7 * DAY)) : a), 0);
        if (w > 0) { vi.push(i * F); x.push(w); }
      });
    }
    r.vi = vi; r.x = x; if (vi.length && !r.who) quiet.add(r);
  }
  for (let k = 0; k < rows.length; k++) {
    const r = rows[k]; if (k % 1000 === 999) yield;
    if (!r) continue;
    const { rest, total: z } = weigh(r), sum = z - rest, share = new Map<number, number>(), proof = r.sure >= 0 || r.who ? { proven: true } : {};
    if (!r.vi.length || !(sum > 0)) { match.set(r.p.id, { basis: "none", videos: [], fit: 0, places: [], ...proof }); continue; }
    for (let j = 0; j < r.vi.length; j++) { const i = Math.floor(r.vi[j] / F); share.set(i, (share.get(i) ?? 0) + y[j] / sum); }
    // parts too small to list go to the ones listed, so the person stays whole
    const all = [...share].map(([i, s]) => ({ i, s })).sort((a, b) => b.s - a.s), kept = all.filter((v) => v.s >= MIN_SHARE), list = kept.length ? kept : all.slice(0, 1), whole = list.reduce((a, v) => a + v.s, 0);
    const from = new Float64Array(P); for (const v of list) from[vp[v.i]] += v.s / whole;
    match.set(r.p.id, { basis: r.who ? "named" : quiet.has(r) ? "closest" : "matched", videos: list.map((v) => ({ id: V[v.i].id, share: v.s / whole })), fit: r.who ? 1 : quiet.has(r) ? 0 : sum / z,
      places: Array.from(from, (x, p) => ({ place: platforms[p], share: x })).filter((x) => x.share >= 0.02).sort((a, b) => b.share - a.share), ...proof });
  }
  yield;
  const per_1k = new Map<string, number>(), g = new Float64Array(A), views = new Float64Array(A);
  V.forEach((v, i) => { if (!v.promotes) return; g[va[i]] += total[i] * own[i]; views[va[i]] += Math.max(0, (v.readings.at(-1)?.views ?? v.base.views ?? 0) - (v.base.views ?? 0)); });
  for (const [id, a] of accountIx) if (views[a] >= 500) per_1k.set(id, (rate[a] * g[a] * 1000) / views[a]);
  return { match, per_1k, answers: platforms.map((place, p) => ({ place, right: says[p][p], proven: sumOf(proven[p]) })), fitted: { signups: fit.length, videos: gains.filter((x) => x.length).length } };
}
export function attribute(input: Input): Attribution { const g = attributeSteps(input); for (;;) { const s = g.next(); if (s.done) return s.value; } }
/** The same, letting other requests through between the steps (a frozen server is a known fault class, Dec 10 2026). */
export async function attributeAsync(input: Input): Promise<Attribution> { const g = attributeSteps(input); for (;;) { const s = g.next(); if (s.done) return s.value; await new Promise<void>((r) => setImmediate(r)); } }
