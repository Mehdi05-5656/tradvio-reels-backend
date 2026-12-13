// Connector v2, group "clips" (docs/api/INTEGRATIONS_PLAN.md §2.2). See mcp-v2/common.ts for the rules every tool follows.
//
// Each spend tool sends exactly the body its page sends (tradvio-reels-v2, feat/studio):
//   clone8_make_clips        Clips.tsx:68             { tool: "clips", asset_id, options: { url, language, quality, format, length, count?, captions? } }
//   clone8_make_live_clips   LiveClips.tsx:113        { tool: "clips", asset_id: null, options: { url, length, strictness, quality, scope?, count?, captions? } }
//   clone8_make_captions     Captions.tsx:48 and :51  { tool: "captions", asset_id: null, options: { items: [{ asset_id, words: null }], style, keywords, fillers, censor } }
//   clone8_make_viral_hook   ViralHook.tsx:139        { tool: "instrument", asset_id: null, options: { clip_hook_pack: { items: [{ asset_id, kind? | event? }] } } }
//   clone8_make_split_screen SplitScreen.tsx:58, :288 { tool: "splitscreen", asset_id, options: { loop_id, layout, caption_style } }
import type { FeatureTool, Result } from "./common.js";
import { ASSET, CONFIRM, MAKE, READ, err, isUuid, ok, priceOrStart, refusal } from "./common.js";
import { PRESETS, presetById } from "../caption-engine.js";
import { SEAM_SNAPS, cleanLayout } from "../splitscreen-layout.js";

// The page's own choices (Clips.tsx: LANGUAGES, CLIP_LENGTHS in lib/library.ts, CLIP_CAPTION_STYLES at :245)
const LENGTHS = ["short", "standard", "long", "minute"] as const;
const LANGUAGES = ["original", "en", "es", "pt", "fr", "de", "it", "ja", "ko", "hi", "ar", "id"] as const;
const CLIP_CAPTION_STYLES = ["bold_pop", "pill", "comic", "karaoke", "neon", "minimal"] as const;
const STRICTNESS = ["best", "balanced", "more"] as const;          // LiveClips.tsx:39
const PARTS = ["latest_30", "latest_60", "latest_120", "all"] as const; // lib/live-part.ts PART_CHOICES
const SPLIT_STYLES = ["bold_pop", "pill", "one_word"] as const;   // SplitScreen.tsx:37
const HOOK_MAX = 10;                                               // lib/viral-hook.ts HOOK_MAX
const CAPTION_MAX = 50;                                            // caption-source.tsx MAX_ITEMS

/** Twitch and Kick links, read as the Studio reads them. Loaded when used: live-sources.ts reaches back to studio.ts,
 *  which loads the connector, so a top-level import here would be a cycle. */
const streamLink = async (raw: unknown) => (await import("../live-sources.js")).parseStreamLink(raw);
const isYouTube = (url: string) => { try { return /(^|\.)(youtube\.com|youtu\.be)$/.test(new URL(url.trim()).hostname.toLowerCase()); } catch { return false; } };
const pick = <T extends string>(v: unknown, list: readonly T[], d: T): T | null => (v == null || v === "" ? d : (list as readonly string[]).includes(String(v)) ? (String(v) as T) : null);
const bad = (text: string, error = "bad_input"): Result => err(text, { error });
/** The captions switch of the Clips and Live Clips pages: a style id, or none. */
const clipCaptions = (style: unknown) => (style ? { captions: { style: { id: String(style) }, keywords: true, fillers: true } } : {});
const countOf = (v: unknown): number | null | false => { if (v == null || v === "") return null; const n = Number(v); return Number.isInteger(n) && n >= 1 && n <= 50 ? n : false; };

