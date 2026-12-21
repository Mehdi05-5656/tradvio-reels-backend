// What each tracked video markets (owner, Dec 20 2026: "we need to be quite certain on what video feature is being posted
// to properly assess what feature it is ... first looking at hashtags / users caption, and if nothing from there pulling
// the videos tiktok/reels transcript to identify exactly what brought them in").
//
// Before this, 1 of 1,698 tracked videos had a feature (set by hand), so sales and views could not be split by feature.
// Every video now gets a label, with how it was decided and how sure it is:
//   1. The owner's label always wins (tag_source "owner"); it is never relabelled, and the latest owner labels are shown to
//      the judge as examples.
//   2. Caption and hashtags: words that name one feature group and no other. A hashtag the account puts on nearly every post
//      (on 70 % or more of its last 20) is a template and says nothing about this video; it does not count.
//   3. Otherwise the video's transcript (ScrapeCreators: TikTok /v1/tiktok/video/transcript, Instagram
//      /v2/instagram/media/transcript, about $0.0019 each, kept on the video so it is read once), and a judge (Claude Haiku
//      5.5) reads the caption, the transcript and the thumbnail and names the feature with a confidence and a quote.
// Sure (0.8+) and likely (0.55+) labels count on the page; below that the video stays unlabelled and waits in the review
// list. The groups on the page: Clipping, SEKAI (anime), Swap, AI Stories; everything else is Other Clone8 or Not Clone8.
import type { SupabaseClient } from "@supabase/supabase-js";
import { recordEvent } from "./studio-events.js";
import { OVERHEAD } from "./studio-pricing.js";
import { logClaudeCost } from "./studio-pricing.js";
import { claudeBody } from "./claude-body.js";

export const LABEL_VERSION = 1;
export type Group = "clips" | "anime" | "swap" | "stories";
/** The page's feature groups, in the order shown, with the fine features each holds. */
export const GROUPS: Array<{ id: Group; label: string; features: string[]; about: string }> = [
  { id: "clips", label: "Clipping", features: ["clips", "captions", "reshoot"], about: "Clips from long videos, streams and podcasts (Clips, Live Clips, Viral Hook, captions, split screen); earning by clipping" },
  { id: "anime", label: "SEKAI", features: ["sekai"], about: "SEKAI: anime films and episodes made with AI from a prompt, a clip or named characters" },
  { id: "swap", label: "Swap", features: ["swap"], about: "Swap / Trends / Recast: putting yourself or someone into a trending video, face or body swap" },
  { id: "stories", label: "AI Stories", features: ["stories", "town", "cartoon", "motivation", "signature", "films", "kage"], about: "AI Stories: In This Town (blocky 3D town stories), Cartoon Channel, faceless story videos, motivation videos, AI films and motion graphics" },
];
export const GROUP_OF: Record<string, Group> = Object.fromEntries(GROUPS.flatMap((g) => g.features.map((f) => [f, g.id])));
export const groupOf = (feature: string | null | undefined): Group | null => (feature ? GROUP_OF[feature] ?? null : null);
/** What a group's label is when the judge names only the group. */
const GROUP_DEFAULT: Record<Group, string> = { clips: "clips", anime: "sekai", swap: "swap", stories: "stories" };

