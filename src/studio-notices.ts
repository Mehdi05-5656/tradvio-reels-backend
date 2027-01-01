// Clone8 Studio notices: the emails a self-serve customer expects, sent once each.
//   1. Results are ready (or a job did not finish, with the refund). One email per batch: jobs that finish together,
//      or the steps of a chat run, arrive as one message once nothing of that person's is still rendering (or after
//      15 minutes, so a long queue never holds back finished work).
//   2. Credits are low: under 10% of the period's grant, once per period.
//   3. The plan renews in three days and unused credits expire, once per period end.
// Runs as a timer in the web service; every send is recorded in the row it concerns, so a restart repeats nothing.
// The person can turn these off (Account, or the one-click link in each email); receipts are separate and always sent.
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendMail, mailConfigured, renderEmail, unsubscribeUrl, type MailDeps } from "./studio-mail.js";
import { planById, jobLabel } from "./studio.js";

export type NoticeDeps = MailDeps & { now?: () => Date };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A batch is sent once its newest job has been final this long (so the next step of a chat run can start)... */
export const SETTLE_MS = 90_000;
/** ...and nothing of the person's is still rendering, or its oldest finished job has waited this long. */
export const MAX_HOLD_MS = 15 * 60_000;

async function emailOf(sb: SupabaseClient, userId: string): Promise<string | null> {
  const admin = (sb as any).auth?.admin;
  if (!admin?.getUserById) return null;
  const r = await admin.getUserById(userId);
  const email = r?.data?.user?.email;
  return typeof email === "string" ? email : null;
}
const dashboard = (env: Record<string, string | undefined>) => (env.DASHBOARD_URL || "https://app.clone8.io").replace(/\/+$/, "");
const n = (x: number) => new Intl.NumberFormat("en-US").format(Math.round(x));
const longDate = (d: string | number | Date) => new Date(d).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

/** What one finished job is called in a sentence ("Your Swap", "Your 12 Blueprint copies"). */
const copiesOf = (job: any) => (Array.isArray(job.outputs) && job.outputs.length ? job.outputs.length : Number(job.options?.copies) || 0);
export function jobNoun(job: any): string {
  const o = job.options ?? {}, count = copiesOf(job);
  // anime films run as kage_motion jobs (Dec 21 2026: they were called "result")
  if (o.anime_episode) return o.anime_episode.toon ? "Toonshift" : "anime film";
  if (o.anime_refilm) return "new anime take"; if (o.anime_place) return "anime place"; if (o.anime_make) return "set of characters and places";
  if (o.cartoon_cast) return o.cartoon_cast.copy ? "character copy" : "character drawing";
  switch (job.tool) {
    case "blueprint": return `${count || ""} Blueprint ${count === 1 ? "copy" : "copies"}`.trim();
    case "blueprint_plus": return `${count || ""} Blueprint+ ${count === 1 ? "copy" : "copies"}`.trim();
    case "recast": return "Recast";
    case "swap": return "Swap";
    case "restyle": return "styled video";
    case "trend": return "Trend video";
    case "character": return "character";
    case "captions": { const m = Number(job.progress?.made_count ?? (Array.isArray(job.options?.items) ? job.options.items.length : 1)); return m === 1 ? "captioned video" : `${m} captioned videos`; }
    case "clips": { const m = Number(job.progress?.made_count ?? job.progress?.done ?? 0); return `${m || ""} ${m === 1 ? "clip" : "clips"}`.trim(); }
    case "instrument": return o.output === "image" ? "image" : o.output === "audio" ? "audio" : "video";
    default: return "result";
  }
}
const plural = (job: any) => ((job.tool === "blueprint" || job.tool === "blueprint_plus") && copiesOf(job) !== 1) || (job.tool === "captions" && Number(job.progress?.made_count ?? 1) > 1);

/** The email for one finished Clips run: how many clips, what was charged and what went back, a link to the run (where
 *  they can be scheduled to the person's socials). YouTube refusing the download asks for the file instead. */
