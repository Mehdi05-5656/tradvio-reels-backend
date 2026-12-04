// Create image (Dec 4 2026, after OpenArt's "Create Image"): the page is the app's (src/pages/studio/ImageStudio.tsx);
// the pictures are ordinary instrument jobs (Seedream 5.5 today: from words with no references, an edit with 1-10).
// This file adds what that page needs beyond a model run:
//   POST /api/studio/image/prompt  { mode: "polish", prompt, references? }  -> a fuller prompt that keeps the intent
//                                  { mode: "describe", asset_id }           -> a prompt that would remake that picture
// Both answer in a few seconds with Haiku, cost us a fraction of a cent (booked as a claude event), and are free to the
// person, like OpenArt's Auto Polish and "Prompt from image". A plan is needed (non-payers run nothing), admins always
// pass, and each person gets IMAGE_PROMPT_HOURLY a rolling hour so it cannot be used as a free chatbot.
import type { Express, Request, Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isStudioAdmin } from "./studio-admin-auth.js";
import { claudeJson } from "./studio-clips.js";
import { instrumentsEnabled, MAX_PROMPT } from "./studio-instruments.js";

export const IMAGE_MODELS = ["bytedance/seedream/v5.5/text-to-image", "bytedance/seedream/v5.5/edit"];
export const IMAGE_PROMPT_HOURLY = 60;
export const PROMPT_MODEL = "claude-haiku-5-5";

/** Whether the Create image page is on for this person: its model is offered to them (admins see previews). */
export const imageStudioOn = (env: Record<string, string | undefined>, admin: boolean) => instrumentsEnabled(env, { preview: admin }).some((m) => IMAGE_MODELS.includes(m.id));

const POLISH_SYSTEM = `You improve prompts for a picture model. Rewrite the person's words into one clear, specific prompt
the model can follow, in the person's language.
- Keep their intent, subject, count, colours and any words in quotes exactly (text that must appear in the picture).
- Add only what makes it better: the setting, light, camera or lens, composition, materials and mood that fit.
- Never add people, brands, logos or text they did not ask for. Never change what they asked for.
- When they are editing reference pictures, say what to change and that everything else stays as it is.
- One paragraph, at most 90 words. No lists, no quotes around the whole prompt, no preamble.`;
const DESCRIBE_SYSTEM = `You write the prompt that would recreate a picture with a picture model. Describe what is
there: the subject and what it is doing, the setting, the light, the camera angle and lens, the colours, the style
(photo, illustration, 3D...). Copy any visible words exactly in quotes. One paragraph, at most 90 words, no preamble.
Do not name real people or brands; describe them instead.`;
const SCHEMA = { type: "object", properties: { prompt: { type: "string" } }, required: ["prompt"], additionalProperties: false };

export class ImagePromptError extends Error { constructor(public code: string, message: string, public status = 400) { super(message); } }

type Deps = { env?: Record<string, string | undefined>; fetch?: typeof fetch; log?: (l: string) => void; now?: () => number };

/** A fuller prompt from the person's words (Auto Polish and the polish button). */
export async function polishPrompt(deps: Deps, prompt: string, o: { references?: number; userId?: string } = {}): Promise<string> {
  const words = String(prompt ?? "").trim();
  if (!words) throw new ImagePromptError("prompt_required", "Write what you want to see first");
  const edit = (o.references ?? 0) > 0;
  const out = await claudeJson({ env: deps.env, fetch: deps.fetch, log: deps.log }, {
    model: PROMPT_MODEL, max_tokens: 400, system: POLISH_SYSTEM,
    output_config: { format: { type: "json_schema", schema: SCHEMA } },
    messages: [{ role: "user", content: `${edit ? `They are editing ${o.references} reference picture${o.references === 1 ? "" : "s"}.` : "They are making a new picture from words."}\n\nTheir words:\n${words.slice(0, MAX_PROMPT)}` }],
  }, "image_polish", o.userId);
  return cleanPrompt(out?.prompt, words);
}

