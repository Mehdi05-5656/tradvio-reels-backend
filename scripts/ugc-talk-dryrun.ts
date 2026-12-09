// UGC Skills, the talking layout: a local dry run (no network, no credits). Renders one video from takes, their words
// (ugc-lab/ugc-skills/phase1/tools/words.py output, one file per take) and a template folder (template.json + clips/).
// Build it outside .test-build (node --test runs every file there):
//   npx esbuild scripts/ugc-talk-dryrun.ts --bundle --packages=external --platform=node --format=esm --outfile=.dryrun/ugc-talk-dryrun.mjs   (inside the repo, so its packages resolve; delete .dryrun after)
// Usage: FFMPEG=<an ffmpeg with libass> node .dryrun/ugc-talk-dryrun.mjs <template dir> <out.mp4> "<opening line>" <role>=<take>=<words.json> ...
//   LOOK=none renders the creator's picture as filmed (the default is the night look); SOUND=none leaves the voice as recorded.
//   role is hook or body; give the hook first when it has its own take, then the body's clips in order.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { assFilter, serverMeasure } from "../src/studio-caption-video.js";
import { brokenOff, findBeats, mergeRanges, saidAgain, talkArgs, talkAss, talkPlan, tidyWords, type TalkBeat, type Word } from "../src/ugc-talk.js";
import { askRedos } from "../src/ugc-talk-ai.js";
import { takeQuiet } from "../src/ugc-quiet.js";
import { takeLuma } from "../src/studio-ugc.js";

const [dir, out, open, ...parts] = process.argv.slice(2);
const tpl = JSON.parse(readFileSync(join(dir, "template.json"), "utf8"));
const beats: TalkBeat[] = tpl.beats.map((b: any) => ({ ...b, clip: b.clip ? { ...b.clip, src: resolve(dir, b.clip.src) } : null }));
const takes = parts.map((p) => { const [role, file, wf] = p.split("="); const pr = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,r_frame_rate:format=duration", "-of", "json", file]).toString());
  const s = pr.streams[0], [fn, fd] = String(s.r_frame_rate).split("/").map(Number); return { role, file, words: JSON.parse(readFileSync(wf, "utf8").trim().split("\n").pop()!).words as Word[], seconds: Number(pr.format.duration), size: { w: s.width, h: s.height }, fps: fn / (fd || 1) }; });
const words = tidyWords(takes.flatMap((t, k) => t.words.map((w) => ({ ...w, k }))), tpl.vocab);
const hookN = takes.filter((t) => t.role === "hook").length, at = words.findIndex((w) => (w.k ?? 0) >= hookN), from = at < 0 ? words.length : at;
const quiet = process.env.NO_QUIET ? [] : await Promise.all(takes.map((t) => takeQuiet(t.file, t.seconds)));
console.log(`quiet stretches heard: ${quiet.map((q) => (q ? q.length : "none")).join(", ") || "not listened for"}`);
// earlier tries a later one replaced: the plain rules, plus a model's with REDO=1 (needs ANTHROPIC_API_KEY; about $0.003 a call)
// or cuts already known with REDOS='[[112,125],...]' (word numbers, as the server logs them: no call)
const broken = mergeRanges([...brokenOff(words), ...saidAgain(words)]), asked = process.env.REDOS ? JSON.parse(process.env.REDOS) as Array<[number, number]> : process.env.REDO === "1" ? await askRedos(words, beats, from, broken, { log: (l) => console.log(l) }) : null;
const redos = mergeRanges([...broken, ...(asked ?? [])]), skip = new Set<number>(); for (const [a, b] of redos) for (let i = a; i < b; i++) skip.add(i);
for (const [a, b] of redos) console.log(`cut as an earlier try: "${words.slice(a, b).map((w) => w.w).join(" ")}"`);
const hits = findBeats(words, beats, from, skip), plan = talkPlan(words, beats, hits, { takes: takes.map((t) => t.seconds), vocab: tpl.vocab, quiet, redos });
console.log(`${takes.length} take(s), ${takes.reduce((n, t) => n + t.seconds, 0).toFixed(2)} s -> video ${plan.seconds} s (${plan.frames} frames); hook ${plan.hook_s} s; cut ${plan.cut_s} s in ${plan.cuts} cut(s), ${plan.retakes} false start(s), ${plan.ums} um(s)`);
console.log(`  kept: ${plan.segs.map((s) => `${s.from.toFixed(2)}-${s.to.toFixed(2)}`).join("  ")}`);
for (const p of plan.points) console.log(`  ${p.ok ? "ok" : "--"} ${p.id.padEnd(9)} ${p.at == null ? "" : `${p.at.toFixed(2)} s  "${p.said}"`}`);
for (const c of plan.clips) console.log(`  clip ${c.id.padEnd(9)} ${c.at.toFixed(2)} - ${c.until.toFixed(2)}  x${c.speed}`);
const ass = out.replace(/\.mp4$/, ".ass");
writeFileSync(ass, talkAss(plan, { open: open || tpl.open_line, close: tpl.close_line }, serverMeasure()));
writeFileSync(out.replace(/\.mp4$/, ".plan.json"), JSON.stringify({ hits, plan }, null, 1));
const look = process.env.LOOK === "none" ? null : "night" as const, lumas = await Promise.all(takes.map((t) => takeLuma(t.file)));
console.log(`look: ${look ?? "none"}; brightness of each take: ${lumas.join(", ")}`);
execFileSync(process.env.FFMPEG || "ffmpeg", talkArgs({ takes: takes.map((t, k) => ({ file: t.file, size: t.size, fps: t.fps, hasAudio: true, luma: lumas[k] })), plan, assFilter: assFilter(ass), target: out, look, sound: process.env.SOUND === "none" ? null : "headset" }), { stdio: ["ignore", "ignore", "pipe"] });
console.log(`wrote ${out}`);