export function clipsNotice(j: any, env: Record<string, string | undefined>, unsub: string | null): { subject: string; heading: string; paragraphs: string[]; button: { label: string; url: string }; footer: string[] } {
  const o = j.options ?? {}, p = j.progress ?? {};
  const title = String(o.source?.title ?? "your video").slice(0, 70);
  const url = `${dashboard(env)}/#studio/clips${o.collection_id ? `?id=${encodeURIComponent(o.collection_id)}` : ""}`;
  const reserved = Number(j.credits_reserved ?? 0), charged = Number(j.credits_charged ?? p.charged ?? 0);
  const back = Math.max(0, reserved - charged);
  const footer = ["You are getting this because you started a Clips run on Clone8 Studio. Runs keep going on our servers when you close the tab; this email tells you when yours is done."];
  // a run we made again for the person, on us, after theirs stopped on our side (options.house, set by the owner: Nov 25
  // 2026, a new customer's first Live Clips run): says what happened, that nothing was used, and where the clips are
  if (o.house && typeof o.house === "object") return houseNotice(j, title, url);
  // a remake or re-run on us (Nov 28 2026: the night's remakes of short and failed clipping runs went out with the
  // ordinary email, "you started a Clips run ... charged 0 credits", to people who had started nothing that night)
  if (o.via === "remake" || o.remake_of || o.rerun_of) return remakeNotice(j, title, url);
  if (j.status !== "done") return { subject: `Your clips from "${title}" did not finish`, heading: "Your clips did not finish", paragraphs: [`The run on "${title}" stopped before it made any clips, so nothing was charged: the ${n(reserved)} credits it held are back on your balance.`, "You can start it again from the Clips page. If it stops again, reply to this email and we will look at it with you."], button: { label: "Open Clips", url }, footer };
  if (p.outcome === "needs_file") return { subject: `One step left for your clips from "${title}"`, heading: "One step left", paragraphs: [`YouTube would not let our servers download "${title}". We read it anyway and picked ${n(Number(p.total) || 0)} moments.`, "Upload the same video file on the run's page and we will cut them right away. Choosing them is already paid; the clips are charged when they are cut."], button: { label: "Upload the video", url }, footer };
  const made = Number(p.made_count ?? p.done ?? 0), asked = Number(p.asked ?? o.count ?? 0);
  const word = (x: number) => `${n(x)} ${x === 1 ? "clip" : "clips"}`;
  const paragraphs = [`${word(made)} from "${title}" ${made === 1 ? "is" : "are"} in your library, best first, ready for TikTok, Reels and Shorts.`];
  if (p.outcome === "fewer" && asked > made) paragraphs.push(`You asked for ${n(asked)}; the video had ${word(made)} strong enough to post, so that is what we made.`);
  if (p.outcome === "partial") paragraphs.push("The run stopped before it finished the rest.");
  paragraphs.push(`Charged: ${n(charged)} credits.${back ? ` The other ${n(back)} credits set aside for clips not made are back on your balance.` : ""}`);
  paragraphs.push("From the run's page you can post them or schedule them to your socials in one go.");
  return { subject: `Your ${word(made)} from "${title}" ${made === 1 ? "is" : "are"} ready`, heading: `Your ${word(made)} ${made === 1 ? "is" : "are"} ready`, paragraphs, button: { label: "See your clips", url }, footer };
}

/** The email for a run we made again on us after fixing problems on our side, whatever the first run came to (it
 *  failed, or made fewer clips than it could have). Never says it was started by the person, never mentions a charge. */
