// Connector v2, group "make" (docs/api/INTEGRATIONS_PLAN.md §2.2): what Clone8 can make for this person now, and getting
// footage in from an agent that runs on a computer (Claude Code, Codex, Cursor).
//
// Footage cannot travel through a chat. An agent with a shell can send a local file, though: clone8_upload_link asks
// the Studio's own upload route (POST /api/studio/assets/upload-url, the one the website's uploader uses, with the same
// plan limits and the same "same file again" reuse) for a signed upload address, and hands back the one command that
// sends the file. clone8_upload_done then marks it ready (POST /api/studio/assets/:id/complete). No new route.
import type { FeatureTool } from "./common.js";
import { APP_URL, READ, err, isUuid, ok, refusal } from "./common.js";

const LIBRARY = `${APP_URL}/#studio/library`;
const VIDEO = /\.(mp4|mov|m4v)$/i, PICTURE = /\.(jpe?g|png|webp)$/i;

/** Every feature the v2 tools reach, by the Studio's open-switch key, with the tools that make it. */
export const FEATURES: { open: string; name: string; what: string; tools: string[] }[] = [
  { open: "clips", name: "Clips", what: "short vertical clips from a long video or a YouTube link", tools: ["clone8_make_clips"] },
  { open: "live_clips", name: "Live Clips", what: "clips from a Twitch or Kick stream", tools: ["clone8_live_lookup", "clone8_make_live_clips"] },
  { open: "captions", name: "Captions", what: "word-timed captions on a video", tools: ["clone8_make_captions"] },
  { open: "clip_hooks", name: "Viral Hook", what: "an impossible event in the first seconds of a clip", tools: ["clone8_viral_hook_ideas", "clone8_make_viral_hook"] },
  { open: "splitscreen", name: "Split screen", what: "a clip over a gameplay loop", tools: ["clone8_split_screen_options", "clone8_make_split_screen"] },
  { open: "tiktok_shop", name: "TikTok Shop", what: "shoppable videos from a product link", tools: ["clone8_shop_products", "clone8_shop_find", "clone8_shop_plan", "clone8_make_shop_videos"] },
  { open: "product_ads", name: "Product Ads", what: "a short 'caught on camera' story ad for a product", tools: ["clone8_product_ad_plan", "clone8_make_product_ad"] },
  { open: "clone", name: "Remake", what: "a video that works, remade with the person's own people, products and places", tools: ["clone8_remake_videos", "clone8_make_remake"] },
  { open: "blueprint_versions", name: "Versions", what: "several openings and looks of one video, to test", tools: ["clone8_versions_read", "clone8_make_versions"] },
  { open: "shorts", name: "AI Shorts", what: "a Short in one of six formats, in series", tools: ["clone8_shorts_formats", "clone8_make_short"] },
  { open: "cartoon", name: "Cartoon Channel", what: "an episode of the person's cartoon show", tools: ["clone8_cartoon_shows", "clone8_make_cartoon_episode"] },
  { open: "drama", name: "Cliffhanger", what: "a micro-drama episode", tools: ["clone8_make_cliffhanger"] },
  { open: "reshoot", name: "Reshoot", what: "one take re-filmed as a multi-camera edit", tools: ["clone8_reshoot_plan", "clone8_make_reshoot"] },
  { open: "stunts", name: "Stunts", what: "an impossible ending on the person's own clip", tools: ["clone8_stunt_ideas", "clone8_make_stunt"] },
  { open: "editing_studios", name: "Editing Studios", what: "a video opened as an editable project, then exported", tools: ["clone8_edit_open", "clone8_edit_read", "clone8_edit_export"] },
];

