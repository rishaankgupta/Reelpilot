import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { requireAppSecret } from "./env";

const keyCache = new Map<string, Buffer>();

/** Derive a purpose-specific 256-bit key from APP_SECRET (HKDF-SHA256). */
function deriveKey(purpose: string): Buffer {
  const secret = requireAppSecret();
  const cacheKey = `${purpose}:${secret.length}:${secret.slice(0, 4)}`;
  const cached = keyCache.get(cacheKey);
  if (cached) return cached;
  const key = Buffer.from(hkdfSync("sha256", secret, "reelpilot-v1", purpose, 32));
  keyCache.set(cacheKey, key);
  return key;
}

/** AES-256-GCM encryption. Output: v1.<iv>.<tag>.<ciphertext> (base64url parts). */
export function encrypt(plain: string, purpose = "token"): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(purpose), iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64url"), tag.toString("base64url"), ct.toString("base64url")].join(".");
}

export function decrypt(token: string, purpose = "token"): string {
  const [v, ivB, tagB, ctB] = token.split(".");
  if (v !== "v1" || !ivB || !tagB || !ctB) throw new Error("Unsupported ciphertext format");
  const decipher = createDecipheriv("aes-256-gcm", deriveKey(purpose), Buffer.from(ivB, "base64url"));
  decipher.setAuthTag(Buffer.from(tagB, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ctB, "base64url")), decipher.final()]).toString("utf8");
}

export function hmac(data: string, purpose = "session"): string {
  return createHmac("sha256", deriveKey(purpose)).update(data).digest("base64url");
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) {
    // Compare against itself to keep timing roughly constant, then fail.
    timingSafeEqual(ab, ab);
    return false;
  }
  return timingSafeEqual(ab, bb);
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}
