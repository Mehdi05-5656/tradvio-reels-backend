// Which video brought which sign-up (src/studio-content-attribution.ts). Each test is a fault seen in the data of
// Dec 10-24 2026, or a world where the answer is known.
import test from "node:test";
import assert from "node:assert/strict";
import { attribute, attributeAsync, attributeSteps, gainsOf, provenPlace, typedHandle, type AttrPerson, type AttrSource } from "../src/studio-content-attribution.js";

const HOUR = 3600_000, DAY = 24 * HOUR, T0 = Date.UTC(2026, 11, 10);
const accounts = [{ id: "ig1", platform: "instagram", handle: "berghustles" }, { id: "ig2", platform: "instagram", handle: "alic1ips" }, { id: "tt1", platform: "tiktok", handle: "raycrado" }];
/** A video whose likes and views come in steps: [hour, views gained, likes gained]. */
const video = (id: string, account: string, steps: Array<[number, number, number]>, p: Partial<AttrSource> = {}): AttrSource => {
  let views = 0, likes = 0; const a = accounts.find((x) => x.id === account)!;
  return { id, account_id: account, platform: a.platform, handle: a.handle, post_id: null, theme: "clips", promotes: true, posted_at: T0 - HOUR, first_seen_at: T0, base: { views: 0, likes: 0 }, count_history: false,
    readings: steps.map(([h, v, l]) => { views += v; likes += l; return { t: T0 + h * HOUR, views, likes }; }), ...p };
};
const person = (id: string, h: number, p: Partial<AttrPerson> = {}): AttrPerson => ({ id, at: T0 + h * HOUR, heard: "instagram", heard_account: null, heard_video: null, utm_source: null, want: null, ...p });
const run = (sources: AttrSource[], people: AttrPerson[], days = 7) => attribute({ sources, people, accounts, since: T0, until: T0 + days * DAY });
/** the same step every 6 hours from one hour to another */
const every6 = (from: number, to: number, v: number, l: number) => { const o: Array<[number, number, number]> = []; for (let h = from; h <= to; h += 6) o.push([h, v, l]); return o; };
const crowd = (n: number, from: number, to: number, p: Partial<AttrPerson> = {}, k = "p") => Array.from({ length: n }, (_, i) => person(`${k}${i}`, from + ((to - from) * (i + 0.5)) / n, p));
const shareOf = (a: ReturnType<typeof run>, ids: string[], v: string) => ids.reduce((s, id) => s + (a.match.get(id)!.videos.find((x) => x.id === v)?.share ?? 0), 0) / ids.length;

test("the video that was gaining when people signed up gets them, not the one with the most views overall", () => {
  // "big" gains 60,000 views in the first two days and brings 40 people; "small" gains 10,000 two days later and brings 14
  const big = video("big", "ig1", every6(6, 48, 7500, 150)), small = video("small", "ig2", [[96, 0, 0], ...every6(102, 144, 1250, 50)]);
  const a = run([big, small], [...crowd(40, 3, 72, {}, "q"), ...crowd(14, 105, 160)]);
  const late = Array.from({ length: 14 }, (_, i) => `p${i}`), s = shareOf(a, late, "small"), b = shareOf(a, late, "big");
  // part of the pull fades over days, so the older video keeps a little
  assert.ok(s > 0.3 && s > 3 * b, `${s} ${b}`);
});

test("what they came for decides between two videos moving at the same time", () => {
  // the clipping video gains four times what the anime film does, all week
  const clip = video("clip", "ig1", every6(6, 162, 2000, 40)), film = video("film", "ig2", every6(6, 162, 500, 10), { theme: "anime" });
  const a = run([clip, film], [...crowd(80, 1, 160, { want: { by: "said", kind: "clips" } }, "c"), ...crowd(30, 1, 160, { want: { by: "said", kind: "anime" } }, "s")]);
  const s = Array.from({ length: 30 }, (_, i) => `s${i}`).slice(5), c = Array.from({ length: 80 }, (_, i) => `c${i}`).slice(5);
  assert.ok(shareOf(a, s, "film") > shareOf(a, s, "clip"), `${shareOf(a, s, "film")} ${shareOf(a, s, "clip")}`);
  assert.ok(shareOf(a, c, "clip") > 5 * shareOf(a, c, "film"));
});

