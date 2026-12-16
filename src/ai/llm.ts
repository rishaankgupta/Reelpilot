import { localAi } from "./local";

/**
 * AI text generation without any key: the built-in local model (see local.ts).
 * Optional: if you add a free cloud key as a GitHub secret (GEMINI_API_KEY, GROQ_API_KEY,
 * OPENROUTER_API_KEY, CEREBRAS_API_KEY, MISTRAL_API_KEY) it is tried first. If nothing
 * answers, callers fall back to templates, so posting never stops because of AI.
 */

type Provider = { id: string; url: string; apiKey?: string; model: string; json: boolean };

function cloudProviders(): Provider[] {
  const e = process.env;
  const list: Provider[] = [];
  const add = (id: string, key: string | undefined, url: string, model: string) => {
    if (key?.trim()) list.push({ id, url, apiKey: key.trim(), model, json: true });
  };
  if (e.LLM_BASE_URL && e.LLM_MODEL) add("custom", e.LLM_API_KEY || "none", `${e.LLM_BASE_URL.replace(/\/+$/, "")}/chat/completions`, e.LLM_MODEL);
  add("gemini", e.GEMINI_API_KEY, "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", e.GEMINI_MODEL || "gemini-flash-latest");
  add("groq", e.GROQ_API_KEY, "https://api.groq.com/openai/v1/chat/completions", e.GROQ_MODEL || "openai/gpt-oss-120b");
  add("openrouter", e.OPENROUTER_API_KEY, "https://openrouter.ai/api/v1/chat/completions", e.OPENROUTER_MODEL || "openrouter/free");
  add("cerebras", e.CEREBRAS_API_KEY, "https://api.cerebras.ai/v1/chat/completions", e.CEREBRAS_MODEL || "gpt-oss-120b");
  add("mistral", e.MISTRAL_API_KEY, "https://api.mistral.ai/v1/chat/completions", e.MISTRAL_MODEL || "mistral-small-latest");
  return list;
}

export class AiUnavailableError extends Error {
  constructor(public attempts: string[]) {
    super(`No AI answered (${attempts.join("; ") || "none available"})`);
    this.name = "AiUnavailableError";
  }
}

type Message = { role: "system" | "user"; content: string };

async function call(p: Provider, messages: Message[], temperature: number, wantJson: boolean): Promise<string> {
  const res = await fetch(p.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(p.apiKey ? { Authorization: `Bearer ${p.apiKey}` } : {}) },
    body: JSON.stringify({
      model: p.model,
      messages,
      temperature,
      ...(wantJson && p.json ? { response_format: { type: "json_object" } } : {}),
    }),
    signal: AbortSignal.timeout(p.id === "local" ? 180_000 : 60_000),
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(`${p.id}: HTTP ${res.status} ${raw.slice(0, 120).replace(/\s+/g, " ")}`);
  const body = JSON.parse(raw) as { choices?: { message?: { content?: string } }[] };
  const text = body.choices?.[0]?.message?.content ?? "";
  if (!text.trim()) throw new Error(`${p.id}: empty answer`);
  return text;
}

/** Extracts the first JSON object from a reply (handles ```json fences and extra words). */
export function extractJson<T>(text: string): T {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const s = fenced ? fenced[1] : text;
  const start = s.indexOf("{");
  if (start < 0) throw new Error("no JSON in the answer");
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return JSON.parse(s.slice(start, i + 1)) as T;
  }
  throw new Error("unfinished JSON in the answer");
}

/** Asks for a JSON answer. Tries cloud keys (if any), then the built-in model. */
export async function askJson<T>(system: string, user: string, temperature = 0.7): Promise<{ data: T; model: string }> {
  const messages: Message[] = [
    { role: "system", content: `${system}\nRespond with ONLY valid JSON.` },
    { role: "user", content: user },
  ];
  const attempts: string[] = [];
  const providers = cloudProviders();
  for (const p of providers) {
    try {
      return { data: extractJson<T>(await call(p, messages, temperature, true)), model: `${p.id}:${p.model}` };
    } catch (err) {
      attempts.push(err instanceof Error ? err.message.slice(0, 120) : String(err));
    }
  }
  const local = await localAi();
  if (local) {
    const p: Provider = { id: "local", url: `${local.baseUrl}/chat/completions`, model: "local", json: true };
    for (let i = 0; i < 2; i++) {
      try {
        return { data: extractJson<T>(await call(p, messages, temperature, true)), model: local.label };
      } catch (err) {
        attempts.push(err instanceof Error ? err.message.slice(0, 120) : String(err));
      }
    }
  } else {
    attempts.push("built-in AI not available on this machine");
  }
  throw new AiUnavailableError(attempts);
}

export function aiDescription(): string {
  const cloud = cloudProviders().map((p) => p.id);
  return cloud.length ? `${cloud.join(", ")} (your keys), then the built-in model` : "built-in model (Qwen3-4B on GitHub's runner, no key)";
}
