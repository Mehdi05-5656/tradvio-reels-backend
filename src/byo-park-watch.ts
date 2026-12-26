// Films written in the person's own Claude (the Clone8 connector) that are parked (Nov 29 2026,
// migrations/2026_11_29_byo_park.sql): the chat went quiet before writing the scene, so the worker handed the film back
// flagged instead of failing it. Every 15 minutes:
//   - each time a film is parked its person is emailed once (10 minutes later) and reminded once (after 3 days): the
//     script and narrator are ready, open the chat and say "continue" (any chat with the connector works too);
//   - a film parked for 7 days is failed and its credits go back (studio_expire_parked).
// The film itself comes back the moment the chat calls any scene tool (src/studio-byo.ts). Off with
// STUDIO_BYO_PARK_WATCH=off. Never throws.
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendMail, type MailDeps } from "./studio-mail.js";

const MIN = 60_000, DAY = 24 * 60 * MIN;
export const PARK_DAYS = 7;
const APP = "https://app.clone8.io";

type Parked = { id: string; user_id: string; options: any; progress: any; updated_at: string };

/** What a parked film's person should get now: the first note, the reminder, or nothing. Pure.
 *  Both count per wait, not per film: `nudged_at` and `reminded_at` stay on the film when its chat comes back
 *  (studio_unpark), so one sent before this wait began does not count (Dec 26 2026: a person came back, their chat
 *  stopped again, and the film waited with no new email). */
export function nudgeDue(j: Parked, now: number): "first" | "reminder" | null {
  const p = j.progress ?? {}; const at = Date.parse(p.parked_at ?? j.updated_at);
  if (!Number.isFinite(at)) return null;
  // sent during this wait; a mark that cannot be read counts as sent, so nobody is written to twice by mistake
  const sent = (v: unknown) => !!v && !(Date.parse(String(v)) < at);
  if (!sent(p.nudged_at)) return now - at >= 10 * MIN ? "first" : null;
  if (!sent(p.reminded_at) && now - at >= 3 * DAY) return "reminder";
  return null;
}

/** The email. Pure. */
export function nudgeMail(j: Parked, kind: "first" | "reminder", now: number): { subject: string; text: string } {
  const what = String(j.options?.story?.topic ?? j.options?.topic ?? "your story").trim().slice(0, 90);
  const at = Date.parse(j.progress?.parked_at ?? j.updated_at); const left = Math.max(1, Math.ceil((at + PARK_DAYS * DAY - now) / DAY));
  return {
    subject: kind === "first" ? "Your film is waiting for your Claude" : `Your film is still waiting (${left} day${left > 1 ? "s" : ""} left)`,
    text: `Your Signature film "${what}" has its script and narrator ready. Its 3D scene is written by your own Claude, in the chat where you asked for it, and that chat stopped before writing it.\n\nTo finish it, open that chat and say: continue\n\nAny chat with the Clone8 connector works too: say "carry on with my Clone8 film ${j.id}".\n\nNothing is lost while it waits. If it is not continued within ${left} day${left > 1 ? "s" : ""}, it is cancelled and its credits go back to you.\n\nYour films: ${APP}/#studio/library`,
  };
}

export async function parkTick(sb: SupabaseClient, deps: MailDeps & { now?: () => number } = {}): Promise<{ expired: number; mailed: number }> {
  const log = deps.log ?? ((l: string) => console.log(l)), now = (deps.now ?? Date.now)();
  let expired = 0, mailed = 0;
  try {
    const e = await sb.rpc("studio_expire_parked", { p_days: PARK_DAYS });
    if (e.error) { if (!/studio_expire_parked|does not exist|Could not find/i.test(e.error.message)) log(`[byo-park] expire failed: ${e.error.message}`); return { expired, mailed }; }
    expired = Number(e.data) || 0; if (expired) log(`[byo-park] ${expired} parked film(s) expired after ${PARK_DAYS} days, credits back`);
    const q = await sb.from("studio_jobs").select("id,user_id,options,progress,updated_at").eq("tool", "kage_motion").eq("status", "queued").eq("progress->>parked", "true").limit(50);
    if (q.error) { log(`[byo-park] read failed: ${q.error.message}`); return { expired, mailed }; }
    for (const j of (q.data ?? []) as Parked[]) {
      if (j.progress?.hold) continue; // (an anime film waiting for its person's choice has its own email: studio-anime-hold.ts)
      const due = nudgeDue(j, now); if (!due) continue;
      // marked first, so a mail that fails is not sent again every 15 minutes
      const mark = due === "first" ? { nudged_at: new Date(now).toISOString() } : { reminded_at: new Date(now).toISOString() };
      const u = await sb.from("studio_jobs").update({ progress: { ...(j.progress ?? {}), ...mark } }).eq("id", j.id).eq("status", "queued").eq("progress->>parked", "true").select("id");
      if (u.error || !(u.data ?? []).length) continue;
      const r: any = await (sb as any).auth.admin.getUserById(j.user_id).catch(() => null); const to = r?.data?.user?.email;
      if (!to) continue;
      const m = nudgeMail(j, due, now);
      try { await sendMail({ to, subject: m.subject, text: m.text, kind: `byo_parked_${due}`, userId: j.user_id }, deps); mailed++; log(`[byo-park] ${due} note sent for ${j.id}`); }
      catch (e2) { log(`[byo-park] note for ${j.id} not sent: ${String((e2 as Error)?.message ?? e2).slice(0, 160)}`); }
    }
  } catch (e) { log(`[byo-park] tick failed: ${String((e as Error)?.message ?? e).slice(0, 200)}`); }
  return { expired, mailed };
}

export function startByoParkWatch(sbFn: () => SupabaseClient, deps: MailDeps & { everyMs?: number } = {}): ReturnType<typeof setInterval> | null {
  const env = deps.env ?? process.env; if (env.STUDIO_BYO_PARK_WATCH === "off") return null;
  const t = setInterval(() => { void parkTick(sbFn(), deps); }, deps.everyMs ?? 15 * MIN); t.unref?.();
  // a first look 90 s after the server starts: deploys come often, and each one restarts the 15-minute clock (Nov 29
  // 2026: two deploys within 20 minutes kept a parked film's email from going out)
  const first = setTimeout(() => { void parkTick(sbFn(), deps); }, deps.everyMs ? Math.min(deps.everyMs, 90_000) : 90_000); first.unref?.();
  return t;
}
