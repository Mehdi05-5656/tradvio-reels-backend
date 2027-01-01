// Editing Studios: the composition (docs/editing-studios/RND.md §1).
//
// A composition is a video made of items on tracks: a main track that ripples (cutting a piece pulls the rest left),
// overlays (picture-in-picture, logo, B-roll), text layers, the captions track and sound (music, effects, voice-over).
// Today's single-clip edit file (edit-engine.ts EditDoc) opens as a composition with one item that carries its layout,
// so every live project opens here unchanged. Every change is an Op: the editor, the assistant and the connector all
// send the same ops, so there is one undo stack and one learning log. Pure, so it is tested; the backend keeps a
// byte-identical copy for its renderer (tests hash both, like the caption engine).

import type { EditDoc } from './studio-projects.js';

export type TrackKind = 'video' | 'overlay' | 'text' | 'captions' | 'audio';
export type Keyframe = { t: number; x: number; y: number; scale: number; rotate: number };
export type Ease = 'linear' | 'in' | 'out' | 'inout';

export type GenOp = 'brush' | 'swap' | 'location' | 'relight' | 'camera' | 'angle' | 'restyle' | 'extend' | 'remove' | 'refilm' /* an anime film's shots filmed again: studio-show-film.ts; never offered in Editing Studios */;
export type GenVersion = {
  id: string; op: GenOp; params: Record<string, unknown>; range: { in: number; out: number };
  quality: 'try' | 'final'; job_id: string | null; key: string | null;
  state: 'queued' | 'running' | 'done' | 'failed'; credits: number;
};

/** An AI edit as a layer over the timeline (Nov 30 2026, after Higgsfield's stacked edits). It changes [from, to) of
 *  whatever is under it. Layers stack by lane: a layer's input is the picture of everything below it over its range,
 *  and at any moment the highest visible layer with a picked, finished take is what is seen. Times are timeline
 *  seconds; layers in one lane never overlap. Versions are server-owned, like a piece's takes. */
export type EditLayer = { id: string; tool: GenOp; lane: number; from: number; to: number; hidden?: boolean; gen: { take: string | null; versions: GenVersion[] } };
export const MIN_LAYER = 0.5;

export type VideoItem = {
  id: string; type: 'video'; media: string; in: number; out: number; at: number; speed: number; volume: number;
  /** keyframed position/zoom, times in seconds from the item's start on the timeline */
  transform?: Keyframe[]; ease?: Ease;
  /** the layout of a clip made by a Clone8 tool (stacked face cam, crop path...): the old edit file, kept whole */
  clip?: EditDoc;
  look?: { preset: string; intensity: number } | null;
  gen?: { versions: GenVersion[]; take: string | null };
};
export type ImageItem = { id: string; type: 'image'; media: string; at: number; dur: number; box: Box; opacity: number };
export type TextItem = { id: string; type: 'text'; text: string; at: number; dur: number; box: Box; style: string; anim: 'none' | 'pop' | 'fade' | 'type' };
export type AudioItem = { id: string; type: 'audio'; media: string; in: number; out: number; at: number; gain: number; duck: boolean; fade: number };
export type Box = { x: number; y: number; w: number; h: number };
export type Item = VideoItem | ImageItem | TextItem | AudioItem;

export type Track =
  | { id: string; kind: 'video'; items: VideoItem[] }
  | { id: string; kind: 'overlay'; items: Array<VideoItem | ImageItem> }
  | { id: string; kind: 'text'; items: TextItem[] }
  | { id: string; kind: 'captions'; source: 'main' | 'all'; on: boolean; style: Record<string, any> | null; keys: number[]; fixes: Array<{ i: number; text: string }>; censor: boolean; items: [] }
  | { id: string; kind: 'audio'; items: AudioItem[] };

export type Media = { key: string | null; bucket?: string; seconds: number; width: number; height: number; fps: number | null; has_audio: boolean; words_key?: string | null; scenes?: number[]; /** a take that is heard as well as seen (an anime film's shots filmed again); every other take plays the recording's sound */ own_sound?: true };

export type CompositionDoc = {
  v: 2; kind: 'composition'; engine: string;
  canvas: { w: number; h: number; fps: number; format: '9:16' | '1:1' | '16:9' | 'original' };
  media: Record<string, Media>;
  tracks: Track[];
  /** AI edits stacked over the timeline (see EditLayer); absent in docs made before layers */
  layers?: EditLayer[];
  /** music and effects dip under speech on the main track by this many dB */
  duck_db: number;
  made_by: { tool: string; from: 'clip' | 'upload' | 'new'; job_id: string | null };
};

