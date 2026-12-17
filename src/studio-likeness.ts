// Character eligibility for the cheaper swap renderer (routing V2, Dec 17 2026; owner-approved design in
// docs/swap/ROUTING_PROPOSAL_v2_2026-12-17.md). Three questions are kept apart: an upload is always ACCEPTED (as before);
// ELIGIBILITY is decided here, server-side, per picture, from records only the server writes; the RENDERER is chosen in
// studio-recast.ts from eligibility plus the job's fit (Light, 5-45 s, one person, switches, cost ceiling).
// Per picture, the first that applies decides:
//   E1 a Clone8 library preset -> eligible ("library");
//   E2 a live approval on this exact file (not revoked, not expired) -> eligible ("approved");
//   E3 a character our server drew from words only whose prompt was screened at creation -> eligible ("text_made"),
//      or not ("text_made_real_person") when the prompt named or pointed to a real person;
//   E4 the picture check: not a realistic human -> eligible ("not_human"); a realistic human -> not ("realistic_human").
// E3/E4 answers are kept in studio_character_verdicts, pinned to the file (object_key|sha256|bytes) and the check's version;
// approvals are always read live (revocation and expiry apply to the next job). A failed check is never kept and never
// counts as eligible. Not eligible never means refused: the job goes to Higgsfield as before.
import { scrubText } from "./scrub-text.js";
import type { Express } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isStudioAdmin } from "./studio-admin-auth.js";
import { likenessCheck } from "./studio-swap-fal.js";
import { claudeJson } from "./studio-clips.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Env = Record<string, string | undefined>;

/** Where a job's characters come from: library preset ids and the person's own picture assets (same sources as characterUrls). */
export function characterRefs(o: any): { presets: string[]; assets: string[] } {
  const presets: string[] = [], assets: string[] = [];
  const one = (m: any) => { if (m?.character_asset_id) assets.push(String(m.character_asset_id)); else if (m?.character) presets.push(String(m.character)); };
  if (Array.isArray(o?.clone?.refs) && o.clone.refs.length) for (const r of o.clone.refs.slice(0, 8)) assets.push(String(r?.asset_id ?? ""));
  else if (Array.isArray(o?.cast) && o.cast.length > 1) for (const m of o.cast.slice(0, 8)) one(m);
  else one(o);
  return { presets, assets };
}

export const LIKENESS_CHECK_VERSION = 1, PROMPT_SCREEN_VERSION = 1;
export const ELIGIBLE = new Set(["library", "approved", "text_made", "not_human"]);
export const fileSig = (a: { object_key?: string | null; sha256?: string | null; bytes?: number | string | null }) => `${a.object_key ?? ""}|${a.sha256 ?? ""}|${a.bytes ?? ""}`;
const approvalLive = (p: any, a: any, now: number) => !p.revoked_at && (!p.expires_at || Date.parse(p.expires_at) > now)
  && p.object_key === a.object_key && (p.sha256 ?? null) === (a.sha256 ?? null) && Number(p.bytes ?? -1) === Number(a.bytes ?? -1);
type Deps = { env?: Env; fetch?: typeof fetch; log?: (l: string) => void; now?: () => number };

/** An approval's end date picked as a calendar day (owner, Dec 17 2026): valid through the whole of that day in
 *  America/Los_Angeles, so it ends when the next day begins there. Each date gets its own UTC offset (PST -8 / PDT -7):
 *  local midnight is never skipped or repeated by daylight saving (the change happens at 2 AM). null = not a real date. */
export const APPROVAL_TZ = "America/Los_Angeles";
export function endOfDayLA(day: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day); if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const check = new Date(Date.UTC(y, mo - 1, d)); if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  const next = new Date(Date.UTC(y, mo - 1, d + 1)); // the next calendar day (month and year roll over)
  const want = `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-${String(next.getUTCDate()).padStart(2, "0")} 00:00`;
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: APPROVAL_TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  for (const offsetHours of [8, 7]) {
    const t = Date.UTC(next.getUTCFullYear(), next.getUTCMonth(), next.getUTCDate(), offsetHours);
    const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    if (`${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}` === want) return new Date(t).toISOString();
  }
  return null;
}

