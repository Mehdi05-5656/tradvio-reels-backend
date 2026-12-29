// Editing Studios: render a composition (docs/editing-studios/RND.md §2).
//
// One ffmpeg command per composition. Each main-track item is cut from its media, sped up or slowed, fitted to the
// frame (a clip from a Clone8 tool keeps its own layout through edit-render.ts layoutGraph), moved by its keyframes
// (the free camera moves), coloured by its look, then the items are joined end to end. Text layers and captions come
// in as one ASS filter (libass, the caption engine's renderer). Music and effects are laid at their times and dip
// under speech by the same rule the browser preview plays (composition.ts duckAt). Pure: the arguments are built from
// the doc and the media facts alone, so they are tested; the runner that calls ffmpeg lives elsewhere.
import { end, length, mainTrack, resolveTakes, takeMedia, type AudioItem, type CompositionDoc, type Ease, type EditLayer, type Keyframe, type VideoItem } from "./composition.js";
import { ENC, layoutGraph } from "./edit-render.js";

/** How long an AI layer eases in and out at its edges (the app's editor plays the same: EditingStudios LAYER_EASE). */
/** Edits switch on the frame (no ease) since Dec 1 2026; kept for the window renders' history. */
export const LAYER_EASE = 0;
const f5 = (v: number) => String(Math.round(v * 1e5) / 1e5);

