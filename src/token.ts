import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR, type Db } from "./store";
import { refreshLongLived, IgApiError } from "./instagram";
import { errorMessage, log, maskInLogs } from "./log";

/**
 * Instagram tokens last 60 days and must be renewed before that. The renewed token is
 * kept in data/token.enc, encrypted (AES-256-GCM) with a key derived from the
 * INSTAGRAM_TOKEN secret you saved once. The secret itself never changes, and the file is
 * useless without it, so it is safe even in a public repository.
 */

const TOKEN_FILE = path.join(DATA_DIR, "token.enc");
const REFRESH_EVERY_DAYS = 7;

function key(secret: string) {
  return Buffer.from(hkdfSync("sha256", secret, "reelpilot-token-v1", "instagram-token", 32));
}

function encrypt(plain: string, secret: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(secret), iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}

function decrypt(blob: string, secret: string) {
  const [v, iv, tag, ct] = blob.trim().split(".");
  if (v !== "v1" || !iv || !tag || !ct) throw new Error("bad format");
  const d = createDecipheriv("aes-256-gcm", key(secret), Buffer.from(iv, "base64url"));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
}

export function secretToken(): string {
  return (process.env.INSTAGRAM_TOKEN ?? "").trim().replace(/^["']|["']$/g, "");
}

/** Current usable token: the renewed one if we have it, otherwise the secret. */
export async function currentToken(db: Db): Promise<string> {
  const secret = secretToken();
  maskInLogs(secret);
  try {
    const blob = await readFile(TOKEN_FILE, "utf8");
    const token = decrypt(blob, secret);
    maskInLogs(token);
    db.state.token = { ...(db.state.token ?? {}), source: "refreshed" };
    return token;
  } catch {
    // No renewed token yet, or you replaced the secret with a new token: use the secret.
    db.state.token = { ...(db.state.token ?? {}), source: "secret" };
    return secret;
  }
}

/** Renews the token about once a week so it never reaches its 60-day expiry. */
export async function refreshTokenIfDue(db: Db, token: string): Promise<string> {
  const last = db.state.token?.refreshedAt ? new Date(db.state.token.refreshedAt).getTime() : 0;
  if (Date.now() - last < REFRESH_EVERY_DAYS * 86_400_000) return token;
  const lastTry = db.state.token?.lastTryAt ? new Date(db.state.token.lastTryAt).getTime() : 0;
  if (Date.now() - lastTry < 6 * 3_600_000) return token;
  db.state.token = { ...(db.state.token ?? { source: "secret" }), lastTryAt: new Date().toISOString() };
  try {
    const next = await refreshLongLived(token);
    maskInLogs(next.accessToken);
    await writeFile(TOKEN_FILE, `${encrypt(next.accessToken, secretToken())}\n`);
    db.state.token = {
      source: "refreshed",
      refreshedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + next.expiresIn * 1000).toISOString(),
    };
    log("info", "Instagram token renewed (valid for another 60 days).");
    return next.accessToken;
  } catch (err) {
    // A brand-new token cannot be renewed during its first 24 hours: just try again next time.
    const msg = errorMessage(err);
    db.state.token = { ...(db.state.token ?? { source: "secret" }), lastError: msg };
    if (err instanceof IgApiError && err.isAuthError) throw err;
    return token;
  }
}