function remakeNotice(j: any, title: string, url: string): { subject: string; heading: string; paragraphs: string[]; button: { label: string; url: string }; footer: string[] } {
  const o = j.options ?? {}, p = j.progress ?? {};
  const footer = [`You are getting this because you ran Clips on "${title}" on Clone8, and we made that run again for you.`];
  const find = `To find them later: open Clone8, go to Library, then open "${title}".`;
  if (j.status !== "done") return { subject: `About your clips from "${title}"`, heading: "We tried your clips again", paragraphs: [`We fixed a few clipping problems on our side and tried your run on "${title}" again, on us. This time it could not make any clips from it.`, "Nothing was used from your balance. Reply to this email if you would like us to look at it with you."], button: { label: "Open Clone8", url }, footer };
  const made = Number(p.made_count ?? p.done ?? 0), asked = Number(p.asked ?? o.count ?? 0);
  const word = (x: number) => `${n(x)} ${x === 1 ? "clip" : "clips"}`;
  const paragraphs = [
    `We fixed a few clipping problems on our side, then made your run on "${title}" again for you, on us.`,
    `${word(made)} ${made === 1 ? "is" : "are"} in your library, best first, ready for TikTok, Reels and Shorts. No credits were used; anything you were charged for the first run stays as it was.`,
  ];
  if (p.outcome === "fewer" && asked > made) paragraphs.push(`You asked for ${n(asked)}; it had ${word(made)} strong enough to post, so that is what we made.`);
  paragraphs.push(find);
  return { subject: `Your ${word(made)} from "${title}" ${made === 1 ? "is" : "are"} ready (made again, on us)`, heading: `Your ${word(made)} ${made === 1 ? "is" : "are"} ready`, paragraphs, button: { label: "See your clips", url }, footer };
}

/** The email for a Clips run made again on us (options.house). The library is where the person finds it by hand. */
function houseNotice(j: any, title: string, url: string): { subject: string; heading: string; paragraphs: string[]; button: { label: string; url: string }; footer: string[] } {
  const o = j.options ?? {}, p = j.progress ?? {};
  const footer = [`You are getting this because your first Clips run on "${title}" did not finish, and we made it again for you.`];
  const find = `To find them later: open Clone8, go to Library, then open "${title}".`;
  if (j.status !== "done") return { subject: `About your clips from "${title}"`, heading: "We tried your clips again", paragraphs: [`Your first run on "${title}" stopped before it made any clips. We ran it again on our side, and it still could not make any.`, "Nothing was used from your balance. Reply to this email and we will sort it out with you."], button: { label: "Open Clone8", url }, footer };
  const made = Number(p.made_count ?? p.done ?? 0), asked = Number(p.asked ?? o.count ?? 0);
  const word = (x: number) => `${n(x)} ${x === 1 ? "clip" : "clips"}`;
  const paragraphs = [
    `Your first run on "${title}" stopped before it made any clips. That was a problem on our side, and it is fixed now.`,
    `We made the same clips again for you, on us: ${word(made)} ${made === 1 ? "is" : "are"} in your library, best first, ready for TikTok, Reels and Shorts. No credits were used, and the credits from the first try are back on your balance.`,
  ];
  if (p.outcome === "fewer" && asked > made) paragraphs.push(`You asked for ${n(asked)}; that part of the stream had ${word(made)} strong enough to post, so that is what we made.`);
  paragraphs.push(find);
  return { subject: `Your ${word(made)} from "${title}" ${made === 1 ? "is" : "are"} ready`, heading: `Your ${word(made)} ${made === 1 ? "is" : "are"} ready`, paragraphs, button: { label: "See your clips", url }, footer };
}

/** Why an anime film or drawing stopped, in a sentence (owner, Dec 21 2026: the person must know a generation failed,
 *  and why; the audit found the email said only "did not finish"). The page says more (studio-anime-order.ts filmWhy). */