test("the platform they answer is a strong hint, not a fact; a link proves it; a partner's link is not our video", () => {
  const v = [video("ig", "ig1", every6(6, 162, 2000, 40)), video("tt", "tt1", every6(6, 162, 2000, 40))];
  const a = run(v, [...crowd(40, 1, 160), ...crowd(40, 1, 160, { heard: "tiktok" }, "t"), person("yt", 50, { heard: "youtube" }), person("fr", 50, { heard: "friend" }), person("tk", 50, { heard: "tiktok" }), person("any", 50, { heard: null }), person("link", 50, { heard: "youtube", ref: "l.instagram.com" }), person("aff", 50, { aff: "somepartner" })]);
  const place = (id: string, p: string) => a.match.get(id)!.places!.find((x) => x.place === p)?.share ?? 0;
  for (const p of a.match.values()) assert.ok(Math.abs(p.places!.reduce((s, x) => s + x.share, 0) - 1) < 0.1, "the places add up to one person");
  assert.ok(place("tk", "tiktok") > 0.5, "what they say weighs most: " + place("tk", "tiktok")); assert.ok(place("yt", "instagram") > 0.1, "but 80 people from Instagram and TikTok make a lone YouTube answer doubtful");
  assert.deepEqual(a.match.get("link")!.places, [{ place: "instagram", share: 1 }], "the link wins over the answer"); assert.equal(a.match.get("link")!.proven, true); assert.deepEqual(a.match.get("link")!.videos.map((x) => x.id), ["ig"]);
  assert.deepEqual([a.match.get("aff")!.basis, a.match.get("aff")!.places![0].place, a.match.get("aff")!.videos.length], ["elsewhere", "partner", 0]);
  // no YouTube account is connected: a YouTube answer is still credited to our videos, whole
  assert.ok(Math.abs(a.match.get("yt")!.videos.reduce((s, x) => s + x.share, 0) - 1) < 1e-9);
  assert.deepEqual(a.match.get("any")!.videos.map((x) => x.id).sort(), ["ig", "tt"]);
});

test("wrong answers follow the wave they came with: a burst on Instagram explains the YouTube answers in it, steady ones fit worse", () => {
  const v = video("big", "ig1", [[1, 10, 0], [54, 10, 0], [60, 40000, 900], [66, 40000, 900], [72, 40000, 900]]);
  const burst = Array.from({ length: 200 }, (_, i) => person("b" + i, 56 + (i / 200) * 24, { heard: i % 5 === 0 ? "youtube" : "instagram" })), calm = crowd(20, 1, 50, { heard: "youtube" }, "c");
  const a = run([v], [...burst, ...calm]), ig = (l: AttrPerson[]) => l.reduce((s, p) => s + a.match.get(p.id)!.fit, 0) / l.length;
  assert.ok(ig(burst.filter((p) => p.heard === "youtube")) > 2 * ig(calm), `${ig(burst.filter((p) => p.heard === "youtube"))} against ${ig(calm)}`);
});

test("provenPlace: a link from the platform, never a search or our own site", () => {
  assert.equal(provenPlace({ ref: "l.instagram.com", utm_source: null }), "instagram"); assert.equal(provenPlace({ ref: null, utm_source: "ig" }), "instagram"); assert.equal(provenPlace({ ref: "tiktok.com", utm_source: null }), "tiktok"); assert.equal(provenPlace({ ref: "youtu.be", utm_source: null }), "youtube");
  for (const ref of ["google.com", "clone8.io", "notinstagram.com", "chatgpt.com", null]) assert.equal(provenPlace({ ref, utm_source: null }), null);
});

test("a wave our views do not explain is credited in full to the nearest video, and its low fit says so (Dec 23 2026: 10 to 17 an hour, 2,300 views)", () => {
  // a small video keeps gaining 60 views and 3 likes every 6 hours; one sign-up every 6 hours, then 12 an hour for a day
  const v = video("small", "tt1", every6(6, 162, 60, 3));
  const wave = crowd(288, 120, 144, { heard: "tiktok" }, "w");
  const a = run([v], [...crowd(20, 1, 119, { heard: "tiktok" }), ...wave]);
  assert.equal(shareOf(a, wave.map((p) => p.id), "small"), 1);
  const fit = wave.reduce((s, p) => s + a.match.get(p.id)!.fit, 0) / wave.length; assert.ok(fit < 0.1, String(fit));
});

