import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { ZodError, type ZodType } from "zod";
import { ConfigError } from "./env";
import { IgApiError } from "./instagram";
import { errorMessage } from "./log";
import { SESSION_COOKIE, verifySessionValue } from "./session";

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function isAuthed(): Promise<boolean> {
  try {
    const jar = await cookies();
    return verifySessionValue(jar.get(SESSION_COOKIE)?.value);
  } catch {
    return false;
  }
}

export async function requireAuth() {
  if (!(await isAuthed())) throw new HttpError(401, "Not signed in");
}

export async function parseBody<T>(req: Request, schema: ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new HttpError(400, "Request body must be JSON");
  }
  return schema.parse(raw);
}

/** Wraps a route handler: auth check + consistent JSON errors (never leaks stack traces). */
export function route<A extends unknown[]>(fn: (...args: A) => Promise<Response>, opts: { auth?: boolean } = {}) {
  return async (...args: A): Promise<Response> => {
    try {
      if (opts.auth !== false) await requireAuth();
      return await fn(...args);
    } catch (err) {
      if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
      if (err instanceof ZodError) {
        const msg = err.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
        return NextResponse.json({ error: msg }, { status: 400 });
      }
      if (err instanceof ConfigError) return NextResponse.json({ error: err.message }, { status: 503 });
      if (err instanceof IgApiError) {
        // Instagram rejected something we sent (bad token, unsupported account...): show its message.
        const status = err.status >= 400 && err.status < 500 ? 400 : 502;
        return NextResponse.json({ error: err.message }, { status });
      }
      console.error(err);
      return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
    }
  };
}

export function ok(data: unknown = { ok: true }, status = 200) {
  return NextResponse.json(data, { status });
}
