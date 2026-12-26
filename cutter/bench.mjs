// How many clips an hour a machine cuts, by its size and by clips at once (Dec 26 2026: is a bigger backend worth it?).
// The backend's own steps (studio-clips.ts cutClip: stretch, shots, stills, a wait for the framing model, clip, poster),
// on made-up footage, beside a steady load like the backend's other work. Test service only; no keys, nothing live.
import { task } from "@renderinc/sdk/workflows";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const run = (args, nice = 5) => new Promise((ok, no) => { const c = spawn("nice", ["-n", String(nice), "ffmpeg", "-v", "error", "-nostdin", "-y", ...args], { stdio: ["ignore", "ignore", "pipe"] }); let e = ""; c.stderr.on("data", (b) => { e = (e + b).slice(-400); }); c.on("close", (x) => x ? no(new Error(e)) : ok()); });
const cpu = async () => { const t = await readFile("/sys/fs/cgroup/cpu.stat", "utf8").catch(() => ""); return Number(/usage_usec (\d+)/.exec(t)?.[1] ?? NaN) / 1e6; };
async function clip(src, dir, id, s, wait) {
  const m = join(dir, `m${id}.mp4`), o = join(dir, `c${id}.mp4`), f = (k) => join(dir, `f${id}_${k}.jpg`);
  await run(["-ss", "1", "-i", src, "-t", String(s), "-vf", "scale='if(gt(iw,ih),-2,min(1080,iw))':'if(gt(iw,ih),min(1080,ih),-2)'", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "16", "-threads", "2", "-c:a", "aac", "-b:a", "192k", "-ac", "2", m]);
  await run(["-threads", "2", "-i", m, "-an", "-filter_threads", "1", "-vf", "scale=320:-2,select='gt(scene,0.3)',showinfo", "-f", "null", "-"]);
  let n = 0; await Promise.all([0, 1, 2, 3].map(async () => { while (n < s) { const k = n++; await run(["-ss", String(k), "-threads", "1", "-i", m, "-frames:v", "1", "-vf", "scale=512:-2", "-q:v", "5", f(k)]); await rm(f(k), { force: true }); } }));
  await new Promise((r) => setTimeout(r, wait));
  await run(["-threads", "2", "-i", m, "-filter_complex_threads", "1", "-filter_complex", "[0:v]crop=404:720:'100+4*t':0,scale=720:1280,setsar=1,format=yuv420p[v]", "-map", "[v]", "-map", "0:a:0?", "-af", "loudnorm=I=-14:TP=-1.5:LRA=11", "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-threads", "2", "-rc-lookahead", "20", "-profile:v", "high", "-pix_fmt", "yuv420p", "-g", "60", "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2", "-movflags", "+faststart", o]);
  await run(["-ss", "1", "-i", o, "-frames:v", "1", "-vf", "scale=540:-2", "-q:v", "4", f("p")]);
  await Promise.all([m, o, f("p")].map((x) => rm(x, { force: true })));
}
export async function bench({ slots = [2, 4], clips = 12, seconds = 36, wait = 5000, load = 1 } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "bench-")), src = join(dir, "v.mp4"), out = [];
  try {
    // (grain over a moving picture, at about the bitrate of a real 720p stretch)
    await run(["-f", "lavfi", "-i", `testsrc2=s=1280x720:r=30:d=${seconds + 2}`, "-f", "lavfi", "-i", `sine=f=330:d=${seconds + 2}`, "-vf", "noise=alls=6:allf=t,gblur=0.8", "-c:v", "libx264", "-preset", "veryfast", "-b:v", "1500k", "-pix_fmt", "yuv420p", "-c:a", "aac", src]);
    for (const n of slots) {
      const busy = Array.from({ length: load }, () => spawn("nice", ["-n", "15", "sh", "-c", "while :; do :; done"], { stdio: "ignore" }));
      try {
        const t0 = Date.now(), c0 = await cpu(), each = []; let k = 0;
        await Promise.all(Array.from({ length: n }, async () => { while (k < clips) { const id = k++, t = Date.now(); await clip(src, dir, id, seconds, wait); each.push((Date.now() - t) / 1000); } }));
        const s = (Date.now() - t0) / 1000, used = (await cpu()) - c0;
        out.push({ at_once: n, clips, wall_s: +s.toFixed(1), clip_s: +(each.reduce((a, b) => a + b, 0) / each.length).toFixed(1), clips_per_hour: Math.round(clips * 3600 / s), cpus_used: +(used / s).toFixed(2) });
      } finally { busy.forEach((b) => b.kill("SIGKILL")); }
    }
    return { load, seconds, out, peak_mb: await readFile("/sys/fs/cgroup/memory.peak", "utf8").then((x) => Math.round(+x / 1e6), () => null) };
  } finally { await rm(dir, { recursive: true, force: true }); }
}
if (process.argv[2] === "local") console.log(JSON.stringify(await bench({ slots: [2], clips: 2, seconds: 8, wait: 500 })));
else for (const plan of ["4c-8g", "8c-32g"]) task({ name: `bench-${plan}`, plan, timeoutSeconds: 1800, retry: { maxRetries: 0, waitDurationMs: 1000 } }, (_c, o) => bench(o));
