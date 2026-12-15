import { del, put } from "@vercel/blob";
import { ConfigError, env } from "./env";

/**
 * Instagram's API (Instagram Login flavour) only accepts videos from a public URL,
 * so processed reels are parked in a *public* Vercel Blob store until published,
 * then deleted. Free Hobby allowance: 1 GB storage, 10 GB transfer / month.
 */

export function blobConfigured() {
  return Boolean(env.blobToken);
}

function requireToken() {
  const token = env.blobToken;
  if (!token) {
    throw new ConfigError(
      "BLOB_READ_WRITE_TOKEN is not set. Create a *public* Vercel Blob store and connect it to the project (and add the token to the GitHub secrets).",
    );
  }
  return token;
}

export async function uploadPublic(pathname: string, body: Buffer | ReadableStream | Blob, contentType: string, size?: number) {
  const token = requireToken();
  try {
    const res = await put(pathname, body, {
      access: "public",
      token,
      contentType,
      addRandomSuffix: true,
      multipart: (size ?? 0) > 40 * 1024 * 1024,
    });
    return { url: res.url, pathname: res.pathname };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/private/i.test(msg) && /access|store/i.test(msg)) {
      throw new ConfigError(
        "Your Vercel Blob store is private. Instagram needs to download the video from a public URL, so create a store with *public* access.",
      );
    }
    throw err;
  }
}

export async function deleteBlob(url: string | null | undefined) {
  if (!url || !env.blobToken) return;
  if (!/\.blob\.vercel-storage\.com\//.test(url)) return; // never touch anything we did not create
  try {
    await del(url, { token: env.blobToken });
  } catch (err) {
    console.warn("Blob delete failed (will be retried by cleanup):", err instanceof Error ? err.message : err);
  }
}