/** Whether every character of the job may go to the cheaper renderer, and why (E1-E4 above). Server-side only. */
export async function pictureEligibility(sb: SupabaseClient, deps: Deps, job: { user_id?: string; options?: any }):
  Promise<{ eligible: boolean; reason: string; refs: Array<{ ref: string; verdict: string }> }> {
  const { presets, assets } = characterRefs(job.options ?? {});
  const refs: Array<{ ref: string; verdict: string }> = presets.map((p) => ({ ref: `preset:${p}`, verdict: "library" }));
  const done = () => { const bad = refs.find((r) => !ELIGIBLE.has(r.verdict)); return { eligible: refs.length > 0 && !bad, reason: bad ? bad.verdict : [...new Set(refs.map((r) => r.verdict))].sort().join("+") || "no_character", refs }; };
  if (!assets.length) return done();
  if (!assets.every((id) => UUID.test(id))) { refs.push({ ref: "asset:?", verdict: "missing" }); return done(); }
  const now = (deps.now ?? Date.now)();
  let rows: any[] = [], approvals: any[] = [], verdicts: any[] = [];
  try {
    const [as, ap, vd] = await Promise.all([
      sb.from("studio_assets").select("id,object_key,sha256,bytes,status").in("id", assets).eq("user_id", job.user_id as string),
      sb.from("studio_likeness_approvals").select("asset_id,object_key,sha256,bytes,revoked_at,expires_at").in("asset_id", assets).is("revoked_at", null),
      sb.from("studio_character_verdicts").select("asset_id,sig,check_version,kind").in("asset_id", assets),
    ]);
    if (as.error || ap.error) throw as.error ?? ap.error;
    rows = as.data ?? []; approvals = ap.data ?? []; verdicts = vd.error ? [] : vd.data ?? []; // no verdict table yet: everything is looked at
  } catch { for (const id of assets) refs.push({ ref: `asset:${id}`, verdict: "check_failed" }); return done(); }
  for (const id of assets) {
    const a = rows.find((x) => x.id === id), ref = `asset:${id}`;
    if (!a || a.status !== "ready") { refs.push({ ref, verdict: "missing" }); continue; }
    if (approvals.some((p) => p.asset_id === id && approvalLive(p, a, now))) { refs.push({ ref, verdict: "approved" }); continue; }
    const sig = fileSig(a), v = verdicts.find((x) => x.asset_id === id && x.sig === sig);
    if (v && (v.kind === "text_made_pass" || v.kind === "text_made_fail") && v.check_version === PROMPT_SCREEN_VERSION) { refs.push({ ref, verdict: v.kind === "text_made_pass" ? "text_made" : "text_made_real_person" }); continue; }
    if (v && (v.kind === "not_human" || v.kind === "realistic_human") && v.check_version === LIKENESS_CHECK_VERSION) { refs.push({ ref, verdict: v.kind }); continue; }
    // not looked at yet (or a different file, or an older check): look now and keep the answer
    const signed = await sb.storage.from("studio-uploads").createSignedUrl(a.object_key, 900).catch(() => null);
    if (!signed?.data?.signedUrl) { refs.push({ ref, verdict: "check_failed" }); continue; }
    const c = await likenessCheck(deps, [signed.data.signedUrl], job.user_id);
    if (c.failed) { refs.push({ ref, verdict: "check_failed" }); continue; }
    const kind = c.blocked ? "realistic_human" : "not_human";
    refs.push({ ref, verdict: kind });
    await keepVerdict(sb, { asset_id: id, user_id: job.user_id as string, sig, check_version: LIKENESS_CHECK_VERSION, kind, reason: c.reason });
  }
  return done();
}

