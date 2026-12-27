// Our Higgsfield account is out of credit (Dec 25 2026). On Dec 24 at 3:51 PM PT a customer's 90 s film was filmed and then
// refused at its last step, "higgsfield /kling-video/v4.5-preview/finalize-draft 403 {"detail":"not_enough_credits"}". The
// owner was told "it stopped at anime (anime_engine)", the words any engine trouble gets, and that alert is sent once an
// hour, so an empty account could also have been counted under another film's trouble and not told at all.
//
// Higgsfield answers 403 for "Insufficient balance" (docs.higgsfield.ai, Errors) and has no route that says what is left, so
// the first refusal is the first sign there is. Every row of studio_failures that says so, from any tool and any account,
// ours too, goes into one alert of its own: an email and a text, at once, then at most once an hour while it lasts.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { FailureRow, Who } from "./failure-watch.js";
import type { MailDeps } from "./studio-mail.js";
import { ownerAlert } from "./vendor-alerts.js";
import { textOwner } from "./anime-watch.js";

const HOUR = 3_600_000;
/** Whether a failure is our Higgsfield account being empty. The film worker keeps the engine's own answer ("higgsfield
 *  <path> 403 ..."), the drawing route "drawing host 403", and the backend's tools the code recast_balance, which the
 *  picture host (fal) uses too, under its own words. */
export const engineOutOfCredit = (r: Pick<FailureRow, "code" | "detail">): boolean => { const d = String(r.detail ?? "");
  return /not_enough_credits|\bhiggsfield \S+ 403\b|\bdrawing host 403\b/i.test(d) || (r.code === "recast_balance" && !/picture host/i.test(d)); };

/** The email and the text (no one's address in the text: it passes through a phone service). Pure. */
export function creditMessage(rows: FailureRow[], who: Map<string, Who>, before = 0): { subject: string; text: string; sms: string } {
  const n = rows.length + before, runs = `${n} run${n === 1 ? "" : "s"}`, subject = "Higgsfield is out of credit: top up now";
  const what = `Higgsfield refused ${runs} because our account balance is too low. Films, drawings and every other tool that runs on it stop until it is topped up. What stopped was refunded or never charged.`;
  const line = (r: FailureRow) => { const w = who.get(r.user_id ?? ""); return `- ${new Date(r.at).toLocaleString("en-US", { timeZone: "America/Los_Angeles" })} PT · ${r.tool ?? "?"} · ${w?.internal ? "one of our accounts" : w?.email ?? r.user_id ?? "?"}${r.job_id ? ` · job ${r.job_id}` : ""}`; };
  return { subject, sms: `${subject}.\n${what}\nTop up at open.higgsfield.ai.`,
    text: `${what}\n\nTop up at https://open.higgsfield.ai. This comes at most once an hour while it lasts.\n\nStopped:\n${rows.slice(0, 20).map(line).join("\n")}${rows.length > 20 ? `\nand ${rows.length - 20} more` : ""}${before ? `\n(and ${before} more since the last alert)` : ""}` };
}

let told = -Infinity, more = 0;
export function resetEngineCreditForTests() { told = -Infinity; more = 0; }
/** Tell the owner. True when an email or a text went out, or it was told within the hour (then it is counted). */
export async function engineCreditAlert(sb: SupabaseClient, rows: FailureRow[], who: Map<string, Who>, deps: MailDeps & { env: Record<string, string | undefined>; log: (l: string) => void; now: () => number }): Promise<boolean> {
  if (!rows.length) return true; const now = deps.now();
  if (now - told < HOUR) { more += rows.length; return true; }
  const m = creditMessage(rows, who, more);
  // (a key a look: ownerAlert remembers a key even when its email failed, and this one must be tried again)
  const mailed = await ownerAlert(`higgsfield_out_${rows[rows.length - 1].id}_${now}`, m.subject, m.text, HOUR, deps), texted = await textOwner(sb, m.sms, { env: deps.env, log: deps.log, fetch: deps.fetch });
  if (mailed || texted) { told = now; more = 0; }
  return mailed || texted;
}
