// A film waiting for its person: the film engine kept refusing someone else's character (Dec 24 2026,
// migrations/2026_12_24_anime_hold.sql; the worker's side is kage-motion worker/anime-hold.ts). The page asks who to use
// instead; an email goes to someone who left; after 24 hours without an answer the film stops on the same terms as "stop":
// they keep what was filmed and pay only for those seconds.
import type { SupabaseClient } from "@supabase/supabase-js";
import { renderEmail, sendMail, type MailDeps } from "./studio-mail.js";

const MIN = 60_000, HOUR = 60 * MIN, APP = "https://app.clone8.io";
/** How long a film waits, and how long before someone who has not answered is emailed (they may be on the page). */
export const HOLD_HOURS = 24, HOLD_MAIL_AFTER_MIN = 3;
export type HoldChoice = "own" | "another" | "stop";
export const HOLD_CHOICES: HoldChoice[] = ["own", "another", "stop"];

/** A waiting film's question, as the worker left it; null for everything else. */
export const holdOf = (j: any): any | null => (j?.status === "queued" && String(j?.progress?.parked ?? "false") === "true" && j.progress.hold && typeof j.progress.hold === "object" ? j.progress.hold : null);
export const holdUntil = (h: any): string => new Date((Date.parse(h?.asked_at) || Date.now()) + HOLD_HOURS * HOUR).toISOString();

/** For the page: who was refused, who we would use (signed pictures), and what each choice costs. */
export async function holdView(j: any, sign: (k?: string | null) => Promise<string | null>) {
  const h = holdOf(j); if (!h) return null; const num = (x: unknown) => Math.max(0, Number(x) || 0), mine = (k: unknown) => (String(k ?? "").startsWith(`${j.user_id ?? ""}/`) ? String(k) : null);
  return { n: Number(h.n), made_seconds: num(h.made_s), seconds: num(h.total_s), after_own: h.after_own === true, offer: h.offer === true, more: h.more === true, stop_credits: num(h.stop_credits), own_credits: num(h.own_credits), reserved: num(j.credits_reserved), until: holdUntil(h),
    who: await Promise.all((Array.isArray(h.who) ? h.who : []).slice(0, 6).map(async (w: any) => ({ id: String(w?.id ?? ""), name: String(w?.name ?? "").slice(0, 80), look: String(w?.look ?? "").slice(0, 400), url: await sign(mine(w?.pic)) }))) };
}

/** What the person is told when an answer cannot be taken. */
export const HOLD_REFUSALS: Record<string, { status: number; detail: string }> = {
  hold_answered: { status: 409, detail: "This was answered already. The film is carrying on." },
  hold_no_more: { status: 409, detail: "Those are all the designs we can draw for this film. Use one of them, or stop the film." },
  hold_no_offer: { status: 409, detail: "We could not draw a design for this film. You can stop it and keep what is filmed." },
  insufficient_credits: { status: 402, detail: "You don't have enough credits to film that part again. Add credits and choose again: the film waits for you." },
  member_limit_reached: { status: 402, detail: "This goes past your monthly limit on the team's credits. Ask the team's owner, or choose another way." },
  hold_choice_unknown: { status: 400, detail: "Choose one of: own, another, stop." },
};
export async function answerHold(sb: SupabaseClient, u: string, jobId: string, n: number, choice: HoldChoice): Promise<any> {
  const r = await sb.rpc("studio_hold_answer", { p_job: jobId, p_user: u, p_n: n, p_choice: choice }); if (r.error) throw r.error; return r.data;
}

/** A film its person has stopped, whose filmed part is still to be finished (back in the queue, or with a worker). */
export const stoppingOf = (j: any): boolean => ["queued", "running"].includes(j?.status) && j?.progress?.hold_answer?.choice === "stop";

/** Cancel a job that has not started. A film waiting for its person has: canceling it is their "stop", so its filmed
 *  seconds are finished, given and charged, never given back in full. Every cancel in the app goes through here.
 *  A second cancel changes nothing (Dec 25 2026: after a stop the film is a plain queued job until a worker takes it, so a
 *  second cancel, 2 s later, canceled the job itself, and the 22 s a customer had asked to keep were lost). */
export async function cancelJob(sb: SupabaseClient, u: string, jobId: string): Promise<{ data: any; error: any }> {
  const read = async (): Promise<any> => sb.from("studio_jobs").select("*").eq("id", jobId).eq("user_id", u).maybeSingle();
  const q = await read(); if (q?.error) return { data: null, error: q.error };
  if (stoppingOf(q?.data)) return { data: q.data, error: null };
  const h = holdOf(q?.data); if (!h) return (await sb.rpc("studio_cancel", { p_user: u, p_job: jobId })) as any;
  const r: any = await sb.rpc("studio_hold_answer", { p_job: jobId, p_user: u, p_n: Number(h.n), p_choice: "stop" });
  if (!r?.error || !/hold_answered/.test(String(r.error.message))) return r;
  // answered between the read and the stop: by the same stop (two taps, two tabs, the 24 hours), it is done; by another
  // answer, the film is carrying on and they are told so
  const now = await read(); return !now?.error && (stoppingOf(now?.data) || now?.data?.status === "canceled") ? { data: now.data, error: null } : r;
}

