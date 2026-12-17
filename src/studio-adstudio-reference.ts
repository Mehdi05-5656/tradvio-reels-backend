// One Take: a reference ad the person drops in (owner, Dec 17 2026: "they should be able to drag and drop a reference of
// a competitor or their own if they want, but they can start off of no template and just explain exactly how they want
// it"). A video or a picture from their library is read once: stills across it go to a vision model, which writes down
// what makes it look and feel the way it does (the camera, the pace, the framing, the light, the place, the action, the
// mood). The director films OUR product in that language. Nothing of the reference's own brand, product, logo, words or
// people is taken: the read is told not to name them, and the director is told not to copy them.
// The read is kept on the asset (probe.adref), so a second storyboard from the same reference costs nothing.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { command } from "./video-render.js";
import { probeSeconds, sceneCuts } from "./studio-recast.js";
import { askModel, ShortsError, type ShortsDeps } from "./studio-shorts.js";

export type AdReference = {
  kind: "video" | "image"; seconds: number | null; cuts: number;
  /** what the read saw, each a short plain sentence */
  camera: string; pace: string; framing: string; light: string; place: string; action: string; mood: string;
  /** one sentence a person can read under their storyboard: "Low, fast push-in at night, neon on wet street, ..." */
  summary: string;
};
export const REF_LIMITS = { max_seconds: 180, stills: 6, field: 300, summary: 220 } as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const clip = (v: unknown, n: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

const S = { type: "string" } as const;
export const REF_SCHEMA = { type: "object", additionalProperties: false, required: ["camera", "pace", "framing", "light", "place", "action", "mood", "summary"],
  properties: { camera: S, pace: S, framing: S, light: S, place: S, action: S, mood: S, summary: S } } as const;
export const REF_READER = [
  "You study a short ad (stills taken across it, in order, or one picture) so a film crew can shoot a DIFFERENT product in the same visual language.",
  "Describe only what makes it look and feel the way it does, in plain observable words, one or two short sentences each:",
  "- camera: how the camera moves and from where (height, distance, speed, what it circles or follows, handheld or smooth).",
  "- pace: how fast it feels and how it is cut (one continuous take, or many quick cuts; slow drift or fast rush).",
  "- framing: shot sizes and where the product sits in the frame (tight close-ups, wide, centred, low angle).",
  "- light: the time of day, the light's direction, colour and contrast (golden hour from behind, hard flash, neon at night).",
  "- place: the kind of place and what fills it (a rainy city street at night, a bright kitchen counter, a packed gym), never a named place.",
  "- action: what happens with the product and any people (it is poured, lifted, put on, spun), never who they are.",
  "- mood: the feeling in a few words (calm luxury, loud street energy, playful).",
  "- summary: one sentence that sums up the look, at most 30 words.",
  "Never name or describe the brand, the product's name, logos, any words or text on screen, or what any person looks like (face, hair, skin, body). Those belong to someone else and will not be copied.",
].join("\n");

/** The read of a model's answer, each field trimmed; null when nothing usable came back. */
export function referenceFrom(raw: any, kind: AdReference["kind"], seconds: number | null, cuts: number): AdReference | null {
  const r: AdReference = { kind, seconds, cuts, camera: clip(raw?.camera, REF_LIMITS.field), pace: clip(raw?.pace, REF_LIMITS.field), framing: clip(raw?.framing, REF_LIMITS.field), light: clip(raw?.light, REF_LIMITS.field),
    place: clip(raw?.place, REF_LIMITS.field), action: clip(raw?.action, REF_LIMITS.field), mood: clip(raw?.mood, REF_LIMITS.field), summary: clip(raw?.summary, REF_LIMITS.summary) };
  return r.camera && r.summary ? r : null;
}

/** What the director is told about the reference (added to the brief's own words). */
export function referenceWords(r: AdReference): string {
  const cut = r.kind === "image" ? "It is a single picture: take its look, light and framing." : r.cuts > 0 ? `It has ${r.cuts} cut${r.cuts === 1 ? "" : "s"}; ours is ONE continuous take, so carry its energy and its shots' framing in one move.` : "It is one continuous take, like ours.";
  return [
    "THE REFERENCE. The person gave an ad they want this film to look and feel like (theirs or another brand's). Film OUR product in its visual language: its camera move, pace, framing, light, kind of place, kind of action and mood.",
    "Never copy its brand, its product, its logos, any words on it, or its people: our product, our people (if any), our own scene.",
    "Where the person's own words say something different, their words win.",
    cut,
    `Camera: ${r.camera}`, `Pace: ${r.pace}`, `Framing: ${r.framing}`, `Light: ${r.light}`, `Place: ${r.place}`, `Action: ${r.action}`, `Mood: ${r.mood}`,
  ].join("\n");
}

/** Stills across a video, as base64 JPEGs (512 px wide). */
async function stillsOf(file: string, seconds: number, n: number): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "c8-adref-"));
  try {
    const out: string[] = [];
    for (let i = 0; i < n; i++) {
      const at = seconds * (i + 0.5) / n, f = join(dir, `${i}.jpg`);
      await command("ffmpeg", ["-v", "error", "-nostdin", "-y", "-ss", at.toFixed(2), "-i", file, "-frames:v", "1", "-vf", "scale=512:-2", "-q:v", "4", f], undefined, 60_000).catch(() => undefined);
      const b = await readFile(f).catch(() => null); if (b?.length) out.push(b.toString("base64"));
    }
    return out;
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}

