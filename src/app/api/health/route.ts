import { NextResponse } from "next/server";
import { sqlPool } from "@/lib/db";

export const dynamic = "force-dynamic";

/** Public liveness check. Reveals nothing beyond "up" and whether the database answers. */
export async function GET() {
  let database = false;
  try {
    const sql = sqlPool();
    await sql`select 1`;
    database = true;
  } catch {
    database = false;
  }
  return NextResponse.json({ ok: true, database }, { headers: { "Cache-Control": "no-store" } });
}