/** Best effort: a verdict that cannot be kept is simply decided again next time. */
export async function keepVerdict(sb: SupabaseClient, v: { asset_id: string; user_id: string; sig: string; check_version: number; kind: string; reason?: string }) {
  try { await sb.from("studio_character_verdicts").upsert({ ...v, reason: scrubText(v.reason, 200), updated_at: new Date().toISOString() }, { onConflict: "asset_id" }); } catch { /* next time */ }
}

const SCREEN_SCHEMA = { type: "object", additionalProperties: false, required: ["real_person", "reason"], properties: { real_person: { type: "boolean" }, reason: { type: "string" } } };
const SCREEN_PROMPT = `Below is the description someone typed to have a character picture drawn. Does it name or point to a REAL,
identifiable person? true: a real person's name or nickname; a title or role held by one real person (a president, a
team's star, a company's founder); "looks like", "as", "in the style of" a real person; a description built to copy a real
person. false: made-up people, generic types and roles ("a chef", "a tall man with a beard"), fictional characters' own
names. When unsure, answer true. One-line reason.
Description: `;
/** E3 at creation: a character drawn from words only, with the screen's own one-line reason (kept on the verdict for the
 *  routing report). null when the screen could not run (nothing is kept; E4 decides later). */
export async function screenCharacterPrompt(deps: Deps, prompt: string, userId?: string): Promise<{ verdict: "pass" | "fail"; reason: string } | null> {
  const env = deps.env ?? process.env;
  try {
    const out = await claudeJson(deps as any, { model: env.STUDIO_SWAP_FAL_CHECK_MODEL || "claude-haiku-5-5", max_tokens: 200,
      output_config: { effort: "low", format: { type: "json_schema", schema: SCREEN_SCHEMA } },
      messages: [{ role: "user", content: [{ type: "text", text: SCREEN_PROMPT + JSON.stringify(String(prompt).slice(0, 1500)) }] }] }, "character_prompt_screen", userId);
    return typeof out?.real_person === "boolean" ? { verdict: out.real_person ? "fail" : "pass", reason: String(out?.reason ?? "").trim().slice(0, 200) } : null;
  } catch { return null; }
}

/** The owner's approvals (admin only, 404 for anyone else; the panel's "Approved characters" section). Every approval
 *  must name its documented authorization (authorization_ref: a signed release, its reference or where it is kept).
 *  GET  /api/studio/admin/likeness?status=live|revoked|all&q=   approvals and their history, newest first
 *  GET  /api/studio/admin/likeness/pictures?q=<email | user id | picture id>   a person's pictures and their status
 *  POST /api/studio/admin/likeness { asset_ids (or asset_id), authorization_ref, note?, expires_at? }   approve one or
 *       several pictures in one action, each pinned to its own file (replaces a picture's live approval)
 *  DELETE /api/studio/admin/likeness/:asset_id   revoke */
