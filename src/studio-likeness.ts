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

/** The owner's approvals (admin only, 404 for anyone else): list, approve a picture, revoke it. */
export function registerLikenessApprovals(app: Express, sbFn: () => SupabaseClient, deps: { env?: Env } = {}) {
  const env = deps.env ?? process.env;
  const guard = async (req: any, res: any) => { res.setHeader("Cache-Control", "private, no-store"); const sb = sbFn(); return (await isStudioAdmin(req, sb, env)) ? sb : (res.status(404).json({ error: "not_found" }), null); };
  const who = (req: any) => String((req.auth as any)?.email ?? "admin");
  app.get("/api/studio/admin/likeness", async (req, res) => {
    try { const sb = await guard(req, res); if (!sb) return;
      const r = await sb.from("studio_likeness_approvals").select("*").is("revoked_at", null).order("created_at", { ascending: false }).limit(500);
      if (r.error) throw r.error; res.json({ approvals: r.data ?? [] });
    } catch (e: any) { console.log(`[admin] likeness list: ${String(e?.message ?? e).slice(0, 200)}`); res.status(500).json({ error: "admin_failed" }); }
  });
  app.post("/api/studio/admin/likeness", async (req, res) => {
    try { const sb = await guard(req, res); if (!sb) return;
      const id = String(req.body?.asset_id ?? ""); if (!UUID.test(id)) return res.status(400).json({ error: "asset_id" });
      const a = await sb.from("studio_assets").select("id,user_id,object_key,sha256,bytes,kind,status").eq("id", id).maybeSingle();
      if (a.error) throw a.error;
      if (!a.data || a.data.kind !== "image" || a.data.status !== "ready") return res.status(404).json({ error: "not_an_image" });
      await sb.from("studio_likeness_approvals").update({ revoked_at: new Date().toISOString(), revoked_by: `${who(req)} (re-approved)` }).eq("asset_id", id).is("revoked_at", null);
      const r = await sb.from("studio_likeness_approvals").insert({ asset_id: id, user_id: a.data.user_id, object_key: a.data.object_key, sha256: a.data.sha256 ?? null, bytes: a.data.bytes ?? null,
        approved_by: who(req), note: String(req.body?.note ?? "").slice(0, 500) || null }).select("*").maybeSingle();
      if (r.error) throw r.error; console.log(`[admin] likeness approved ${JSON.stringify({ asset: id, by: who(req) })}`); res.json({ approval: r.data });
    } catch (e: any) { console.log(`[admin] likeness approve: ${String(e?.message ?? e).slice(0, 200)}`); res.status(500).json({ error: "admin_failed" }); }
  });
  app.delete("/api/studio/admin/likeness/:asset_id", async (req, res) => {
    try { const sb = await guard(req, res); if (!sb) return;
      const id = String(req.params.asset_id ?? ""); if (!UUID.test(id)) return res.status(400).json({ error: "asset_id" });
      const r = await sb.from("studio_likeness_approvals").update({ revoked_at: new Date().toISOString(), revoked_by: who(req) }).eq("asset_id", id).is("revoked_at", null).select("id");
      if (r.error) throw r.error; console.log(`[admin] likeness revoked ${JSON.stringify({ asset: id, by: who(req), rows: (r.data ?? []).length })}`); res.json({ revoked: (r.data ?? []).length });
    } catch (e: any) { console.log(`[admin] likeness revoke: ${String(e?.message ?? e).slice(0, 200)}`); res.status(500).json({ error: "admin_failed" }); }
  });
}