export type Op =
  | { op: 'split'; item: string; t: number }
  | { op: 'ripple_delete'; item: string }
  | { op: 'cut_range'; from: number; to: number }
  | { op: 'trim'; item: string; in?: number; out?: number }
  | { op: 'move'; item: string; at: number }
  | { op: 'speed'; item: string; speed: number }
  | { op: 'volume'; item: string; volume: number }
  | { op: 'remove'; item: string }
  | { op: 'add_text'; text: string; at: number; dur: number; style?: string; box?: Box; anim?: TextItem['anim'] }
  | { op: 'set_text'; item: string; text?: string; style?: string; box?: Box; dur?: number; anim?: TextItem['anim'] }
  | { op: 'add_audio'; media: string; at: number; in?: number; out?: number; gain?: number; duck?: boolean }
  | { op: 'add_video'; media: string; in?: number; out?: number }
  | { op: 'captions'; on?: boolean; style?: Record<string, any> | null; censor?: boolean }
  | { op: 'camera'; item: string; move: CameraMove | null; from?: number; to?: number }
  | { op: 'look'; item: string; preset: string | null; intensity?: number }
  | { op: 'pick_take'; item: string; version: string | null }
  | { op: 'add_layer'; id?: string; tool: GenOp; lane: number; from: number; to: number }
  | { op: 'set_layer'; id: string; from?: number; to?: number; lane?: number; hidden?: boolean }
  | { op: 'remove_layer'; id: string }
  | { op: 'pick_layer'; id: string; version: string | null };

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** JSON with object keys sorted: Postgres jsonb reorders keys, so a doc read back from the database must be compared
 *  by content, not by text (found on live, Nov 30 2026: every save looked unsaved). */