export function registerLikenessApprovals(app: Express, sbFn: () => SupabaseClient, deps: { env?: Env } = {}) {
  const env = deps.env ?? process.env;
  const guard = async (req: any, res: any) => { res.setHeader("Cache-Control", "private, no-store"); const sb = sbFn(); return (await isStudioAdmin(req, sb, env)) ? sb : (res.status(404).json({ error: "not_found" }), null); };
  const who = (req: any) => String((req.auth as any)?.email ?? "admin");
  const oops = (res: any, what: string) => (e: any) => { console.log(`[admin] likeness ${what}: ${String(e?.message ?? e).slice(0, 200)}`); res.status(500).json({ error: "admin_failed" }); };
  const email = async (sb: SupabaseClient, id: string) => { try { const r = await (sb as any).auth.admin.getUserById(id); return r?.data?.user?.email ?? null; } catch { return null; } };
  const thumb = async (sb: SupabaseClient, key: string | null) => { if (!key) return null; const s = await sb.storage.from("studio-uploads").createSignedUrl(key, 3600).catch(() => null); return s?.data?.signedUrl ?? null; };
  const userByEmail = async (sb: SupabaseClient, mail: string) => {
    for (let page = 1; page <= 20; page++) { const r = await (sb as any).auth.admin.listUsers({ page, perPage: 1000 }); const users = r?.data?.users ?? [];
      const u = users.find((x: any) => String(x.email ?? "").toLowerCase() === mail); if (u) return u.id as string; if (users.length < 1000) return null; }
    return null;
  };
  app.get("/api/studio/admin/likeness", async (req, res) => {
    try { const sb = await guard(req, res); if (!sb) return;
      const status = String(req.query.status ?? "all"), q = String(req.query.q ?? "").trim().toLowerCase();
      let r: any = sb.from("studio_likeness_approvals").select("*");
      if (status === "live") r = r.is("revoked_at", null); else if (status === "revoked") r = r.not("revoked_at", "is", null);
      const got = await r.order("created_at", { ascending: false }).limit(500); if (got.error) throw got.error;
      const rows: any[] = got.data ?? [];
      const assets = rows.length ? await sb.from("studio_assets").select("id,name,object_key,sha256,bytes").in("id", [...new Set(rows.map((x) => x.asset_id))]) : { data: [] as any[] };
      const emails = new Map<string, string | null>(); for (const u of [...new Set(rows.map((x) => x.user_id))].slice(0, 100)) emails.set(u, await email(sb, u));
      const out = [];
      for (const x of rows) { const a = (assets.data ?? []).find((y: any) => y.id === x.asset_id);
        const changed = !!a && (a.object_key !== x.object_key || (a.sha256 ?? null) !== (x.sha256 ?? null) || Number(a.bytes ?? -1) !== Number(x.bytes ?? -1));
        const expired = !!x.expires_at && Date.parse(x.expires_at) <= Date.now();
        const row = { ...x, name: a?.name ?? null, email: emails.get(x.user_id) ?? null, state: x.revoked_at ? "revoked" : !a ? "deleted" : changed ? "picture_changed" : expired ? "expired" : "approved", thumb: x.revoked_at ? null : await thumb(sb, a?.object_key ?? null) };
        if (!q || [row.name, row.email, row.asset_id, row.user_id, row.authorization_ref, row.note, row.approved_by].some((v) => String(v ?? "").toLowerCase().includes(q))) out.push(row); }
      res.json({ approvals: out });
    } catch (e: any) { oops(res, "list")(e); }
  });
  app.get("/api/studio/admin/likeness/pictures", async (req, res) => {
    try { const sb = await guard(req, res); if (!sb) return;
      const q = String(req.query.q ?? "").trim().toLowerCase(); if (!q) return res.status(400).json({ error: "q" });
      let user: string | null = null;
      if (UUID.test(q)) { const a = await sb.from("studio_assets").select("user_id").eq("id", q).maybeSingle(); user = a.data?.user_id ?? q; }
      else if (q.includes("@")) user = await userByEmail(sb, q);
      if (!user) return res.json({ user: null, pictures: [] });
      const imgs = await sb.from("studio_assets").select("id,name,object_key,sha256,bytes,created_at,probe").eq("user_id", user).eq("kind", "image").eq("status", "ready").order("created_at", { ascending: false }).limit(60);
      if (imgs.error) throw imgs.error;
      const ids = (imgs.data ?? []).map((a: any) => a.id);
      const ap = ids.length ? await sb.from("studio_likeness_approvals").select("*").in("asset_id", ids).order("created_at", { ascending: false }) : { data: [] as any[] };
      const pictures = [];
      for (const a of imgs.data ?? []) { const hist = (ap.data ?? []).filter((x: any) => x.asset_id === a.id), live = hist.find((x: any) => !x.revoked_at);
        const same = !!live && live.object_key === a.object_key && (live.sha256 ?? null) === (a.sha256 ?? null) && Number(live.bytes ?? -1) === Number(a.bytes ?? -1);
        const expired = !!live?.expires_at && Date.parse(live.expires_at) <= Date.now();
        pictures.push({ asset_id: a.id, name: a.name, created_at: a.created_at, character: !!a.probe?.character, thumb: await thumb(sb, a.object_key), state: !live ? "none" : !same ? "picture_changed" : expired ? "expired" : "approved", approval: live ?? null, history: hist }); }
      res.json({ user: { id: user, email: await email(sb, user) }, pictures });
    } catch (e: any) { oops(res, "pictures")(e); }
  });
  app.post("/api/studio/admin/likeness", async (req, res) => {
    try { const sb = await guard(req, res); if (!sb) return;
      const ids: string[] = [...new Set<string>((Array.isArray(req.body?.asset_ids) ? req.body.asset_ids : [req.body?.asset_id]).map((x: any) => String(x ?? "")))];
      if (!ids.length || ids.length > 50 || !ids.every((id) => UUID.test(id))) return res.status(400).json({ error: "asset_ids", message: "One to 50 picture ids." });
      const ref = String(req.body?.authorization_ref ?? "").trim(); if (ref.length < 8) return res.status(400).json({ error: "authorization_ref", message: "Name the documented authorization (a signed release, its reference or where it is kept)." });
      const rawExp = req.body?.expires_at; let expires_at: string | null = null;
      if (rawExp != null && rawExp !== "") {
        // a calendar day (the admin form) runs through the end of that day in Los Angeles; a full timestamp is kept as sent
        const raw = String(rawExp).trim(), day = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? endOfDayLA(raw) : null;
        const t = day ? Date.parse(day) : /^\d{4}-\d{2}-\d{2}$/.test(raw) ? NaN : Date.parse(raw);
        if (!Number.isFinite(t) || t <= Date.now()) return res.status(400).json({ error: "expires_at", message: "An end date of today or later, or none." });
        expires_at = new Date(t).toISOString();
      }
      const as = await sb.from("studio_assets").select("id,user_id,object_key,sha256,bytes,kind,status").in("id", ids);
      if (as.error) throw as.error;
      const bad = ids.filter((id) => { const a = (as.data ?? []).find((x: any) => x.id === id); return !a || a.kind !== "image" || a.status !== "ready"; });
      if (bad.length) return res.status(404).json({ error: "not_an_image", asset_ids: bad });
      const at = new Date().toISOString(), note = String(req.body?.note ?? "").trim().slice(0, 500) || null, approvals: any[] = [];
      for (const a of as.data ?? []) {
        await sb.from("studio_likeness_approvals").update({ revoked_at: at, revoked_by: `${who(req)} (re-approved)` }).eq("asset_id", a.id).is("revoked_at", null);
        const r = await sb.from("studio_likeness_approvals").insert({ asset_id: a.id, user_id: a.user_id, object_key: a.object_key, sha256: a.sha256 ?? null, bytes: a.bytes ?? null,
          approved_by: who(req), authorization_ref: ref.slice(0, 500), note, expires_at }).select("*").maybeSingle();
        if (r.error) throw r.error; approvals.push(r.data);
      }
      console.log(`[admin] likeness approved ${JSON.stringify({ assets: ids.length, by: who(req), expires_at })}`); res.json({ approvals, approval: approvals[0] ?? null });
    } catch (e: any) { oops(res, "approve")(e); }
  });
  app.delete("/api/studio/admin/likeness/:asset_id", async (req, res) => {
    try { const sb = await guard(req, res); if (!sb) return;
      const id = String(req.params.asset_id ?? ""); if (!UUID.test(id)) return res.status(400).json({ error: "asset_id" });
      const r = await sb.from("studio_likeness_approvals").update({ revoked_at: new Date().toISOString(), revoked_by: who(req) }).eq("asset_id", id).is("revoked_at", null).select("id");
      if (r.error) throw r.error; console.log(`[admin] likeness revoked ${JSON.stringify({ asset: id, by: who(req), rows: (r.data ?? []).length })}`); res.json({ revoked: (r.data ?? []).length });
    } catch (e: any) { oops(res, "revoke")(e); }
  });
}
