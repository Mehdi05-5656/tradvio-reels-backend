// The owner hears about every anime run that stops (Dec 24 2026: "if for some reason it does ... it alerts me").
// SEKAI, UTSUSHI (Copy it) and Toonshift. What was missing before:
//   - a run that stopped before any job existed (the script, a character's check, a drawing's design) answered the person
//     and was kept nowhere: `noteAnime` now keeps it in studio_failures, the table failure-watch.ts reads;
//   - the owner's own runs were left out of every alert: for anime they are not;
//   - a script lost in a server restart, a film waiting for its person and a film far slower than it should be fail
//     nothing, so nothing was said: `watchAnime` looks for them.
// The alert is a text to the owner's own linked chat (iMessage or Telegram, "Text Clone8") and an email, only for what needs
// someone to look (`animeTold`): the rest is kept in studio_failures. Off (the text only) with STUDIO_ANIME_ALERT_TEXT=off. Nothing here ever throws.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { FailureRow, Who } from "./failure-watch.js";
import type { MailDeps } from "./studio-mail.js";
import { ownerAlert } from "./vendor-alerts.js";
import { OWNER_ID } from "./owner-id.js";

type Env = Record<string, string | undefined>;
const MIN = 60_000, HOUR = 60 * MIN;
const one = (s: unknown, n: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/** Whether an answer stopped someone: our side (5xx), a refusal (422) or a limit (429). A wrong field, a plan or credits
 *  needed, the famous-character notice and a tool not open yet are the page working as meant. */
export const stoppedSomeone = (e: { code: string; status: number }) => e.code !== "tool_not_open" && (e.status >= 500 || e.status === 422 || e.status === 429);

/** Keep a stop that has no job (nothing else would). Fire and forget. */
export function noteAnime(sbFn: () => SupabaseClient, f: { code: string; stage: string; user_id: string | null; detail: string }, log: (l: string) => void = console.log): void {
  void (async () => { const r: any = await sbFn().from("studio_failures").insert({ kind: "failed", tool: "anime", code: f.code, stage: f.stage, user_id: f.user_id, detail: one(f.detail, 900) });
    if (r?.error) log(`[anime-watch] not kept: ${one(r.error.message, 160)}`); })().catch((e) => log(`[anime-watch] not kept: ${one(e?.message ?? e, 160)}`));
}

/** The same for a film or a drawing that could not be priced or started: those go through the jobs routes every tool uses. */
export function noteAnimeOrder(sbFn: () => SupabaseClient, user_id: string, body: any, status: number, e: any, step: "price" | "start"): void {
  const o = body?.options; if (!o?.anime_episode && !o?.anime_place && !o?.anime_make && o?.cartoon_cast?.studio !== "anime") return;
  // (a price is asked for again and again while someone chooses: only our own trouble counts there)
  if (step === "price" ? status < 500 : !stoppedSomeone({ code: String(e?.code ?? ""), status })) return;
  noteAnime(sbFn, { code: "anime_not_started", stage: step, user_id, detail: `${o.anime_episode ? "a film" : o.anime_place ? "a place" : o.anime_make ? "a project's characters and places" : "a drawing"} could not be ${step === "price" ? "priced" : "started"}: ${one(e?.message ?? e, 600)}` });
}

// ---------------------------------------------------------------------------------------------------
// What fails nothing and still leaves the person waiting. Kept with kind "retry" (not a failure, no refund).
// ---------------------------------------------------------------------------------------------------
export const WATCHED = { script: "anime_script_stuck", waiting: "anime_waiting", slow: "anime_film_slow" } as const;
const WATCHED_CODES = new Set<string>(Object.values(WATCHED));
/** A script not back after this long is stuck or lost (a 5-minute film's takes 2 to 4 minutes, rewritten once 8). */
export const SCRIPT_STUCK_MS = 10 * MIN;
/** How long a film may take before it is worth a look: about 5 minutes a ten-second part, with half as much again. */
export const filmLimitMs = (seconds: number) => (30 + Math.ceil(Math.max(10, seconds) / 10) * 8) * MIN;

export async function watchAnime(sb: SupabaseClient, o: { now: number; log: (l: string) => void }): Promise<number> {
  let kept = 0;
  const keep = async (row: { code: string; stage: string; job_id?: string | null; user_id: string | null; detail: string }, mark: string) => {
    // once each: the mark (the job and question, or the script) is in the words
    let q: any = sb.from("studio_failures").select("id,detail").eq("code", row.code).gte("at", new Date(o.now - 3 * 24 * HOUR).toISOString());
    q = await (row.job_id ? q.eq("job_id", row.job_id) : row.user_id ? q.eq("user_id", row.user_id) : q);
    if (q.error || ((q.data ?? []) as any[]).some((x) => String(x.detail).includes(mark))) return;
    const r: any = await sb.from("studio_failures").insert({ kind: "retry", tool: "anime", job_id: null, ...row, detail: `${row.detail} [${mark}]` });
    if (r?.error) o.log(`[anime-watch] ${row.code} not kept: ${one(r.error.message, 160)}`); else kept++;
  };
  try {
    const ev: any = await sb.from("studio_events").select("user_id,props,created_at").eq("kind", "vendor").eq("name", "anime_script").gte("created_at", new Date(o.now - 2 * HOUR).toISOString()).limit(1000);
    const rows = (ev?.data ?? []) as any[], ended = new Set(rows.filter((r) => r.props?.phase === "end").map((r) => String(r.props.id)));
    for (const r of rows) if (r.props?.phase === "start" && !ended.has(String(r.props.id)) && o.now - Date.parse(r.created_at) >= SCRIPT_STUCK_MS)
      await keep({ code: WATCHED.script, stage: "script", user_id: r.user_id ?? null, detail: `a script begun ${new Date(r.created_at).toISOString()} has not come back after ${Math.round(SCRIPT_STUCK_MS / MIN)} minutes: the server restarted while it was written, or its writer is stuck` }, `script ${r.props.id}`);
  } catch (e: any) { o.log(`[anime-watch] scripts not read: ${one(e?.message ?? e, 160)}`); }
  try {
    const q: any = await sb.from("studio_jobs").select("id,user_id,status,options,progress,started_at").eq("tool", "kage_motion").in("status", ["queued", "running"]).not("options->anime_episode", "is", null).limit(200);
    const again: any = await sb.from("studio_jobs").select("id,user_id,status,options,progress,started_at").eq("tool", "kage_motion").eq("status", "running").not("options->anime_refilm", "is", null).limit(200);
    for (const j of [...(q?.data ?? []), ...(again?.data ?? [])] as any[]) {
      const hold = j.status === "queued" && String(j.progress?.parked ?? "false") === "true" ? j.progress?.hold : null;
      if (hold) { await keep({ code: WATCHED.waiting, stage: "anime", job_id: j.id, user_id: j.user_id, detail: `Kling kept refusing ${(hold.who ?? []).map((w: any) => one(w?.name, 60)).filter(Boolean).map((x: string) => `"${x}"`).join(" and ") || "a character"}; ${hold.offer ? "we drew replacements to say yes to" : "we could not draw a replacement"}; the film is paused with ${Math.round(Number(hold.made_s) || 0)} of ${Math.round(Number(hold.total_s) || 0)} s filmed and waits for the person's choice (24 hours)` }, `question ${hold.n ?? 1}`); continue; }
      const seconds = (j.options?.anime_refilm ? Math.round(Number(j.options.anime_refilm.to) - Number(j.options.anime_refilm.from)) : Number(j.options?.anime_episode?.seconds)) || 60, /* from the person's answer when the film waited for one: started_at stays the first start (Dec 25 2026: a film stopped after a night's wait was told as "going for 881 minutes", 2 minutes into finishing it) */ since = Math.max(Date.parse(j.started_at), Date.parse(j.progress?.hold_answer?.at) || 0);
      if (j.status === "running" && Number.isFinite(since) && o.now - since > filmLimitMs(seconds))
        await keep({ code: WATCHED.slow, stage: "anime", job_id: j.id, user_id: j.user_id, detail: `a ${seconds} s film has been going for ${Math.round((o.now - since) / MIN)} minutes; it is at "${one(j.progress?.label ?? j.progress?.note, 80)}"` }, "slow");
    }
  } catch (e: any) { o.log(`[anime-watch] films not read: ${one(e?.message ?? e, 160)}`); }
  return kept;
}

// ---------------------------------------------------------------------------------------------------
// Which rows are anime, and which are told
// ---------------------------------------------------------------------------------------------------
/** The rows' jobs that are anime ones: films run as kage_motion, drawings as instrument. */
export async function animeJobIds(sb: SupabaseClient, rows: Pick<FailureRow, "job_id">[]): Promise<Set<string>> {
  const ids = [...new Set(rows.map((r) => r.job_id).filter(Boolean) as string[])]; if (!ids.length) return new Set();
  try { const r: any = await sb.from("studio_jobs").select("id,options").in("id", ids);
    return new Set(((r?.data ?? []) as any[]).filter((j) => j.options?.anime_episode || j.options?.anime_refilm || j.options?.anime_place || j.options?.anime_make || j.options?.cartoon_cast?.studio === "anime").map((j) => String(j.id)));
  } catch { return new Set(); }
}
export const isAnimeRow = (r: Pick<FailureRow, "job_id" | "tool" | "code" | "stage">, jobs: Set<string>) => (!!r.job_id && jobs.has(r.job_id)) || r.tool === "anime" || r.stage === "anime" || /^anime_/.test(r.code);
/** Kling or our own rules said no, and the person was told: the page working as meant. shorts_reference_refused is the
 *  check of a character's picture (blood, a real person, a child): 55 of them, from 25 people, in the two days to Dec 25 2026;
 *  a check that did not answer is shorts_busy, still told. voices_many is the hourly limit on voices. */
const REFUSED = new Set(["anime_engine_refused", "recast_nsfw", "fan_refused", "anime_refused", "shorts_refused", "shorts_reference_refused", "voices_many"]);
/** Told: only what needs the owner (Dec 24 2026: two emails in four minutes about a film that was waiting for its customer:
 *  "they can be documented/logged but this is overdone"). A retry that may still work, a film waiting for its person (the
 *  person is emailed, studio-anime-hold.ts) and a refusal are kept in studio_failures and seen on the admin page. */
export const animeTold = (r: Pick<FailureRow, "kind" | "code">) => !REFUSED.has(r.code) && (r.kind !== "retry" || r.code === WATCHED.script || r.code === WATCHED.slow);

const PLAIN: Record<string, string> = {
  anime_engine_refused: "Kling refused a part on every try, so the film stopped", recast_nsfw: "a character drawing was refused", fan_refused: "a character drawing was refused", shorts_reference_refused: "a character's picture was refused",
  episode_failed: "a script could not be written in three drafts", anime_director_busy: "no script writer answered", shorts_busy: "a check did not answer",
  anime_refused: "our rules refused what was asked for", shorts_refused: "our rules refused what was asked for", anime_route_error: "something broke on our side", anime_not_started: "a film or drawing could not be started",
  [WATCHED.script]: "a script never came back", [WATCHED.waiting]: "a film is paused, waiting for its person", [WATCHED.slow]: "a film is taking far too long",
};
export const animeWords = (r: Pick<FailureRow, "kind" | "code" | "stage">) => PLAIN[r.code] ?? (r.kind === "degraded" ? "a film was delivered without a part" : r.kind === "lost" ? "a run was lost (its server died three times)" : `it stopped at ${r.stage ?? "?"} (${r.code})`);
const money = (r: FailureRow) => (WATCHED_CODES.has(r.code) ? (r.job_id ? "credits still held" : "nothing charged") : r.kind === "degraded" ? "delivered and charged" : r.job_id ? "credits refunded" : "nothing charged");

/** The films' and drawings' names by job, for the alert. */
export async function animeTitles(sb: SupabaseClient, rows: Pick<FailureRow, "job_id">[]): Promise<Map<string, string>> {
  const out = new Map<string, string>(), ids = [...new Set(rows.map((r) => r.job_id).filter(Boolean) as string[])]; if (!ids.length) return out;
  try { const r: any = await sb.from("studio_jobs").select("id,options").in("id", ids);
    for (const j of (r?.data ?? []) as any[]) { const t = one(j.options?.anime_episode?.title ?? (j.options?.anime_refilm || j.options?.anime_make ? j.options.look_title : null) ?? j.options?.anime_place?.name ?? j.options?.cartoon_cast?.name, 80); if (t) out.set(String(j.id), t); }
  } catch { /* the alert goes without names */ }
  return out;
}

/** The text (no one's email in it: it passes through a phone service) and the email. `before`: how many more of the same
 *  there were since the last alert. Pure. */
export function animeMessage(rows: FailureRow[], who: Map<string, Who>, titles: Map<string, string> = new Map(), before = 0): { subject: string; text: string; sms: string } {
  const person = (r: FailureRow) => (r.user_id === OWNER_ID ? "you" : who.get(r.user_id ?? "")?.internal ? "one of our accounts" : "a customer");
  const time = (r: FailureRow) => new Date(r.at).toLocaleString("en-US", { timeZone: "America/Los_Angeles" });
  const headline = (r: FailureRow) => { const t = r.job_id ? titles.get(r.job_id) : null; return `Anime needs a look: ${t ? `"${t}": ` : ""}${animeWords(r)}`; };
  const more = rows.length > 1 ? ` (+${rows.length - 1} more)` : "", since = before ? `\n\n${before} more of the same since the last alert.` : "";
  return { subject: `${headline(rows[0])}${more}`,
    text: `${rows.map((r) => [headline(r), `Who: ${person(r)}${person(r) === "a customer" ? ` (${who.get(r.user_id ?? "")?.email ?? r.user_id ?? "?"})` : ""}`, `Why: ${one(r.detail, 900) || "(no detail was kept)"}`, `Credits: ${money(r)}`, `When: ${time(r)} PT · step: ${r.stage ?? "?"} · ${r.code}${r.job_id ? ` · job ${r.job_id}` : ""}`].join("\n")).join("\n\n")}${since}\n\nEverything, refusals and waiting films too: https://app.clone8.io/#studio/admin`,
    sms: `${rows.slice(0, 4).map((r) => `${headline(r)}.\nWho: ${person(r)}. ${money(r).replace(/^./, (c) => c.toUpperCase())}.\nWhy: ${one(r.detail, 260) || "no detail"}`).join("\n\n")}${rows.length > 4 ? `\n\nand ${rows.length - 4} more, in your email` : ""}${since}` };
}

/** Text the owner's own linked chat: the one used last, else the other. False when neither took it. */
export async function textOwner(sb: SupabaseClient, text: string, o: { env: Env; log: (l: string) => void; fetch?: typeof fetch }): Promise<boolean> {
  if (o.env.STUDIO_ANIME_ALERT_TEXT === "off") return false;
  try {
    const q: any = await sb.from("studio_text_links").select("channel,chat_id,last_used_at").eq("user_id", OWNER_ID).eq("status", "linked");
    const links = ((q?.data ?? []) as any[]).filter((l) => l.chat_id).sort((a, b) => String(b.last_used_at ?? "").localeCompare(String(a.last_used_at ?? "")));
    for (const l of links) try {
      // (`own`: these are the owner's words to read, so the customers' word filter does not swap them for another message)
      if (l.channel === "imessage" && o.env.SENDBLUE_API_KEY_ID && o.env.SENDBLUE_API_SECRET && o.env.SENDBLUE_FROM_NUMBER) { const { sendblue } = await import("./text-bot/sendblue.js"); await sendblue({ keyId: o.env.SENDBLUE_API_KEY_ID, secret: o.env.SENDBLUE_API_SECRET, from: o.env.SENDBLUE_FROM_NUMBER, fetch: o.fetch }).out.text(l.chat_id, text, undefined, [text]); return true; }
      if (l.channel === "telegram" && o.env.TELEGRAM_BOT_TOKEN) { const { telegram } = await import("./text-bot/telegram.js"); await telegram(o.env.TELEGRAM_BOT_TOKEN, { fetch: o.fetch }).out.text(l.chat_id, text, undefined, [text]); return true; }
    } catch (e: any) { o.log(`[anime-watch] ${l.channel} did not take the alert: ${one(e?.message ?? e, 160)}`); }
  } catch (e: any) { o.log(`[anime-watch] no chat read: ${one(e?.message ?? e, 160)}`); }
  return false;
}

/** The same trouble is told once an hour, by email and text alike: an outage is one alert, not fifty. The rest are kept,
 *  and the next alert says how many there were. */
const toldAt = new Map<string, { at: number; more: number }>(), TELL_EVERY_MS = HOUR;
export function resetAnimeWatchForTests() { toldAt.clear(); }
/** Tell the owner. True when a text or an email went out, or there was nothing to tell. */
export async function animeAlert(sb: SupabaseClient, rows: FailureRow[], who: Map<string, Who>, deps: MailDeps & { env: Env; log: (l: string) => void; now: () => number }): Promise<boolean> {
  const now = deps.now(), quiet = (r: FailureRow) => now - (toldAt.get(r.code)?.at ?? -Infinity) < TELL_EVERY_MS;
  const all = rows.filter(animeTold), tell = all.filter((r) => !quiet(r)); for (const r of all) if (quiet(r)) toldAt.get(r.code)!.more++;
  if (!tell.length) return true;
  const codes = [...new Set(tell.map((r) => r.code))], before = codes.reduce((n, c) => n + (toldAt.get(c)?.more ?? 0), 0), m = animeMessage(tell, who, await animeTitles(sb, tell), before);
  const mailed = await ownerAlert(`anime_${tell[tell.length - 1].id}_${now}`, m.subject, m.text, HOUR, deps);
  const sent = await textOwner(sb, m.sms, { env: deps.env, log: deps.log, fetch: deps.fetch });
  if (mailed || sent) for (const c of codes) toldAt.set(c, { at: now, more: 0 });
  deps.log(`[anime-watch] told the owner: ${JSON.stringify({ rows: tell.length, email: mailed, text: sent })}`);
  return mailed || sent;
}