const LENGTH = { type: "string", enum: LENGTHS, description: "how long each clip is: short (15-30 s), standard (about 30 s, the default), long (45-90 s), minute (61 s or more)" };
const COUNT = { type: "integer", minimum: 1, maximum: 50, description: "how many clips; leave out and Clone8 suggests what the video likely holds" };
const QUALITY = { type: "string", enum: ["720", "1080"], description: "720 (default, every plan) or 1080 HD (Creator plan and up)" };
const CLIP_CAPS = { type: "string", enum: CLIP_CAPTION_STYLES, description: "burn captions into every clip in this style; leave out for none" };

export const CLIPS_TOOLS: FeatureTool[] = [
  {
    group: "clips", open: "clips",
    def: { name: "clone8_make_clips", title: "Make clips from a long video",
      description: "Cut the best moments of a long video into ready clips for TikTok, Reels and Shorts. From a YouTube link or a video in the person's library. Without confirm it returns the price only; with confirm: true it starts and spends the credits. Twitch or Kick: use clone8_make_live_clips.",
      inputSchema: { type: "object", properties: {
        link: { type: "string", description: "a YouTube video link" }, asset_id: ASSET,
        length: LENGTH, count: COUNT,
        format: { type: "string", enum: ["vertical", "original"], description: "vertical 9:16 (default) or the video's own shape" },
        language: { type: "string", enum: LANGUAGES, description: "YouTube links only: the voice track (original, the default, or a dubbed one)" },
        quality: { ...QUALITY, description: `YouTube links only: ${QUALITY.description}` },
        captions: CLIP_CAPS, confirm: CONFIRM,
      } }, annotations: MAKE },
    run: async (a, call, ctx) => {
      const link = String(a.link ?? "").trim(), asset = a.asset_id ? String(a.asset_id) : "";
      if (!!link === !!asset) return bad("Give either a YouTube link or a library video's asset_id.");
      if (asset && !isUuid(asset)) return bad("That asset id is not right. clone8_library lists them.");
      if (link && !isYouTube(link)) return bad((await streamLink(link)) ? "That is a Twitch or Kick link: use clone8_make_live_clips." : "Clips takes YouTube links. For another site, the person uploads the video to their library first.", "unsupported_link");
      const length = pick(a.length, LENGTHS, "standard"), format = pick(a.format, ["vertical", "original"] as const, "vertical");
      const language = pick(a.language, LANGUAGES, "original"), quality = pick(a.quality, ["720", "1080"] as const, "720");
      const style = a.captions ? pick(a.captions, CLIP_CAPTION_STYLES, "bold_pop") : null, count = countOf(a.count);
      if (!length || !format || !language || !quality || (a.captions && !style) || count === false) return bad("One of the choices is not one the page offers. See this tool's options.");
      // Clips.tsx:68
      const options = { ...(link ? { url: link, language, quality } : {}), format, length, ...(count ? { count } : {}), ...clipCaptions(style) };
      return priceOrStart(call, { tool: "clips", asset_id: asset || null, options }, a.confirm, ctx, { page: "clips", feature: "clone8_make_clips", what: "Clips" });
    },
  },
  {
    group: "clips", open: "live_clips",
    def: { name: "clone8_live_lookup", title: "Find a stream's broadcasts",
      description: "Read a Twitch or Kick channel (or one broadcast's link) and list its past broadcasts and the one on now, each with the link clone8_make_live_clips takes. Or search Twitch creators by name. Free to call.",
      inputSchema: { type: "object", properties: { link: { type: "string", description: "a Twitch or Kick channel or broadcast link" }, name: { type: "string", description: "or a Twitch creator's name to search for" } } }, annotations: READ },
    run: async (a, call, ctx) => {
      const link = String(a.link ?? "").trim(), name = String(a.name ?? "").trim().replace(/^@/, "");
      if (link) {
        if (!(await streamLink(link))) return bad("That is not a Twitch or Kick link: a channel, or one of its past broadcasts.", "unsupported_link");
        const r = await call("GET", `/api/studio/live/lookup?url=${encodeURIComponent(link)}`); if (r.status !== 200) return refusal(r, ctx);
        const ch = r.json.channel ?? {}, list = ((r.json.broadcasts ?? []) as any[]).slice(0, 20);
        const lines = list.map((b) => `${b.live ? "ON NOW · " : ""}${b.title || "(untitled)"} · ${Math.round(Number(b.seconds) / 60)} min · ${String(b.started_at ?? "").slice(0, 10)} · ${b.url}`);
        const head = `${ch.channel ?? ch.login ?? "Channel"} on ${r.json.platform}${ch.live ? " (live now)" : ""}.`;
        return ok(list.length ? `${head} Broadcasts:\n${lines.join("\n")}` : `${head} No broadcast long enough to clip yet.`,
          { platform: r.json.platform, channel: { login: ch.login ?? null, name: ch.channel ?? null, live: !!ch.live }, live_mode: !!r.json.live_mode, broadcasts: list.map((b) => ({ url: b.url, title: b.title ?? null, seconds: b.seconds, started_at: b.started_at ?? null, live: !!b.live })) });
      }
      if (name.length < 2) return bad("Give a Twitch or Kick link, or at least two letters of a creator's name.");
      const r = await call("GET", `/api/studio/live/search?q=${encodeURIComponent(name.slice(0, 40))}`); if (r.status !== 200) return refusal(r, ctx);
      const hits = ((r.json.creators ?? []) as any[]).slice(0, 8);
      const url = (c: any) => c.url ?? `https://www.twitch.tv/${c.login}`;
      return ok(hits.length ? `Twitch creators:\n${hits.map((c) => `${c.channel || c.login}${c.live ? " (live now)" : ""}: ${url(c)}`).join("\n")}\nRead one with clone8_live_lookup and its link.` : "No Twitch creator by that name.",
        { creators: hits.map((c) => ({ login: c.login, name: c.channel || c.login, live: !!c.live, url: url(c) })) });
    },
  },
  {
    group: "clips", open: "live_clips",
    def: { name: "clone8_make_live_clips", title: "Make clips from a stream",
      description: "Cut the best moments of a Twitch or Kick broadcast (past, or the one on now) into ready vertical clips. Take the broadcast's link from clone8_live_lookup. Without confirm it returns the price only; with confirm: true it starts and spends the credits.",
      inputSchema: { type: "object", properties: {
        broadcast: { type: "string", description: "the broadcast's link from clone8_live_lookup" },
        length: LENGTH, count: COUNT,
        strictness: { type: "string", enum: STRICTNESS, description: "best (fewer, stronger), balanced (default), more (a looser bar)" },
        part: { type: "string", enum: PARTS, description: "a stream on now only: which part to read, latest_60 (default), latest_30, latest_120 or all of it so far" },
        quality: QUALITY, captions: CLIP_CAPS, confirm: CONFIRM,
      }, required: ["broadcast"] }, annotations: MAKE },
    run: async (a, call, ctx) => {
      const link = await streamLink(a.broadcast);
      if (!link) return bad("That is not a Twitch or Kick link. clone8_live_lookup lists a channel's broadcasts.", "unsupported_link");
      if (link.kind !== "vod") return bad("That is a channel: pick one of its broadcasts with clone8_live_lookup.", "pick_broadcast");
      const length = pick(a.length, LENGTHS, "standard"), strictness = pick(a.strictness, STRICTNESS, "balanced"), quality = pick(a.quality, ["720", "1080"] as const, "720");
      const style = a.captions ? pick(a.captions, CLIP_CAPTION_STYLES, "bold_pop") : null, count = countOf(a.count), part = a.part ? pick(a.part, PARTS, "latest_60") : null;
      if (!length || !strictness || !quality || (a.captions && !style) || (a.part && !part) || count === false) return bad("One of the choices is not one the page offers. See this tool's options.");
      // the page reads the link first and picks the broadcast from the answer (LiveClips.tsx:104-110): its url is what is
      // sent, and a stream on now (in the live flow) carries which part to read (LiveClips.tsx:111-112)
      const r = await call("GET", `/api/studio/live/lookup?url=${encodeURIComponent(link.url)}`); if (r.status !== 200) return refusal(r, ctx);
      const b = ((r.json.broadcasts ?? []) as any[])[0];
      if (!b?.url) return bad("That broadcast could not be read. clone8_live_lookup lists the channel's broadcasts.", "video_not_found");
      const liveFlow = !!b.live && !!r.json.live_mode;
      if (part && !liveFlow) return bad("part is only for a stream that is on now; a past broadcast is read whole. Leave part out.", "bad_input");
      // LiveClips.tsx:113
      const options = { url: b.url, length, strictness, quality, ...(liveFlow ? { scope: part ?? "latest_60" } : {}), ...(count ? { count } : {}), ...clipCaptions(style) };
      return priceOrStart(call, { tool: "clips", asset_id: null, options }, a.confirm, ctx, { page: "live", feature: "clone8_make_live_clips", what: "Live clips" });
    },
  },
  {
    group: "clips", open: "captions",
    def: { name: "clone8_make_captions", title: "Add captions to videos",
      description: "Burn word-timed captions into one or more of the person's library videos (up to 50, each up to 15 minutes); each comes back as a new video. Without confirm it returns the price only; with confirm: true it starts and spends the credits.",
      inputSchema: { type: "object", properties: {
        asset_ids: { type: "array", items: ASSET, minItems: 1, maxItems: CAPTION_MAX },
        style: { type: "string", enum: PRESETS.map((p) => p.id), description: `the caption look (default ${PRESETS[0].id}): ${PRESETS.map((p) => `${p.id} (${p.name})`).join(", ")}` },
        keywords: { type: "boolean", description: "colour the key words (default true)" },
        fillers: { type: "boolean", description: "keep filler words like um and uh (default true)" },
        censor: { type: "boolean", description: "hide swear words (default false)" },
        confirm: CONFIRM,
      }, required: ["asset_ids"] }, annotations: MAKE },
    run: async (a, call, ctx) => {
      const ids = [...new Set((Array.isArray(a.asset_ids) ? a.asset_ids : []).map(String))] as string[];
      if (!ids.length || ids.some((id) => !isUuid(id))) return bad("Give the videos' asset ids from clone8_library.");
      if (ids.length > CAPTION_MAX) return bad(`Up to ${CAPTION_MAX} videos at a time.`);
      if (a.style != null && !PRESETS.some((p) => p.id === a.style)) return bad("That caption style is not one the page offers. See this tool's options.");
      // Captions.tsx:47-51: the chosen preset as the style, the three switches, and each video with its (unedited) words
      const options = { items: ids.map((id) => ({ asset_id: id, words: null })), style: presetById(a.style ?? PRESETS[0].id), keywords: a.keywords !== false, fillers: a.fillers !== false, censor: a.censor === true };
      return priceOrStart(call, { tool: "captions", asset_id: null, options }, a.confirm, ctx, { page: "captions", feature: "clone8_make_captions", what: "Captions" });
    },
  },
  {
    group: "clips", open: "clip_hooks",
    def: { name: "clone8_viral_hook_ideas", title: "Viral hook ideas for a clip",
      description: "Look at one of the person's clips and list the viral hooks (an impossible event in its first seconds) that fit it, each with its kind for clone8_make_viral_hook. Give kind to check one hook on that clip. Free to call.",
      inputSchema: { type: "object", properties: { asset_id: ASSET, kind: { type: "string", description: "one hook kind to check on this clip" } }, required: ["asset_id"] }, annotations: READ },
    run: async (a, call, ctx) => {
      const id = String(a.asset_id ?? ""); if (!isUuid(id)) return bad("Give the clip's asset id from clone8_library.");
      // lib/studio.ts clipHookIdeas: { asset_id, kinds? } (ViralHook.tsx:133 and :214)
      const r = await call("POST", "/api/studio/clip-hook/ideas", { asset_id: id, ...(a.kind ? { kinds: [String(a.kind)] } : {}) }, { timeoutMs: 90_000 });
      if (r.status !== 200) return refusal(r, ctx);
      const ideas = ((r.json.ideas ?? []) as any[]).filter((i) => i.kind);
      if (!r.json.candidate || !ideas.length) return ok(`No hook fits this clip${r.json.why ? `: ${String(r.json.why).replace(/\.$/, "")}` : ""}.`, { fits: false, why: r.json.why ?? null, ideas: [] });
      return ok(`Hooks that fit this clip:\n${ideas.map((i) => `- ${i.kind}: ${i.title}`).join("\n")}\nMake one with clone8_make_viral_hook (that kind), or leave the kind out and Clone8 picks.`,
        { fits: true, scene: r.json.scene ?? null, ideas: ideas.map((i) => ({ kind: i.kind, title: i.title })) });
    },
  },
  {
    group: "clips", open: "clip_hooks",
    def: { name: "clone8_make_viral_hook", title: "Add a viral hook to clips",
      description: "Add a viral hook (an impossible event in the first seconds) to up to 10 of the person's clips, one hook each: a kind from clone8_viral_hook_ideas, the person's own idea in words (outdoor clips only), or neither and Clone8 picks. Without confirm it returns the price only; with confirm: true it starts and spends the credits.",
      inputSchema: { type: "object", properties: {
        clips: { type: "array", minItems: 1, maxItems: HOOK_MAX, items: { type: "object", properties: {
          asset_id: ASSET, kind: { type: "string", description: "a hook kind from clone8_viral_hook_ideas" },
          idea: { type: "string", minLength: 12, maxLength: 500, description: "or the person's own hook in their words" } }, required: ["asset_id"] } },
        confirm: CONFIRM,
      }, required: ["clips"] }, annotations: MAKE },
    run: async (a, call, ctx) => {
      const list: any[] = Array.isArray(a.clips) ? a.clips : [];
      if (!list.length || list.length > HOOK_MAX) return bad(`Give 1 to ${HOOK_MAX} clips.`);
      const items: Array<{ asset_id: string; kind?: string; event?: string }> = [];
      for (const c of list) {
        const id = String(c?.asset_id ?? ""); if (!isUuid(id)) return bad("A clip's asset id is not right. clone8_library lists them.");
        const idea = String(c?.idea ?? "").replace(/\s+/g, " ").trim();
        if (idea && c?.kind) return bad("Give each clip a kind or an idea, not both.");
        if (idea && idea.length < 12) return bad("An idea needs at least 12 characters.");
        // lib/viral-hook.ts itemsOf: { asset_id, event } for the person's own words, { asset_id, kind } for a picked hook, { asset_id } to let Clone8 pick
        items.push(idea ? { asset_id: id, event: idea.slice(0, 500) } : c?.kind ? { asset_id: id, kind: String(c.kind) } : { asset_id: id });
      }
      // ViralHook.tsx:139
      return priceOrStart(call, { tool: "instrument", asset_id: null, options: { clip_hook_pack: { items } } }, a.confirm, ctx, { page: "hook", feature: "clone8_make_viral_hook", what: "Viral hooks", timeoutMs: 90_000 });
    },
  },
  {
    group: "clips", open: "splitscreen",
    def: { name: "clone8_split_screen_options", title: "Split screen gameplays",
      description: "The gameplay loops a split screen can use (each with its id and kind), the caption looks and the price. Free to call.",
      inputSchema: { type: "object", properties: { kind: { type: "string", description: "only this kind of gameplay" } } }, annotations: READ },
    run: async (a, call, ctx) => {
      const r = await call("GET", "/api/studio/splitscreen/config"); if (r.status !== 200) return refusal(r, ctx);
      const loops = ((r.json.loops ?? []) as any[]).filter((l) => !a.kind || l.kind === a.kind);
      const kinds = ((r.json.kinds ?? []) as any[]).map((k) => ({ id: k.id, label: k.label }));
      return ok(`Split screen: ${r.json.price?.credits ?? "?"} credits a video, clips up to ${Math.round(Number(r.json.limits?.max_seconds ?? 180) / 60)} minutes.\nGameplays:\n${loops.map((l) => `- ${l.id}: ${l.name} (${l.kind})`).join("\n") || "(none)"}\nCaption looks: ${SPLIT_STYLES.join(", ")}.`,
        { credits: r.json.price?.credits ?? null, kinds, loops: loops.map((l) => ({ id: l.id, name: l.name, kind: l.kind })), caption_styles: [...SPLIT_STYLES] });
    },
  },
  {
    group: "clips", open: "splitscreen",
    def: { name: "clone8_make_split_screen", title: "Make a split screen",
      description: "Put one of the person's clips (up to 3 minutes) over a gameplay loop: the clip on one half, the gameplay on the other, or the gameplay full screen with the clip heard. Framed automatically as on the page. Without confirm it returns the price only; with confirm: true it starts and spends the credits.",
      inputSchema: { type: "object", properties: {
        asset_id: ASSET, gameplay: { type: "string", description: "a gameplay id from clone8_split_screen_options" },
        layout: { type: "string", enum: ["split", "full"], description: "split (default) or full: the gameplay fills the screen and the clip is heard, not seen" },
        clip_on: { type: "string", enum: ["top", "bottom"], description: "split only: where the clip sits (default: as framed automatically)" },
        seam: { type: "number", enum: [...SEAM_SNAPS], description: "split only: the share of the height on top (default: as framed automatically)" },
        captions: { type: "boolean", description: "the person's words on the seam (default true)" },
        caption_style: { type: "string", enum: SPLIT_STYLES, description: "default bold_pop" },
        confirm: CONFIRM,
      }, required: ["asset_id", "gameplay"] }, annotations: MAKE },
    run: async (a, call, ctx) => {
      const id = String(a.asset_id ?? ""); if (!isUuid(id)) return bad("Give the clip's asset id from clone8_library.");
      const mode = pick(a.layout, ["split", "full"] as const, "split"), style = pick(a.caption_style, SPLIT_STYLES, "bold_pop");
      if (!mode || !style || (a.clip_on != null && a.clip_on !== "top" && a.clip_on !== "bottom") || (a.seam != null && !(SEAM_SNAPS as readonly number[]).includes(Number(a.seam)))) return bad("One of the choices is not one the page offers. See this tool's options.");
      const cfg = await call("GET", "/api/studio/splitscreen/config"); if (cfg.status !== 200) return refusal(cfg, ctx);
      const loop = ((cfg.json.loops ?? []) as any[]).find((l) => l.id === a.gameplay);
      if (!loop) return bad("That gameplay is not in the library. clone8_split_screen_options lists them.", "splitscreen_no_loop");
      // the editor opens framed by the auto-sizer for this clip and loop (SplitScreen.tsx:271-278), then the person's choices
      const fr = await call("POST", "/api/studio/splitscreen/frame", { asset_id: id, loop_id: loop.id }, { timeoutMs: 90_000 }); if (fr.status !== 200) return refusal(fr, ctx);
      const layout = cleanLayout({ ...(fr.json.layout ?? {}), game: loop.box, captions: a.captions !== false, mode,
        ...(a.clip_on ? { swap: a.clip_on === "bottom" } : {}), ...(a.seam != null ? { seam: Number(a.seam) } : {}) });
      // SplitScreen.tsx:288 (onMake) and :58 (submit)
      return priceOrStart(call, { tool: "splitscreen", asset_id: id, options: { loop_id: loop.id, layout, caption_style: style } }, a.confirm, ctx, { page: "splitscreen", feature: "clone8_make_split_screen", what: "Split screen" });
    },
  },
];
