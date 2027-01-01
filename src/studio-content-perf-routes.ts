// Routes and the loop for content performance (studio-content-perf.ts). The admin routes answer the owner's account
// only (404 to anyone else, like the rest of the admin panel); the one open route lists the tracked accounts for the
// question after sign-up ("Which account did you see?") to any signed-in person. Gate: STUDIO_CONTENT_PERF_ENABLED.
import type { Express, Request, Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isStudioAdmin } from "./studio-admin-auth.js";
import { contentThread, type ContentThread } from "./admin-thread.js";
import { contentAnswerer, signAll, type ContentCall, type ContentDeps } from "./studio-content-answer.js";
import { sanitizeCreatorPay } from "./studio-content-sales.js";
import { isMonth, loadCreatorsPage, monthOf, sanitizeCreator } from "./studio-content-creators.js";
import { isExcluded, scanSpikes, SPIKE } from "./studio-content-spikes.js";
import { GROUPS, groupOf, labelPending, LABEL_VERSION } from "./studio-content-features.js";
import { accountForSignup, parseProfileLink, pullContent, pullMovers, sanitizeAccountInput, thinSnapshots, FEATURE_IDS, DAY, type Deps } from "./studio-content-perf.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PULL_GAP_MS = 10 * 60_000;

export function contentPerfEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.STUDIO_CONTENT_PERF_ENABLED === "true";
}

