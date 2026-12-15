/**
 * Free LLM access with automatic fallback across providers that have real,
 * permanent free tiers (no leaked keys, no trials):
 *   - Google Gemini API (AI Studio key)      https://aistudio.google.com/apikey
 *   - Groq                                   https://console.groq.com/keys
 *   - OpenRouter free models (openrouter/free) https://openrouter.ai/keys
 *   - Cerebras                               https://cloud.cerebras.ai
 *   - Mistral (free "Experiment" plan)       https://console.mistral.ai
 *   - Any OpenAI-compatible endpoint (LLM_BASE_URL / LLM_API_KEY / LLM_MODEL)
 *   - Pollinations anonymous tier (no key; often overloaded, used last)
 * If none answer, callers fall back to deterministic templates, so the
 * pipeline never stops because of AI.
 */

type Provider = {
  id: string;
  label: string;
  url: string; // full chat-completions URL
  modelsUrl?: string;
  apiKey?: string;
  models: string[];
  prefer?: RegExp[]; // used to auto-pick a model when the defaults were retired
  headers?: Record<string, string>;
};

function envList(...values: (string | undefined)[]) {
  return values.map((v) => (v ?? "").trim()).filter(Boolean);
}

export function configuredProviders(): Provider[] {
  const e = process.env;
  const list: Provider[] = [];
  if (e.LLM_BASE_URL && e.LLM_MODEL) {
    const base = e.LLM_BASE_URL.replace(/\/+$/, "");
    list.push({
      id: "custom",
      label: "Custom OpenAI-compatible",
      url: `${base}/chat/completions`,
      modelsUrl: `${base}/models`,
      apiKey: e.LLM_API_KEY,
      models: envList(e.LLM_MODEL),
    });
  }
  if (e.GEMINI_API_KEY) {
    list.push({
      id: "gemini",
      label: "Google Gemini",
      url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      modelsUrl: "https://generativelanguage.googleapis.com/v1beta/openai/models",
      apiKey: e.GEMINI_API_KEY,
      models: envList(e.GEMINI_MODEL, "gemini-flash-latest", "gemini-flash-lite-latest"),
      prefer: [/flash-lite/i, /flash/i],
    });
  }
  if (e.GROQ_API_KEY) {
    list.push({
      id: "groq",
      label: "Groq",
      url: "https://api.groq.com/openai/v1/chat/completions",
      modelsUrl: "https://api.groq.com/openai/v1/models",
      apiKey: e.GROQ_API_KEY,
      models: envList(e.GROQ_MODEL, "openai/gpt-oss-120b", "openai/gpt-oss-20b"),
      prefer: [/gpt-oss-120b/i, /llama.*70b/i, /qwen/i, /gpt-oss/i],
    });
  }
  if (e.OPENROUTER_API_KEY) {
    list.push({
      id: "openrouter",
      label: "OpenRouter (free models)",
      url: "https://openrouter.ai/api/v1/chat/completions",
      apiKey: e.OPENROUTER_API_KEY,
      models: envList(e.OPENROUTER_MODEL, "openrouter/free"),
      headers: { "HTTP-Referer": "https://github.com/reelpilot", "X-Title": "ReelPilot" },
    });
  }
  if (e.CEREBRAS_API_KEY) {
    list.push({
      id: "cerebras",
      label: "Cerebras",
      url: "https://api.cerebras.ai/v1/chat/completions",
      modelsUrl: "https://api.cerebras.ai/v1/models",
      apiKey: e.CEREBRAS_API_KEY,
      models: envList(e.CEREBRAS_MODEL, "gpt-oss-120b", "llama-3.3-70b"),
      prefer: [/gpt-oss/i, /llama/i, /qwen/i],
    });
  }
  if (e.MISTRAL_API_KEY) {
    list.push({
      id: "mistral",
      label: "Mistral",
      url: "https://api.mistral.ai/v1/chat/completions",
      modelsUrl: "https://api.mistral.ai/v1/models",
      apiKey: e.MISTRAL_API_KEY,
      models: envList(e.MISTRAL_MODEL, "mistral-small-latest"),
      prefer: [/small-latest/i, /medium-latest/i],
    });
  }
  if (e.POLLINATIONS_DISABLED !== "1") {
    list.push({
      id: "pollinations",
      label: "Pollinations (anonymous, best effort)",
      url: "https://text.pollinations.ai/openai",
      models: ["openai-fast"],
    });
  }
  return list;
}

export function providerSummary() {
  return configuredProviders().map((p) => ({ id: p.id, label: p.label, models: p.models }));
}

export class LlmUnavailableError extends Error {
  attempts: string[];
  constructor(attempts: string[]) {
    super(`No AI provider answered (${attempts.join("; ") || "none configured"})`);
    this.name = "LlmUnavailableError";
    this.attempts = attempts;
  }
}

