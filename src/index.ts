// Render entry point: full Express app with routes + Publer routes.
// Runs as a normal always-on Node server (no serverless cold-start concerns).
import express from "express";
import { createServer } from "node:http";
import { openDoors } from "./doors.js";
import { startDoorWatch } from "./door-watch.js";
import { startServerSpeed } from "./server-speed.js";
import { readFileSync, writeSync } from "node:fs";
import { registerRoutes } from "./routes.js";
import { registerV2Routes } from "./v2-routes.js";
import { registerCreatorVaultRoutes } from "./creatorvault.js";
import { registerReelsScheduleRoutes } from "./reels-schedule.js";
import { registerOnboardingRoutes } from "./onboarding-routes.js";
import { registerAuthEmail } from "./auth-email.js";
import { registerAccountInventory } from "./account-inventory.js";
import { registerAccountHistory } from "./account-history.js";
import { registerOpsPipeline } from "./ops-pipeline.js";
import { registerOpsActions } from "./ops-actions.js";
import { registerClientOnboarding, startIntakeLoop } from "./client-onboarding.js";
import { registerClientOrgRoutes } from "./client-orgs.js";
import { registerClientLearning } from "./client-learning.js";
import { registerLibraryArchive } from "./library-archive.js";
import { registerPublicRoutes, registerInviteRequestInbox } from "./public-routes.js";
import { metaConfig, startMetaCapiLoop } from "./meta-capi.js";
import { registerLibraryImport } from "./library-import.js";
import { registerManagedRoutes } from "./managed-routes.js";
import { registerGenerationRoutes } from "./generation-routes.js";
import { registerHandoffRoutes } from "./handoff-routes.js";
import { startManagedProvisioningWorker } from "./managed-provisioning.js";
import { startIngestionWorker } from "./ingestion-worker.js";
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { dbFetch } from "./db-body.js";
import { configurePublerRate } from "./publer-rate.js";
import { corsMiddleware } from "./cors.js";
import { registerStudio } from "./studio.js";
import { registerMcp } from "./studio-mcp.js";
import { registerTextBot } from "./text-bot/server.js";
import { registerByo } from "./studio-byo.js";
import { registerByoReport } from "./studio-byo-report.js";
import { registerClipsHealth, startClipsWatch } from "./clips-watch.js";
import { registerRunHealth, startRunHealth } from "./run-health.js";
import { startProxyReconcile } from "./proxy-reconcile.js";
import { startFalReconcile } from "./fal-reconcile.js";
import { startCostOverheads } from "./cost-overheads.js";
import { startCheckoutWatch } from "./checkout-watch.js";
import { startDailyMetrics } from "./daily-metrics.js";
import { startFarWatch } from "./clip-cutter-standby.js";
import { refreshTrackerSheet } from "./tracker-sheet.js";
import { registerFailures, startFailureWatch } from "./failure-watch.js";
import { registerLikenessApprovals } from "./studio-likeness.js";
import { registerRoutingReport } from "./studio-routing-report.js";
import { registerLab } from "./studio-lab.js";
import { registerStudioRnd } from "./studio-rnd.js";
import { startByoParkWatch } from "./byo-park-watch.js";
import { startHoldWatch } from "./studio-anime-hold.js";
import { startMarginWatch } from "./margin-watch.js";
import { startSourceCheck } from "./source-check.js";
import { startRecastLoop } from "./studio-recast.js";
import { startCharacterLoop } from "./studio-characters.js";
import { startInstrumentLoop, instrumentLoopSettings } from "./studio-instruments.js";
import { startClipsLoop } from "./studio-clips.js";
import { startTmpGuard } from "./studio-tmp-guard.js";
import { startProcessWatch } from "./process-watch.js";
import { startCaptionsLoop } from "./studio-caption-video.js";
import { startStuntsLoop } from "./studio-stunts.js";
import { startVisualHooksLoop } from "./studio-visual-hooks.js";
import { startSplitLoop } from "./studio-splitscreen-job.js";
import { startUgcLoop } from "./studio-ugc.js";
import { startReshootLoop } from "./studio-reshoot.js";
import { startKageLoop } from "./studio-kage.js";
import { startImportLoop } from "./studio-library.js";
import { PLANS } from "./studio.js";
import { registerAssistant, startAssistantLoop } from "./studio-assistant.js";
import { registerAutomations } from "./studio-automations.js";
import { registerSocial, startSocialLoop } from "./studio-social.js";
import { registerPostUploads } from "./studio-post-uploads.js";
import { registerPostGroups } from "./studio-post-groups.js";
import { registerPostingPlan } from "./studio-posting-plan.js";
import { registerPostCaptions, startPostCaptionsLoop } from "./studio-post-captions.js";
import { registerPostProjects } from "./studio-post-projects.js";
import { registerPostCleanup } from "./studio-post-cleanup.js";
import { registerScheduleAi } from "./studio-schedule-ai.js";
import { registerAutoReplies } from "./studio-autoreply.js";
import { registerPerformance, startPerformanceLoop } from "./studio-performance-routes.js";
import { registerOutputAsset } from "./studio-output-asset.js";
import { registerProducts } from "./studio-products.js";
import { registerTikTokShop } from "./studio-tiktok-shop.js";
import { registerProductAds } from "./studio-product-ads-page.js";
import { registerImageStudio } from "./studio-image.js";
import { registerHooks } from "./studio-hooks.js";
import { registerPeople } from "./studio-people.js";
import { registerCharacters } from "./studio-character-library.js";
import { registerCreators, startCreatorLoop } from "./studio-creators.js";
import { registerAcademy } from "./studio-academy.js";
import { registerVoices } from "./studio-eleven.js";
import { startNoticesLoop } from "./studio-notices.js";
import { startPushLoop } from "./studio-push.js";
import { startNudgesLoop } from "./studio-nudges.js";
import { flushEvents, initEvents } from "./studio-events.js";
import { registerStudioAdmin } from "./studio-admin.js";
import { registerCommunity } from "./studio-community.js";
import { registerLiveClips } from "./studio-live-clips.js";
import { registerAffiliates } from "./studio-affiliates.js";
import { registerTracker } from "./tracker-routes.js";
import { registerEditor } from "./studio-editor.js";
import { registerStudios } from "./studio-studios.js";
import { registerTrendjack } from "./studio-trendjack.js";
import { registerClipHook } from "./studio-clip-hook.js";
import { registerClipHookRun } from "./studio-clip-hook-run.js";
import { registerShorts } from "./studio-shorts-run.js";
import { registerCartoon } from "./studio-cartoon.js";
import { flushCosts, initCosts, registerStudioCosts } from "./studio-costs.js";
import { registerContentPerf, startContentPerfLoop } from "./studio-content-perf-routes.js";
import { stopGracefully, watchSuccessor } from "./studio-leases.js";
import { flushPosthog } from "./posthog.js";
import { registerStoryExam } from "./studio-story-exam.js";
import { registerAnime } from "./studio-anime-show.js";
import { registerFeedback } from "./studio-feedback.js";
import { registerAdStudio } from "./studio-adstudio-routes.js";
import { registerApi } from "./api/router.js";
import { startApiWebhookLoop } from "./api/dispatcher.js";
import { startApiBridgeLoop } from "./api/bridge.js";
import { startApiFundsLoop } from "./api/billing.js";
import compression from "compression";
import { startStallWatch } from "./stall-watch.js";
import WebSocket from "ws";
if (typeof (globalThis as any).WebSocket === "undefined") (globalThis as any).WebSocket = WebSocket;

