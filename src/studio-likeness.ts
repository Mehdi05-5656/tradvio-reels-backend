// Characters that skip the cheaper swap renderer's realistic-human check (Dec 17 2026, owner: "support previously
// authorized human references through a database-backed admin approval system"; no user-facing step, no biometrics).
// - Clone8's own library (presets served by the dashboard, options.character): made by us, always eligible.
// - A person's own picture (a studio_assets image) an admin approved in studio_likeness_approvals. Revocable; void once
//   the picture's file changes (object_key / sha256 / bytes kept at approval must still match).
// Anything else goes through likenessCheck (studio-swap-fal.ts): not a realistic human -> the cheaper renderer; a realistic
// human -> Higgsfield as before. Any read error here counts as "not approved" (the check then runs).
import type { Express } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isStudioAdmin } from "./studio-admin-auth.js";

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

/** True when every character of the job is from the library or an admin-approved picture whose file has not changed. */
export async function likenessApproved(sb: SupabaseClient, job: { user_id?: string; options?: any }): Promise<boolean> {
  const { presets, assets } = characterRefs(job.options ?? {});
  if (!presets.length && !assets.length) return false;
  if (!assets.length) return true;
  if (!assets.every((id) => UUID.test(id))) return false;
  try {
    const [ap, as] = await Promise.all([
      sb.from("studio_likeness_approvals").select("asset_id,object_key,sha256,bytes").in("asset_id", assets).is("revoked_at", null),
      sb.from("studio_assets").select("id,object_key,sha256,bytes,status").in("id", assets).eq("user_id", job.user_id as string),
    ]);
    if (ap.error || as.error) return false;
    return assets.every((id) => {
      const a = (as.data ?? []).find((x: any) => x.id === id);
      return !!a && a.status === "ready" && (ap.data ?? []).some((p: any) => p.asset_id === id && p.object_key === a.object_key
        && (p.sha256 ?? null) === (a.sha256 ?? null) && Number(p.bytes ?? -1) === Number(a.bytes ?? -1));
    });
  } catch { return false; }
}

/** The owner's approvals (admin only, 404 for anyone else; the panel's "Approved characters" section). Every approval
 *  must name its documented authorization (authorization_ref: a signed release, its reference or where it is kept).
 *  GET  /api/studio/admin/likeness?status=live|revoked|all&q=   approvals and their history, newest first
 *  GET  /api/studio/admin/likeness/pictures?q=<email | user id | picture id>   a person's pictures and their status
 *  POST /api/studio/admin/likeness { asset_id, authorization_ref, note? }   approve (replaces a live approval)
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
        const row = { ...x, name: a?.name ?? null, email: emails.get(x.user_id) ?? null, state: x.revoked_at ? "revoked" : !a ? "deleted" : changed ? "picture_changed" : "approved", thumb: x.revoked_at ? null : await thumb(sb, a?.object_key ?? null) };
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
        const valid = !!live && live.object_key === a.object_key && (live.sha256 ?? null) === (a.sha256 ?? null) && Number(live.bytes ?? -1) === Number(a.bytes ?? -1);
        pictures.push({ asset_id: a.id, name: a.name, created_at: a.created_at, character: !!a.probe?.character, thumb: await thumb(sb, a.object_key), state: valid ? "approved" : live ? "picture_changed" : "none", approval: live ?? null, history: hist }); }
      res.json({ user: { id: user, email: await email(sb, user) }, pictures });
    } catch (e: any) { oops(res, "pictures")(e); }
  });
  app.post("/api/studio/admin/likeness", async (req, res) => {
    try { const sb = await guard(req, res); if (!sb) return;
      const id = String(req.body?.asset_id ?? ""); if (!UUID.test(id)) return res.status(400).json({ error: "asset_id" });
      const ref = String(req.body?.authorization_ref ?? "").trim(); if (ref.length < 8) return res.status(400).json({ error: "authorization_ref", message: "Name the documented authorization (a signed release, its reference or where it is kept)." });
      const a = await sb.from("studio_assets").select("id,user_id,object_key,sha256,bytes,kind,status").eq("id", id).maybeSingle();
      if (a.error) throw a.error;
      if (!a.data || a.data.kind !== "image" || a.data.status !== "ready") return res.status(404).json({ error: "not_an_image" });
      await sb.from("studio_likeness_approvals").update({ revoked_at: new Date().toISOString(), revoked_by: `${who(req)} (re-approved)` }).eq("asset_id", id).is("revoked_at", null);
      const r = await sb.from("studio_likeness_approvals").insert({ asset_id: id, user_id: a.data.user_id, object_key: a.data.object_key, sha256: a.data.sha256 ?? null, bytes: a.data.bytes ?? null,
        approved_by: who(req), authorization_ref: ref.slice(0, 500), note: String(req.body?.note ?? "").trim().slice(0, 500) || null }).select("*").maybeSingle();
      if (r.error) throw r.error; console.log(`[admin] likeness approved ${JSON.stringify({ asset: id, by: who(req) })}`); res.json({ approval: r.data });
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