type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export type ChatResult = { text: string; provider: string; model: string };

const discovered = new Map<string, string | null>();

async function discoverModel(p: Provider): Promise<string | null> {
  if (!p.modelsUrl || !p.prefer) return null;
  if (discovered.has(p.id)) return discovered.get(p.id) ?? null;
  try {
    const res = await fetch(p.modelsUrl, {
      headers: p.apiKey ? { Authorization: `Bearer ${p.apiKey}` } : {},
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json()) as { data?: { id: string }[] };
    const ids = (body.data ?? []).map((m) => m.id.replace(/^models\//, ""));
    for (const re of p.prefer) {
      const hit = ids.find((id) => re.test(id) && !/embed|whisper|tts|guard|vision|audio|image/i.test(id));
      if (hit) {
        discovered.set(p.id, hit);
        return hit;
      }
    }
  } catch {
    // ignore
  }
  discovered.set(p.id, null);
  return null;
}

async function callOnce(p: Provider, model: string, messages: ChatMessage[], temperature: number, timeoutMs: number) {
  const res = await fetch(p.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(p.apiKey ? { Authorization: `Bearer ${p.apiKey}` } : {}),
      ...(p.headers ?? {}),
    },
    body: JSON.stringify({ model, messages, temperature }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const raw = await res.text();
  if (!res.ok) {
    const err = new Error(`${p.id}/${model}: HTTP ${res.status} ${raw.slice(0, 160).replace(/\s+/g, " ")}`);
    (err as Error & { status?: number }).status = res.status;
    throw err;
  }
  let body: { choices?: { message?: { content?: string | { text?: string }[] } }[]; model?: string };
  try {
    body = JSON.parse(raw);
  } catch {
    throw new Error(`${p.id}/${model}: invalid JSON response`);
  }
  const content = body.choices?.[0]?.message?.content;
  const text = Array.isArray(content) ? content.map((c) => c.text ?? "").join("") : (content ?? "");
  if (!text.trim()) throw new Error(`${p.id}/${model}: empty response`);
  return { text, model: body.model || model };
}

export async function chat(
  messages: ChatMessage[],
  opts: { temperature?: number; timeoutMs?: number; providers?: Provider[] } = {},
): Promise<ChatResult> {
  const providers = opts.providers ?? configuredProviders();
  const attempts: string[] = [];
  for (const p of providers) {
    const models = [...p.models];
    for (let i = 0; i < models.length; i++) {
      const model = models[i];
      try {
        const out = await callOnce(p, model, messages, opts.temperature ?? 0.7, opts.timeoutMs ?? 60_000);
        return { text: out.text, provider: p.id, model: out.model };
      } catch (err) {
        const status = (err as { status?: number }).status ?? 0;
        attempts.push(err instanceof Error ? err.message.slice(0, 120) : String(err));
        // Model retired / unknown: try to auto-discover a replacement once.
        if ((status === 404 || status === 400) && i === models.length - 1) {
          const alt = await discoverModel(p);
          if (alt && !models.includes(alt)) models.push(alt);
          continue;
        }
        if (status === 401 || status === 403) break; // bad key: skip provider
        if (status === 429 || status >= 500 || status === 0) break; // overloaded: next provider
      }
    }
  }
  throw new LlmUnavailableError(attempts);
}

/** Extracts the first JSON object/array from a model reply (handles ```json fences and chatter). */
export function extractJson<T = unknown>(text: string): T {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.search(/[[{]/);
  if (start < 0) throw new Error("No JSON found in model output");
  const open = candidate[start];
  const close = open === "{" ? "}" : "]";
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return JSON.parse(candidate.slice(start, i + 1)) as T;
    }
  }
  throw new Error("Unterminated JSON in model output");
}

export async function chatJson<T>(
  system: string,
  user: string,
  opts: { temperature?: number; timeoutMs?: number } = {},
): Promise<{ data: T; provider: string; model: string }> {
  const messages: ChatMessage[] = [
    { role: "system", content: `${system}\n\nRespond with ONLY valid JSON. No markdown, no commentary.` },
    { role: "user", content: user },
  ];
  const providers = configuredProviders();
  const errors: string[] = [];
  // If one provider returns unparseable output, try the next one.
  for (let i = 0; i < providers.length; i++) {
    let res: ChatResult;
    try {
      res = await chat(messages, { ...opts, providers: providers.slice(i) });
    } catch (err) {
      if (err instanceof LlmUnavailableError) errors.push(...err.attempts);
      break;
    }
    try {
      return { data: extractJson<T>(res.text), provider: res.provider, model: res.model };
    } catch (err) {
      errors.push(`${res.provider}: ${err instanceof Error ? err.message : err}`);
      const used = providers.findIndex((p) => p.id === res.provider);
      i = Math.max(i, used);
    }
  }
  throw new LlmUnavailableError(errors);
}
