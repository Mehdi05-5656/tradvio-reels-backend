import test from "node:test";
import assert from "node:assert/strict";
import { transcribeGroq, sttProvider, hearAudio, STT_RATES } from "../src/studio-stt.js";

test("the cheap door: Groq's words with times, no speakers; chosen only when asked for with a key; priced by the seconds heard", async () => {
  assert.equal(sttProvider({}), "scribe"); assert.equal(sttProvider({ STUDIO_LIVE_STT: "groq" }), "scribe", "no key, no door"); assert.equal(sttProvider({ GROQ_API_KEY: "k" }), "groq", "the key alone opens the door"); assert.equal(sttProvider({ STUDIO_LIVE_STT: "scribe", GROQ_API_KEY: "k" }), "scribe", "asked for Scribe");
  const calls: any[] = [];
  const fetchFake: any = async (url: string, init: any) => { calls.push([url, init.headers.authorization, init.body.get("model"), init.body.getAll("timestamp_granularities[]")]); return { ok: true, status: 200, json: async () => ({ language: "en", words: [{ word: "Whose", start: 0.1, end: 0.4 }, { word: "address?", start: 0.4, end: 0.9 }, { word: "", start: 1, end: 1 }] }) }; };
  const r = await transcribeGroq({ env: { GROQ_API_KEY: "k" }, fetch: fetchFake }, { audio: Buffer.from("mp3") });
  assert.deepEqual(r.words, [{ text: "Whose", start: 0.1, end: 0.4, speaker: null }, { text: "address?", start: 0.4, end: 0.9, speaker: null }]); assert.deepEqual(r.events, []); assert.equal(r.language, "en");
  assert.equal(calls[0][0], "https://api.groq.com/openai/v1/audio/transcriptions"); assert.equal(calls[0][1], "Bearer k"); assert.equal(calls[0][2], "whisper-large-v3-turbo"); assert.deepEqual(calls[0][3], ["word", "segment"]);
  await assert.rejects(() => transcribeGroq({ env: {}, fetch: fetchFake }, { audio: Buffer.from("x") }), /GROQ_API_KEY/);
  const h = await hearAudio({ env: { STUDIO_LIVE_STT: "groq", GROQ_API_KEY: "k" }, fetch: fetchFake }, { audio: Buffer.from("mp3"), seconds: 3600, use: "live_clips_hour", userId: "u" });
  assert.equal(h.words.length, 2);
  assert.equal(STT_RATES.groq, 0.04); assert.equal(STT_RATES.scribe, 0.22, "one Scribe rate, the one Clips is priced on (Nov 24 2026)");
});

// Dec 1 2026: the ElevenLabs credits ran out; a customer's first Clips run failed three times as "refused the key"
test("Scribe out of credits: the reason is named, and the words come through Groq instead", async () => {
  const { hearWords, scribeDown, transcribeGroqLong } = await import("../src/studio-stt.js");
  const { transcribeWords } = await import("../src/studio-eleven.js");
  const quota = async (url: string) => url.includes("elevenlabs")
    ? new Response(JSON.stringify({ detail: { status: "quota_exceeded", message: "This request exceeds your quota of 607544. You have 2271 credits remaining" } }), { status: 401 })
    : new Response(JSON.stringify({ language: "en", words: [{ word: "Hi", start: 0.1, end: 0.3 }] }), { status: 200 });
  await assert.rejects(() => transcribeWords({ env: { ELEVENLABS_API_KEY: "e" }, fetch: quota } as any, { audio: Buffer.from("x") }), (e: any) => e.code === "audio_balance" && /out of credits \(401 quota_exceeded\)/.test(e.message) && scribeDown(e));
  const bad = async () => new Response(JSON.stringify({ detail: { status: "invalid_api_key", message: "Invalid API key" } }), { status: 401 });
  await assert.rejects(() => transcribeWords({ env: { ELEVENLABS_API_KEY: "e" }, fetch: bad } as any, { audio: Buffer.from("x") }), (e: any) => e.code === "audio_auth" && /invalid_api_key/.test(e.message));
  const lines: string[] = [];
  const r = await hearWords({ env: { ELEVENLABS_API_KEY: "e", GROQ_API_KEY: "g" }, fetch: quota as any, log: (l) => lines.push(l) }, { audio: Buffer.from("x"), seconds: 60, use: "clips", userId: "u", job: "j" });
  assert.equal(r.door, "groq"); assert.deepEqual(r.words, [{ text: "Hi", start: 0.1, end: 0.3, speaker: null }]); assert.match(lines[0], /Scribe down \(audio_balance/);
  // no backup key: the refusal stands; a passing problem (a 500) is not sent to the backup either
  await assert.rejects(() => hearWords({ env: { ELEVENLABS_API_KEY: "e" }, fetch: quota as any, log: () => undefined }, { audio: Buffer.from("x"), seconds: 60, use: "clips", userId: "u" }), /out of credits/);
  const down = async () => new Response("busy", { status: 503 });
  await assert.rejects(() => hearWords({ env: { ELEVENLABS_API_KEY: "e", GROQ_API_KEY: "g" }, fetch: down as any, log: () => undefined }, { audio: Buffer.from("x"), seconds: 60, use: "clips", userId: "u" }), (e: any) => e.code === "audio_unavailable");
  // Scribe working: Scribe answers (speakers kept)
  const ok = async () => new Response(JSON.stringify({ language_code: "en", words: [{ type: "word", text: "Yo", start: 1, end: 1.2, speaker_id: "s1" }] }), { status: 200 });
  const s = await hearWords({ env: { ELEVENLABS_API_KEY: "e", GROQ_API_KEY: "g" }, fetch: ok as any }, { audio: Buffer.from("x"), seconds: 60, use: "clips", userId: "u" });
  assert.equal(s.door, "scribe"); assert.equal(s.words[0].speaker, "s1");
  // long sound goes to Groq in hour pieces, the second piece's times moved by an hour
  let n = 0;
  const piece = async () => new Response(JSON.stringify({ language: "en", words: [{ word: `w${n++}`, start: 2, end: 3 }] }), { status: 200 });
  const long = await transcribeGroqLong({ env: { GROQ_API_KEY: "g" }, fetch: piece as any, split: async () => [Buffer.from("a"), Buffer.from("b")] }, { audio: Buffer.alloc(25_000_000) });
  assert.deepEqual(long.words.map((w) => [w.text, w.start, w.end]), [["w0", 2, 3], ["w1", 3602, 3603]]);
});