export type RefDeps = ShortsDeps & { stills?: typeof stillsOf; probe?: (file: string) => Promise<number>; cuts?: (file: string, seconds: number) => Promise<number[]> };
/** The person's reference, read (or the read kept on the asset). Refused with a plain reason when it cannot be used. */
export async function readAdReference(sb: SupabaseClient, d: RefDeps, u: string, assetId: unknown): Promise<AdReference & { asset_id: string }> {
  const id = String(assetId ?? "");
  if (!UUID_RE.test(id)) throw new ShortsError("film_reference", "That reference is not in your library.", 400);
  const a = await sb.from("studio_assets").select("id,kind,name,object_key,status,probe").eq("id", id).eq("user_id", u).maybeSingle();
  if (a.error) throw a.error;
  const row: any = a.data;
  if (!row || row.status !== "ready" || !["video", "image"].includes(row.kind)) throw new ShortsError("film_reference", "That reference is not ready yet. Wait for it to finish uploading.", 409);
  const kept = row.probe?.adref; if (kept && kept.camera && kept.summary) return { ...kept, asset_id: id };
  const kind: AdReference["kind"] = row.kind === "video" ? "video" : "image";
  const dl = await sb.storage.from("studio-uploads").download(row.object_key);
  if (dl.error || !dl.data) throw new ShortsError("film_reference", "That reference could not be read. Try another file.", 422);
  const bytes = Buffer.from(await dl.data.arrayBuffer());
  let images: Array<{ data: string; type: string }> = [], seconds: number | null = null, cuts = 0;
  if (kind === "image") images = [{ data: bytes.toString("base64"), type: /\.png$/i.test(row.object_key) ? "image/png" : /\.webp$/i.test(row.object_key) ? "image/webp" : "image/jpeg" }];
  else {
    const dir = await mkdtemp(join(tmpdir(), "c8-adref-v-"));
    try {
      const f = join(dir, "ref.mp4"); await writeFile(f, bytes);
      seconds = Math.round(((await (d.probe ?? probeSeconds)(f).catch(() => 0)) || 0) * 10) / 10;
      if (!(seconds > 0.5)) throw new ShortsError("film_reference", "That video could not be read. Try an MP4 or MOV.", 422);
      if (seconds > REF_LIMITS.max_seconds) throw new ShortsError("film_reference", `That video is ${Math.round(seconds)} seconds. Use an ad of up to ${REF_LIMITS.max_seconds / 60} minutes, or a part of it.`, 422);
      cuts = (await (d.cuts ?? sceneCuts)(f, seconds).catch(() => [] as number[])).length;
      images = (await (d.stills ?? stillsOf)(f, seconds, REF_LIMITS.stills)).map((data) => ({ data, type: "image/jpeg" }));
    } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
    if (!images.length) throw new ShortsError("film_reference", "No pictures could be read from that video. Try another file.", 422);
  }
  const env = d.env ?? process.env;
  const out = await askModel(d, { model: env.STUDIO_ADSTUDIO_READER_MODEL || "claude-sonnet-5-5", max_tokens: 900, system: REF_READER, output_config: { format: { type: "json_schema", schema: REF_SCHEMA } },
    messages: [{ role: "user", content: [...images.map((im) => ({ type: "image", source: { type: "base64", media_type: im.type, data: im.data } })),
      { type: "text", text: kind === "video" ? `${images.length} stills across a ${seconds} s ad with ${cuts} cut${cuts === 1 ? "" : "s"}, in order.` : "One picture from an ad." }] }] }, "adstudio_reference", u, { attempt_ms: 90_000 });
  const r = referenceFrom(out, kind, seconds, cuts);
  if (!r) throw new ShortsError("film_reference", "That reference could not be read. Try another file, or say in words how you want it.", 502, true);
  await sb.from("studio_assets").update({ probe: { ...(row.probe ?? {}), adref: { ...r, at: new Date().toISOString() } }, updated_at: new Date().toISOString() }).eq("id", id).eq("user_id", u);
  return { ...r, asset_id: id };
}
