// The remote clip cutter's service (Render Workflows). See src/clip-cutter-remote.ts. No environment keys are needed.
import { task } from "@renderinc/sdk/workflows";
import { resolve } from "node:path";
import { look, render } from "./dist/worker.mjs";
const o = { plan: "2c-4g", retry: { maxRetries: 0, waitDurationMs: 1000 } }; // no retries here: the backend cuts the clip itself
const fonts = resolve(import.meta.dirname, "../assets/caption-fonts");
task({ name: "look", timeoutSeconds: 330, ...o }, (_c, p) => look(p));
task({ name: "render", timeoutSeconds: 540, ...o }, (_c, p) => render(p, fonts));
