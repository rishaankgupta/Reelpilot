import { db } from "./db";

export type LogLevel = "info" | "warn" | "error" | "success";

/** Removes anything that looks like an access token or secret from text before it is stored or printed. */
export function redact(input: string): string {
  return input
    .replace(/(access_token|client_secret|token|key|code)=([^&\s"']+)/gi, "$1=[redacted]")
    .replace(/(Bearer|OAuth)\s+[A-Za-z0-9._\-~+/=]{12,}/g, "$1 [redacted]")
    .replace(/\b(IG|EAA)[A-Za-z0-9]{30,}\b/g, "[redacted-token]")
    .replace(/vercel_blob_rw_[A-Za-z0-9_]+/g, "[redacted-blob-token]");
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return redact(err.message);
  return redact(String(err));
}

/** Writes to the activity log (shown in the dashboard) and to stdout. Never throws. */
export async function logEvent(
  level: LogLevel,
  kind: string,
  message: string,
  opts: { videoId?: number | null; data?: Record<string, unknown> } = {},
): Promise<void> {
  const clean = redact(message).slice(0, 2000);
  const line = `[${new Date().toISOString()}] ${level.toUpperCase()} ${kind}: ${clean}`;
  if (level === "error") console.error(line);
  else console.log(line);
  try {
    const sql = await db();
    await sql`
      insert into events (level, kind, message, video_id, data)
      values (${level}, ${kind}, ${clean}, ${opts.videoId ?? null}, ${sql.json((opts.data ?? {}) as never)})
    `;
  } catch (err) {
    console.error("Could not write event log:", errorMessage(err));
  }
}