export type MediaFacts = { path: string; w: number; h: number; fps: number | null; has_audio: boolean };
const f3 = (n: number) => (Math.round(n * 1000) / 1000).toString();
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** A keyframed value as an ffmpeg expression of t (seconds from the item's start): held outside the keys. */
export function keyExpr(keys: Keyframe[], pick: (k: Keyframe) => number, ease?: Ease): string {
  if (!keys.length) return "0";
  const v = keys.map(pick);
  if (keys.length === 1 || v.every((x) => Math.abs(x - v[0]) < 1e-6)) return f3(v[0]);
  const seg = (i: number): string => {
    const a = keys[i], b = keys[i + 1], va = v[i], vb = v[i + 1];
    const p = `((t-${f3(a.t)})/${f3(Math.max(1e-3, b.t - a.t))})`;
    const e = keys.length === 2 ? ease : "linear";
    const shaped = e === "in" ? `pow(${p},2)` : e === "out" ? `(1-pow(1-${p},2))` : e === "inout" ? `if(lt(${p},0.5),2*pow(${p},2),1-2*pow(1-${p},2))` : p;
    return `${f3(va)}+(${f3(vb - va)})*${shaped}`;
  };
  // nested from the end: if(lt(t,t1), seg0, if(lt(t,t2), seg1, ... last value))
  let expr = f3(v[v.length - 1]);
  for (let i = keys.length - 2; i >= 0; i--) expr = `if(lt(t,${f3(keys[i + 1].t)}),${seg(i)},${expr})`;
  return `if(lt(t,${f3(keys[0].t)}),${f3(v[0])},${expr})`;
}

/** Free colour looks: grades, not relighting (RND.md §3). Intensity 0-1 blends toward the untouched picture. */
export const LOOKS: Record<string, { label: string; filter: (k: number) => string }> = {
  golden_hour: { label: "Golden hour", filter: (k) => `colorbalance=rs=${f3(0.12 * k)}:gs=${f3(0.04 * k)}:bs=${f3(-0.12 * k)}:rm=${f3(0.08 * k)}:bm=${f3(-0.08 * k)},eq=saturation=${f3(1 + 0.15 * k)}:gamma=${f3(1 + 0.04 * k)},vignette=a=${f3(0.35 * k + 0.0001)}` },
  moonlight: { label: "Moonlight", filter: (k) => `colorbalance=rs=${f3(-0.1 * k)}:bs=${f3(0.14 * k)}:bm=${f3(0.08 * k)},eq=brightness=${f3(-0.06 * k)}:saturation=${f3(1 - 0.35 * k)},vignette=a=${f3(0.5 * k + 0.0001)}` },
  neon: { label: "Neon", filter: (k) => `colorbalance=rs=${f3(0.1 * k)}:bs=${f3(0.16 * k)}:gm=${f3(-0.1 * k)},eq=contrast=${f3(1 + 0.18 * k)}:saturation=${f3(1 + 0.45 * k)}` },
  punchy: { label: "Punchy", filter: (k) => `eq=contrast=${f3(1 + 0.15 * k)}:saturation=${f3(1 + 0.3 * k)},unsharp=5:5:${f3(0.6 * k)}` },
  film: { label: "Film", filter: (k) => `curves=preset=vintage,eq=saturation=${f3(1 - 0.15 * k)},noise=alls=${Math.round(6 * k)}:allf=t` },
  mono: { label: "Black and white", filter: (k) => `hue=s=${f3(1 - k)},eq=contrast=${f3(1 + 0.1 * k)}` },
};

/** The picture chain for one main item: from its trimmed input label to [v<i>] at the frame size. */
function itemPicture(it: VideoItem, i: number, inLabel: string, facts: MediaFacts, W: number, H: number, fps: number): string {
  const steps: string[] = [];
  let body: string;
  if (it.clip) {
    // a clip made by a Clone8 tool: its own layout graph, relabelled. The stream starts at the item's `in`, while the
    // clip's crop path counts from the clip's own start: move the path by the difference (after a split, or for a take).
    const off = it.in - it.clip.trim.in;
    const clip = Math.abs(off) > 1e-6 ? { ...it.clip, layout: { ...it.clip.layout, path: it.clip.layout.path.map((g) => ({ ...g, start: g.start - off, end: g.end - off })) } } : it.clip;
    const lay = layoutGraph(clip, { w: facts.w, h: facts.h, fps: facts.fps });
    body = lay.graph.replaceAll("[0:v]", `[${inLabel}]`).replace(/\[v\]$/, `[lay${i}]`);
    steps.push(`[lay${i}]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`);
  } else {
    body = "";
    steps.push(`[${inLabel}]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`);
  }
  if (it.speed !== 1) steps.push(`setpts=PTS/${f3(it.speed)}`);
  steps.push(`fps=${fps}`);
  if (it.transform?.length) {
    const S = keyExpr(it.transform, (k) => k.scale, it.ease), X = keyExpr(it.transform, (k) => k.x, it.ease), Y = keyExpr(it.transform, (k) => k.y, it.ease), R = keyExpr(it.transform, (k) => k.rotate, it.ease);
    // grow by S(t), turn by R(t), then take the frame back out of the middle, shifted by X/Y (fractions of the frame)
    steps.push(`scale=w='2*trunc(iw*(${S})/2)':h='2*trunc(ih*(${S})/2)':eval=frame`);
    if (R !== "0") steps.push(`rotate=a='(${R})*PI/180':fillcolor=black`);
    steps.push(`crop=${W}:${H}:x='(iw-${W})/2+(${X})*${W}':y='(ih-${H})/2+(${Y})*${H}'`);
  }
  if (it.look && LOOKS[it.look.preset]) steps.push(LOOKS[it.look.preset].filter(it.look.intensity));
  steps.push(`setsar=1,format=yuv420p[v${i}]`);
  return (body ? body + ";" : "") + steps.join(",");
}

/** speed for sound: atempo takes 0.5-2 per stage, so chain stages for anything beyond. */
export function atempoChain(speed: number): string {
  if (Math.abs(speed - 1) < 1e-6) return "";
  const parts: string[] = []; let s = speed;
  while (s > 2) { parts.push("atempo=2"); s /= 2; }
  while (s < 0.5) { parts.push("atempo=0.5"); s /= 0.5; }
  parts.push(`atempo=${f3(s)}`);
  return parts.join(",");
}

/** The ducking gain of a sound as an ffmpeg expression of the timeline's t (composition.ts duckAt, ramps of 0.15 s). */
export function duckExpr(speech: Array<[number, number]>, duckDb: number): string {
  if (!speech.length) return "1";
  const low = Math.pow(10, -Math.abs(duckDb) / 20), r = 0.15;
  const depth = speech.map(([a, b]) => `clip(min((t-${f3(a - r)})/${r},(${f3(b + r)}-t)/${r}),0,1)`);
  const d = depth.reduce((acc, x) => `max(${acc},${x})`);
  return `1-${f3(1 - low)}*${d}`;
}

export type RenderPlan = { args: string[]; seconds: number; frame: { w: number; h: number } };

/**
 * The ffmpeg arguments for a composition.
 * - `media`: the local file and facts for every media id the doc uses.
 * - `speech`: stretches of the output timeline with speech (composition.ts speechOnTimeline), for ducking.
 * - `assFilter`: the libass filter that draws text layers and captions on the finished frame, or null.
 */
export function compositionArgs(doc: CompositionDoc, media: Record<string, MediaFacts>, out: string, opts: { speech?: Array<[number, number]>; assFilter?: string | null; level?: number; /** cuts inside the footage, timeline seconds: an edit's edge on one switches cleanly */ cuts?: number[] } = {}): RenderPlan {
  // the frame rate: the main video's own (measured on the file), else the canvas's, else 30. Uploads came in without
  // one and the canvas defaulted to 30, so a 24 fps film rendered at 30: every 4th frame doubled, in exports and in the picture sent
  // to the AI engines, which copied the stutter (Seoul film, Dec 2 2026: Swap and the temple every 4th frame still,
  // Remove stacked on Swap every 2nd)
  const firstVideo = (mainTrack(doc)?.items ?? []).find((i) => i.type === "video") as VideoItem | undefined;
  const ownFps = firstVideo ? media[firstVideo.media]?.fps : null;
  const W = even(doc.canvas.w), H = even(doc.canvas.h), fps = Math.min(60, Math.max(12, Math.round(ownFps || doc.canvas.fps || 30)));
  // a picked AI take plays its own picture; the sound stays the original range's (an edit may come back silent)
  const main = mainTrack(resolveTakes(doc))?.items ?? [];
  const heard = mainTrack(doc)?.items ?? [];
  if (!main.length) throw new Error("nothing on the main track");
  const audioItems = (doc.tracks.find((t) => t.kind === "audio")?.items ?? []) as AudioItem[];

  // AI edits stacked as layers: each visible layer with a picked take whose file is here, lowest lane first
  const layers = ((doc.layers ?? []) as Array<EditLayer & { skip?: number }>).filter((l) => !l.hidden && l.gen.take && media[takeMedia(l.gen.take)]).sort((a, b) => a.lane - b.lane || a.from - b.from);
  // every media file once, as an input
  const ids = [...new Set([...main.map((i) => i.media), ...heard.map((i) => i.media), ...audioItems.map((a) => a.media), ...layers.map((l) => takeMedia(l.gen.take!))])];
  const index = new Map(ids.map((id, k) => [id, k]));
  const inputs: string[] = [];
  for (const id of ids) { const m = media[id]; if (!m) throw new Error(`missing media ${id}`); inputs.push("-i", m.path); }

  const g: string[] = [];
  const seconds = Math.max(...main.map(end), ...audioItems.map(end));
  main.forEach((it, i) => {
    const k = index.get(it.media)!, m = media[it.media];
    g.push(`[${k}:v]trim=start=${f3(it.in)}:end=${f3(it.out)},setpts=PTS-STARTPTS[t${i}]`);
    g.push(itemPicture(it, i, `t${i}`, m, W, H, fps));
    const len = length(it);
    const h = doc.media[it.media]?.own_sound ? it : heard[i] ?? it, ka = index.get(h.media)!, ma = media[h.media];
    if (ma?.has_audio) {
      const tempo = atempoChain(h.speed);
      g.push(`[${ka}:a]atrim=start=${f3(h.in)}:end=${f3(h.in + len * h.speed)},asetpts=PTS-STARTPTS${tempo ? "," + tempo : ""},volume=${f3(h.volume)},aformat=sample_rates=44100:channel_layouts=stereo,apad=whole_dur=${f3(len)},atrim=end=${f3(len)}[a${i}]`);
    } else {
      g.push(`anullsrc=r=44100:cl=stereo,atrim=end=${f3(len)}[a${i}]`);
    }
  });
  g.push(`${main.map((_, i) => `[v${i}][a${i}]`).join("")}concat=n=${main.length}:v=1:a=1[mv][ma]`);

  let video = "mv";
  // each layer's take laid over its own seconds of the picture (the sound stays the timeline's)
  layers.forEach((l, j) => {
    // a take covers only its real length (it can come back ~0.125 s short): past it, the picture below shows
    const real = doc.media[takeMedia(l.gen.take!)]?.seconds || l.to - l.from;
    const k = index.get(takeMedia(l.gen.take!))!, len = Math.max(0.04, Math.min(l.to - l.from, real - (l.skip ?? 0))), skip = l.skip ?? 0;
    // it eases in and out over LAYER_EASE at its edges (as the editor plays it), never at the video's very start or end
    // a layer shorter than two eases (a sliver at a window's edge) eases over half its length, so a fade never starts
    // before the layer does (Dec 1 2026: a 0.04 s sliver gave fade st=-0.21 and ffmpeg refused the whole edit)
    // on the output's frame grid: times are kept to the millisecond (13.167) but frames fall on 1/fps (13.1667), and a
    // frame between one edit's end and the next one's start showed the picture under both (Seoul v2, Dec 1 2026: one
    // frame of the original at 13.17 s). Each layer starts and ends on a frame and claims the frames whose time rounds
    // into it, so two edits that meet leave no frame between them.
    const at = Math.round(l.from * fps) / fps, endAt = Math.max(at + 1 / fps, Math.round((l.from + len) * fps) / fps), flen = endAt - at;
    // it switches in and out on the frame, like a cut (owner, Dec 1 2026: the 0.25 s ease read as a fade; Higgsfield cuts)
    g.push(`[${k}:v]trim=start=${f3(skip)}:end=${f3(skip + flen)},setpts=PTS-STARTPTS+${f5(at)}/TB,scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=${fps},setsar=1,format=yuva420p[ly${j}]`);
    g.push(`[${video}][ly${j}]overlay=eof_action=pass:enable='between(t,${f5(at - 0.5 / fps)},${f5(endAt - 0.5 / fps)})'[lo${j}]`);
    video = `lo${j}`;
  });
  if (opts.assFilter) { g.push(`[${video}]${opts.assFilter}[vt]`); video = "vt"; }

  // music and effects: cut, faded, placed, ducked under speech, then mixed with the main sound
  const duck = duckExpr(opts.speech ?? [], doc.duck_db);
  const beds: string[] = [];
  audioItems.forEach((a, j) => {
    const k = index.get(a.media)!, len = length(a), fade = Math.min(a.fade, len / 3);
    const ms = Math.round(a.at * 1000);
    g.push(`[${k}:a]atrim=start=${f3(a.in)}:end=${f3(a.out)},asetpts=PTS-STARTPTS,aformat=sample_rates=44100:channel_layouts=stereo,volume=${f3(a.gain)},afade=t=in:d=${f3(fade)},afade=t=out:st=${f3(Math.max(0, len - fade))}:d=${f3(fade)},adelay=${ms}|${ms}${a.duck ? `,volume=eval=frame:volume='${duck}'` : ""}[b${j}]`);
    beds.push(`[b${j}]`);
  });
  const level = opts.level ?? -14;
  const master = `loudnorm=I=${level}:TP=-1.5:LRA=11,alimiter=limit=0.891:level=false,afade=t=in:d=0.04,afade=t=out:st=${f3(Math.max(0, seconds - 0.2))}:d=0.2,apad=whole_dur=${f3(seconds)},atrim=end=${f3(seconds)}`;
  if (beds.length) g.push(`[ma]${beds.join("")}amix=inputs=${beds.length + 1}:duration=longest:normalize=0,${master}[aout]`);
  else g.push(`[ma]${master}[aout]`);
  // the picture holds its last frame if music runs past the end of the main track
  const mainEnd = Math.max(...main.map(end));
  if (seconds > mainEnd + 0.01) { g.push(`[${video}]tpad=stop_mode=clone:stop_duration=${f3(seconds - mainEnd)}[vpad]`); video = "vpad"; }

  const args = ["-v", "error", "-nostdin", "-y", "-threads", "2", ...inputs, "-filter_complex", g.join(";"), "-map", `[${video}]`, "-map", "[aout]", "-t", f3(seconds), ...ENC, out];
  return { args, seconds: Math.round(seconds * 1000) / 1000, frame: { w: W, h: H } };
}
