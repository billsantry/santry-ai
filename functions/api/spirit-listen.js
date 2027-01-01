// Voice to text for Spirit, as a Cloudflare Pages Function at /api/spirit-listen.
// The page sends up to 15 seconds of plain sound: 16-bit, 16,000 samples a second, one channel. In that form the size is the
// length, so nobody can send hours of it. ElevenLabs writes it down and the words go back. Nothing is saved here.
// Uses the same ELEVENLABS_API_KEY and SPIRIT_KV as spirit.js. The key needs Speech to Text switched on in ElevenLabs.
const PER_VISITOR = 20, PER_DAY = 200;   // recordings. All 200 at full length would be under an hour of sound.
const MOST = 15 * 32000, LEAST = 0.2 * 32000;   // bytes

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export async function onRequestPost({ request, env }) {
  const key = (env.ELEVENLABS_API_KEY || "").trim();
  if (env.SPIRIT_ON !== "yes" || !key || !env.SPIRIT_KV) return json({ error: "off" }, 503);
  const origin = request.headers.get("origin");
  if (!origin || new URL(origin).host !== new URL(request.url).host) return json({ error: "origin" }, 403);
  if (Number(request.headers.get("content-length")) > MOST) return json({ error: "size" }, 413);
  const sound = await request.arrayBuffer();
  if (sound.byteLength > MOST || sound.byteLength < LEAST || sound.byteLength % 2) return json({ error: "size" }, 413);

  // Counted the same way as questions: a one-way hash, so no address is written down
  const day = new Date().toISOString().slice(0, 10);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${key.slice(-12)}|${day}|${request.headers.get("cf-connecting-ip") || "unknown"}`)));
  const mine = "h:" + day + ":" + [...hash].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join(""), all = "heard:" + day;
  const [a, b] = (await Promise.all([env.SPIRIT_KV.get(mine), env.SPIRIT_KV.get(all)])).map(Number);
  if (a >= PER_VISITOR || b >= PER_DAY) return json({ error: "limit" }, 429);
  const keep = { expirationTtl: 172800 };
  await Promise.all([env.SPIRIT_KV.put(mine, String(a + 1), keep), env.SPIRIT_KV.put(all, String(b + 1), keep)]);

  const form = new FormData();
  for (const [k, v] of Object.entries({ model_id: "scribe_v3", file_format: "pcm_s16le_16", tag_audio_events: "false", timestamps_granularity: "none", no_verbatim: "true" })) form.append(k, v);
  form.append("file", new Blob([sound], { type: "application/octet-stream" }), "question.pcm");
  try {
    const r = await (env.TEST_FETCH || fetch)(`${env.TEST_VOICE || "https://api.elevenlabs.io"}/v1/speech-to-text`, { method: "POST", headers: { "xi-api-key": key }, body: form, signal: AbortSignal.timeout(15000) });
    const d = await r.json().catch(() => null);
    if (!r.ok) {
      const why = d?.detail?.code || d?.detail?.status || "", short = `${r.status} ${/^[a-z_]{1,48}$/.test(why) ? why : ""}`.trim();
      console.error("spirit listen " + short);   // never the sound, the words or the key
      return json({ error: "no_words", why: short }, 502);
    }
    return json({ text: String(d?.text ?? "").replace(/\s+/g, " ").trim().slice(0, 240) });
  } catch (e) {
    console.error("spirit listen", e?.name ?? "error");
    return json({ error: "no_words", why: e?.name === "TimeoutError" ? "timeout" : "no_connection" }, 502);
  }
}