export function failedWhy(job: any): string | null {
  const o = job.options ?? {}, code = String(job.error_code ?? "");
  if (job.tool === "instrument" && typeof job.progress?.why === "string" && job.progress.why) return job.progress.why;
  if (o.anime_refilm) return code === "anime_engine_refused" ? "Kling, the video engine, refused these shots. Nothing was charged and your film is as it was. Say it another way and film it again."
    : code === "anime_engine_busy" || code === "anime_engine_timeout" ? "Kling, the video engine, was too busy. Nothing was charged. Film it again in a few minutes; it usually goes through."
    : code === "anime_refilm_gone" ? "The film's own footage is not kept any more, so new shots cannot be fitted into it. Nothing was charged and your film is as it was. You can still cut it, or make it again."
    : "It stopped on our side, and we have been told. Nothing was charged and your film is as it was.";
  if (o.anime_make) return "None of the characters and places could be made. Nothing was charged. Each one says why on its card.";
  if (o.anime_place) return "The painting engine did not finish these settings. Nothing was charged. Try once more, or say it in other words.";
  if (o.anime_episode) return code === "anime_engine_refused" ? "Kling, the video engine, refused part of it: its check blocks some scenes and characters owned by other studios. That is Kling's rule, not a fault in your film."
    : code === "anime_engine_busy" || code === "anime_engine_timeout" ? "Kling, the video engine, was too busy to finish it in time. Make it again in a few minutes; it usually goes through."
    : "It stopped on our side, and we have been told.";
  if (o.cartoon_cast) return code === "fan_refused" || code === "recast_nsfw" ? "The drawing engines refused this character; it happens with some famous ones. Open it for an original version with the same energy."
    : "The drawing did not finish.";
  return null;
}

/** The email for a batch of one person's finished jobs. Exported so the words are tested. */
export function jobsNotice(jobs: any[], env: Record<string, string | undefined>, userId?: string): { subject: string; text: string; html: string; unsubscribeUrl: string | null } {
  if (jobs.length === 1 && jobs[0].tool === "clips") {
    const unsub = userId ? unsubscribeUrl(userId, env) : null;
    const m = clipsNotice(jobs[0], env, unsub);
    const body = renderEmail({ preheader: m.paragraphs[0], heading: m.heading, paragraphs: m.paragraphs, button: m.button, footer: m.footer, unsubscribeUrl: unsub });
    return { subject: m.subject, ...body, unsubscribeUrl: unsub };
  }
  const done = jobs.filter((j) => j.status === "done"), failed = jobs.filter((j) => j.status !== "done");
  const library = `${dashboard(env)}/#studio/library`;
  const unsub = userId ? unsubscribeUrl(userId, env) : null;
  const refunded = failed.reduce((a, j) => a + Number(j.credits_reserved ?? 0), 0);
  let subject: string, heading: string, paragraphs: string[];
  if (jobs.length === 1 && done.length === 1) {
    const noun = jobNoun(done[0]);
    subject = `Your ${noun} ${plural(done[0]) ? "are" : "is"} ready`;
    heading = subject;
    paragraphs = [`${jobLabel(done[0])} finished rendering. It is in your library, ready to watch and download.`];
  } else if (jobs.length === 1) {
    const noun = jobNoun(failed[0]);
    subject = `Your ${noun} did not finish`;
    heading = subject;
    const why = failedWhy(failed[0]);
    paragraphs = [`${jobLabel(failed[0])} stopped before it was done, so nothing was charged: the ${n(refunded)} credits it held are back on your balance.${why ? ` ${why}` : ""}`, `You can run it again from the same page. If it stops again, reply to this email and we will look at the file with you.`];
  } else if (!failed.length) {
    subject = `${done.length} results are ready`;
    heading = `${done.length} results are ready`;
    paragraphs = ["Everything you started has finished rendering. It is all in your library, ready to watch and download."];
  } else {
    subject = done.length ? `${done.length} ready, ${failed.length} did not finish` : `${failed.length} jobs did not finish`;
    heading = subject;
    paragraphs = [...(done.length ? ["The finished ones are in your library, ready to watch and download."] : []), `What did not finish was not charged: ${n(refunded)} credits are back on your balance.`];
  }
  const rows = jobs.length > 1 ? jobs.slice(0, 12).map((j) => ({ label: jobLabel(j), value: j.status === "done" ? "Ready" : "Not finished, refunded" })) : undefined;
  const footer = [`Files stay in your library for 30 days.`, `You are getting this because you started this on Clone8 Studio. You can keep working or close the tab while things render; this email tells you when they are done.`];
  const body = renderEmail({ preheader: paragraphs[0], heading, paragraphs, rows, button: { label: done.length ? "Open your library" : "Open Clone8 Studio", url: done.length ? library : `${dashboard(env)}/#studio` }, footer, unsubscribeUrl: unsub });
  return { subject, ...body, unsubscribeUrl: unsub };
}