export function registerContentPerf(app: Express, sbFn: () => SupabaseClient, deps: ContentDeps & { pull?: typeof pullContent; thread?: ContentThread | null } = {}): void {
  const env = deps.env ?? process.env;
  const pull = deps.pull ?? pullContent;
  // the numbers are worked out on a thread of their own (admin-thread.ts, contentThread), or here in a test that feeds its own
  // rows, a local run without a build, or with STUDIO_CONTENT_THREAD=off
  const here = contentAnswerer(sbFn, deps);
  const thread = deps.thread !== undefined ? deps.thread : deps.load || deps.sales || deps.fetch || deps.now ? null : contentThread({ env });
  const answer = async (c: ContentCall): Promise<{ status: number; body: string }> => (thread ? JSON.parse(await thread.ask(c)) : here(c));
  /** What was read before is not shown again. A thread that is not running has kept nothing. */
  const drop = (what: "data" | "sales") => { if (!thread) void here({ fn: "drop", what }); else thread.tell({ fn: "drop", what }); };
  let lastManualPull = 0;
  let pulling: Promise<any> | null = null;
  const userId = (req: Request): string | null => (req.auth && "user_id" in req.auth ? (req.auth as any).user_id : null);
  const fail = (res: Response, e: any, where: string) => {
    const msg = String(e?.message ?? e);
    if (/relation .* does not exist/i.test(msg)) return res.status(503).json({ error: "content_unavailable", detail: "The content performance migration has not been applied" });
    console.log(`[content] ${where}: ${msg.slice(0, 200)}`);
    res.status(500).json({ error: "content_failed" });
  };
  const admin = async (req: Request, res: Response, sb: SupabaseClient): Promise<boolean> => {
    if (!contentPerfEnabled(env) || !(await isStudioAdmin(req, sb, env))) { res.status(404).json({ error: "not_found" }); return false; }
    return true;
  };
  const runPull = (sb: SupabaseClient, opts: { force?: boolean; accountIds?: string[] }) => {
    if (pulling) return pulling;
    pulling = pull(sb, deps, opts).finally(() => { pulling = null; drop("data"); });
    return pulling;
  };

  const reply = async (res: Response, fn: "page" | "features", req: Request, days: number | null, tz: number, now: number) => {
    const str = (v: unknown) => (typeof v === "string" ? v : null);
    const r = await answer({ fn, days, tz, from: str(req.query.from), to: str(req.query.to), hide_pre: req.query.hide_pre === "1", internal: req.query.internal === "1", fresh: req.query.fresh === "1", pulling: !!pulling, now });
    res.status(r.status).setHeader("Content-Type", "application/json; charset=utf-8").send(r.body);
  };

  /** GET /api/studio/admin/content?days=7|30|90|all&tz=-480&hide_pre=1&internal=1: the page's numbers.
   *  from=YYYY-MM-DD&to=YYYY-MM-DD (the viewer's local days, inclusive) picks any day or span instead of days=. */
  app.get("/api/studio/admin/content", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      const sb = sbFn();
      if (!(await admin(req, res, sb))) return;
      const raw = String(req.query.days ?? "7");
      const days = raw === "all" ? null : Math.min(365, Math.max(1, Math.round(Number(raw)) || 7));
      const tz = Math.max(-840, Math.min(840, Math.round(Number(req.query.tz ?? 0)) || 0));
      const now = deps.now?.() ?? Date.now();
      await reply(res, "page", req, days, tz, now);
    } catch (e) { fail(res, e, "metrics"); }
  });

  /** POST /api/studio/admin/content/accounts: add or change an account (a handle and platform, or a pasted profile link). */
  app.post("/api/studio/admin/content/accounts", async (req, res) => {
    try {
      const sb = sbFn();
      if (!(await admin(req, res, sb))) return;
      const body = req.body ?? {};
      const fromLink = typeof body.link === "string" ? parseProfileLink(body.link) : null;
      if (typeof body.link === "string" && !fromLink) return res.status(400).json({ error: "invalid_link", detail: "Paste a TikTok, Instagram or YouTube profile link" });
      const patch = sanitizeAccountInput({ ...body, ...(fromLink ?? {}), ...(fromLink && body.url == null ? { url: String(body.link).split("?")[0] } : {}) });
      if ("error" in patch) return res.status(400).json(patch);
      const id = typeof body.id === "string" && UUID_RE.test(body.id) ? body.id : null;
      const now = new Date(deps.now?.() ?? Date.now()).toISOString();
      let row: any;
      if (id) {
        const r = await sb.from("content_accounts").update({ ...patch, updated_at: now }).eq("id", id).select("*").maybeSingle();
        if (r.error) throw r.error;
        if (!r.data) return res.status(404).json({ error: "account_not_found" });
        row = r.data;
      } else {
        if (!patch.platform || !patch.handle) return res.status(400).json({ error: "handle_required", detail: "A platform and a handle, or a profile link" });
        const r = await sb.from("content_accounts").upsert({ enabled: true, owner_kind: "creator", ...patch, updated_at: now }, { onConflict: "platform,handle" }).select("*").single();
        if (r.error) throw r.error;
        row = r.data;
        // a new account is read right away so the page shows it within a minute
        void runPull(sb, { force: true, accountIds: [row.id] }).catch(() => undefined);
      }
      drop("data");
      res.json({ account: row });
    } catch (e) { fail(res, e, "account"); }
  });

  /** POST /api/studio/admin/content/videos/:id: the owner's own tag, cost, or hiding a video. */
  app.post("/api/studio/admin/content/videos/:id", async (req, res) => {
    try {
      const sb = sbFn();
      if (!(await admin(req, res, sb))) return;
      const id = String(req.params.id);
      if (!UUID_RE.test(id)) return res.status(400).json({ error: "invalid_id" });
      const b = req.body ?? {}, patch: Record<string, any> = { updated_at: new Date(deps.now?.() ?? Date.now()).toISOString() };
      if ("feature" in b) {
        const cur = await sb.from("content_videos").select("tags,tag_source").eq("id", id).maybeSingle();
        if (cur.error) throw cur.error;
        if (!cur.data) return res.status(404).json({ error: "video_not_found" });
        // cleared: labelled again on the next pass; set: the owner's word, sure, never relabelled (and shown to the judge as an example)
        if (b.feature === null || b.feature === "") { const { feature: _f, ...rest } = cur.data.tags ?? {}; patch.tags = rest; patch.tag_source = null; patch.feature_meta = null; }
        else if (FEATURE_IDS.has(String(b.feature))) {
          const f = String(b.feature);
          patch.tags = { ...(cur.data.tags ?? {}), feature: f }; patch.tag_source = "owner";
          patch.feature_meta = { v: LABEL_VERSION, method: "owner", status: "sure", confidence: 1, group: groupOf(f) ?? (f === "none" ? "none" : "other"), evidence: "set by the owner", at: patch.updated_at };
        }
        else return res.status(400).json({ error: "invalid_feature" });
      }
      if ("hidden" in b) patch.hidden = !!b.hidden;
      if ("pre_tracking" in b) patch.pre_tracking = !!b.pre_tracking;
      if ("cost_usd" in b) { const v = b.cost_usd; if (v === null || v === "") patch.cost_usd = null; else { const n = Number(v); if (!Number.isFinite(n) || n < 0 || n > 100000) return res.status(400).json({ error: "invalid_cost" }); patch.cost_usd = Math.round(n * 100) / 100; } }
      const r = await sb.from("content_videos").update(patch).eq("id", id).select("id,tags,tag_source,hidden,pre_tracking,cost_usd").maybeSingle();
      if (r.error) throw r.error;
      if (!r.data) return res.status(404).json({ error: "video_not_found" });
      drop("data");
      res.json({ video: r.data });
    } catch (e) { fail(res, e, "video"); }
  });

  /** POST /api/studio/admin/content/creator-pay { month: "YYYY-MM", usd, note? }: what the owner paid creators that month
   *  (one figure a month; saving again replaces it). { month, usd: null } removes the month. */
  app.post("/api/studio/admin/content/creator-pay", async (req, res) => {
    try {
      const sb = sbFn();
      if (!(await admin(req, res, sb))) return;
      const b = req.body ?? {};
      if (b.usd === null && /^\d{4}-(0[1-9]|1[0-2])$/.test(String(b.month ?? ""))) {
        const r = await sb.from("content_creator_pay").delete().eq("month", String(b.month));
        if (r.error) throw r.error;
      } else {
        const row = sanitizeCreatorPay(b);
        if ("error" in row) return res.status(400).json(row);
        const r = await sb.from("content_creator_pay").upsert({ ...row, updated_at: new Date(deps.now?.() ?? Date.now()).toISOString() }, { onConflict: "month" });
        if (r.error) throw r.error;
      }
      drop("sales");
      res.json({ ok: true });
    } catch (e) { fail(res, e, "creator-pay"); }
  });

  /** GET /api/studio/admin/content/creators?month=YYYY-MM: the contract creators' cycle for that month (this month by
   *  default): posts against the retainer's target, pace, last post, extras, the posts themselves. */
  app.get("/api/studio/admin/content/creators", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      const sb = sbFn();
      if (!(await admin(req, res, sb))) return;
      const now = deps.now?.() ?? Date.now();
      const month = isMonth(req.query.month) ? String(req.query.month) : monthOf(now);
      const page = await loadCreatorsPage(sb, month, now);
      const signed = await signAll(sb, [...page.creators.flatMap((c) => [...c.accounts.map((a) => a.avatar_key!), ...c.items.flatMap((i) => i.videos.map((v) => v.thumb_key!))]), ...page.unlinked.map((a) => a.avatar_key!)]);
      for (const c of page.creators) {
        for (const a of c.accounts) a.avatar_url = a.avatar_key ? signed.get(a.avatar_key) ?? null : null;
        for (const i of c.items) for (const v of i.videos) v.thumb_url = v.thumb_key ? signed.get(v.thumb_key) ?? null : null;
      }
      for (const a of page.unlinked) a.avatar_url = a.avatar_key ? signed.get(a.avatar_key) ?? null : null;
      res.json({ ...page, generated_at: new Date(now).toISOString() });
    } catch (e: any) {
      if (/content_creators|creator_id/.test(String(e?.message ?? e)) && /does not exist/i.test(String(e?.message ?? e))) return res.status(503).json({ error: "creators_unavailable", detail: "The creators migration has not been applied" });
      fail(res, e, "creators");
    }
  });

  /** POST /api/studio/admin/content/creators { id?, name, start_date, posts_per_cycle, on_retainer, contact, note, account_ids? }:
   *  add or change a creator; account_ids (when given) are exactly the accounts that are theirs. { id, delete: true } removes
   *  the creator (their accounts stay, unlinked). */
  app.post("/api/studio/admin/content/creators", async (req, res) => {
    try {
      const sb = sbFn();
      if (!(await admin(req, res, sb))) return;
      const b = req.body ?? {};
      const id = typeof b.id === "string" && UUID_RE.test(b.id) ? b.id : null;
      if (b.id != null && !id) return res.status(400).json({ error: "invalid_id" });
      if (b.delete === true) {
        if (!id) return res.status(400).json({ error: "invalid_id" });
        const u = await sb.from("content_accounts").update({ creator_id: null }).eq("creator_id", id);
        if (u.error) throw u.error;
        const r = await sb.from("content_creators").delete().eq("id", id);
        if (r.error) throw r.error;
        return res.json({ ok: true });
      }
      const s = sanitizeCreator(b);
      if ("error" in s) return res.status(400).json(s);
      const now = new Date(deps.now?.() ?? Date.now()).toISOString();
      const r = id
        ? await sb.from("content_creators").update({ ...s.row, updated_at: now }).eq("id", id).select("*").maybeSingle()
        : await sb.from("content_creators").insert({ ...s.row, updated_at: now }).select("*").single();
      if (r.error) throw r.error;
      if (!r.data) return res.status(404).json({ error: "creator_not_found" });
      const cid = (r.data as any).id as string;
      if (s.account_ids) {
        const off = await sb.from("content_accounts").update({ creator_id: null }).eq("creator_id", cid);
        if (off.error) throw off.error;
        if (s.account_ids.length) { const on = await sb.from("content_accounts").update({ creator_id: cid }).in("id", s.account_ids); if (on.error) throw on.error; }
      }
      res.json({ creator: r.data });
    } catch (e) { fail(res, e, "creator"); }
  });

  // ---------------------------------------------------------------------------------------------------
  // Features (studio-content-feature-report.ts): views and sales by the feature each video markets, and the library
  // ---------------------------------------------------------------------------------------------------
  const signThumb = async (sb: SupabaseClient, key: string) => (await signAll(sb, [key])).get(key) ?? null;
  /** GET /api/studio/admin/content/features?days=7|30|all&tz=-480 (or from/to): the four features side by side. */
  app.get("/api/studio/admin/content/features", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      const sb = sbFn();
      if (!(await admin(req, res, sb))) return;
      const raw = String(req.query.days ?? "30");
      const days = raw === "all" ? null : Math.min(365, Math.max(1, Math.round(Number(raw)) || 30));
      const tz = Math.max(-840, Math.min(840, Math.round(Number(req.query.tz ?? 0)) || 0));
      const now = deps.now?.() ?? Date.now();
      await reply(res, "features", req, days, tz, now);
    } catch (e: any) {
      if (/feature_meta/.test(String(e?.message ?? e)) && /does not exist|schema cache/i.test(String(e?.message ?? e))) return res.status(503).json({ error: "features_unavailable", detail: "The feature labels migration has not been applied" });
      fail(res, e, "features");
    }
  });

  /** GET /api/studio/admin/content/features/library?group=clips|anime|swap|stories|other|none|review&sort=views|recent&offset=0:
   *  a feature's videos, all time, 48 a page, with how each was labelled (review = unsure ones and not labelled yet). */
  app.get("/api/studio/admin/content/features/library", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      const sb = sbFn();
      if (!(await admin(req, res, sb))) return;
      const group = String(req.query.group ?? "clips");
      const valid = [...GROUPS.map((g) => g.id as string), "other", "none", "review"];
      if (!valid.includes(group)) return res.status(400).json({ error: "invalid_group" });
      const offset = Math.max(0, Math.min(5000, Math.round(Number(req.query.offset ?? 0)) || 0));
      const sort = req.query.sort === "recent" ? "posted_at" : "views";
      let q = sb.from("content_videos").select("id,account_id,platform,url,caption,posted_at,thumb_key,views,likes,comments,tags,tag_source,feature_meta", { count: "exact" }).eq("hidden", false);
      if (group === "review") q = q.or("feature_meta.is.null,feature_meta->>status.eq.unsure").is("tag_source", null);
      else if (group === "other" || group === "none") q = q.eq("tags->>feature", group);
      else q = q.in("tags->>feature", GROUPS.find((g) => g.id === group)!.features);
      const r = await q.order(sort, { ascending: false, nullsFirst: false }).range(offset, offset + 47);
      if (r.error) throw r.error;
      const rows = (r.data ?? []) as any[];
      const accs = rows.length ? await sb.from("content_accounts").select("id,handle,platform").in("id", [...new Set(rows.map((x) => x.account_id))]) : { data: [] as any[] };
      const handle = new Map(((accs.data ?? []) as any[]).map((a) => [a.id, a.handle]));
      const signed = await signAll(sb, rows.map((x) => x.thumb_key));
      res.json({
        group, offset, total: r.count ?? rows.length,
        videos: rows.map((x) => ({ id: x.id, handle: handle.get(x.account_id) ?? "", platform: x.platform, url: x.url, caption: x.caption, posted_at: x.posted_at, views: x.views, likes: x.likes, comments: x.comments,
          feature: x.tags?.feature ?? null, thumb_url: x.thumb_key ? signed.get(x.thumb_key) ?? null : null,
          label: x.tag_source === "owner" ? { status: "sure", method: "owner", confidence: 1, evidence: "set by you" } : x.feature_meta ? { status: x.feature_meta.status, method: x.feature_meta.method, confidence: x.feature_meta.confidence, evidence: x.feature_meta.evidence } : null })),
      });
    } catch (e) { fail(res, e, "features-library"); }
  });

  /** POST /api/studio/admin/content/features/label { ids? }: label now (the given videos, or the next 40 waiting). */
  let labelling: Promise<any> | null = null;
  app.post("/api/studio/admin/content/features/label", async (req, res) => {
    try {
      const sb = sbFn();
      if (!(await admin(req, res, sb))) return;
      if (labelling) return res.status(429).json({ error: "labelling", detail: "A labelling pass is running" });
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((x: any) => typeof x === "string" && UUID_RE.test(x)).slice(0, 100) : undefined;
      labelling = labelPending(sb, { env, fetch: deps.fetch, log: deps.log, now: deps.now, signThumb: (k) => signThumb(sb, k) }, { limit: ids?.length ? ids.length : 40, ids });
      const out = await labelling.finally(() => { labelling = null; });
      drop("data");
      res.json(out);
    } catch (e) { fail(res, e, "features-label"); }
  });

  // ---------------------------------------------------------------------------------------------------
  // Suspicious view spikes (studio-content-spikes.ts): the bell on the Content page
  // ---------------------------------------------------------------------------------------------------
  const spikesMissing = (e: any) => /content_spike_flags/.test(String(e?.message ?? e)) && /does not exist|schema cache/i.test(String(e?.message ?? e));
  /** GET /api/studio/admin/content/spikes?status=open|all: the flags, newest first (open ones first), each with its video,
   *  account and creator, the readings around it and the rules it was judged by. */
  app.get("/api/studio/admin/content/spikes", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      const sb = sbFn();
      if (!(await admin(req, res, sb))) return;
      const all = req.query.status === "all";
      let q = sb.from("content_spike_flags").select("*").order("start_at", { ascending: false }).limit(200);
      if (!all) q = q.eq("status", "open");
      const r = await q;
      if (r.error) throw r.error;
      const flags = (r.data ?? []) as any[];
      const vids = flags.length ? await sb.from("content_videos").select("id,platform,url,caption,posted_at,thumb_key,views,likes,comments").in("id", [...new Set(flags.map((f) => f.video_id))]) : { data: [], error: null };
      if (vids.error) throw vids.error;
      const accs = flags.length ? await sb.from("content_accounts").select("id,platform,handle,display_name,avatar_key,creator_id").in("id", [...new Set(flags.map((f) => f.account_id))]) : { data: [], error: null };
      if (accs.error) throw accs.error;
      const cids = [...new Set(((accs.data ?? []) as any[]).map((a) => a.creator_id).filter(Boolean))];
      const crs = cids.length ? await sb.from("content_creators").select("id,name").in("id", cids) : { data: [], error: null };
      const vBy = new Map(((vids.data ?? []) as any[]).map((v) => [v.id, v])), aBy = new Map(((accs.data ?? []) as any[]).map((a) => [a.id, a])), cBy = new Map(((crs.data ?? []) as any[]).map((c) => [c.id, c.name]));
      const signed = await signAll(sb, [...((vids.data ?? []) as any[]).map((v) => v.thumb_key), ...((accs.data ?? []) as any[]).map((a) => a.avatar_key)]);
      const rank = (f: any) => (f.status === "open" ? 0 : 1) * 10 + (f.seen_at ? 1 : 0) * 5 + (f.level === "high" ? 0 : 1);
      const out = flags.map((f) => {
        const v = vBy.get(f.video_id) ?? null, a = aBy.get(f.account_id) ?? null;
        return { ...f, excluded: isExcluded(f),
          video: v ? { id: v.id, platform: v.platform, url: v.url, caption: v.caption, posted_at: v.posted_at, views: v.views, likes: v.likes, comments: v.comments, thumb_url: v.thumb_key ? signed.get(v.thumb_key) ?? null : null } : null,
          account: a ? { id: a.id, platform: a.platform, handle: a.handle, display_name: a.display_name, avatar_url: a.avatar_key ? signed.get(a.avatar_key) ?? null : null } : null,
          creator: a?.creator_id ? { id: a.creator_id, name: cBy.get(a.creator_id) ?? null } : null };
      }).sort((x, y) => rank(x) - rank(y) || String(y.start_at).localeCompare(String(x.start_at)));
      const counts = await sb.from("content_spike_flags").select("id,status,level,seen_at").eq("status", "open");
      const open = ((counts.data ?? []) as any[]);
      res.json({ flags: out, unseen: open.filter((f) => !f.seen_at).length, open: open.length, rules: SPIKE });
    } catch (e) {
      if (spikesMissing(e)) return res.status(503).json({ error: "spikes_unavailable", detail: "The spike flags migration has not been applied" });
      fail(res, e, "spikes");
    }
  });

  /** POST /api/studio/admin/content/spikes/seen { ids? }: the owner has seen these flags (all open ones when no ids): clears the red dot. */
  app.post("/api/studio/admin/content/spikes/seen", async (req, res) => {
    try {
      const sb = sbFn();
      if (!(await admin(req, res, sb))) return;
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((x: any) => typeof x === "string" && UUID_RE.test(x)).slice(0, 500) : null;
      let q = sb.from("content_spike_flags").update({ seen_at: new Date(deps.now?.() ?? Date.now()).toISOString() }).is("seen_at", null);
      if (ids) q = q.in("id", ids.length ? ids : ["00000000-0000-0000-0000-000000000000"]);
      const r = await q;
      if (r.error) throw r.error;
      drop("data");
      res.json({ ok: true });
    } catch (e) { if (spikesMissing(e)) return res.status(503).json({ error: "spikes_unavailable" }); fail(res, e, "spikes-seen"); }
  });

  /** POST /api/studio/admin/content/spikes/:id { status: "suspicious" | "real" | "open", note? }: the owner's verdict.
   *  suspicious: its extra views stay out of the totals; real: they count; open: back to the default (a high one stays out). */
  app.post("/api/studio/admin/content/spikes/:id", async (req, res) => {
    try {
      const sb = sbFn();
      if (!(await admin(req, res, sb))) return;
      const id = String(req.params.id);
      if (!UUID_RE.test(id)) return res.status(400).json({ error: "invalid_id" });
      const status = req.body?.status;
      if (!["suspicious", "real", "open"].includes(status)) return res.status(400).json({ error: "invalid_status" });
      const now = new Date(deps.now?.() ?? Date.now()).toISOString();
      const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 1000) || null : undefined;
      const r = await sb.from("content_spike_flags").update({ status, reviewed_at: status === "open" ? null : now, seen_at: now, updated_at: now, ...(note !== undefined ? { note } : {}) }).eq("id", id).select("*").maybeSingle();
      if (r.error) throw r.error;
      if (!r.data) return res.status(404).json({ error: "flag_not_found" });
      drop("data");
      res.json({ flag: { ...r.data, excluded: isExcluded(r.data as any) } });
    } catch (e) { if (spikesMissing(e)) return res.status(503).json({ error: "spikes_unavailable" }); fail(res, e, "spike"); }
  });

  /** POST /api/studio/admin/content/pull: read every account now (at most once every 10 minutes; a named account any time). */
  app.post("/api/studio/admin/content/pull", async (req, res) => {
    try {
      const sb = sbFn();
      if (!(await admin(req, res, sb))) return;
      const now = deps.now?.() ?? Date.now();
      const one = typeof req.body?.account_id === "string" && UUID_RE.test(req.body.account_id) ? req.body.account_id : null;
      if (!one && now - lastManualPull < PULL_GAP_MS) return res.status(429).json({ error: "pulled_recently", detail: `Read again in ${Math.ceil((PULL_GAP_MS - (now - lastManualPull)) / 60_000)} min` });
      if (!one) lastManualPull = now;
      const r = await runPull(sb, { force: true, ...(one ? { accountIds: [one] } : {}) });
      res.json({ result: r });
    } catch (e) { fail(res, e, "pull"); }
  });

  /** GET /api/studio/content/accounts: the tracked accounts, for the question after sign-up. Any signed-in person. */
  app.get("/api/studio/content/accounts", async (req, res) => {
    res.setHeader("Cache-Control", "private, max-age=300");
    try {
      if (!userId(req)) return res.status(401).json({ error: "unauthorized" });
      if (!contentPerfEnabled(env)) return res.json({ accounts: [] });
      const sb = sbFn();
      const r = await sb.from("content_accounts").select("id,platform,handle,display_name,avatar_key,enabled,owner_kind,tracking_since,followers,latest_posted_at,last_pulled_at,last_profile_at,last_status,last_error,url,cost_usd_per_video,cost_usd_per_month,default_feature").eq("enabled", true).order("created_at");
      if (r.error) throw r.error;
      const rows = ((r.data ?? []) as any[]).map(accountForSignup);
      const signed = await signAll(sb, rows.map((a) => a.avatar_key!));
      res.json({ accounts: rows.map((a) => ({ id: a.id, platform: a.platform, handle: a.handle, display_name: a.display_name, avatar_url: a.avatar_key ? signed.get(a.avatar_key) ?? null : null })) });
    } catch (e: any) {
      if (/relation .* does not exist/i.test(String(e?.message ?? e))) return res.json({ accounts: [] });
      fail(res, e, "accounts");
    }
  });
}

