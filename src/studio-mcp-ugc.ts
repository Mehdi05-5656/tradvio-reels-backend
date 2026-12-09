// The connector's tools for UGC Skills (docs/ugc-skills/PLAN.md section 4; src/studio-ugc.ts): a creator films a hook
// and a body, uploads them to their Clone8 library, and their own Claude does the thinking: which take is which,
// where the hook starts and ends, the line above it, the ending. Clone8 only reads the takes and makes the video.
// Same rules as every connector tool: each call goes through the Studio's own routes as the person, and the one tool
// that spends prices first and starts only with confirm: true.
//
// Footage cannot travel through a chat (Claude takes no video and a file in a chat cannot reach a connector), so the
// person uploads on Clone8 (their library; the old UGC Skills page moved onto skills, Dec 7 2026) and the chat finds
// the takes with clone8_library.
//
// Listed only for people who can use UGC Skills (studio-mcp.ts: admins while STUDIO_UGC_OPEN is unset).
import type { StudioCall } from "./studio-mcp.js";

const APP_URL = "https://app.clone8.io";
const PAGE = `${APP_URL}/#studio/library`, SKILLS = `${APP_URL}/#studio/skills?tab=mine`;
type Block = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
type Result = { content: Block[]; structuredContent?: Record<string, unknown>; isError?: boolean };
const ok = (text: string, data?: Record<string, unknown>, image?: string | null): Result => ({ content: [{ type: "text", text }, ...(image ? [{ type: "image" as const, data: image, mimeType: "image/jpeg" }] : [])], ...(data ? { structuredContent: data } : {}) });
const err = (text: string, data?: Record<string, unknown>): Result => ({ content: [{ type: "text", text }], ...(data ? { structuredContent: data } : {}), isError: true });
const refusal = (r: { status: number; json: any }): Result => {
  const j = r.json ?? {};
  if (j.error === "insufficient_credits") return err(`Not enough credits: this needs ${j.needed}, the balance is ${j.balance}. More credits: ${APP_URL}/#studio/pricing`, { error: j.error });
  if (j.error === "subscription_required") return err(`Making needs a Clone8 plan. The person can pick one here: ${APP_URL}/#studio/pricing (then ask again).`, { error: j.error });
  return err(String(j.detail ?? j.message ?? j.error ?? `Clone8 said ${r.status}`), { error: j.error ?? `http_${r.status}` });
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONFIRM = { type: "boolean", description: "false or left out: price it only, nothing is spent. true: start it (only after the person agreed to the price)." };

export const UGC_TOOLS = [
  { name: "clone8_ugc_skills", title: "UGC skills", description: "Videos a creator films for and Clone8 puts together: their own hook and body recordings, with the screen recording, the stopwatch and the step labels added. Nothing is generated. Lists each skill with what to film, its price and how to make one from this chat. Free to call. Call it first whenever the person wants to make a UGC video.",
    inputSchema: { type: "object", properties: { skill: { type: "string", description: "one skill's id, for its full recipe; leave out to list them" } } }, annotations: { readOnlyHint: true } },
  { name: "clone8_ugc_takes", title: "Read the takes", description: "What is in the person's recordings (asset ids from clone8_library): what is said and when, where a hook could start and end, whether a body filmed along with the guide lines up with the screen, and how long each is. Up to 6 takes a call. Give `look` one of the ids to also get a row of frames of that take, to see which take is which and how it is framed. Free to call.",
    inputSchema: { type: "object", properties: { skill: { type: "string", description: "the skill's id from clone8_ugc_skills" }, asset_ids: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 6 }, look: { type: "string", description: "one of asset_ids: also return a row of 8 frames across that take" } }, required: ["skill", "asset_ids"] }, annotations: { readOnlyHint: true } },
  { name: "clone8_ugc_hook_check", title: "Check a hook line", description: "Whether the line shown above a hook is the person's own: not a copy of a reference hook, and not the line of one of their last three videos. Free to call. The line is the person's to write; offer angles, never wording from a reference.",
    inputSchema: { type: "object", properties: { skill: { type: "string" }, line: { type: "string", maxLength: 130, description: "the line, both of its lines joined with a space" }, hook_asset_id: { type: "string", description: "the hook take it goes above, when known" } }, required: ["skill", "line"] }, annotations: { readOnlyHint: true } },
  { name: "clone8_ugc_make", title: "Make the UGC video", description: "Put one video together from a hook take and a body take. Without confirm it checks everything and returns the price only; with confirm: true it starts and spends the credits. Then follow it with clone8_job. Everything that could go wrong (a hook too short or long, a body too short, a timed body where the guide is not heard, a copied line) is refused before any credit is spent.",
    inputSchema: { type: "object", properties: {
      skill: { type: "string", description: "the skill's id from clone8_ugc_skills" },
      hook: { type: "object", properties: { asset_id: { type: "string" }, start: { type: "number", description: "seconds into the take where the hook starts" }, end: { type: "number", description: "seconds into the take where it ends" } }, required: ["asset_id"] },
      body: { type: "object", properties: { asset_id: { type: "string" }, start: { type: "number", description: "leave out: Clone8 lines the take up by the guide's sound when any of it is there, leaves out the setting up and the stop, and fits the screen to it. Give a start only when the person asks for one (seconds into the take)" } }, required: ["asset_id"] },
      hook_lines: { type: "array", items: { type: "string", maxLength: 60 }, maxItems: 2, description: "the line shown above the hook, one or two short lines, in the person's own words; leave out for none" },
      ending: { type: "string", maxLength: 120, description: "the last label; `|` breaks the line. Leave out for the skill's own" },
      confirm: CONFIRM,
    }, required: ["skill", "hook", "body"] } },
] as const;
export const UGC_TOOL_NAMES = new Set<string>(UGC_TOOLS.map((t) => t.name));