test("every sale belongs to a connected account (owner, Dec 24 2026): someone who came when nothing was moving, or by a YouTube link, goes to the nearest video", () => {
  const v = [video("old", "ig1", [[6, 3000, 60]]), video("anime", "ig2", [[6, 3000, 60]], { theme: "anime" })];
  const a = run(v, [...crowd(30, 1, 30), ...crowd(10, 1.5, 30, { want: { by: "said", kind: "anime" } }, "s"), person("late", 24 * 40, { want: { by: "said", kind: "anime" } }), person("yt", 30, { heard: "youtube", ref: "youtube.com" })], 45);
  const late = a.match.get("late")!; assert.deepEqual([late.basis, late.fit], ["closest", 0]); assert.equal(late.videos[0].id, "anime", "by what they came for");
  for (const id of ["late", "yt"]) assert.ok(Math.abs(a.match.get(id)!.videos.reduce((s, x) => s + x.share, 0) - 1) < 1e-9, id);
  assert.equal(a.match.get("yt")!.places![0].place, "instagram");
});

test("a named account wins, typed with a wrong letter too; a link to a post is that post; a quiet account still gets its people", () => {
  const v = [video("b", "ig1", every6(6, 162, 5000, 100)), video("a", "ig2", [[6, 300, 6]], { post_id: "DhGtQE9ABnG" })];
  const a = run(v, [...crowd(40, 1, 160), person("n1", 150, { heard_video: "Alic1lips" }), person("n2", 20, { heard_video: "https://www.instagram.com/reel/DhGtQE9ABnG/" }), person("n3", 20, { utm_source: "instagram-alic1ips" })]);
  for (const id of ["n1", "n2", "n3"]) { const m = a.match.get(id)!; assert.equal(m.basis, "named", id); assert.deepEqual(m.videos, [{ id: "a", share: 1 }], id); assert.equal(m.fit, 1); }
});

test("typedHandle: exact, a typo in a long name, and no guess when it is unclear", () => {
  const h = ["berghustles", "alic1ips", "raycrado", "bty.clips", "jclipsai"];
  assert.equal(typedHandle("@berghustles on ig", h), "berghustles"); assert.equal(typedHandle("Breghustles", h), "berghustles"); assert.equal(typedHandle("raycardo", h), "raycrado"); assert.equal(typedHandle("btyclips", h), "bty.clips");
  assert.equal(typedHandle("a video about clipping", h), null); assert.equal(typedHandle("", h), null); assert.equal(typedHandle(null, h), null);
});

test("a post that does not promote Clone8 brings no one, however many views", () => {
  const a = run([video("off", "ig1", every6(6, 162, 50_000, 900), { promotes: false, theme: null }), video("on", "ig2", every6(6, 162, 500, 12))], crowd(40, 1, 160));
  for (const m of a.match.values()) assert.ok(!m.videos.some((x) => x.id === "off"));
});

test("views with almost no likes weigh little (bought views), and hidden likes are stood in for", () => {
  const g = (l: number | null) => gainsOf({ ...video("v", "ig1", []), base: { views: 0, likes: l == null ? null : 0 }, readings: [{ t: T0 + 3 * HOUR, views: 10_000, likes: l }] }).reduce((a, x) => a + x.g, 0);
  assert.equal(g(300), 350); assert.equal(g(3), 53); assert.equal(g(null), 350);
});

test("gains sit where they happened: the last 6 hours of a short silence, the whole gap after a day", () => {
  const v = video("v", "ig1", [[6, 100, 1], [18, 100, 1], [66, 100, 1]]);
  assert.deepEqual(gainsOf(v).map((x) => [(x.from - T0) / HOUR, (x.to - T0) / HOUR]), [[0, 6], [12, 18], [18, 66]].map((x) => x));
});

test("every match adds up to one person; nobody is matched to a video posted after they signed up; empty input is fine", () => {
  const v = [video("a", "ig1", every6(6, 162, 2000, 40)), video("later", "ig2", every6(126, 162, 9000, 200), { posted_at: T0 + 120 * HOUR, first_seen_at: T0 + 121 * HOUR })];
  const people = crowd(70, 1, 160), a = run(v, people);
  for (const p of people) { const m = a.match.get(p.id)!; assert.ok(!m.videos.length || Math.abs(m.videos.reduce((s, x) => s + x.share, 0) - 1) < 1e-9); if (p.at < T0 + 120 * HOUR) assert.ok(!m.videos.some((x) => x.id === "later")); }
  assert.equal(run([], []).match.size, 0); assert.equal(run([], [person("x", 5)]).match.get("x")!.basis, "none");
});

