// UGC Skills, the talking layout: a local dry run (no network, no credits). Renders one video from a take, its words
// (ugc-lab/ugc-skills/phase1/tools/words.py output) and a template folder (template.json + clips/).
// Build it outside .test-build (node --test runs every file there): npx esbuild scripts/ugc-talk-dryrun.ts --bundle --packages=external --platform=node --format=esm --outfile=/tmp/ugc-talk-dryrun.mjs
// Usage: FFMPEG=<an ffmpeg with libass> node /tmp/ugc-talk-dryrun.mjs <template dir> <take> <words.json> <out.mp4> ["opening line"]
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { assFilter, serverMeasure } from "../src/studio-caption-video.js";
import { findBeats, talkArgs, talkAss, talkPlan, tidyWords, type TalkBeat, type Word } from "../src/ugc-talk.js";

const [dir, take, wordsFile, out, open] = process.argv.slice(2);
const tpl = JSON.parse(readFileSync(join(dir, "template.json"), "utf8"));
const beats: TalkBeat[] = tpl.beats.map((b: any) => ({ ...b, clip: b.clip ? { ...b.clip, src: resolve(dir, b.clip.src) } : null }));
const heard = JSON.parse(readFileSync(wordsFile, "utf8").trim().split("\n").pop()!);
const words: Word[] = tidyWords(heard.words, tpl.vocab);
const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,r_frame_rate:format=duration", "-of", "json", take]).toString());
const s = probe.streams[0], [fn, fd] = String(s.r_frame_rate).split("/").map(Number), seconds = Number(probe.format.duration);
const hits = findBeats(words, beats), plan = talkPlan(words, beats, hits, { takeSeconds: seconds, vocab: tpl.vocab });
console.log(`take ${seconds.toFixed(2)} s -> video ${plan.seconds} s (${plan.frames} frames), cut ${plan.cut_s} s in ${plan.segs.length} stretch(es)`);
console.log(`moments ${plan.found}/${plan.of}${plan.missing.length ? `, missing: ${plan.missing.join("; ")}` : ""}`);
for (const h of hits) console.log(`  ${h.id.padEnd(9)} ${h.at == null ? "-" : `${h.at.toFixed(2)} s  "${words.slice(h.word!, h.word! + 5).map((w) => w.w).join(" ")}"`}`);
for (const c of plan.clips) console.log(`  clip ${c.id.padEnd(9)} ${c.at.toFixed(2)} - ${c.until.toFixed(2)}  x${c.speed}`);
console.log(`captions: ${plan.captions.slice(0, 14).map((c) => c.text).join(" | ")} ...`);
const ass = out.replace(/\.mp4$/, ".ass");
writeFileSync(ass, talkAss(plan, { open: open ?? tpl.open_line, close: tpl.close_line }, serverMeasure()));
writeFileSync(out.replace(/\.mp4$/, ".plan.json"), JSON.stringify({ hits, plan }, null, 1));
execFileSync(process.env.FFMPEG || "ffmpeg", talkArgs({ take: { file: take, size: { w: s.width, h: s.height }, fps: fn / (fd || 1), hasAudio: true }, plan, assFilter: assFilter(ass), target: out }), { stdio: ["ignore", "ignore", "pipe"] });
console.log(`wrote ${out}`);
