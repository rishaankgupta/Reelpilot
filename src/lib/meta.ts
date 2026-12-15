import { db } from "./db";

/** Tiny key/value store on top of the rp_meta table. */
export async function getMeta<T>(key: string, fallback: T): Promise<T> {
  const sql = await db();
  const rows = await sql<{ value: T }[]>`select value from rp_meta where key = ${key}`;
  return rows.length ? rows[0].value : fallback;
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  const sql = await db();
  // postgres.js v4 serializes jsonb parameters itself: pass the raw value, never JSON.stringify it.
  const json = value === null || value === undefined ? sql`'null'::jsonb` : sql`${sql.json(value as never)}`;
  await sql`
    insert into rp_meta (key, value) values (${key}, ${json})
    on conflict (key) do update set value = excluded.value, updated_at = now()
  `;
}

/**
 * Atomically claims a job "slot" (e.g. the daily job for 2026-12-15).
 * Returns true only for the first caller with that token.
 */
export async function claimOnce(key: string, token: string): Promise<boolean> {
  const sql = await db();
  const rows = await sql`
    insert into rp_meta (key, value) values (${key}, ${sql.json(token)})
    on conflict (key) do update set value = excluded.value, updated_at = now()
      where rp_meta.value is distinct from excluded.value
    returning key
  `;
  return rows.length > 0;
}

/** Releases a claim so the job can run again (used when a claimed job fails). */
export async function releaseClaim(key: string): Promise<void> {
  const sql = await db();
  await sql`delete from rp_meta where key = ${key}`;
}