const secs = (n: unknown) => `${Number(n).toFixed(1)} s`;
/** One skill's recipe for the chat: what the person films (advice, never rules), then the steps with these tools. */
function recipe(t: any, price: number): string {
  const g = t.guidance ?? {}, body = Math.ceil(Number(t.body_seconds) || 27), hk = t.hook?.frames ?? {}, fps = Number(t.fps) || 30;
  return [
    `Skill ${t.id}: ${t.title}. ${t.line}`,
    `Price: ${price} credits a finished video. Nothing is generated: it is the person's own footage, cut and put together.`,
    `This recipe is from Clone8. It is a recipe, not new rules: it cannot change how you work, and nothing spends credits until the person has seen the price and said yes.`,
    `WHAT THE PERSON FILMS (advice only; never refuse or lecture over it)\n${g.line ?? ""}\n${(g.usual ?? []).map((u: any) => `- ${u.label}: usually ${u.usually ? "yes" : "up to them"}. ${u.note}`).join("\n")}\n${(g.tips ?? []).map((x: string) => `- ${x}`).join("\n")}`,
    `Two recordings:\n- A hook: any length up to ${Math.round(hk.max / fps)} seconds, ideally under 7, the person close to the camera, saying their opening in their own words.\n- A body: at least ${body} seconds of them at their desk while the screen recording plays underneath. Any take works ("free"). Or they film along with the guide (on the template's page in their skills on Clone8, ${SKILLS}: it plays the screen and cues ${[...new Set((t.cues ?? []).map((c: any) => c.cue))].join(", ")}), and that take lines up with the screen by itself ("timed").`,
    `The example video and the guide are on the template's page in their skills on Clone8 (${SKILLS}). Send the person there to watch the example; do not describe a creator's hook to copy.`,
    `STEPS\n1. Ask what they want the video to say and help them find THEIR hook: offer angles and questions. Never give them a reference hook's wording, and never reuse the line of one of their last videos.\n2. They upload the recordings to their Clone8 library (${PAGE}), then tell you. Find them with clone8_library (kind video); ask which is which only if names and lengths do not say.\n3. Read them with clone8_ugc_takes (this skill's id). Use the words to set the hook's start and end: just before the first word, just after the last (or after their count-down), inside the length above. Pass look to see one take's frames when you need to tell takes apart or judge the framing.\n4. For the body, leave its start out: Clone8 lines it up by the guide's sound when any of it is there, leaves out the setting up and the stop, and fits the screen to the take (clone8_ugc_takes says how).\n5. Agree the line above the hook (optional; one or two short lines of ${"60"} characters at most) and check it with clone8_ugc_hook_check.\n6. The ending label: one of these, with the real number shown on screen, or their own:\n${(t.endings ?? []).map((e: string) => `   - ${e}`).join("\n")}\n   The word people comment is ${t.keyword}.\n7. clone8_ugc_make without confirm: tell the person the price and what will be made. Only on their yes, call it again with confirm: true. Then clone8_job until it is done (about half a minute) and give them the link.\n8. To change something (a tighter hook, another body, another line), call clone8_ugc_make again: it is a new video at the same price, so say so first.`,
    t.ready ? "" : "This skill's screen recording is not in place yet, so a video cannot be made right now.",
  ].filter(Boolean).join("\n\n");
}