export function stableJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  return `{${Object.keys(v as object).filter((k) => (v as any)[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stableJson((v as any)[k])}`).join(',')}}`;
}
/** The same content, whatever the key order. */
export const same = (a: unknown, b: unknown) => stableJson(a) === stableJson(b);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const MIN_ITEM = 0.1;

/** How long an item lasts on the timeline. */
export function length(it: Item): number {
  if (it.type === 'video' || it.type === 'audio') return r3((it.out - it.in) / (it.type === 'video' ? it.speed : 1));
  return it.dur;
}
export const end = (it: Item) => r3(it.at + length(it));

/** The whole video's length: the last moment any visible or audible item ends. */
export function duration(doc: CompositionDoc): number {
  let d = 0;
  for (const tr of doc.tracks) for (const it of tr.items as Item[]) d = Math.max(d, end(it));
  return r3(d);
}

/** The next free layer id (e1, e2, ...). */
function nextLayerId(doc: CompositionDoc): string { const used = new Set((doc.layers ?? []).map((l) => l.id)); let n = 1; while (used.has(`e${n}`)) n++; return `e${n}`; }
/** A layer is sound: at least MIN_LAYER long, inside the timeline, and not overlapping another layer in its lane. */
export function layerFits(doc: CompositionDoc, L: EditLayer): boolean {
  if (!(L.to - L.from >= MIN_LAYER - 1e-9) || L.from < -1e-9 || L.to > duration(doc) + 1e-6) return false;
  return !(doc.layers ?? []).some((o) => o.id !== L.id && o.lane === L.lane && o.from < L.to - 1e-9 && L.from < o.to - 1e-9);
}
/** The layer that is seen at timeline time t: the highest visible one covering t with a finished, picked take whose
 *  file the doc has, and where in that take to look. */
export function topLayerAt(doc: CompositionDoc, t: number): { layer: EditLayer; media: string; src: number } | null {
  let best: { layer: EditLayer; media: string; src: number } | null = null;
  for (const L of doc.layers ?? []) {
    if (L.hidden || t < L.from - 1e-9 || t >= L.to - 1e-9 || !L.gen.take) continue;
    const v = L.gen.versions.find((x) => x.id === L.gen.take && x.state === 'done');
    const m = v ? takeMedia(v.id) : null;
    if (!v || !m || !doc.media[m]) continue;
    // a take can come back a little shorter than its range (~0.125 s): past its last frame the layer below shows
    if (doc.media[m].seconds > 0 && t - L.from > doc.media[m].seconds - 1e-3) continue;
    if (!best || L.lane > best.layer.lane) best = { layer: L, media: m, src: r3(t - L.from) };
  }
  return best;
}
/** The layers under a lane (the input a new edit in that lane is made from). */
export const layersBelow = (doc: CompositionDoc, lane: number) => (doc.layers ?? []).filter((l) => l.lane < lane);

/** Where an AI layer's edge meets a hard change in the picture it switches in cleanly; elsewhere it eases (owner, Dec 1
 *  2026: a 0.25 s ease at a cut blended three edits into a flicker, and two edits faded over each other). Hard: the
 *  video's start or end, a join on the main track, a cut inside the footage (`cuts`, timeline seconds), or another
 *  visible edit's edge, each within 0.1 s. The editor and the export use this same rule. */
export function hardEdge(doc: CompositionDoc, L: EditLayer, t: number, cuts: number[] = []): boolean {
  const total = duration(doc), near = (p: number) => Math.abs(p - t) <= 0.1;
  if (t <= 0.1 || t >= total - 0.1) return true;
  if ((mainTrack(doc)?.items ?? []).some((i) => near(i.at) || near(end(i)))) return true;
  if (cuts.some(near)) return true;
  return (doc.layers ?? []).some((o) => o.id !== L.id && !o.hidden && (near(o.from) || near(o.to)));
}
/** The picture under a range of a lane, piece by piece: where a visible finished edit on a lower lane plays (the
 *  highest one), and where the original does (layer null). A new edit on that lane is made from exactly this. */
export function belowParts(doc: CompositionDoc, lane: number, from: number, to: number): Array<{ from: number; to: number; layer: EditLayer | null }> {
  const under = (doc.layers ?? []).filter((L) => L.lane < lane && !L.hidden && L.gen.take && L.from < to - 1e-9 && from < L.to - 1e-9);
  const realEnd = (L: EditLayer) => { const m = doc.media[takeMedia(L.gen.take!)]; return m?.seconds ? Math.min(L.to, L.from + m.seconds) : L.to; };
  const cuts = [...new Set([from, to, ...under.flatMap((L) => [L.from, realEnd(L)]).filter((x) => x > from + 1e-6 && x < to - 1e-6)])].sort((a, b) => a - b);
  const out: Array<{ from: number; to: number; layer: EditLayer | null }> = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const a = cuts[i], b = cuts[i + 1], mid = (a + b) / 2;
    const top = under.filter((L) => mid >= L.from && mid < realEnd(L)).sort((x, y) => y.lane - x.lane)[0] ?? null;
    const last = out[out.length - 1];
    if (last && last.layer?.id === top?.id) last.to = r3(b); else out.push({ from: r3(a), to: r3(b), layer: top });
  }
  return out;
}
/** A short fingerprint of the picture under a layer: which edits below it play, with which take, over which seconds.
 *  A version remembers it when it is made (params.below); when it differs now, an edit below was redone, picked,
 *  hidden, moved or removed, and this edit was made from an older picture. */
export function belowKey(doc: CompositionDoc, L: Pick<EditLayer, 'lane' | 'from' | 'to'>): string {
  return belowParts(doc, L.lane, L.from, L.to).filter((p) => p.layer).map((p) => `${p.layer!.id}:${p.layer!.gen.take}:${p.from}-${p.to}`).join('|');
}

export const mainTrack = (doc: CompositionDoc) => doc.tracks.find((t) => t.kind === 'video') as Extract<Track, { kind: 'video' }>;

function findItem(doc: CompositionDoc, id: string): { track: Track; index: number; item: Item } | null {
  for (const track of doc.tracks) {
    const index = (track.items as Item[]).findIndex((i) => i.id === id);
    if (index >= 0) return { track, index, item: (track.items as Item[])[index] };
  }
  return null;
}

/** A new id not used anywhere in the doc ("v3", "t2"...). */
export function nextId(doc: CompositionDoc, prefix: string): string {
  const used = new Set<string>();
  for (const tr of doc.tracks) for (const it of tr.items as Item[]) used.add(it.id);
  let n = 1;
  while (used.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

/** The main track laid end to end from 0 in its order: what "ripple" means. */
function ripple(items: VideoItem[]): VideoItem[] {
  let at = 0;
  return items.map((it) => { const out = { ...it, at: r3(at) }; at += length(it); return out; });
}

function withTrack(doc: CompositionDoc, track: Track): CompositionDoc {
  return { ...doc, tracks: doc.tracks.map((t) => (t.id === track.id ? track : t)) };
}
function withItems(doc: CompositionDoc, track: Track, items: Item[]): CompositionDoc {
  const next = { ...track, items: track.kind === 'video' ? ripple(items as VideoItem[]) : items } as Track;
  return withTrack(doc, next);
}
function ensureTrack(doc: CompositionDoc, kind: 'text' | 'audio'): [CompositionDoc, Track] {
  const have = doc.tracks.find((t) => t.kind === kind);
  if (have) return [doc, have];
  const track = { id: `${kind}${doc.tracks.filter((t) => t.kind === kind).length + 1}`, kind, items: [] } as Track;
  return [{ ...doc, tracks: [...doc.tracks, track] }, track];
}

/** Where in its source an item is at timeline time t (null when t is outside it). */
export function sourceTime(it: VideoItem | AudioItem, t: number): number | null {
  if (t < it.at - 1e-9 || t >= end(it) - 1e-9) return null;
  const speed = it.type === 'video' ? it.speed : 1;
  return r3(it.in + (t - it.at) * speed);
}

/** Apply one op. Ops that point at a missing item, or would leave a piece shorter than MIN_ITEM, change nothing. */
export function apply(doc: CompositionDoc, op: Op): CompositionDoc {
  switch (op.op) {
    case 'split': {
      const f = findItem(doc, op.item);
      if (!f || (f.item.type !== 'video' && f.item.type !== 'audio')) return doc;
      const it = f.item;
      const s = sourceTime(it, op.t);
      if (s == null || s - it.in < MIN_ITEM || it.out - s < MIN_ITEM) return doc;
      const left = { ...it, out: s } as Item;
      const right = { ...it, id: nextId(doc, it.id.replace(/\d+$/, '') || 'v'), in: s, at: r3(op.t) } as Item;
      if (it.type === 'video' && it.transform?.length) {
        const cut = op.t - it.at;
        (left as VideoItem).transform = clipKeys(it.transform, 0, cut);
        (right as VideoItem).transform = clipKeys(it.transform, cut, length(it)).map((k) => ({ ...k, t: r3(k.t - cut) }));
      }
      const items = [...(f.track.items as Item[])];
      items.splice(f.index, 1, left, right);
      return withItems(doc, f.track, items);
    }
    case 'ripple_delete':
    case 'remove': {
      const f = findItem(doc, op.item);
      if (!f) return doc;
      const items = (f.track.items as Item[]).filter((i) => i.id !== op.item);
      return withItems(doc, f.track, items);
    }
    case 'cut_range': {
      // Transcript editing: the words from..to are deleted, so the main track loses that stretch and closes up.
      const from = Math.min(op.from, op.to), to = Math.max(op.from, op.to);
      if (to - from < 0.02) return doc;
      let d = doc;
      for (const t of [to, from]) {
        const m = mainTrack(d);
        const hit = m.items.find((i) => t > i.at + 1e-9 && t < end(i) - 1e-9);
        if (hit) d = apply(d, { op: 'split', item: hit.id, t });
      }
      const m = mainTrack(d);
      const keep = m.items.filter((i) => !(i.at >= from - 1e-6 && end(i) <= to + 1e-6));
      return withItems(d, m, keep);
    }
    case 'trim': {
      const f = findItem(doc, op.item);
      if (!f) return doc;
      const it = f.item;
      if (it.type === 'video' || it.type === 'audio') {
        const media = doc.media[it.media];
        const lo = 0, hi = media ? media.seconds : Infinity;
        const nin = clamp(op.in ?? it.in, lo, (op.out ?? it.out) - MIN_ITEM);
        const nout = clamp(op.out ?? it.out, nin + MIN_ITEM, hi);
        const next = { ...it, in: r3(nin), out: r3(nout) } as Item;
        // on a free track, trimming the start keeps the end where it was (the piece shrinks from the left)
        if (f.track.kind !== 'video' && op.in != null) (next as VideoItem).at = r3(Math.max(0, it.at + (nin - it.in) / (it.type === 'video' ? it.speed : 1)));
        const items = [...(f.track.items as Item[])]; items[f.index] = next;
        return withItems(doc, f.track, items);
      }
      return doc;
    }
    case 'move': {
      const f = findItem(doc, op.item);
      if (!f || f.track.kind === 'video') return doc; // the main track is ordered, not placed
      const items = [...(f.track.items as Item[])]; items[f.index] = { ...f.item, at: r3(Math.max(0, op.at)) } as Item;
      return withItems(doc, f.track, items);
    }
    case 'speed': {
      const f = findItem(doc, op.item);
      if (!f || f.item.type !== 'video') return doc;
      const items = [...(f.track.items as Item[])]; items[f.index] = { ...f.item, speed: clamp(op.speed, 0.25, 4) };
      return withItems(doc, f.track, items);
    }
    case 'volume': {
      const f = findItem(doc, op.item);
      if (!f) return doc;
      const it = f.item;
      const items = [...(f.track.items as Item[])];
      if (it.type === 'video') items[f.index] = { ...it, volume: clamp(op.volume, 0, 2) };
      else if (it.type === 'audio') items[f.index] = { ...it, gain: clamp(op.volume, 0, 2) };
      else return doc;
      return withItems(doc, f.track, items);
    }
    case 'add_text': {
      const [d, track] = ensureTrack(doc, 'text');
      const item: TextItem = { id: nextId(d, 't'), type: 'text', text: op.text, at: r3(Math.max(0, op.at)), dur: r3(Math.max(MIN_ITEM, op.dur)), box: op.box ?? { x: 0.08, y: 0.14, w: 0.84, h: 0.12 }, style: op.style ?? 'hook', anim: op.anim ?? 'pop' };
      return withItems(d, track, [...(track.items as Item[]), item]);
    }
    case 'set_text': {
      const f = findItem(doc, op.item);
      if (!f || f.item.type !== 'text') return doc;
      const items = [...(f.track.items as Item[])];
      items[f.index] = { ...f.item, ...(op.text != null && { text: op.text }), ...(op.style && { style: op.style }), ...(op.box && { box: op.box }), ...(op.dur != null && { dur: Math.max(MIN_ITEM, op.dur) }), ...(op.anim && { anim: op.anim }) };
      return withItems(doc, f.track, items);
    }
    case 'add_audio': {
      const media = doc.media[op.media];
      if (!media) return doc;
      const [d, track] = ensureTrack(doc, 'audio');
      const inn = clamp(op.in ?? 0, 0, media.seconds - MIN_ITEM);
      const out = clamp(op.out ?? media.seconds, inn + MIN_ITEM, media.seconds);
      const item: AudioItem = { id: nextId(d, 'a'), type: 'audio', media: op.media, in: r3(inn), out: r3(out), at: r3(Math.max(0, op.at)), gain: op.gain ?? 0.6, duck: op.duck ?? true, fade: 0.5 };
      return withItems(d, track, [...(track.items as Item[]), item]);
    }
    case 'add_video': {
      // another video from the library, joined at the end of the main track
      const media = doc.media[op.media];
      if (!media || !media.width) return doc;
      const main = mainTrack(doc);
      const inn = clamp(op.in ?? 0, 0, media.seconds - MIN_ITEM);
      const out = clamp(op.out ?? media.seconds, inn + MIN_ITEM, media.seconds);
      const item: VideoItem = { id: nextId(doc, 'v'), type: 'video', media: op.media, in: r3(inn), out: r3(out), at: 0, speed: 1, volume: 1 };
      return withItems(doc, main, [...main.items, item]);
    }
    case 'captions': {
      // word-by-word captions over the whole video, drawn by the Captions tool's engine
      const tr = doc.tracks.find((t) => t.kind === 'captions') as Extract<Track, { kind: 'captions' }> | undefined;
      const base = tr ?? { id: 'captions', kind: 'captions' as const, source: 'main' as const, on: false, style: null, keys: [], fixes: [], censor: false, items: [] as [] };
      const next = { ...base, ...(op.on != null && { on: op.on }), ...(op.style !== undefined && { style: op.style }), ...(op.censor != null && { censor: op.censor }) };
      if (same(next, base) && tr) return doc;
      return { ...doc, tracks: tr ? doc.tracks.map((t) => (t === tr ? next : t)) : [...doc.tracks, next] };
    }
    case 'camera': {
      const f = findItem(doc, op.item);
      if (!f || f.item.type !== 'video') return doc;
      const it = f.item, len = length(it);
      const items = [...(f.track.items as Item[])];
      if (!op.move) { items[f.index] = { ...it, transform: undefined, ease: undefined }; return withItems(doc, f.track, items); }
      const from = clamp(op.from ?? 0, 0, len), to = clamp(op.to ?? len, from + MIN_ITEM, len);
      const keys = cameraKeys(op.move, to - from).map((k) => ({ ...k, t: r3(k.t + from) }));
      items[f.index] = { ...it, transform: keys, ease: CAMERA_MOVES[op.move].ease };
      return withItems(doc, f.track, items);
    }
    case 'look': {
      const f = findItem(doc, op.item);
      if (!f || f.item.type !== 'video') return doc;
      const items = [...(f.track.items as Item[])];
      items[f.index] = { ...f.item, look: op.preset ? { preset: op.preset, intensity: clamp(op.intensity ?? 1, 0, 1) } : null };
      return withItems(doc, f.track, items);
    }
    case 'add_layer': {
      const layers = doc.layers ?? [];
      const id = op.id && !layers.some((l) => l.id === op.id) ? op.id : nextLayerId(doc);
      const L: EditLayer = { id, tool: op.tool, lane: Math.max(0, Math.round(op.lane)), from: r3(Math.max(0, op.from)), to: r3(Math.min(duration(doc), op.to)), gen: { take: null, versions: [] } };
      if (!layerFits(doc, L)) return doc;
      return { ...doc, layers: [...layers, L] };
    }
    case 'set_layer': {
      const layers = doc.layers ?? [];
      const L = layers.find((l) => l.id === op.id); if (!L) return doc;
      // a layer with versions keeps its range: its takes were made for exactly those seconds
      const locked = L.gen.versions.length > 0;
      const next: EditLayer = { ...L, ...(op.hidden != null && { hidden: op.hidden }), ...(!locked && op.from != null && { from: r3(Math.max(0, op.from)) }), ...(!locked && op.to != null && { to: r3(Math.min(duration(doc), op.to)) }), ...(op.lane != null && { lane: Math.max(0, Math.round(op.lane)) }) };
      if (!layerFits(doc, next)) return doc;
      return { ...doc, layers: layers.map((l) => (l.id === L.id ? next : l)) };
    }
    case 'remove_layer': {
      const layers = doc.layers ?? [];
      if (!layers.some((l) => l.id === op.id)) return doc;
      return { ...doc, layers: layers.filter((l) => l.id !== op.id) };
    }
    case 'pick_layer': {
      const layers = doc.layers ?? [];
      const L = layers.find((l) => l.id === op.id); if (!L) return doc;
      if (op.version != null && !L.gen.versions.some((v) => v.id === op.version && v.state === 'done')) return doc;
      return { ...doc, layers: layers.map((l) => (l.id === L.id ? { ...l, gen: { ...l.gen, take: op.version } } : l)) };
    }
    case 'pick_take': {
      const f = findItem(doc, op.item);
      if (!f || f.item.type !== 'video' || !f.item.gen) return doc;
      const ok = op.version == null || f.item.gen.versions.some((v) => v.id === op.version && v.state === 'done');
      if (!ok) return doc;
      const items = [...(f.track.items as Item[])];
      items[f.index] = { ...f.item, gen: { ...f.item.gen, take: op.version } };
      return withItems(doc, f.track, items);
    }
  }
}

/** Apply a list of ops in order (what one save or one assistant step carries). */
export const applyAll = (doc: CompositionDoc, ops: Op[]) => ops.reduce(apply, doc);

// ---- free camera moves: 2D moves on the frame (no generation) ------------------------------------------------------

export type CameraMove = 'push_in' | 'slow_push' | 'crash_zoom' | 'pull_out' | 'dutch_push' | 'handheld';
export const CAMERA_MOVES: Record<CameraMove, { label: string; sub: string; ease: Ease }> = {
  push_in: { label: 'Push in', sub: 'Moves toward the subject', ease: 'inout' },
  slow_push: { label: 'Slow push', sub: 'A barely noticeable creep in', ease: 'linear' },
  crash_zoom: { label: 'Crash zoom', sub: 'A fast punch in, then a hold', ease: 'out' },
  pull_out: { label: 'Pull out', sub: 'Starts close and opens up', ease: 'inout' },
  dutch_push: { label: 'Dutch push', sub: 'Pushes in while the horizon tilts', ease: 'inout' },
  handheld: { label: 'Handheld', sub: 'A gentle operator drift', ease: 'linear' },
};
const K = (t: number, scale: number, x = 0, y = 0, rotate = 0): Keyframe => ({ t: r3(t), x: r3(x), y: r3(y), scale: r3(scale), rotate: r3(rotate) });

/** The keyframes of a free move lasting `dur` seconds. x/y are offsets as fractions of the frame, scale 1 = as shot. */
export function cameraKeys(move: CameraMove, dur: number): Keyframe[] {
  const d = Math.max(MIN_ITEM, dur);
  switch (move) {
    case 'push_in': return [K(0, 1), K(d, 1.18)];
    case 'slow_push': return [K(0, 1), K(d, 1.06)];
    case 'crash_zoom': return [K(0, 1), K(Math.min(0.25, d / 3), 1.45), K(d, 1.48)];
    case 'pull_out': return [K(0, 1.22), K(d, 1)];
    case 'dutch_push': return [K(0, 1.04), K(d, 1.2, 0, 0, 6)];
    case 'handheld': {
      // a smooth, repeatable wander: two slow sines per axis, never past the zoom margin
      const keys: Keyframe[] = [];
      const n = Math.max(2, Math.ceil(d / 0.25));
      for (let i = 0; i <= n; i++) {
        const t = (d * i) / n;
        keys.push(K(t, 1.06, 0.008 * Math.sin(t * 1.7) + 0.004 * Math.sin(t * 4.3 + 1), 0.006 * Math.sin(t * 1.3 + 2) + 0.003 * Math.sin(t * 3.7), 0.4 * Math.sin(t * 0.9)));
      }
      return keys;
    }
  }
}

const easeFn = (e: Ease | undefined, p: number) => (e === 'in' ? p * p : e === 'out' ? 1 - (1 - p) * (1 - p) : e === 'inout' ? (p < 0.5 ? 2 * p * p : 1 - 2 * (1 - p) * (1 - p)) : p);

/** The transform at time t (seconds from the item's start): held before the first key and after the last. */
export function transformAt(keys: Keyframe[] | undefined, t: number, ease?: Ease): Keyframe {
  if (!keys?.length) return K(t, 1);
  if (t <= keys[0].t) return { ...keys[0], t };
  const last = keys[keys.length - 1];
  if (t >= last.t) return { ...last, t };
  let i = 0;
  while (keys[i + 1].t < t) i++;
  const a = keys[i], b = keys[i + 1];
  const p = easeFn(keys.length === 2 ? ease : 'linear', (t - a.t) / (b.t - a.t));
  const mix = (u: number, v: number) => u + (v - u) * p;
  return { t, x: mix(a.x, b.x), y: mix(a.y, b.y), scale: mix(a.scale, b.scale), rotate: mix(a.rotate, b.rotate) };
}

/** Keyframes of `keys` that fall inside [from, to], with exact keys added at both edges (used when splitting). */
export function clipKeys(keys: Keyframe[], from: number, to: number): Keyframe[] {
  const inside = keys.filter((k) => k.t > from + 1e-9 && k.t < to - 1e-9);
  return [{ ...transformAt(keys, from), t: r3(from) }, ...inside, { ...transformAt(keys, to), t: r3(to) }];
}

// ---- what plays at a moment ------------------------------------------------------------------------------------

export type Active = { track: string; kind: TrackKind; item: Item; src: number | null; local: number };

/** Every item visible or audible at timeline time t, bottom track first (the order to draw in). */
export function activeAt(doc: CompositionDoc, t: number): Active[] {
  const out: Active[] = [];
  for (const tr of doc.tracks) {
    for (const it of tr.items as Item[]) {
      if (t < it.at - 1e-9 || t >= end(it) - 1e-9) continue;
      const src = it.type === 'video' || it.type === 'audio' ? sourceTime(it, t) : null;
      out.push({ track: tr.id, kind: tr.kind, item: it, src, local: r3(t - it.at) });
    }
  }
  return out;
}

/** Stretches of the timeline where the main track has speech, from each item's words ([start, end] in source time). */
export function speechOnTimeline(doc: CompositionDoc, words: Record<string, Array<[number, number]>>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const it of mainTrack(doc)?.items ?? []) {
    for (const [s, e] of words[it.media] ?? []) {
      const a = Math.max(s, it.in), b = Math.min(e, it.out);
      if (b <= a) continue;
      out.push([r3(it.at + (a - it.in) / it.speed), r3(it.at + (b - it.in) / it.speed)]);
    }
  }
  out.sort((x, y) => x[0] - y[0]);
  // merge gaps under a third of a second so the music does not pump between words
  const merged: Array<[number, number]> = [];
  for (const r of out) {
    const last = merged[merged.length - 1];
    if (last && r[0] - last[1] < 0.33) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  return merged;
}

/** The gain multiplier for a ducking sound at time t: duck_db down under speech, with 0.15 s ramps either side. */
export function duckAt(speech: Array<[number, number]>, t: number, duckDb: number): number {
  const low = Math.pow(10, -Math.abs(duckDb) / 20), ramp = 0.15;
  let depth = 0;
  for (const [a, b] of speech) {
    if (t >= a && t <= b) { depth = 1; break; }
    if (t > a - ramp && t < a) depth = Math.max(depth, 1 - (a - t) / ramp);
    if (t > b && t < b + ramp) depth = Math.max(depth, 1 - (t - b) / ramp);
  }
  return 1 - (1 - low) * depth;
}

// ---- generated takes ----------------------------------------------------------------------------------------------

/** Media the server adds (finished AI takes, files added from the library): a person's save can never name new ones. */
export const serverOwned = (mediaId: string) => mediaId.startsWith('take_') || mediaId.startsWith('lib_');
/** The media id a library file added to the project is stored under. */
export const libMedia = (assetId: string) => `lib_${assetId.replace(/-/g, '').slice(0, 12)}`;

/** The media id a finished take is stored under in doc.media. */
export const takeMedia = (versionId: string) => `take_${versionId}`;

/** A clip's layout seen from a later start in the same recording: its path keeps lining up with the picture when the
 *  item starts at `start` (after a split) or plays a take that begins at 0 but stands for `start`..`start+len`. */
export function clipFrom(clip: EditDoc, sourceStart: number, playedFrom: number): EditDoc {
  const shift = sourceStart - playedFrom; // where the played file's 0 sits in the recording
  return { ...clip, trim: { ...clip.trim, in: clip.trim.in - shift, out: clip.trim.out - shift } };
}

/** The doc as it plays: every video item with a picked, finished take plays that take's file instead of its range. */
export function resolveTakes(doc: CompositionDoc): CompositionDoc {
  let changed = false;
  const tracks = doc.tracks.map((tr) => {
    if (tr.kind !== 'video' && tr.kind !== 'overlay') return tr;
    const items = (tr.items as Array<VideoItem | ImageItem>).map((it) => {
      if (it.type !== 'video' || !it.gen?.take) return it;
      const v = it.gen.versions.find((x) => x.id === it.gen!.take && x.state === 'done');
      const m = v ? doc.media[takeMedia(v.id)] : null;
      if (!v || !m) return it;
      changed = true;
      // (a refilmed cut stays the cut it was: trimmed or split later, its new take is cut at the same moment)
      const skip = v.op === 'refilm' && v.range ? Math.min(Math.max(0, it.in - v.range.in), Math.max(0, (m.seconds || Infinity) - MIN_ITEM)) : 0;
      const len = Math.min(it.out - it.in, (m.seconds || it.out - it.in + skip) - skip);
      return { ...it, media: takeMedia(v.id), in: skip, out: skip + len, clip: it.clip ? clipFrom(it.clip, it.in, 0) : undefined };
    });
    return { ...tr, items } as Track;
  });
  return changed ? { ...doc, tracks } : doc;
}

/** Every AI take in a doc, by its id, with the item that carries it. */
function takesOf(doc: CompositionDoc): Map<string, { item: string; v: GenVersion }> {
  const out = new Map<string, { item: string; v: GenVersion }>();
  for (const tr of doc.tracks) for (const it of tr.items as Item[]) if (it.type === 'video' && it.gen) for (const v of it.gen.versions) out.set(v.id, { item: it.id, v });
  for (const L of doc.layers ?? []) for (const v of L.gen.versions) out.set(v.id, { item: L.id, v });
  return out;
}

/** Bring the server's view of the AI takes (their progress, finished files, a take picked for the person when the
 *  first one finished) into a doc the person is editing, without touching their edits. Takes are server-owned: the
 *  server never bumps the save revision for them, and every save is merged with them. */
export function mergeTakes(local: CompositionDoc, server: CompositionDoc): CompositionDoc {
  const sv = takesOf(server);
  if (!sv.size && !Object.keys(server.media).some((k) => serverOwned(k) && !local.media[k])) return local;
  const media = { ...local.media };
  let changed = false;
  for (const [k, m] of Object.entries(server.media)) if (serverOwned(k) && !same(media[k], m)) { media[k] = m; changed = true; }
  const serverItem = new Map<string, VideoItem>();
  for (const tr of server.tracks) for (const it of tr.items as Item[]) if (it.type === 'video') serverItem.set(it.id, it);
  const tracks = local.tracks.map((tr) => {
    if (tr.kind !== 'video' && tr.kind !== 'overlay') return tr;
    const items = (tr.items as Array<VideoItem | ImageItem>).map((it) => {
      if (it.type !== 'video') return it;
      const mine = it.gen?.versions ?? [];
      const fresh = mine.map((v) => sv.get(v.id)?.v ?? v);
      // takes started on this item that this screen has not seen yet (started from another tab, or just now)
      const theirs = serverItem.get(it.id)?.gen;
      for (const v of theirs?.versions ?? []) if (!fresh.some((x) => x.id === v.id)) fresh.push(v);
      if (!fresh.length) return it;
      const take = it.gen?.take ?? theirs?.take ?? null;
      const next = { ...it, gen: { versions: fresh, take } };
      if (!same(next.gen, it.gen)) { changed = true; return next; }
      return it;
    });
    return { ...tr, items } as Track;
  });
  // layers: the same for each layer's versions; a layer the server has and this screen lost (an undo past its
  // creation) is not brought back: the person removed it
  const serverLayer = new Map((server.layers ?? []).map((l) => [l.id, l]));
  let layers = local.layers;
  if (local.layers?.length) {
    layers = local.layers.map((L) => {
      const fresh = L.gen.versions.map((v) => sv.get(v.id)?.v ?? v);
      const theirs = serverLayer.get(L.id)?.gen;
      for (const v of theirs?.versions ?? []) if (!fresh.some((x) => x.id === v.id)) fresh.push(v);
      const next = { ...L, gen: { versions: fresh, take: L.gen.take ?? theirs?.take ?? null } };
      if (!same(next.gen, L.gen)) { changed = true; return next; }
      return L;
    });
  }
  return changed ? { ...local, media, tracks, ...(layers && { layers }) } : local;
}

// ---- words ------------------------------------------------------------------------------------------------------------

export type Word = { text: string; start: number; end: number; speaker?: string | null; key?: boolean };
/** The words of a piece whose shots were filmed again, in the film's own seconds: the lines its new take was filmed
 *  with, spread over the shot that says them (the old recording's words are not said there any more). Null: no such take. */
export function refilmWords(it: VideoItem): Word[] | null {
  const v = it.gen?.take ? it.gen.versions.find((x) => x.id === it.gen!.take && x.state === 'done' && x.op === 'refilm') : null;
  if (!v) return null;
  const out: Word[] = [];
  for (const c of ((v.params as any)?.cuts ?? []) as Array<{ from: number; to: number; line?: { text?: string; text_ja?: string } | null }>) {
    const said = (c.line?.text_ja || c.line?.text || '').split(/\s+/).filter(Boolean), all = said.reduce((n, w) => n + w.length + 1, 0), a = c.from + 0.15, len = Math.max(0.2, c.to - 0.15 - a);
    let at = a; for (const w of said) { const s = (len * (w.length + 1)) / all; out.push({ text: w, start: r3(at), end: r3(at + s) }); at += s; }
  }
  return out;
}
/** Words heard in each media file (its own seconds), placed on the timeline through the main track's pieces: a word
 *  cut by an edit is dropped (by its middle), a word in a faster piece is squeezed with it. */
export function wordsOnTimeline(doc: CompositionDoc, byMedia: Record<string, Word[]>): Word[] {
  const out: Word[] = [];
  for (const it of mainTrack(doc)?.items ?? []) {
    for (const w of (it.type === 'video' ? refilmWords(it) : null) ?? byMedia[it.media] ?? []) {
      const mid = (w.start + w.end) / 2;
      if (mid < it.in || mid >= it.out) continue;
      const a = Math.max(w.start, it.in), b = Math.min(w.end, it.out);
      out.push({ ...w, start: r3(it.at + (a - it.in) / it.speed), end: r3(it.at + (b - it.in) / it.speed) });
    }
  }
  return out.sort((x, y) => x.start - y.start);
}

// ---- opening today's projects ------------------------------------------------------------------------------------

/** A live single-clip project as a composition: one main item that carries the clip's layout, captions as a track. */
export function fromClipDoc(doc: EditDoc): CompositionDoc {
  const m: Media = { key: doc.source.key, bucket: doc.source.bucket, seconds: doc.source.seconds, width: doc.source.width, height: doc.source.height, fps: doc.source.fps, has_audio: true, words_key: doc.captions.words };
  const vertical = doc.canvas.format === 'vertical';
  const main: VideoItem = { id: 'v1', type: 'video', media: 'm1', in: doc.trim.in, out: doc.trim.out, at: 0, speed: 1, volume: 1, clip: doc };
  return {
    v: 2, kind: 'composition', engine: 'studios-1',
    canvas: { w: doc.canvas.w, h: doc.canvas.h, fps: doc.canvas.fps ?? 30, format: vertical ? '9:16' : 'original' },
    media: { m1: m },
    tracks: [
      { id: 'main', kind: 'video', items: [main] },
      { id: 'captions', kind: 'captions', source: 'main', on: doc.captions.on, style: doc.captions.style, keys: doc.captions.keys, fixes: doc.captions.fixes as Array<{ i: number; text: string }>, censor: doc.captions.censor, items: [] },
    ],
    duck_db: 12,
    made_by: { tool: doc.made_by.tool, from: 'clip', job_id: doc.made_by.job_id },
  };
}

/** A new composition from an uploaded video, at the shape asked for. */
export function fromUpload(media: Media, format: CompositionDoc['canvas']['format'] = '9:16'): CompositionDoc {
  const size = format === '9:16' ? { w: 1080, h: 1920 } : format === '1:1' ? { w: 1080, h: 1080 } : format === '16:9' ? { w: 1920, h: 1080 } : { w: media.width, h: media.height };
  return {
    v: 2, kind: 'composition', engine: 'studios-1',
    canvas: { ...size, fps: Math.round(media.fps ?? 30), format },
    media: { m1: media },
    tracks: [
      { id: 'main', kind: 'video', items: [{ id: 'v1', type: 'video', media: 'm1', in: 0, out: media.seconds, at: 0, speed: 1, volume: 1 }] },
      { id: 'captions', kind: 'captions', source: 'main', on: false, style: null, keys: [], fixes: [], censor: false, items: [] },
    ],
    duck_db: 12,
    made_by: { tool: 'upload', from: 'upload', job_id: null },
  };
}

/** Problems that would make a render wrong. An empty list means the doc is sound. */
export function problems(doc: CompositionDoc): string[] {
  const out: string[] = [];
  const main = mainTrack(doc);
  if (!main) out.push('no main track');
  for (const tr of doc.tracks) {
    for (const it of tr.items as Item[]) {
      if (length(it) < MIN_ITEM - 1e-9) out.push(`${it.id} is shorter than ${MIN_ITEM} s`);
      if ((it.type === 'video' || it.type === 'audio' || it.type === 'image') && !doc.media[it.media]) out.push(`${it.id} uses missing media ${it.media}`);
      if ((it.type === 'video' || it.type === 'audio') && doc.media[it.media] && it.out > doc.media[it.media].seconds + 1e-6) out.push(`${it.id} runs past the end of its media`);
    }
  }
  if (main) {
    let at = 0;
    for (const it of main.items) { if (Math.abs(it.at - at) > 0.002) out.push(`main track gap or overlap at ${it.id}`); at = end(it); }
  }
  return out;
}