async function main() {
  const app = express();
  app.disable("x-powered-by");
  // a held main thread says so in the log, with what was open (Dec 10 2026: two-minute freezes that logged nothing)
  startStallWatch(app);
  // Browser origins are allowlisted (src/cors.ts); curl/cron callers never send Origin and are unaffected.
  app.use(corsMiddleware());
  // Reports are large JSON (a 30-day range is ~1.8 MB raw); gzip cuts the transfer by about 10x.
  app.use(compression({ threshold: 1024 }));
  // Capture raw body for HMAC verification (needed by the CreatorVault webhook).
  // Attaching a verify fn to express.json makes rawBody available on req without
  // installing a separate body-consuming middleware, which would hang after json parsed.
  app.use(express.json({
    limit: "5mb",
    verify: (req: any, _res, buf) => { req.rawBody = buf.toString("utf8"); },
  }));

  const http = createServer(app);

  // v2 routes: devices, alerts, overview. Auth middleware from routes.ts applies to POSTs.
  let sb: SupabaseClient | null = null;
  const getSb = () => {
    if (!sb) {
      const url = process.env.SUPABASE_URL;
      const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
      if (!url || !key) throw new Error("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set");
      sb = createClient(url, key, {
        auth: { persistSession: false, autoRefreshToken: false },
        realtime: { params: { eventsPerSecond: 0 } },
        global: { fetch: dbFetch },
      });
    }
    return sb;
  };
  // Capability handler owns its auth; disabled unless explicitly rolled out.
  // All existing /api routes retain their existing default-deny middleware.
  // Every Publer call from this process shares the database-backed request budget.
  configurePublerRate(getSb, "publish");
  registerLibraryImport(app,getSb);
  await registerRoutes(http, app);
  registerV2Routes(app, getSb);
  registerAccountInventory(app, getSb);
  registerAccountHistory(app, getSb);
  registerOpsPipeline(app, getSb);
  registerOpsActions(app, getSb);
  registerClientOnboarding(app, getSb);
  if (process.env.INTAKE_PROCESSOR !== "0") startIntakeLoop(getSb);
  startMetaCapiLoop(getSb, metaConfig()); // retries Lead events for clone8.io applications; off without META_* env
  registerClientOrgRoutes(app, getSb);
  registerClientLearning(app, getSb);
  registerLibraryArchive(app, getSb);
  initEvents(getSb); // the Studio admin panel's event record (studio_events): costs, checkouts, emails, page views
  initCosts(getSb); // the cost ledger (studio_costs): every paid call, with its source
  registerStudio(app, getSb);
  registerByo(app, getSb);
  registerClipsHealth(app, getSb); // the owner's Clips health numbers (src/clips-watch.ts)
  registerRunHealth(app, getSb); // the owner's Health page: waits, lines, problems, the server (src/run-health.ts)
  registerFailures(app, getSb); // the owner's failure list, every tool (src/failure-watch.ts)
  registerLikenessApprovals(app, getSb); // approved character pictures for the cheaper swap renderer (src/studio-likeness.ts)
  registerLab(app, getSb); // admin-only R&D lab: allowlisted picture-host models under a cost cap (src/studio-lab.ts)
  registerRoutingReport(app, getSb); // which renderer swaps used and why, cost and margin (src/studio-routing-report.ts)
  registerStudioRnd(app, getSb); // admin R&D cost: every test spend, by vendor, past/now/forecast (src/studio-rnd.ts)
  registerByoReport(app, getSb); // the owner's cost-vs-price card for films written in a chat (src/studio-byo-report.ts) // Signature written in the person's own chat: the scene tools' routes (src/studio-byo.ts)
  registerMcp(app, getSb); // the Clone8 connector for Claude/ChatGPT (docs/mcp/PLAN.md); off unless STUDIO_MCP_ENABLED, owner-only unless STUDIO_MCP_OPEN
  registerTextBot(app, getSb); // Text Clone8: the assistant people text on Telegram (docs/text-bot/PLAN.md); off unless STUDIO_TEXT_ENABLED, owner-only unless STUDIO_TEXT_OPEN
  registerStudioAdmin(app, getSb); // the owner's Studio admin panel (support@clone8.io only)
  registerCommunity(app, getSb); // Community: the shared library of generative films (off unless STUDIO_COMMUNITY_ENABLED)
  registerEditor(app, getSb); // the editor: a clip's project, saving edits, re-rendering (off unless STUDIO_EDITOR_ENABLED; paying plans)
  registerStudios(app, getSb); // Editing Studios: multi-track projects, ops, quotes (off unless STUDIO_EDITING_STUDIOS_ENABLED; owner-only unless _OPEN)
  registerTrendjack(app, getSb); // Trendjack: real viral videos as templates, run as an ordinary Swap (off unless STUDIO_TRENDJACK_ENABLED; admins only unless _OPEN)
  registerClipHookRun(app, getSb); // a run's hooks: the check of a typed idea, and what happened to them (same switches)
  registerClipHook(app, getSb); // clip hooks: ideas and price before the job (off unless STUDIO_CLIP_HOOKS_ENABLED; admins only unless _OPEN)
  registerCartoon(app, getSb); // Cartoon Channel Studio: shows, cast, episodes, the editing room (off unless STUDIO_CARTOON_ENABLED; admins only unless _OPEN)
  registerShorts(app, getSb); // Shorts Studio: the formats and prices for its page (off unless STUDIO_SHORTS_ENABLED; admins only unless _OPEN)
  registerLiveClips(app, getSb); // Live Clips: the Streams page and link lookups (off unless STUDIO_LIVE_CLIPS_ENABLED; owner-only unless STUDIO_LIVE_CLIPS_OPEN)
  registerStudioCosts(app, getSb); // the admin panel's Money tab: what Clone8 paid, by vendor, tool and step
  registerContentPerf(app, getSb); // the admin panel's Content tab: the organic accounts posting for Clone8 (STUDIO_CONTENT_PERF_ENABLED)
  registerAffiliates(app, getSb); // the admin panel's Affiliate links tab, the site's click beacon and the sign-up claim (STUDIO_AFFILIATES_ENABLED)
  registerTracker(app, getSb); // the admin panel's Tracker tab: the daily numbers and the tests registry, owner only (tracker-routes.ts)
  registerStoryExam(app, getSb, { plans: PLANS }); // the Stories practice exam (admin only; STORY_MASTER_PLAN.md phase 0)
  registerAssistant(app, getSb); // Studio assistant: chat that plans and runs Studio jobs; off without ANTHROPIC_API_KEY
  registerAutomations(app, getSb); // Studio automations: saved plans run again on new files
  registerSocial(app, getSb); // Studio self-serve posting to the person's own socials; off until STUDIO_SOCIAL_ENABLED=true. Not Publer.
  registerPostGroups(app, getSb);
  registerPostingPlan(app, getSb);
  registerPostCaptions(app, getSb); // captions for many videos (watched once, paid) + Smart post
  registerPostProjects(app, getSb); // projects on the Post page: their own boards, accounts, folders and posts
  registerPostCleanup(app, getSb); // delete uploads once posted (the person's setting, on by default)
  registerScheduleAi(app, getSb); // change the schedule in plain words (proposes; the page applies)
  registerPostUploads(app, getSb); // your own videos to post: library usage, a per-network check of each file // posting groups ("Group A" = IG A + TikTok A), drafts and the post tray
  registerAutoReplies(app, getSb); // keyword comments and DMs answered on the person's own accounts (posting service rules)
  registerPerformance(app, getSb); // performance dashboard of the person's linked accounts, the AI overview, chat suggestions
  registerOutputAsset(app, getSb); // a finished video into the library, so any other tool can take it
  registerHooks(app, getSb); // the Cast (preset AI characters with fixed voices) and Hooks (picture first, then lip-synced lines); owner-only
  registerTikTokShop(app, getSb, PLANS); // TikTok Shop Content Studio: product link in, shoppable videos out (STUDIO_TIKTOK_SHOP_ENABLED / _OPEN, both off)
  registerProductAds(app, getSb, PLANS); // Product Ads: story ads as their own page, by template (STUDIO_PRODUCT_ADS_ENABLED / _OPEN)
  registerImageStudio(app, getSb); // Create image: prompt polish and prompt-from-picture for the image page (on with Seedream 5.5)
  registerProducts(app, getSb); // Products: a product picture, read by Claude, and its shots and animations (owner-only until STUDIO_PRODUCTS_OPEN)
  registerPeople(app, getSb); // who is in a clip: faces for the chat card and the Swap page
  registerCharacters(app, getSb); // the pictures a person uses as characters, most used first
  registerCreators(app, getSb); // the Creator Program: paid views on creators' own TikTok / Instagram; off until STUDIO_CREATORS_ENABLED=true
  startCreatorLoop(getSb); // reads enrolled accounts' videos and views every few hours (off with the program)
  registerAcademy(app, getSb); // Clone8 Academy steps and saved progress; behind STUDIO_ACADEMY_ENABLED / _OPEN
  registerVoices(app); // the voice library for the picker and the chat's voice card; empty without ELEVENLABS_API_KEY
  startRecastLoop(getSb); // Clone8 Studio Recast: only runs when HIGGSFIELD_API_KEY is set
  startCharacterLoop(getSb); // Studio characters (Soul portraits); off without HIGGSFIELD_API_KEY
  { const l = instrumentLoopSettings(process.env); startInstrumentLoop(getSb, {}, l.tickMs, l.parallel); } // Studio instruments (every other platform model); off until STUDIO_INSTRUMENTS_ENABLED=true
  startClipsLoop(getSb, { plans: PLANS });
  startTmpGuard(getSb); // Render evicts the whole server past 2 GB of temp files (studio-tmp-guard.ts)
  startProcessWatch(); // which programs use the CPU and whether their run is still going; only looks (process-watch.ts)
  startPostCaptionsLoop(getSb); // batches of post captions (their own job lane)
  startCaptionsLoop(getSb); // captions burned into videos; one at a time, never while clips are cutting
  startKageLoop(getSb); // Kage remixes (Claude plans, the platform renders every shot at once); off until STUDIO_KAGE_ENABLED=true
  void import("./studio-youtube.js").then((m) => m.ffmpegReport()).then((r) => console.log(`[clips] ffmpeg: ${r}`)).catch(() => undefined); // Clips from long videos, one run at a time; needs ANTHROPIC_API_KEY plus ScrapeCreators or ElevenLabs
  startImportLoop(getSb, { plans: PLANS }); // bulk link imports into the library; needs SCRAPECREATORS_API_KEY
  startContentPerfLoop(getSb); // hourly readings of the content accounts (studio-content-perf-routes.ts); needs STUDIO_CONTENT_PERF_ENABLED and SCRAPECREATORS_API_KEY
  void import("./vendor-alerts.js").then((m) => { m.startScrapeCreatorsWatch(); m.startElevenLabsWatch(); }).catch(() => undefined); // emails the owner when ScrapeCreators' credits run low or out (src/vendor-alerts.ts)
  startClipsWatch(getSb); // emails the owner when a Clips run fails on our side, falls back, loses margin or sticks; a daily summary at 07:00 PT
  startFarWatch(getSb); // the extra cutting machines: the day's cost, its safety limit, and one email after midnight PT (clip-cutter-standby.ts)
  startRunHealth(getSb); // every 5 minutes: the queue, the server, problems inside runs; owner alerts and a daily health email
  startProxyReconcile(getSb); // squares the YouTube proxy's cost with IPRoyal's own daily count (off without IPROYAL_API_TOKEN)
  startFalReconcile(getSb); // books fal usage no run recorded (lab tests on the key) as R&D, daily (off without FAL_BILLING_KEY)
  startCostOverheads(getSb); // Stripe's real fees and the fixed monthly bills, a row each per day (cost-overheads.ts)
  startCheckoutWatch(getSb); // how each Stripe checkout ended and why cards were declined, hourly, read-only (checkout-watch.ts)
  startDailyMetrics(getSb, { after: async (sb, internal) => { await refreshTrackerSheet(sb, internal); } }); // the daily tracker, then the same numbers as a Google Sheet (tracker-sheet.ts); before: the daily tracker: each Pacific day's funnel, sales, cancels, runs and cost in studio_daily_metrics (daily-metrics.ts)
  startFailureWatch(getSb); // emails the owner about every customer failure in any tool (with the full reason and repeats); a daily summary at 07:30 PT
  startByoParkWatch(getSb); // films written in the person's own Claude that were parked: emails them to continue, expires them after 7 days (credits back)
  startHoldWatch(getSb); // anime films waiting for their person (a famous character refused): one email, and the stop after 24 hours (studio-anime-hold.ts)
  void import("./studio-show-read.js").then((m) => m.startRoomReader(getSb)).catch(() => undefined); // the files of an Anime Studio show, read into its rulebook (advanced mode; studio-show-read.ts)
  startMarginWatch(getSb); // any paid run of any feature (Clips aside: clips-watch) that ends under the 50 % margin floor is emailed to the owner
  startSourceCheck(); // every Clips source (Twitch, Kick, YouTube) walked from this server every 6 hours; the owner is emailed when one fails (src/source-check.ts)
  startAssistantLoop(getSb); // Studio assistant runs: chains one job per confirmed step
  startSocialLoop(getSb); // reads back post statuses the social webhook left behind
  startPerformanceLoop(getSb); // daily refresh for people who opened the dashboard this week
  startNoticesLoop(getSb); // Clone8 Studio emails: only runs when RESEND_API_KEY is set
  startPushLoop(getSb); // iPhone push notices: only runs when the APNS_* settings are set
  startNudgesLoop(getSb); // emails to sign-ups without a plan (30 minutes, then a day); off unless STUDIO_NUDGES=on
  startStuntsLoop(getSb); // Studio stunts (impossible endings on a person's clip); off until STUDIO_STUNTS_ENABLED=true
  startVisualHooksLoop(getSb); // Studio hooks (a moment of a person's clip where their hands are feet); off until STUDIO_VISUAL_HOOKS_ENABLED=true
  startSplitLoop(getSb); // Studio split screen (a clip over a gameplay loop); off until STUDIO_SPLITSCREEN_ENABLED=true
  startUgcLoop(getSb); // Studio UGC Skills (a creator's takes over a template's screen recording); off until STUDIO_UGC_ENABLED=true
  startReshootLoop(getSb); // Studio reshoot (a one-camera take re-filmed as a multi-camera edit); off until STUDIO_RESHOOT_ENABLED=true
  registerPublicRoutes(app, getSb);
  registerInviteRequestInbox(app, getSb);
  registerManagedRoutes(app, getSb);
  registerGenerationRoutes(app, getSb);
  registerHandoffRoutes(app, getSb);
  registerCreatorVaultRoutes(app, getSb);
  registerReelsScheduleRoutes(app, getSb);
  registerOnboardingRoutes(app, getSb);
  registerAuthEmail(app); // sign-in emails with a code, sent by us through Resend (Supabase Send Email Hook; off until AUTH_EMAIL_HOOK_SECRET)
  registerAnime(app, getSb); // Anime Studio: shows, the series the director writes, cast and voices (off unless STUDIO_ANIME_ENABLED; admins only unless _OPEN)
  registerFeedback(app, getSb); // thumbs up or down on a finished anime generation, and what was wrong (studio-feedback.ts)
  registerAdStudio(app, getSb); // Brand Studio: brands, storyboards, the film order (off unless STUDIO_ADSTUDIO_ENABLED; admins only unless _OPEN)
  registerApi(app, getSb); // the Clone8 API (docs/api/PLAN.md): /v1 with API keys and the developer portal's routes; off unless STUDIO_API_ENABLED, owner-only unless STUDIO_API_OPEN
  startApiWebhookLoop(getSb); // the API's signed webhooks for finished jobs; off with the API
  startApiBridgeLoop(getSb); // hands the API's live jobs to the Studio's own Captions and Clips workers and settles them in dollars; off with the API
  startApiFundsLoop(getSb); // writes off API funds left 12 months after they were added (the API Terms); off with the API

  // Sprint 3.3: background ingestion worker (setInterval poller).
  // Disabled by setting INGESTION_WORKER_DISABLED=1 (e.g. in tests).
  startIngestionWorker(getSb);
  startManagedProvisioningWorker(getSb);

  app.get("/", (_req, res) => res.json({ ok: true, service: "tradvio-reels-backend" }));
  app.get("/healthz", (_req, res) => res.status(200).send("ok"));

  const port = Number(process.env.PORT || 10000);
  const doors = await openDoors(http, port, "0.0.0.0"); // one, or several with STUDIO_DOORS (doors.ts)
  console.log(`[server] listening on :${port}`);
  startDoorWatch(http, port, doors.count);
  startServerSpeed(port); // slow answers with room to spare: an email (docs/incidents/2026-12-28-morning-slow-server.md)
  // A deploy or restart (Render: SIGTERM 60 s after the new server takes traffic, then 30 s to SIGKILL): no more jobs
  // taken, requests in flight finish, every Studio job held goes back to the queue at once, buffers are written
  // (studio-leases.ts). process.on, not once: a repeat signal is ignored inside.
  // Nov 20 2026: no "[shutdown]" line has ever appeared on Render since this went live (Nov 15), and the old server
  // keeps working until the SIGKILL, so the SIGTERM is not reaching this process. Who started us is logged at boot and
  // every signal is logged the moment it lands (written straight to stdout), so a deploy shows where it goes.
  console.log(`[boot] ${processLineage()}`);
  // a newer server announces itself; this one then stops taking jobs instead of running them on old code for a minute
  watchSuccessor(getSb);
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, () => {
    try { writeSync(1, `[signal] ${signal} received by pid ${process.pid}\n`); } catch { /* stdout gone: carry on */ }
    void stopGracefully({ signal, sb: getSb, server: doors, flush: [flushEvents, flushCosts, flushPosthog], waitMs: 10_000 });
  });
}

/** This process, its parent and pid 1, with their command lines (Linux /proc; "?" elsewhere), plus whether this
 *  process leads its own group: enough to see which process a platform's stop signal goes to. */
function processLineage(): string {
  const cmd = (pid: number | string) => { try { return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean).join(" ").slice(0, 120) || "?"; } catch { return "?"; } };
  let group = "?";
  // (/proc/self/stat after the command's closing parenthesis: state, ppid, pgrp, session, ...)
  try { const s = readFileSync("/proc/self/stat", "utf8"); const f = s.slice(s.lastIndexOf(")") + 2).split(" "); group = `pgid ${f[2]}, sid ${f[3]}`; } catch { /* not Linux */ }
  return `pid ${process.pid} (${group}); parent ${process.ppid}: ${cmd(process.ppid)}; pid 1: ${cmd(1)}`;
}

main().catch((e) => {
  console.error("[server] fatal:", e);
  process.exit(1);
});