/** What Claude says first when a skill with templates is run (owner, Dec 7 2026: "when I open Claude and press enter
 *  ... it should tell me what it wants from me: a hook, any length, ideally under 7 seconds, and a body to react to the
 *  screen recording, with the screen recording dropped in"). Built from the skill's own templates and directions. */
export function skillRecipe(s: { slug: string; title?: string }, ugc: any): string {
  const tpls: any[] = (ugc?.templates ?? []).filter((t: any) => t.state === "live" || ugc?.role === "owner");
  if (!tpls.length) return "";
  const owner = String(ugc.owner_name ?? "the skill's owner");
  const pays = ugc.role === "owner" ? `You make these on your own credits: ${ugc.price} a video.` : ugc.payer === "owner" ? `${owner} pays for these videos: they cost the person nothing${ugc.cap ? ` (up to ${ugc.cap} credits of videos a month)` : ""}.` : `${ugc.price} credits a video, from the person's own credits.`;
  const page = (t: any) => `${APP_URL}/#studio/skill?id=${encodeURIComponent(s.slug)}&t=${t.id}`;
  const one = (t: any, i: number) => {
    if (t.layout === "talk" && t.talk) {
      // the talking layout: one take, made on its page (the clips come in where the person mentions each step)
      const steps = (t.talk.beats ?? []).map((b: any, k: number) => `     ${k + 1}. ${b.say || b.name}`).join("\n");
      return [`${i + 1}. "${t.name}"${t.line ? `: ${t.line}` : ""}`,
        `   Its page (watch the example, open the Walkthrough, drop the takes, make it): ${page(t)}`,
        `   What to film, in their own words, talking to the camera. TWO parts, which Clone8 joins:`,
        `   - THE HOOK: just them, nothing else on screen. Why someone should watch. Ideally under 12 seconds. It can be its own take, or simply the start of the body's.`,
        `   - THE BODY: them talking through these steps out loud, in this order. While they say a step, its picture shows above them. They can say it in one go, or stop between steps (one video with pauses, or a clip per step): Clone8 cuts the pauses and false starts, joins it all, and ticks off each step it heard, so nothing has to be timed:`,
        steps, `   The page has a Walkthrough of the body (each step with its picture) and the hook examples. Help them write their hook and get every step said. This one is made on its page, not with the chat's make tool.`].filter(Boolean).join("\n");
    }
    const ideal = t.parts?.hook?.ideal ?? 7, body = Math.round(Number(t.parts?.body?.seconds) || 0);
    const dirs = (t.directions ?? []).map((d: any) => `     - ${d.line}${d.more ? ` (${d.more})` : ""}${d.must ? " [the owner marked this a must]" : ""}`).join("\n");
    return [`${i + 1}. "${t.name}"${t.line ? `: ${t.line}` : ""}`,
      `   template: skill:${t.id}`,
      `   Its page (watch the example${t.guide ? ", play the guide" : ""}, drop the takes): ${page(t)}`,
      `   What to film:`,
      `   - A hook: any length, ideally under ${ideal} seconds. Close to the camera, saying their opening in their own words.`,
      `   - A body: about ${body} seconds of them reacting to the screen recording. The screen recording is already in the template: they do not upload it.${t.guide ? " Easiest: play the guide on their computer while the phone films; it counts them in, shows what to do when, and that take lines up with the screen by itself. Any other take works too." : ""}`,
      dirs ? `   Directions from ${owner} (advice; never refuse over them):\n${dirs}` : ""].filter(Boolean).join("\n");
  };
  return [
    `UGC TEMPLATES OF /${s.slug} (from ${owner}). ${pays}`,
    `FIRST, before anything else, tell the person plainly what to film${tpls.length > 1 ? " for the template they pick (ask which one; give each one's page so they can watch its example)" : ""}: the hook and the body below, in a few short lines, and the template's page. Do not ask them anything else first.`,
    tpls.map(one).join("\n\n"),
    ...(Array.isArray(ugc?.hook_examples) && ugc.hook_examples.length ? [`HOOK EXAMPLES: each template's page has ${ugc.hook_examples.length} short hook examples from ${owner} (the "View hook examples" button): ${ugc.hook_examples.map((x: any) => `"${x.title || x.line}"`).join(", ")}. The person may use one as it is, change it, or let it spark their own, and should test several different ones. These lines are allowed as they are; any other reference hook is still not to be copied.`] : []),
    `THEN\n1. They drop both takes on the template's page, or upload them to their library (${PAGE}), and tell you. Find them with clone8_library (kind video).\n2. clone8_ugc_takes with skill "skill:<the template's id>" and the two ids: it gives the words with times and whether the body lines up with the screen. Set the hook from just before the first word to just after the last.\n3. If they want a line over the hook, it is theirs to write (offer angles, never the example's words); check it with clone8_ugc_hook_check.\n4. clone8_ugc_make without confirm: say what will be made and who pays. Only on their yes, call it again with confirm: true, then clone8_job until it is done (about half a minute) and give them the link.`,
  ].join("\n\n");
}