test("the work is cut in steps, and in steps or in one go the answer is the same", async () => {
  const input = { sources: [video("a", "ig1", every6(6, 162, 2000, 40))], people: crowd(30, 1, 160), accounts, since: T0, until: T0 + 7 * DAY };
  let n = 0; for (const g = attributeSteps(input); !g.next().done;) n++;
  assert.ok(n > 20); assert.deepEqual((await attributeAsync(input)).match, attribute(input).match);
});

test("two videos rising at the same moment: what people pressed before signing up tells them apart when they gave no answer", () => {
  const clip = video("clip", "ig1", every6(6, 162, 2000, 40)), film = video("film", "ig2", every6(6, 162, 2000, 40), { theme: "anime" });
  const a = run([clip, film], [...crowd(60, 1, 160, { want: { by: "pressed", kind: "clips" } }, "c"), ...crowd(60, 1.3, 160, { want: { by: "pressed", kind: "anime" } }, "s"), person("quiet", 100)]);
  const s = Array.from({ length: 60 }, (_, i) => `s${i}`), c = Array.from({ length: 60 }, (_, i) => `c${i}`);
  assert.ok(shareOf(a, s, "film") > 3 * shareOf(a, s, "clip")); assert.ok(shareOf(a, c, "clip") > 3 * shareOf(a, c, "film"));
  const q = a.match.get("quiet")!.videos; assert.equal(q.length, 2); // nothing known: shared, not guessed
});

test("two videos rising at the same moment: each account's audience by country tells them apart, whichever came first", () => {
  // each has two bursts of its own, days apart, and its people come from one country, most of them soon after the views; then
  // both rise together
  const burst = (at: number): Array<[number, number, number]> => [[at, 0, 0], [at + 3, 3000, 60], [at + 6, 3000, 60], [at + 9, 1000, 20], [at + 12, 0, 0]];
  const after = (n: number, at: number, country: string, k: string) => Array.from({ length: n }, (_, i) => person(`${k}${i}`, at + 2 - 9 * Math.log(1 - (i + 0.5) / n), { country }));
  for (const [us, inn] of [[[6, 66], [36, 96]], [[36, 96], [6, 66]]]) {
    const v = [video("us", "ig1", [...us.flatMap(burst), ...burst(126)]), video("in", "ig2", [...inn.flatMap(burst), ...burst(126)])];
    const a = run(v, [...us.flatMap((h) => after(50, h, "US", `a${h}-`)), ...inn.flatMap((h) => after(50, h, "IN", `b${h}-`)), ...after(50, 126, "US", "u"), ...after(50, 126.1, "IN", "i")]);
    const ids = (k: string) => Array.from({ length: 50 }, (_, i) => `${k}${i}`), of = (k: string, x: string) => shareOf(a, ids(k), x);
    assert.ok(of("i", "in") > 1.5 * of("i", "us"), `${us} i ${of("i", "in")} ${of("i", "us")}`);
    assert.ok(of("u", "us") > 1.5 * of("u", "in"), `${us} u ${of("u", "us")} ${of("u", "in")}`);
  }
});

test("someone who first came days before signing up is matched to what was moving then", () => {
  const v = [video("then", "ig1", every6(6, 24, 3000, 60)), video("now", "ig2", [[132, 0, 0], ...every6(138, 162, 3000, 60)])];
  const a = run(v, [...crowd(30, 3, 40), ...crowd(30, 134, 162, {}, "q"), person("late", 160, { first_at: T0 + 20 * HOUR }), person("same", 160)]);
  assert.equal(a.match.get("late")!.videos[0].id, "then"); assert.equal(a.match.get("same")!.videos[0].id, "now");
});

test("a wave of one kind from a post we do not track: our small video of that kind gets the credit, with a low fit, and learns no better rate from it (Dec 24 2026: 59 sign-ups on 508 views)", () => {
  const clips = video("clips", "tt1", every6(6, 162, 1500, 30));
  const small = video("small", "tt1", [[120, 1, 0], [123, 120, 6], [126, 380, 41], [132, 7, 0]], { theme: "anime", first_seen_at: T0 + 119 * HOUR, posted_at: T0 + 119 * HOUR });
  const wave = crowd(220, 122, 146, { heard: "tiktok", want: { by: "said", kind: "anime" } }, "w");
  const a = run([clips, small], [...crowd(60, 1, 160, { heard: "tiktok", want: { by: "said", kind: "clips" } }), ...wave]);
  const got = shareOf(a, wave.map((p) => p.id), "small"), fit = wave.reduce((x, p) => x + a.match.get(p.id)!.fit, 0) / wave.length; assert.ok(got > 0.5, String(got)); assert.ok(fit < 0.2, String(fit));
});