/** A prompt that would remake a picture ("Prompt from image"). `url` is a signed link to the person's own picture. */
export async function describePicture(deps: Deps, url: string, o: { userId?: string } = {}): Promise<string> {
  const out = await claudeJson({ env: deps.env, fetch: deps.fetch, log: deps.log }, {
    model: PROMPT_MODEL, max_tokens: 400, system: DESCRIBE_SYSTEM,
    output_config: { format: { type: "json_schema", schema: SCHEMA } },
    messages: [{ role: "user", content: [{ type: "image", source: { type: "url", url } }, { type: "text", text: "Write the prompt for this picture." }] }],
  }, "image_describe", o.userId);
  return cleanPrompt(out?.prompt, "");
}

/** The model's prompt, trimmed to what the form takes; the person's own words if nothing usable came back. */
export function cleanPrompt(raw: unknown, fallback: string): string {
  const s = String(raw ?? "").replace(/^\s*["“]|["”]\s*$/g, "").replace(/\s+/g, " ").trim();
  if (!s) { if (fallback) return fallback; throw new ImagePromptError("prompt_failed", "No prompt came back; try again", 502); }
  return s.slice(0, MAX_PROMPT);
}

export function registerImageStudio(app: Express, sbFn: () => SupabaseClient, deps: Deps = {}): void {
  const env = deps.env ?? process.env, log = deps.log ?? ((l: string) => console.log(l)), now = deps.now ?? Date.now;
  const used = new Map<string, number[]>();
  const fail = (res: Response, e: any) => {
    if (e instanceof ImagePromptError || (e?.code && typeof e?.status === "number")) return res.status(e.status).json({ error: e.code, detail: e.message });
    log(`[image] error ${String(e?.message ?? e).slice(0, 300)}`);
    return res.status(500).json({ error: "server_error" });
  };
  app.post("/api/studio/image/prompt", async (req: Request, res: Response) => {
    const u = req.auth && "user_id" in req.auth ? req.auth.user_id : null;
    if (!u) return res.status(401).json({ error: "unauthorized" });
    try {
      const sb = sbFn(), admin = await isStudioAdmin(req, sb, env).catch(() => false);
      if (!imageStudioOn(env, admin)) return res.status(404).json({ error: "not_found" });
      if (!admin) {
        const c = await sb.from("studio_customers").select("status").eq("user_id", u).maybeSingle();
        if (c.error || !c.data || !["active", "trialing"].includes(String(c.data.status))) return res.status(409).json({ error: "subscription_required", detail: "Creating images comes with a Clone8 plan. Pick a plan to start." });
      }
      const t = now(), recent = (used.get(u) ?? []).filter((x) => t - x < 3_600_000);
      if (recent.length >= IMAGE_PROMPT_HOURLY) return res.status(429).json({ error: "too_many", detail: "That is a lot of prompts in an hour. Try again in a little while." });
      used.set(u, [...recent, t]);
      const mode = String(req.body?.mode ?? "");
      if (mode === "polish") {
        const refs = Math.max(0, Math.min(10, Math.floor(Number(req.body?.references ?? 0)) || 0));
        return res.json({ prompt: await polishPrompt({ ...deps, env, log }, String(req.body?.prompt ?? ""), { references: refs, userId: u }) });
      }
      if (mode === "describe") {
        const id = String(req.body?.asset_id ?? "");
        if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ImagePromptError("asset_required", "Pick a picture first");
        const a = await sb.from("studio_assets").select("object_key,kind,status").eq("id", id).eq("user_id", u).maybeSingle();
        if (a.error) throw a.error;
        if (!a.data || a.data.kind !== "image" || a.data.status !== "ready") throw new ImagePromptError("asset_missing", "That picture is not in your library", 404);
        const s = await sb.storage.from("studio-uploads").createSignedUrl(String(a.data.object_key), 600);
        if (s.error || !s.data) throw s.error ?? new ImagePromptError("asset_missing", "That picture could not be opened", 404);
        return res.json({ prompt: await describePicture({ ...deps, env, log }, s.data.signedUrl, { userId: u }) });
      }
      throw new ImagePromptError("mode_unknown", "mode is polish or describe");
    } catch (e) { return fail(res, e); }
  });
}
