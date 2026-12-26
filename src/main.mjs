import { task } from "@renderinc/sdk/workflows";
import { cutOne, look } from "./cut.mjs";
const once = { maxRetries: 0, waitDurationMs: 1000 };
const cut = task({ name: "cut", plan: "2c-4g", timeoutSeconds: 900, retry: once }, (_c, a) => cutOne(a));
task({ name: "cutBig", plan: "4c-8g", timeoutSeconds: 900, retry: once }, (_c, a) => cutOne(a));
task({ name: "look", plan: "2c-4g", timeoutSeconds: 300, retry: once }, (_c, gb) => look(gb));
// 20 clips at once: 14 normal, 6 HD, lengths as customers get them (about 38 s on average)
export const LENGTHS = [38, 32, 45, 27, 54, 36, 31, 42, 24, 60, 33, 40, 29, 48, 38, 32, 45, 27, 54, 36];
task({ name: "twenty", plan: "flex", timeoutSeconds: 1800, retry: once }, async (ctx) => {
  const t0 = Date.now();
  const r = await Promise.all(LENGTHS.map((seconds, n) => ctx.run(cut, { n, src: n % 4, start: (n % 5) * 3 + 1, seconds, hd: n >= 14 }).then((x) => x, (e) => ({ n, failed: String(e?.message ?? e).slice(0, 300) }))));
  return { all_s: (Date.now() - t0) / 1000, clips: r.map(({ start_ms, end_ms, ...x }) => ({ ...x, waited_s: start_ms ? +((start_ms - t0) / 1000).toFixed(1) : null, done_at_s: end_ms ? +((end_ms - t0) / 1000).toFixed(1) : null })) };
});