/** Kept for callers of the single-job form. */
export function jobNotice(job: any, env: Record<string, string | undefined>): { subject: string; text: string } {
  const m = jobsNotice([job], env);
  return { subject: m.subject, text: m.text };
}

export async function noticesTick(sb: SupabaseClient, deps: NoticeDeps = {}): Promise<{ jobs: number; low: number; renewals: number; skipped: number }> {
  const env = deps.env ?? process.env, log = deps.log ?? (() => undefined), now = deps.now?.() ?? new Date();
  const out = { jobs: 0, low: 0, renewals: 0, skipped: 0 };
  // 1. Finished jobs, one email per person per batch.
  const jobs = await sb.rpc("studio_jobs_to_notify", { p_limit: 200 });
  if (jobs.error) throw jobs.error;
  const byUser = new Map<string, any[]>();
  for (const job of (jobs.data ?? []) as any[]) { if (UUID_RE.test(job.user_id)) byUser.set(job.user_id, [...(byUser.get(job.user_id) ?? []), job]); }
  for (const [userId, batch] of byUser) {
    const times = batch.map((j) => Date.parse(j.finished_at ?? "") || now.getTime());
    const newest = Math.max(...times), oldest = Math.min(...times);
    if (now.getTime() - newest < SETTLE_MS && now.getTime() - oldest < MAX_HOLD_MS) continue; // the next step may be starting
    if (now.getTime() - oldest < MAX_HOLD_MS) {
      const live = await sb.from("studio_jobs").select("id").eq("user_id", userId).in("status", ["queued", "running"]).is("progress->hold", null).limit(1);
      if (live.error) throw live.error;
      if ((live.data ?? []).length) continue; // more is rendering: wait and send it all together
    }
    const cust = await sb.from("studio_customers").select("email_opt_out").eq("user_id", userId).maybeSingle();
    const to = cust.data?.email_opt_out ? null : await emailOf(sb, userId);
    if (to) {
      const m = jobsNotice(batch, env, userId);
      try { await sendMail({ to, subject: m.subject, text: m.text, html: m.html, unsubscribeUrl: m.unsubscribeUrl, kind: "jobs_done", userId }, deps); out.jobs += batch.length; }
      catch (e: any) { log(`[notices] jobs mail for ${userId} failed: ${String(e?.message ?? e).slice(0, 120)}`); continue; }
    } else out.skipped += batch.length;
    for (const job of batch) { const mark = await sb.rpc("studio_mark_notified", { p_job: job.id }); if (mark.error) throw mark.error; }
  }
  // 2 and 3. Active customers: low balance and upcoming renewal.
  const custs = await sb.from("studio_customers").select("user_id,plan_id,status,period_start,period_end,credits_per_period,cancel_at_period_end,email_opt_out,low_credits_notified_at,renewal_notified_for").in("status", ["active", "trialing"]).limit(2000);
  if (custs.error) throw custs.error;
  for (const c of (custs.data ?? []) as any[]) {
    if (c.email_opt_out || !c.credits_per_period) continue;
    const periodStart = c.period_start ? Date.parse(c.period_start) : 0, periodEnd = c.period_end ? Date.parse(c.period_end) : 0;
    const lowDue = !c.low_credits_notified_at || Date.parse(c.low_credits_notified_at) < periodStart;
    const renewalDue = periodEnd > 0 && periodEnd - now.getTime() <= 3 * 86400000 && periodEnd > now.getTime() && !c.cancel_at_period_end && (!c.renewal_notified_for || Date.parse(c.renewal_notified_for) !== periodEnd);
    if (!lowDue && !renewalDue) continue;
    const bal = await sb.rpc("studio_balance", { p_user: c.user_id });
    const balance = Number(bal.data ?? 0);
    const plan = planById(c.plan_id);
    const account = `${dashboard(env)}/#studio/account`, unsub = unsubscribeUrl(c.user_id, env);
    if (lowDue && balance < c.credits_per_period * 0.1) {
      const to = await emailOf(sb, c.user_id);
      if (to) {
        try {
          const subject = `${n(balance)} credits left`, kind = "low_credits";
          const body = renderEmail({ preheader: `Your ${plan?.name ?? ""} plan has ${n(balance)} credits left.`, heading: `${n(balance)} credits left`, paragraphs: [`Your ${plan?.name ?? ""} plan has ${n(balance)} credits left${c.period_end ? `; it renews on ${longDate(c.period_end)}` : ""}.`, "Your account page shows your balance and the ways to add more when you need it."], button: { label: "See your balance", url: account }, footer: ["You are getting this because your Clone8 Studio balance ran low."], unsubscribeUrl: unsub });
          await sendMail({ to, subject, ...body, unsubscribeUrl: unsub, kind, userId: c.user_id }, deps);
          out.low++;
        } catch (e: any) { log(`[notices] low-credits mail failed for ${c.user_id}: ${String(e?.message ?? e).slice(0, 120)}`); continue; }
      }
      const u = await sb.from("studio_customers").update({ low_credits_notified_at: now.toISOString() }).eq("user_id", c.user_id);
      if (u.error) throw u.error;
    }
    if (renewalDue) {
      const to = await emailOf(sb, c.user_id);
      if (to) {
        try {
          const subject = `Your plan renews on ${longDate(periodEnd)}`, kind = "renewal";
          const body = renderEmail({ preheader: `${n(c.credits_per_period)} new credits arrive on ${longDate(periodEnd)}.`, heading: subject, paragraphs: [`Your ${plan?.name ?? ""} plan renews on ${longDate(periodEnd)} with ${n(c.credits_per_period)} new credits.`, `You have ${n(balance)} credits left.`, "You can change or cancel the plan from your account page."], button: { label: "Open your account", url: account }, footer: ["You are getting this because your Clone8 Studio plan renews soon."], unsubscribeUrl: unsub });
          await sendMail({ to, subject, ...body, unsubscribeUrl: unsub, kind, userId: c.user_id }, deps);
          out.renewals++;
        } catch (e: any) { log(`[notices] renewal mail failed for ${c.user_id}: ${String(e?.message ?? e).slice(0, 120)}`); continue; }
      }
      const u = await sb.from("studio_customers").update({ renewal_notified_for: new Date(periodEnd).toISOString() }).eq("user_id", c.user_id);
      if (u.error) throw u.error;
    }
  }
  return out;
}

export function startNoticesLoop(sbFn: () => SupabaseClient, deps: NoticeDeps = {}, intervalMs = 60_000): NodeJS.Timeout | null {
  const env = deps.env ?? process.env;
  if (!mailConfigured(env)) return null;
  const log = deps.log ?? ((l: string) => console.log(l));
  const tick = () => noticesTick(sbFn(), { ...deps, log }).then((r) => { if (r.jobs || r.low || r.renewals) log(`[notices] ${JSON.stringify(r)}`); }).catch((e) => log(`[notices] tick failed: ${String(e?.message ?? e).slice(0, 200)}`));
  const t = setInterval(tick, intervalMs);
  setTimeout(tick, 15_000);
  return t;
}
