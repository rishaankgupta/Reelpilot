import type { ActivityEvent, Db } from "./store";

/** Removes anything that looks like a token or secret before text is stored, printed or committed. */
export function redact(input: string): string {
  return input
    .replace(/(access_token|client_secret|token|key|code|sig)=([^&\s"']+)/gi, "$1=[redacted]")
    .replace(/(Bearer|OAuth)\s+[A-Za-z0-9._\-~+/=]{12,}/g, "$1 [redacted]")
    .replace(/\b(IG|EAA)[A-Za-z0-9]{30,}\b/g, "[redacted-token]")
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, "[redacted-github-token]");
}

export function errorMessage(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return redact(text).replace(/\s+/g, " ").trim().slice(0, 600);
}

let db: Db | null = null;

export function attachLog(target: Db) {
  db = target;
}

export function log(level: ActivityEvent["level"], message: string) {
  const clean = redact(message).slice(0, 500);
  const line = `${level === "error" ? "✗" : level === "warn" ? "!" : level === "success" ? "✓" : "·"} ${clean}`;
  if (level === "error") console.error(line);
  else console.log(line);
  db?.activity.push({ at: new Date().toISOString(), level, message: clean });
}

/** Hides a value in GitHub Actions logs (it is replaced by ***). */
export function maskInLogs(value: string | undefined | null) {
  if (value && value.length >= 8 && process.env.GITHUB_ACTIONS === "true") process.stdout.write(`::add-mask::${value}\n`);
}
