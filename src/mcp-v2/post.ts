// Connector v2, group "post" (docs/api/INTEGRATIONS_PLAN.md §2.2). See mcp-v2/common.ts for the rules every tool follows.
//
// clone8_post_trial_reel posts through the Post page's own route (POST /api/studio/social/posts, studio-social.ts
// createPosts), with the body the Post page's composer sends for an Instagram Trial Reel (composer/Composer.tsx:541-553:
// platforms ["instagram"], the account, the caption, schedule_at, spacing_minutes 0, options.instagram { trial,
// first_comment }). It keeps clone8_post's gate (studio-mcp-social.ts): GET /api/studio/connectors/me says whether this
// person may post from a chat (STUDIO_MCP_POSTING_OPEN, or the owner's admins), and without confirm: true nothing that
// posts is called: it answers with exactly which video, which account, which caption and when.
import type { FeatureTool, Result } from "./common.js";
import { APP_URL, READ, err, isUuid, ok, refusal } from "./common.js";

const PUBLISH = `${APP_URL}/#studio/publish`;
const say = (text: string, error: string): Result => err(text, { error });
const at = (a: any) => `${a.platform}${a.username ? ` @${String(a.username).replace(/^@/, "")}` : ""}`;

export const POST_TOOLS: FeatureTool[] = [
  {
    group: "post", open: null,
    def: { name: "clone8_post_trial_reel", title: "Post an Instagram Trial Reel",
      description: "Post one finished video to one linked Instagram account as a Trial Reel (shown to non-followers first), now or at a time, with an optional first comment. Without confirm it posts nothing and returns exactly what would go out: show it to the person. Only after they say yes to that exact post, call again with confirm: true. Posting is public.",
      inputSchema: { type: "object", properties: {
        job_id: { type: "string", description: "a finished video's job id (clone8_recent, clone8_job)" }, part: { type: "integer", minimum: 1, description: "which video of that job, when it made several (1 = the first)" },
        asset_id: { type: "string", description: "or a video from the person's library (clone8_library)" },
        account: { type: "string", description: "the Instagram account's id from clone8_accounts" },
        caption: { type: "string", maxLength: 2200 }, first_comment: { type: "string", maxLength: 2200, description: "a comment posted under the reel (e.g. \"Comment GUIDE\")" },
        share: { type: "string", enum: ["auto", "manual"], description: "auto (default): Instagram shares it with followers if it does well; manual: the person decides in the Instagram app" },
        at: { type: "string", description: "when to post, ISO 8601 with its time zone (e.g. 2026-12-14T18:00:00-08:00); left out: now" },
        confirm: { type: "boolean", description: "true only after the person agreed to this exact post" },
      }, required: ["account"] },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true } },
    run: async (a, call, ctx) => {
      // the same gate as clone8_post (studio-mcp-social.ts)
      const gate = await call("GET", "/api/studio/connectors/me"); if (gate.status !== 200) return refusal(gate, ctx);
      if (!gate.json.chat_posting) return say(`Posting from a chat is not open on this account yet. The person can post this video at ${PUBLISH}.`, "chat_posting_closed");
      const account = String(a.account ?? "");
      if (!account) return say("Which Instagram account? Call clone8_accounts and pass its id.", "no_accounts");
      const share = a.share == null ? "auto" : a.share === "auto" || a.share === "manual" ? a.share : null;
      if (!share) return say("share is auto or manual.", "bad_input");
      // the video: a job's output (its file key comes from the job, never from the chat) or a library video
      let item: Record<string, string>, label: string;
      if (a.asset_id) {
        if (!isUuid(a.asset_id)) return say("That library id is not right. clone8_library lists them.", "video_not_found");
        item = { asset_id: String(a.asset_id) }; label = `library video ${a.asset_id}`;
      } else {
        const id = String(a.job_id ?? ""); if (!isUuid(id)) return say("Which video? Give a finished video's job_id (clone8_recent) or a library asset_id.", "video_not_found");
        const j = await call("GET", `/api/studio/jobs/${id}`); if (j.status !== 200) return refusal(j, ctx);
        const job = j.json.job ?? {};
        if (job.status !== "done") return say("That video is not finished yet. Follow it with clone8_job, then post it.", "not_finished");
        const vids = ((job.outputs ?? []) as any[]).filter((o) => typeof o?.key === "string" && (o.kind ? o.kind === "video" : /\.mp4$/i.test(o.key)));
        const n = Math.max(1, Math.floor(Number(a.part ?? 1)) || 1);
        if (!vids.length) return say("That job has no video to post.", "not_a_video");
        if (n > vids.length) return say(`That job made ${vids.length} video${vids.length === 1 ? "" : "s"}. Pick part 1${vids.length > 1 ? `-${vids.length}` : ""}.`, "video_not_found");
        item = { job_id: id, output_key: vids[n - 1].key }; label = `video ${n} of job ${id}`;
      }
      let when: string | null = null;
      if (a.at) {
        const t = Date.parse(String(a.at)); if (!Number.isFinite(t) || !/([zZ]|[+-]\d\d:?\d\d)$/.test(String(a.at).trim())) return say("Give the time with its time zone, e.g. 2026-12-14T18:00:00-08:00.", "bad_time");
        if (t < Date.now() - 60_000) return say("That time has passed. Pick a time ahead, or leave it out to post now.", "bad_time");
        when = new Date(t).toISOString();
      }
      // a Trial Reel goes to one Instagram account: checked on the person's linked accounts (a read, nothing posted)
      const s = await call("GET", "/api/studio/social"); if (s.status !== 200) return refusal(s, ctx);
      const acc = ((s.json.accounts ?? []) as any[]).find((x) => x.id === account);
      if (!acc) return say("That account is not linked. clone8_accounts lists the person's accounts.", "account_not_linked");
      if (acc.platform !== "instagram") return say(`Trial Reels post to Instagram only; ${at(acc)} is not an Instagram account.`, "trial_instagram_only");
      const caption = String(a.caption ?? "").slice(0, 2200), firstComment = String(a.first_comment ?? "").trim().slice(0, 2200);
      if (a.confirm !== true) {
        const text = `Ready to post, nothing sent yet:\n- Video: ${label}\n- To: ${at(acc)}, as a Trial Reel (non-followers first; ${share === "auto" ? "Instagram shares it with followers if it does well" : "the person shares it with followers from the Instagram app"})\n- When: ${when ? `${when} (UTC)` : "now"}\n- Caption: ${caption ? `"${caption}"` : "(none)"}\n- First comment: ${firstComment ? `"${firstComment}"` : "(none)"}\n\nShow this to the person. Post it only if they say yes to exactly this, by calling clone8_post_trial_reel again with confirm: true.`;
        return ok(text, { confirm_needed: true, account: { id: acc.id, username: acc.username ?? null }, trial: share, schedule_at: when });
      }
      const r = await call("POST", "/api/studio/social/posts", { items: [item], platforms: ["instagram"], accounts: [account], caption, schedule_at: when, spacing_minutes: 0,
        options: { instagram: { trial: share, ...(firstComment ? { first_comment: firstComment } : {}) } }, via: "claude" });
      if (r.status !== 201) return refusal(r, ctx);
      const posts = (r.json.posts ?? []) as any[], failed = posts.filter((p) => p.status === "failed");
      const text = `${when ? `Scheduled for ${when} (UTC)` : r.json.queued ? "Queued: it goes out in the next minutes" : "Sent"} to ${at(acc)} as a Trial Reel.${failed.length ? ` It did not go: ${failed.map((p) => p.error ?? "failed").join("; ")}.` : ""} Follow it with clone8_posts, or at ${PUBLISH}.`;
      return failed.length && failed.length === posts.length ? err(text, { error: "post_failed", posts: posts.map((p) => ({ id: p.id, status: p.status })) }) : ok(text, { posts: posts.map((p) => ({ id: p.id, status: p.status, platforms: p.platforms ?? [] })) });
    },
  },
  {
    group: "post", open: null,
    def: { name: "clone8_auto_replies", title: "Auto-replies",
      description: "The person's auto-reply rules (a keyword in a comment answered with a reply or a DM): each rule's account, keywords, what it sends, whether it is on, and its numbers. Read only. Free to call.",
      inputSchema: { type: "object", properties: {} }, annotations: READ },
    run: async (_a, call, ctx) => {
      const r = await call("GET", "/api/studio/autoreply"); if (r.status !== 200) return refusal(r, ctx);
      if (!r.json.enabled) return ok("Auto-replies are not available on this account yet.", { rules: [] });
      const accounts = (r.json.accounts ?? []) as any[], rules = (r.json.rules ?? []) as any[];
      const who = (id: string | null) => { const x = accounts.find((y) => y.id === id); return x ? at(x) : "an account"; };
      if (!rules.length) return ok(`No auto-replies yet (${r.json.limit ?? 0} can be on at once on this plan). The person sets them up at ${APP_URL}/#studio/replies.`, { rules: [], limit: r.json.limit ?? 0 });
      const lines = rules.map((x) => `${x.active ? "ON" : "off"} · ${who(x.account_id)} · ${(x.keywords ?? []).length ? `"${(x.keywords ?? []).join('", "')}"` : "any comment"}${x.post ? " on one post" : ""} → ${[x.comment_reply ? "a reply" : "", x.dm ? "a DM" : ""].filter(Boolean).join(" + ") || "nothing"}${x.stats ? ` · ${x.stats.triggered ?? 0} triggered, ${x.stats.sent ?? 0} sent` : ""}`);
      return ok(`Auto-replies (${r.json.used ?? rules.filter((x) => x.active).length} of ${r.json.limit ?? "?"} on):\n${lines.join("\n")}\nChanges are made at ${APP_URL}/#studio/replies.`,
        { rules: rules.map((x) => ({ id: x.id, name: x.name ?? "", platform: x.platform ?? null, account: who(x.account_id), keywords: x.keywords ?? [], reply: x.comment_reply ?? null, dm: !!x.dm, active: !!x.active, stats: x.stats ?? null })), limit: r.json.limit ?? null, used: r.json.used ?? null });
    },
  },
];
