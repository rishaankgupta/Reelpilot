"use client";

export async function api<T = Record<string, unknown>>(
  path: string,
  opts: { method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown } = {},
): Promise<T> {
  const res = await fetch(path, {
    method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
    headers: opts.body === undefined ? undefined : { "Content-Type": "application/json" },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    cache: "no-store",
  });
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const msg = (data as { error?: string } | null)?.error ?? `Request failed (${res.status})`;
    // Session expired: go to the login page (except for the login call itself, which shows its own error).
    if (res.status === 401 && path !== "/api/auth/login" && typeof window !== "undefined") {
      const next = encodeURIComponent(window.location.pathname);
      window.location.assign(new URL(`/login?next=${next}`, window.location.origin));
    }
    throw new Error(msg);
  }
  return data as T;
}

/** One-line human summary of a job result for toasts. */
export function summarize(result: unknown): string {
  if (typeof result === "string") return result;
  try {
    return JSON.stringify(result, (_k, v) => (v === null ? undefined : v)).slice(0, 400);
  } catch {
    return "Done";
  }
}