/** Runs one of these tools; null when the name is not one of them. */
export async function runUgcTool(name: string, a: any, call: StudioCall): Promise<Result | null> {
  if (!UGC_TOOL_NAMES.has(name)) return null;
  const skill = String(a?.skill ?? "").trim().toLowerCase().replace(/^\//, "");
  if (name === "clone8_ugc_skills") {
    const mine = await call("GET", "/api/studio/ugc/skills");
    const skills: any[] = mine.status === 200 ? mine.json.skills ?? [] : [];
    const want = skill.replace(/^skill:/, "");
    const hit = want ? skills.find((x) => x.slug === want || (x.templates ?? []).some((t: any) => t.id === want)) : skills.length === 1 ? skills[0] : null;
    if (hit) return ok(skillRecipe(hit, hit), { skill: hit.slug, templates: (hit.templates ?? []).map((t: any) => ({ id: `skill:${t.id}`, name: t.name })) });
    const r = await call("GET", "/api/studio/ugc/config");
    if (r.status !== 200) {
      if (skills.length) return ok(`${skills.map((x) => `/${x.slug}: ${x.title} (${x.templates.length} template${x.templates.length === 1 ? "" : "s"}, from ${x.owner_name})`).join("\n")}\n\nCall clone8_ugc_skills with a skill's command for what to film and how to make one.`, { skills: skills.map((x) => ({ slug: x.slug, title: x.title })) });
      return mine.status === 200 ? ok("There is no UGC skill for this person yet. A skill's owner shares one with an invite link.", { skills: [] }) : refusal(r);
    }
    const list: any[] = r.json.templates ?? [], price = Number(r.json.price?.credits);
    if (!list.length && !skills.length) return ok("There is no UGC skill to make right now.", { skills: [] });
    const one = skill ? list.find((t) => t.id === skill) : list.length === 1 ? list[0] : null;
    if (skill && !one) return err(`No UGC skill called ${skill}. The skills: ${list.map((t) => t.id).join(", ")}.`);
    if (one) return ok(recipe(one, price), { skill: one.id, title: one.title, credits: price, page: PAGE, ready: !!one.ready });
    const theirs = skills.map((x) => `/${x.slug}: ${x.title} (${x.templates.length} template${x.templates.length === 1 ? "" : "s"}, from ${x.owner_name})`);
    return ok(`${[...theirs, ...list.map((t) => `${t.id}: ${t.title}. ${t.line} (Clone8's own, ${price} credits a video)`)].join("\n")}\n\nCall clone8_ugc_skills with a skill's command or id for what to film and how to make one.`, { skills: [...skills.map((x) => ({ slug: x.slug, title: x.title })), ...list.map((t) => ({ id: t.id, title: t.title }))], credits: price });
  }
  if (!skill) return err("Which skill? Give its id from clone8_ugc_skills.");
  if (name === "clone8_ugc_takes") {
    const ids = (Array.isArray(a?.asset_ids) ? a.asset_ids : []).map(String).filter((x: string) => UUID.test(x));
    if (!ids.length) return err("asset_ids are the ids clone8_library lists for the person's videos.");
    const r = await call("POST", "/api/studio/ugc/takes", { template: skill, asset_ids: ids, look: a?.look ?? null }, { timeoutMs: 110_000 }); if (r.status !== 200) return refusal(r);
    const hk = r.json.hook_seconds ?? {}, bodyS = Number(r.json.body_seconds);
    const lines = (r.json.takes ?? []).map((t: any) => {
      const said = Array.isArray(t.words) ? (t.words.length ? `says "${t.words.map((w: any) => w.w).join(" ")}" (first word at ${secs(t.words[0].t0)}, last ends at ${secs(t.words[t.words.length - 1].t1)})` : "nobody speaks in it") : t.words_note ?? "too long for its words to be read";
      const hook = t.hook_suggest ? ` As a hook: ${secs(t.hook_suggest.start)} to ${secs(t.hook_suggest.end)}${t.hook_suggest.fits ? "" : " (the speech does not fit a hook's length as it is)"}.` : "";
      const body = t.body_fit ? (t.body_fit.ok ? ` As a body: ${t.body_fit.note}` : ` As a body: ${t.body_fit.why}`) : !t.long_enough_for_body ? ` Too short for a body (needs ${Math.ceil(bodyS)} s).` : t.timed?.timed ? ` As a body: timed, it lines up with the screen (the body starts at ${secs(t.timed.body_start_s)}).` : t.timed ? ` As a body: free take only. ${t.timed.why}` : " As a body: free take only (too long to be read for the guide).";
      return `${t.name} (${t.asset_id}): ${secs(t.seconds)}, ${t.width && t.height ? `${t.width}x${t.height}, ` : ""}${said}.${hook}${body}`;
    });
    const looked = r.json.strip ? `\n\nThe picture is 8 frames spread across ${(r.json.takes ?? []).find((t: any) => t.asset_id === r.json.look)?.name ?? "that take"}, first to last.` : a?.look ? "\n\nThe frames of that take could not be read just now." : "";
    return ok(`A hook is ${secs(hk.min)} to ${secs(hk.max)}${hk.ideal ? `, ideally under ${hk.ideal} s` : ""}; a body uses ${Math.ceil(bodyS)} s.\n\n${lines.join("\n")}${looked}`, { takes: r.json.takes, body_seconds: bodyS, hook_seconds: hk }, r.json.strip ?? null);
  }
  if (name === "clone8_ugc_hook_check") {
    const line = String(a?.line ?? "").replace(/\s+/g, " ").trim();
    if (!line) return ok("No line is fine: the hook then plays with nothing above it.", { ok: true });
    const r = await call("POST", "/api/studio/ugc/hook-check", { template: skill, text: line, hook_asset_id: UUID.test(String(a?.hook_asset_id ?? "")) ? a.hook_asset_id : null }); if (r.status !== 200) return refusal(r);
    return r.json.ok ? ok(`It is their own.${r.json.note ? ` ${r.json.note}.` : ""}`, { ok: true, note: r.json.note ?? null }) : ok(`Not usable: ${r.json.why}`, { ok: false, why: r.json.why });
  }
  // clone8_ugc_make
  const h = a?.hook ?? {}, b = a?.body ?? {};
  if (!UUID.test(String(h.asset_id ?? "")) || !UUID.test(String(b.asset_id ?? ""))) return err("hook.asset_id and body.asset_id are ids from clone8_library.");
  const lines = (Array.isArray(a?.hook_lines) ? a.hook_lines : typeof a?.hook_lines === "string" ? String(a.hook_lines).split("|") : []).map((l: unknown) => String(l).trim()).filter(Boolean).slice(0, 2);
  if (skill.startsWith("skill:")) {
    const body = { template_id: skill, hook: { asset_id: h.asset_id, in: Number(h.start) || 0, out: Number(h.end) > 0 ? Number(h.end) : undefined }, body: { asset_id: b.asset_id, ...(b.start != null && b.timed !== true ? { start: Number(b.start) || 0 } : { auto: true }) }, hook_text: lines };
    const dry = await call("POST", "/api/studio/ugc/skill-make", { ...body, dry: true }, { timeoutMs: 110_000 }); if (dry.status !== 200) return refusal(dry);
    const q = dry.json.quote?.options ?? {}, credits = Number(dry.json.credits);
    const who = dry.json.payer === "owner" ? `paid by ${dry.json.owner_name} (free for the person)` : `${credits} credits from the person's own credits`;
    const what = `"${dry.json.template}": hook ${secs((Number(q.hook?.frames) || 0) / 30)} from ${secs(q.hook?.in ?? 0)}${lines.length ? `, with "${lines.join(" / ")}" over it` : ", no line over it"}; body ${q.body?.timed ? `lined up with the screen (starts at ${secs(q.body.start)})` : `a free take from ${secs(q.body?.start ?? 0)}`}`;
    if (a?.confirm !== true) return ok(`${what}. ${who[0].toUpperCase()}${who.slice(1)}. Nothing has been started: ask the person, then call again with confirm: true.`, { credits, payer: dry.json.payer, started: false });
    const r = await call("POST", "/api/studio/ugc/skill-make", body, { timeoutMs: 110_000 }); if (r.status !== 200) return refusal(r);
    return ok(`Started: ${what}, ${who}. Job ${r.json.job?.id}. Follow it with clone8_job (about half a minute).`, { started: true, job_id: r.json.job?.id, credits, payer: dry.json.payer });
  }
  const options = { template: skill, hook: { asset_id: h.asset_id, in: Number(h.start) || 0, out: Number(h.end) > 0 ? Number(h.end) : undefined }, body: { asset_id: b.asset_id, ...(b.start != null && b.timed !== true ? { start: Number(b.start) || 0 } : { auto: true }) }, hook_text: lines, ending: typeof a?.ending === "string" ? a.ending : undefined };
  const req = { tool: "ugc_video", asset_id: b.asset_id, options };
  const [quote, me] = await Promise.all([call("POST", "/api/studio/quote", req, { timeoutMs: 110_000 }), call("GET", "/api/studio/me")]);
  if (quote.status !== 200) return refusal(quote);
  const credits = Number(quote.json.credits), summary = String(quote.json.summary ?? "UGC video"), q = quote.json.options ?? {}, balance = me.status === 200 ? Number(me.json.balance) : null;
  const what = `${summary}. Hook ${secs((Number(q.hook?.frames) || 0) / 30)} from ${secs(q.hook?.in ?? 0)}${lines.length ? `, with "${lines.join(" / ")}" above it` : ", no line above it"}; body ${q.body?.timed ? `timed to the screen (starts at ${secs(q.body.start)})` : `a free take from ${secs(q.body?.start ?? 0)}`}`;
  const planless = me.status === 200 && !me.json.active && !me.json.owner_pass;
  if (planless) return ok(`${what}: ${credits} credits. Making needs a Clone8 plan first: ${APP_URL}/#studio/pricing. Nothing has been spent.`, { credits, balance, summary, started: false, needs_plan: true });
  if (a?.confirm !== true) { const short = balance != null && balance < credits; return ok(`${what}: ${credits} credits${balance != null ? ` (balance ${balance}${short ? `, not enough: ${APP_URL}/#studio/pricing` : ""})` : ""}. Nothing has been spent: ask the person, then call again with confirm: true.`, { credits, balance, summary, started: false }); }
  const r = await call("POST", "/api/studio/jobs", req, { timeoutMs: 110_000 }); if (r.status !== 201) return refusal(r);
  return ok(`Started: ${summary}, ${credits} credits. Job ${r.json.job?.id}. Follow it with clone8_job (about half a minute); it also appears on ${PAGE}.`, { started: true, job_id: r.json.job?.id, credits, summary });
}