const list = (l: string[]) => (l.length > 1 ? `${l.slice(0, -1).join(", ")} and ${l[l.length - 1]}` : l[0] ?? "a famous character");
const cr = (n: number) => `${Math.max(0, n).toLocaleString("en-US")} credit${n === 1 ? "" : "s"}`;
/** The email. Pure. */
export function holdMail(j: any): { subject: string; text: string; html: string } {
  const h = j.progress.hold, a = j.options?.anime_episode ?? {}, who = list((h.who ?? []).map((w: any) => String(w.name)).filter(Boolean)), made = Math.round(Number(h.made_s) || 0), of = Math.round(Number(h.total_s) || 0);
  const page = a.toon || a.lead || a.real ? "toonshift" : a.copy ? "copy" : "anime", many = (h.who ?? []).length > 1, stop = Number(h.stop_credits) || 0, own = Number(h.own_credits) || 0;
  const items = [...(h.offer ? [{ title: `Use our character${many ? "s" : ""}.`, text: own ? `The part already filmed is filmed again with ${many ? "them" : "it"}: ${cr(own)} more.` : "No extra credits." }] : []), ...(h.more ? [{ title: "See another design.", text: "Free." }] : []),
    { title: "Stop here.", text: made ? `You keep the ${made} s that are filmed, for ${cr(stop)}. The other ${cr(Number(j.credits_reserved) - stop)} come back.` : "Nothing was filmed, so all your credits come back." }];
  return { subject: `Your film is waiting: Kling won't draw ${who}`, ...renderEmail({ preheader: "Choose how it goes on. Nothing changes until you do.", eyebrow: "Your film is waiting", heading: `Kling won't draw ${who}`,
    paragraphs: [`We tried several times to film "${String(a.title ?? "your film").slice(0, 90)}" with ${many ? "the characters" : "the character"} you asked for, and Kling, the video engine, kept refusing.${made ? ` ${made} of ${of} s are filmed.` : ""} We have not changed anything. It is your call:`],
    steps: { items }, button: { label: "Choose what happens", url: `${APP}/#studio/${page}` }, note: `With no answer in ${HOLD_HOURS} hours, the film stops${made ? " and you keep the part that is filmed" : " and your credits come back"}.` }) };
}

/** Every few minutes: one email a question to people who left, and the stop after 24 hours. Never throws. */
export async function holdTick(sb: SupabaseClient, deps: MailDeps & { now?: () => number } = {}): Promise<{ mailed: number; stopped: number }> {
  const log = deps.log ?? ((l: string) => console.log(l)), now = (deps.now ?? Date.now)(), out = { mailed: 0, stopped: 0 };
  try {
    const q: any = await sb.from("studio_jobs").select("id,user_id,status,options,progress,credits_reserved").eq("tool", "kage_motion").eq("status", "queued").eq("progress->>parked", "true").not("progress->hold", "is", null).limit(100);
    if (q.error) { log(`[anime-hold] read failed: ${q.error.message}`); return out; }
    for (const j of (q.data ?? []) as any[]) try {
      const h = holdOf(j), at = Date.parse(h?.asked_at); if (!h || !Number.isFinite(at)) continue;
      if (now - at >= HOLD_HOURS * HOUR) { const r = await sb.rpc("studio_hold_answer", { p_job: j.id, p_user: j.user_id, p_n: Number(h.n), p_choice: "stop" });
        if (r.error) { if (!/hold_answered/.test(r.error.message)) log(`[anime-hold] ${j.id} not stopped: ${r.error.message}`); } else { out.stopped++; log(`[anime-hold] ${j.id} stopped: no answer in ${HOLD_HOURS} hours`); } continue; }
      if (h.mailed_at || now - at < HOLD_MAIL_AFTER_MIN * MIN) continue;
      // marked first, so a mail that fails is not sent again and again; never on a film that was answered meanwhile
      const m: any = await sb.from("studio_jobs").update({ progress: { ...j.progress, hold: { ...h, mailed_at: new Date(now).toISOString() } } }).eq("id", j.id).eq("status", "queued").eq("progress->>parked", "true").eq("progress->hold->>n", String(h.n)).select("id");
      if (m.error || !(m.data ?? []).length) continue;
      const who: any = await (sb as any).auth.admin.getUserById(j.user_id).catch(() => null), to = who?.data?.user?.email; if (!to) continue;
      await sendMail({ to, ...holdMail(j), kind: "anime_hold", userId: j.user_id }, deps); out.mailed++; log(`[anime-hold] ${j.id} emailed`);
    } catch (e) { log(`[anime-hold] ${j.id}: ${String((e as Error)?.message ?? e).slice(0, 160)}`); }
  } catch (e) { log(`[anime-hold] tick failed: ${String((e as Error)?.message ?? e).slice(0, 200)}`); }
  return out;
}
export function startHoldWatch(sbFn: () => SupabaseClient, deps: MailDeps & { everyMs?: number } = {}): ReturnType<typeof setInterval> {
  const t = setInterval(() => { void holdTick(sbFn(), deps); }, deps.everyMs ?? 2 * MIN); t.unref?.(); return t;
}
