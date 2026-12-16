import { ok, route } from "@/lib/api";
import { chat, LlmUnavailableError, providerSummary } from "@/lib/llm";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Sends one tiny prompt through the provider chain and reports which provider answered. */
export const POST = route(async () => {
  const started = Date.now();
  try {
    const res = await chat(
      [
        { role: "system", content: "You write very short Instagram captions." },
        { role: "user", content: "Write a 6-word caption for a sunset timelapse reel." },
      ],
      { timeoutMs: 45_000 },
    );
    return ok({ ok: true, provider: res.provider, model: res.model, text: res.text.trim().slice(0, 300), ms: Date.now() - started });
  } catch (err) {
    return ok({
      ok: false,
      providers: providerSummary(),
      attempts: err instanceof LlmUnavailableError ? err.attempts : [String(err)],
      ms: Date.now() - started,
    });
  }
});