export const MAKE_TOOLS: FeatureTool[] = [
  {
    group: "make", open: null,
    def: { name: "clone8_features", title: "What Clone8 can make", description: "Every Clone8 feature open to this person right now, what each makes and which tools make it. Free to call. Stories, Motivation and Films are in clone8_catalog.", inputSchema: { type: "object", properties: {} }, annotations: READ },
    run: async (_a, call, ctx) => {
      const r = await call("GET", "/api/studio/plans"); if (r.status !== 200) return refusal(r, ctx);
      const open = r.json?.tools ?? {};
      const list = FEATURES.filter((f) => open[f.open]);
      if (!list.length) return ok("No feature is open on this account right now beyond clone8_catalog's.", { features: [] });
      return ok(list.map((f) => `${f.name}: ${f.what} (${f.tools.join(", ")})`).join("\n"), { features: list.map(({ name, what, tools }) => ({ name, what, tools })) });
    },
  },
  {
    group: "make", open: null,
    def: { name: "clone8_upload_link", title: "Upload a file from this computer", description: "For an agent that can run commands on the person's computer: a one-time address to send a local video (MP4, MOV) or picture (JPG, PNG, WebP) into their Clone8 library, and the command that sends it. Then call clone8_upload_done. Free. In a chat with no computer access, send the person to their library to upload instead.",
      inputSchema: { type: "object", properties: { name: { type: "string", description: "the file's name, with its extension" }, bytes: { type: "integer", minimum: 1, description: "the file's size in bytes" }, path: { type: "string", description: "the file's path on the computer, to fill in the command" } }, required: ["name", "bytes"] },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } },
    run: async (a, call, ctx) => {
      const name = String(a.name ?? "").trim(), bytes = Math.floor(Number(a.bytes));
      if (!VIDEO.test(name) && !PICTURE.test(name)) return err(`Clone8 takes MP4 or MOV videos and JPG, PNG or WebP pictures. Other files: convert first, or upload at ${LIBRARY}.`);
      if (!(bytes > 0)) return err("bytes is the file's size in bytes (for example from `stat` or `ls -l`).");
      const type = VIDEO.test(name) ? (/\.mov$/i.test(name) ? "video/quicktime" : "video/mp4") : /\.png$/i.test(name) ? "image/png" : /\.webp$/i.test(name) ? "image/webp" : "image/jpeg";
      const r = await call("POST", "/api/studio/assets/upload-url", { name, size: bytes, type }); if (r.status !== 200) return refusal(r, ctx);
      if (r.json.existing) return ok(`This file is already in the library: asset ${r.json.asset_id}. Nothing to upload.`, { asset_id: r.json.asset_id, existing: true });
      const base = String(process.env.SUPABASE_URL ?? "").replace(/\/$/, "");
      if (!base || !r.json.path || !r.json.token) return err(`The upload address could not be made just now. The person can upload at ${LIBRARY}.`);
      const url = `${base}/storage/v1/object/upload/sign/${r.json.bucket}/${encodeURI(r.json.path)}?token=${encodeURIComponent(r.json.token)}`;
      const file = String(a.path ?? name).replace(/'/g, `'\\''`);
      const command = `curl --fail -sS -X PUT -H 'content-type: ${type}' --data-binary @'${file}' '${url}'`;
      return ok(`Asset ${r.json.asset_id} is waiting for its file. Run this once (the address works for about 2 hours, for this file only):\n${command}\nThen call clone8_upload_done with asset_id ${r.json.asset_id}.`, { asset_id: r.json.asset_id, upload_url: url, method: "PUT", content_type: type, command });
    },
  },
  {
    group: "make", open: null,
    def: { name: "clone8_upload_done", title: "Finish an upload", description: "After the upload command ran: checks the file arrived and makes it ready in the library, with its asset id for the other tools. Free.",
      inputSchema: { type: "object", properties: { asset_id: { type: "string" }, seconds: { type: "number", description: "a video's length in seconds, when known" }, width: { type: "integer" }, height: { type: "integer" } }, required: ["asset_id"] },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
    run: async (a, call, ctx) => {
      if (!isUuid(a.asset_id)) return err("asset_id is the id clone8_upload_link returned.");
      const probe: Record<string, number> = {};
      if (Number(a.seconds) > 0) probe.duration = Number(a.seconds);
      if (Number(a.width) > 0 && Number(a.height) > 0) { probe.width = Math.floor(Number(a.width)); probe.height = Math.floor(Number(a.height)); }
      const r = await call("POST", `/api/studio/assets/${a.asset_id}/complete`, { probe }, { timeoutMs: 60_000 });
      if (r.status === 409) return err("The file has not arrived yet. Run the upload command (it must end without an error), then call this again.", { error: "upload_missing" });
      if (r.status !== 200) return refusal(r, ctx);
      const x = r.json.asset ?? {};
      return ok(`Ready: ${x.name ?? "the file"} (${x.kind ?? "file"}), asset ${x.id ?? a.asset_id}. It is in the person's library (${LIBRARY}).`, { asset_id: x.id ?? a.asset_id, kind: x.kind ?? null, name: x.name ?? null });
    },
  },
];