/** Every 5 minutes: read the accounts that are due (hourly with a fresh video, every 4 hours otherwise). */
export function startContentPerfLoop(sbFn: () => SupabaseClient, deps: Deps = {}): ReturnType<typeof setInterval> | null {
  const env = deps.env ?? process.env;
  if (!contentPerfEnabled(env) || !env.SCRAPECREATORS_API_KEY) return null;
  let busy = false, lastThin = 0, scanned = false;
  const tick = async () => {
    const r = await pullContent(sbFn(), deps);
    if (r.accounts || r.errors.length) (deps.log ?? console.log)(`[content] pulled ${r.accounts} accounts, ${r.videos_new} new videos, ${r.snapshots} readings${r.errors.length ? `; errors: ${r.errors.join("; ")}` : ""}${r.missing?.length ? `; banned or under review now: ${r.missing.map((h) => `@${h}`).join(", ")}` : ""}${r.back?.length ? `; back: ${r.back.map((h) => `@${h}`).join(", ")}` : ""}`);
    // then the videos gaining most, read on their own every 15 minutes (studio-content-perf.ts, pullMovers)
    await pullMovers(sbFn(), deps).catch((e) => (deps.log ?? console.log)(`[content] movers: ${String(e?.message ?? e).slice(0, 160)}`));
    // then look for suspicious view spikes in what was just read (studio-content-spikes.ts); the first pass after a start
    // looks back a week (readings older than that are thinned to one a day)
    await scanSpikes(sbFn(), deps.now?.() ?? Date.now(), { lookbackH: scanned ? undefined : 7 * 24, log: deps.log })
      .then(() => { scanned = true; })
      .catch((e) => { const m = String(e?.message ?? e); if (!/content_spike_flags/.test(m)) (deps.log ?? console.log)(`[content] spikes: ${m.slice(0, 160)}`); });
    // then label videos that have no feature yet (studio-content-features.ts), 20 a pass, newest first
    if (env.STUDIO_CONTENT_LABELS !== "off") {
      const sb = sbFn();
      await labelPending(sb, { env, fetch: deps.fetch, log: deps.log, now: deps.now, signThumb: async (k) => { const r = await sb.storage.from("studio-outputs").createSignedUrls([k], 600); return (r.data ?? [])[0]?.signedUrl ?? null; } })
        .catch((e) => { const m = String(e?.message ?? e); if (!/feature_meta|transcript/.test(m)) (deps.log ?? console.log)(`[content] labels: ${m.slice(0, 160)}`); });
    }
    // once a day: readings older than a week keep one per video per day
    const now = deps.now?.() ?? Date.now();
    if (now - lastThin >= DAY) { lastThin = now; const n = await thinSnapshots(sbFn(), now).catch((e) => { console.log(`[content] thin: ${String(e?.message ?? e).slice(0, 160)}`); return 0; }); if (n) (deps.log ?? console.log)(`[content] thinned ${n} old readings`); }
  };
  const t = setInterval(() => {
    if (busy) return;
    busy = true;
    tick().catch((e) => console.log(`[content] tick: ${String(e?.message ?? e).slice(0, 200)}`)).finally(() => { busy = false; });
  }, 5 * 60_000);
  t.unref?.();
  setTimeout(() => { if (!busy) { busy = true; tick().catch(() => undefined).finally(() => { busy = false; }); } }, 20_000).unref?.();
  return t;
}