// ---------------------------------------------------------------------------------------------------
// 1. Caption and hashtags
// ---------------------------------------------------------------------------------------------------
/** Words that name a group. Strong: enough alone. Weak: only a lean (never decides). */
const WORDS: Record<Group, { strong: RegExp[]; weak: RegExp[] }> = {
  clips: {
    strong: [/\bclip(ping|per|pers)\b/, /#(ai)?clip(ping|per|pers|s)?\b/, /comment\s*["“”'‘’]?\s*clips?\b/, /\b(live ?clips?|viral hook|stream clips?|podcast clips?)\b/],
    weak: [/\bclips?\b/, /\bstream(s|er|ers|ing)?\b/, /\btwitch\b/, /\bkick\b/, /\bpodcast\b/, /\bwhop\b/, /\bper 1k views\b/, /\bside ?hustles?\b/, /#?onlinemoney\b/, /\bonline money\b/],
  },
  anime: {
    strong: [/\bsekai\b/, /#sekai\b/, /\bai anime\b/, /\banime (film|episode|movie|maker|generator)s?\b/, /#aianime\b/],
    weak: [/\banime\b/, /#anime\w*/, /\bmanga\b/, /\botaku\b/],
  },
  swap: {
    strong: [/\bface ?swap(s|ped|ping)?\b/, /#(face)?swap\b/, /\btrend ?jack/, /\brecast\b/, /\bswap(ped)? (myself|me|yourself|my face|into)\b/],
    weak: [/\bswap\b/, /\bput (yourself|myself|me) in\b/, /\btrend(s|ing)?\b/],
  },
  stories: {
    strong: [/\bin this town\b/, /#inthistown\b/, /\bcartoon channel\b/, /\bai stor(y|ies)\b/, /#aistor(y|ies)\b/, /\bfaceless\b/, /#faceless\w*/, /\b3d stor(y|ies)\b/, /\bblocky\b/, /\bai (film|short film|movie)s?\b/],
    weak: [/\bstor(y|ies|ytime)\b/, /\bmotivation(al)?\b/, /\banimat(ed|ion)\b/, /\bcartoon\b/],
  },
};
const HASHTAG = /#[\p{L}\p{N}_]+/gu;
export const hashtagsOf = (caption: string | null | undefined): string[] => [...new Set((String(caption ?? "").toLowerCase().match(HASHTAG) ?? []).map((h) => h.toLowerCase()))];
/** An account's template hashtags: the ones on 70 % or more of its last 20 captioned posts (at least 5 posts). */
export function templateTags(captions: Array<string | null>): Set<string> {
  const xs = captions.filter((c) => c && c.trim()).slice(0, 20);
  if (xs.length < 5) return new Set();
  const n = new Map<string, number>();
  for (const c of xs) for (const h of hashtagsOf(c)) n.set(h, (n.get(h) ?? 0) + 1);
  return new Set([...n].filter(([, k]) => k / xs.length >= 0.7).map(([h]) => h));
}
export type CaptionRead = { group: Group | null; strong: Group[]; weak: Group[]; hits: string[]; /** one group named strongly, or the only group named at all: enough to weigh a sale, never to label */ lean: Group | null };
/** What the caption says, the account's template hashtags taken out first. */
export function readCaption(caption: string | null | undefined, template: Set<string> = new Set()): CaptionRead {
  let text = String(caption ?? "").toLowerCase().normalize("NFKC");
  for (const h of template) text = text.split(h).join(" ");
  const strong: Group[] = [], weak: Group[] = [], hits: string[] = [];
  for (const g of GROUPS.map((x) => x.id)) {
    const s = WORDS[g].strong.map((r) => text.match(r)?.[0]).filter(Boolean) as string[];
    const w = WORDS[g].weak.map((r) => text.match(r)?.[0]).filter(Boolean) as string[];
    if (s.length) { strong.push(g); hits.push(...s.map((x) => x.trim())); }
    else if (w.length) { weak.push(g); hits.push(...w.map((x) => x.trim())); }
  }
  return { group: strong.length === 1 ? strong[0] : null, strong, weak, hits: [...new Set(hits)].slice(0, 6), lean: strong.length === 1 ? strong[0] : !strong.length && weak.length === 1 ? weak[0] : null };
}

// ---------------------------------------------------------------------------------------------------
// 2. Transcript
// ---------------------------------------------------------------------------------------------------
/** WEBVTT (TikTok) or plain text as plain words. */
export function plainTranscript(t: string | null | undefined): string {
  const s = String(t ?? "");
  if (!/^WEBVTT/.test(s.trim())) return s.replace(/\s+/g, " ").trim();
  return s.split(/\r?\n/).filter((l) => l.trim() && !/^WEBVTT/.test(l) && !/-->/.test(l) && !/^\d+$/.test(l.trim()) && !/^(NOTE|STYLE)\b/.test(l)).join(" ").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
}
export type LabelDeps = { env?: Record<string, string | undefined>; fetch?: typeof fetch; log?: (s: string) => void };
/** The words said in a video, or "" when it has none (music only). Null when the reader failed (asked again later). */
export async function fetchTranscript(deps: LabelDeps, platform: string, url: string): Promise<string | null> {
  const env = deps.env ?? process.env, key = env.SCRAPECREATORS_API_KEY;
  if (!key || !url) return null;
  const path = platform === "tiktok" ? `/v1/tiktok/video/transcript?url=${encodeURIComponent(url)}&use_ai_as_fallback=true`
    : platform === "instagram" ? `/v2/instagram/media/transcript?url=${encodeURIComponent(url)}` : null;
  if (!path) return null;
  try {
    const r = await (deps.fetch ?? fetch)(`https://api.scrapecreators.com${path}`, { headers: { "x-api-key": key, accept: "application/json" }, signal: AbortSignal.timeout(60_000) });
    recordEvent({ kind: "vendor", name: "scrapecreators", usd: OVERHEAD.scrapecreators_usd_per_call, props: { path: path.split("?")[0], status: r.status, use: "content_label" } });
    if (r.status === 404) return "";
    if (!r.ok) return null;
    const b: any = await r.json().catch(() => null);
    if (!b || b.success === false) return null;
    if (platform === "tiktok") return plainTranscript(b.transcript ?? "");
    return plainTranscript(((b.transcripts ?? []) as any[]).map((x) => x?.text ?? "").join(" "));
  } catch { return null; }
}

// ---------------------------------------------------------------------------------------------------
// 3. The judge
// ---------------------------------------------------------------------------------------------------
export const JUDGE_FEATURES = ["clips", "sekai", "swap", "stories", "town", "cartoon", "motivation", "films", "other", "none"] as const;
const JUDGE_SCHEMA = {
  type: "object", additionalProperties: false, required: ["feature", "confidence", "evidence", "about_clone8"],
  properties: {
    feature: { type: "string", enum: [...JUDGE_FEATURES] },
    confidence: { type: "number" },
    evidence: { type: "string" },
    about_clone8: { type: "boolean" },
  },
};
const JUDGE_SYSTEM = `You label short promotional videos posted by creators who market Clone8, an AI video app. Decide which Clone8 feature the video promotes, from what is said (transcript), written (caption, hashtags) and shown (thumbnail).

Features:
- clips: Clipping. Turning long videos, livestreams (Twitch, Kick) or podcasts into short clips with AI, earning money from clipping programs, Clips / Live Clips / Viral Hook / AI captions. Most "side hustle", "comment CLIP for the link", "make money clipping" videos are this.
- sekai: SEKAI, making anime films or episodes with AI.
- swap: Swap / Trends / Recast, putting yourself or someone else into a trending video, face or body swap.
- town: "In This Town", blocky 3D (Roblox / Minecraft-like) town story videos made with AI. A blocky 3D scene is this.
- cartoon: Cartoon Channel, cartoon / animated faceless channel videos.
- stories: other AI story videos, faceless story channels.
- motivation: AI motivation videos.
- films: AI short films, cinematic AI videos, motion graphics.
- other: Clone8, but none of the above (say which in the evidence).
- none: not promoting Clone8 or any AI video tool (a personal post, trading, unrelated). Never "none" when the caption, transcript or picture names Clone8 or shows its app: then pick the feature, or "other".

Rules: judge this video only, not the account. A hashtag repeated on every post proves little; what is said and shown matters most. confidence is 0 to 1: 0.9+ only when the transcript or caption names the feature plainly; 0.6-0.8 when it is clear from context; under 0.5 when guessing. evidence is one short quote or what is seen, at most 20 words. about_clone8 is true when the video promotes Clone8 or an AI clipping/video tool.`;

/** One Claude call that must answer JSON: read leniently (a fenced or wrapped object counts), asked once more when it is
 *  not readable, 429 or 5xx; a picture the API cannot fetch is dropped on the second try (\`fallback\`). Cost is booked. */
async function askJson(deps: LabelDeps, body: any, fallback: any | null): Promise<any> {
  const env = deps.env ?? process.env, key = env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("label_unconfigured");
  let last = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    const b = attempt > 0 && fallback && /image|url|fetch|download/i.test(last) ? fallback : body;
    const r = await (deps.fetch ?? fetch)("https://api.anthropic.com/v1/messages", { method: "POST", redirect: "error", signal: AbortSignal.timeout(90_000),
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" }, body: claudeBody(b) }).catch((e: any) => { last = String(e?.message ?? e); return null; });
    if (r && r.ok) {
      const j: any = await r.json().catch(() => null);
      logClaudeCost(deps.log, "content_label", String(j?.model ?? b.model), j?.usage);
      const text = ((j?.content ?? []) as any[]).filter((x) => x?.type === "text").map((x) => x.text).join("");
      const m = text.match(/\{[\s\S]*\}/);
      try { if (m) return JSON.parse(m[0]); } catch { /* asked again */ }
      last = `unreadable (${String(j?.stop_reason)})`;
      continue;
    }
    const status = r?.status ?? 0;
    if (r) last = `${status} ${(await r.text().catch(() => "")).slice(0, 200)}`;
    if (status && status !== 429 && status < 500 && !/image|url|fetch|download/i.test(last)) break;
    await new Promise((res) => setTimeout(res, 2000 * (attempt + 1)));
  }
  throw new Error(`label_judge_failed: ${last.slice(0, 160)}`);
}
export type JudgeInput = { platform: string; handle: string; caption: string | null; transcript: string | null; thumb_url: string | null; account_hint: string | null; examples: Array<{ caption: string; feature: string }> };
export type Judgement = { feature: string; confidence: number; evidence: string; about_clone8: boolean };
export async function judgeFeature(deps: LabelDeps, input: JudgeInput): Promise<Judgement> {
  const env = deps.env ?? process.env;
  const lines = [
    `Platform: ${input.platform}. Account: @${input.handle}.${input.account_hint ? ` Most of this account's labelled videos are: ${input.account_hint}.` : ""}`,
    `Caption: ${input.caption?.trim() ? input.caption.slice(0, 1200) : "(none)"}`,
    `Transcript: ${input.transcript == null ? "(not available)" : input.transcript.trim() ? input.transcript.slice(0, 4000) : "(no speech)"}`,
    ...(input.examples.length ? ["Videos the owner labelled by hand (caption -> feature):", ...input.examples.slice(0, 12).map((e) => `- ${e.caption.slice(0, 140).replace(/\s+/g, " ")} -> ${e.feature}`)] : []),
  ];
  const content: any[] = [];
  if (input.thumb_url) content.push({ type: "image", source: { type: "url", url: input.thumb_url } });
  content.push({ type: "text", text: lines.join("\n") });
  const body = {
    model: env.STUDIO_CONTENT_LABEL_MODEL || "claude-haiku-5-5", max_tokens: 700, system: JUDGE_SYSTEM,
    output_config: { format: { type: "json_schema", schema: JUDGE_SCHEMA } },
    messages: [{ role: "user", content }],
  };
  const out = await askJson(deps, body, input.thumb_url ? { ...body, messages: [{ role: "user", content: content.filter((c) => c.type !== "image") }] } : null);
  const f = (JUDGE_FEATURES as readonly string[]).includes(out?.feature) ? out.feature : "other";
  return { feature: f, confidence: Math.max(0, Math.min(1, Number(out?.confidence) || 0)), evidence: String(out?.evidence ?? "").slice(0, 200), about_clone8: !!out?.about_clone8 };
}

// ---------------------------------------------------------------------------------------------------
// Deciding one video
// ---------------------------------------------------------------------------------------------------
export const SURE = 0.8, LIKELY = 0.55;
export type FeatureMeta = { v: number; method: "caption" | "transcript" | "judge" | "owner" | "account"; status: "sure" | "likely" | "unsure"; confidence: number; group: Group | "other" | "none" | null; evidence: string; at: string };
export type LabelResult = { feature: string | null; tag_source: string | null; meta: FeatureMeta; transcript?: string | null };
/** One video's label: the caption when it is plain, else the transcript and the judge. */
export async function labelOne(deps: LabelDeps, v: { platform: string; url: string; caption: string | null; transcript: string | null; transcript_at: string | null; thumb_url: string | null; handle: string },
  ctx: { template: Set<string>; account_hint: string | null; examples: Array<{ caption: string; feature: string }>; now: number; judge?: typeof judgeFeature; transcript?: typeof fetchTranscript }): Promise<LabelResult> {
  const at = new Date(ctx.now).toISOString();
  const cap = readCaption(v.caption, ctx.template);
  if (cap.group) {
    return { feature: GROUP_DEFAULT[cap.group], tag_source: "caption", meta: { v: LABEL_VERSION, method: "caption", status: "sure", confidence: 0.9, group: cap.group, evidence: `caption: ${cap.hits.join(", ")}`.slice(0, 200), at } };
  }
  // the transcript, read once per video ("" = no speech; null = the reader failed, try again on a later pass)
  let transcript = v.transcript_at ? v.transcript : null;
  if (!v.transcript_at) transcript = await (ctx.transcript ?? fetchTranscript)(deps, v.platform, v.url);
  const said = readCaption(transcript ?? "", new Set());
  const verdict = await (ctx.judge ?? judgeFeature)(deps, { platform: v.platform, handle: v.handle, caption: v.caption, transcript, thumb_url: v.thumb_url, account_hint: ctx.account_hint, examples: ctx.examples });
  const fg = verdict.feature === "none" ? "none" : verdict.feature === "other" ? "other" : groupOf(verdict.feature === "clips" ? "clips" : verdict.feature);
  // the transcript naming one group plainly, and the judge agreeing, is as sure as a plain caption
  const agree = said.group && fg === said.group;
  // "not Clone8" for a video whose words name Clone8 is a misread (seen on a frame-only judgement, Dec 20 2026): it waits for review
  const namesUs = /clone\s*8/i.test(`${v.caption ?? ""} ${transcript ?? ""}`);
  const confidence = verdict.feature === "none" && namesUs ? Math.min(verdict.confidence, LIKELY - 0.05) : agree ? Math.max(verdict.confidence, 0.9) : verdict.confidence;
  const status = confidence >= SURE ? "sure" : confidence >= LIKELY ? "likely" : "unsure";
  const method = agree ? "transcript" : "judge";
  const evidence = (agree ? `said: ${said.hits.join(", ")}; ${verdict.evidence}` : verdict.evidence).slice(0, 200);
  const feature = status === "unsure" ? null : verdict.feature === "none" ? "none" : verdict.feature;
  return { feature, tag_source: feature ? method : null, meta: { v: LABEL_VERSION, method, status, confidence: Math.round(confidence * 100) / 100, group: fg, evidence, at }, transcript: v.transcript_at ? undefined : transcript };
}

// ---------------------------------------------------------------------------------------------------
// The pass: label what has no label yet (newest first), a few at a time
// ---------------------------------------------------------------------------------------------------
export const LABEL_BATCH = 20, LABEL_CONCURRENCY = 4;
export async function labelPending(sb: SupabaseClient, deps: LabelDeps & { now?: () => number; signThumb?: (key: string) => Promise<string | null>; judge?: typeof judgeFeature; transcript?: typeof fetchTranscript } = {}, opts: { limit?: number; ids?: string[] } = {}): Promise<{ labelled: number; unsure: number; failed: number }> {
  const now = deps.now?.() ?? Date.now(), log = deps.log ?? console.log, limit = Math.min(500, opts.limit ?? LABEL_BATCH);
  // videos with no label of this version: no owner label, and feature_meta missing or older
  let q = sb.from("content_videos").select("id,account_id,platform,url,caption,transcript,transcript_at,thumb_key,tags,tag_source,feature_meta,posted_at").eq("hidden", false).order("posted_at", { ascending: false, nullsFirst: false }).limit(limit * 3);
  if (opts.ids?.length) q = q.in("id", opts.ids.slice(0, 500));
  else q = q.or(`feature_meta.is.null,feature_meta->>v.lt.${LABEL_VERSION}`);
  const r = await q;
  if (r.error) throw r.error;
  const todo = ((r.data ?? []) as any[]).filter((v) => v.tag_source !== "owner").slice(0, limit);
  if (!todo.length) return { labelled: 0, unsure: 0, failed: 0 };
  const accIds = [...new Set(todo.map((v) => v.account_id))];
  const accs = await sb.from("content_accounts").select("id,handle").in("id", accIds);
  const handle = new Map(((accs.data ?? []) as any[]).map((a) => [a.id, a.handle]));
  // each account's template hashtags and what its labelled videos mostly are
  const ctxBy = new Map<string, { template: Set<string>; account_hint: string | null }>();
  for (const id of accIds) {
    const xs = await sb.from("content_videos").select("caption,tags,feature_meta").eq("account_id", id).order("posted_at", { ascending: false }).limit(40);
    const rows = (xs.data ?? []) as any[];
    const groups = new Map<string, number>();
    for (const x of rows) { const g = groupOf(x.tags?.feature); if (g && x.feature_meta?.status !== "unsure") groups.set(g, (groups.get(g) ?? 0) + 1); }
    const top = [...groups].sort((a, b) => b[1] - a[1])[0];
    ctxBy.set(id, { template: templateTags(rows.map((x) => x.caption)), account_hint: top && top[1] >= 5 ? GROUPS.find((g) => g.id === top[0])!.label : null });
  }
  // the owner's latest labels, as examples for the judge
  const ex = await sb.from("content_videos").select("caption,tags").eq("tag_source", "owner").order("updated_at", { ascending: false }).limit(12);
  const examples = ((ex.data ?? []) as any[]).filter((x) => x.caption && x.tags?.feature).map((x) => ({ caption: String(x.caption), feature: String(x.tags.feature) }));
  let labelled = 0, unsure = 0, failed = 0;
  const work = async (v: any) => {
    try {
      const ctx = ctxBy.get(v.account_id) ?? { template: new Set<string>(), account_hint: null };
      const thumb = v.thumb_key && deps.signThumb ? await deps.signThumb(v.thumb_key).catch(() => null) : null;
      const res = await labelOne(deps, { platform: v.platform, url: v.url, caption: v.caption, transcript: v.transcript, transcript_at: v.transcript_at, thumb_url: thumb, handle: handle.get(v.account_id) ?? "" },
        { ...ctx, examples, now, judge: deps.judge, transcript: deps.transcript });
      const patch: any = { feature_meta: res.meta, updated_at: new Date(now).toISOString() };
      const tags = { ...(v.tags ?? {}) };
      if (res.feature) { tags.feature = res.feature; patch.tag_source = res.tag_source; } else { delete tags.feature; patch.tag_source = null; }
      patch.tags = tags;
      if (res.transcript !== undefined && res.transcript !== null) { patch.transcript = res.transcript.slice(0, 20_000); patch.transcript_at = new Date(now).toISOString(); }
      // never over an owner label set meanwhile (a null tag_source is not "owner": .neq alone would skip it)
      const u = await sb.from("content_videos").update(patch).eq("id", v.id).or("tag_source.is.null,tag_source.neq.owner");
      if (u.error) throw u.error;
      if (res.meta.status === "unsure") unsure++; else labelled++;
    } catch (e: any) { failed++; log(`[content] label ${v.id}: ${String(e?.message ?? e).slice(0, 140)}`); }
  };
  for (let i = 0; i < todo.length; i += LABEL_CONCURRENCY) await Promise.all(todo.slice(i, i + LABEL_CONCURRENCY).map(work));
  if (labelled || unsure || failed) log(`[content] labels: ${labelled} labelled, ${unsure} unsure, ${failed} failed`);
  return { labelled, unsure, failed };
}
