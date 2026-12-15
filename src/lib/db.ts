import postgres, { type Sql } from "postgres";
import { ConfigError, env } from "./env";

/**
 * One Postgres pool per process. Works with Neon, Supabase or any Postgres.
 * `prepare: false` keeps it compatible with transaction-mode poolers.
 */
let pool: Sql | null = null;
let schemaReady: Promise<void> | null = null;

function isLocal(url: string) {
  return /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url);
}

export function sqlPool(): Sql {
  if (pool) return pool;
  const url = env.databaseUrl;
  if (!url) {
    throw new ConfigError(
      "DATABASE_URL is not set. Create a free Postgres database (Neon via the Vercel Marketplace works) and add its connection string.",
    );
  }
  const needsTls = !isLocal(url) && !/sslmode=/i.test(url);
  pool = postgres(url, {
    prepare: false,
    max: Number(process.env.PG_POOL_MAX || 5),
    idle_timeout: 20,
    connect_timeout: 20,
    onnotice: () => {},
    ...(needsTls ? { ssl: "require" as const } : {}),
  });
  return pool;
}

/** Returns the pool after making sure the schema exists (runs once per process). */
export async function db(): Promise<Sql> {
  const sql = sqlPool();
  if (!schemaReady) {
    schemaReady = migrate(sql).catch((err) => {
      schemaReady = null;
      throw err;
    });
  }
  await schemaReady;
  return sql;
}

export async function closeDb() {
  if (pool) {
    const p = pool;
    pool = null;
    schemaReady = null;
    await p.end({ timeout: 5 });
  }
}

const SCHEMA_VERSION = 1;

const STATEMENTS: string[] = [
  `create table if not exists rp_meta (
    key text primary key,
    value jsonb not null,
    updated_at timestamptz not null default now()
  )`,
  `create table if not exists ig_account (
    id int primary key default 1 check (id = 1),
    ig_user_id text not null,
    username text,
    name text,
    account_type text,
    profile_picture_url text,
    followers_count int,
    media_count int,
    token_enc text not null,
    token_expires_at timestamptz,
    token_refreshed_at timestamptz,
    connected_via text not null default 'token',
    status text not null default 'ok',
    last_error text,
    connected_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  )`,
  `create table if not exists sources (
    id serial primary key,
    kind text not null default 'youtube_channel',
    input text not null,
    channel_id text not null,
    channel_title text,
    channel_handle text,
    enabled boolean not null default true,
    backfill boolean not null default true,
    sort text not null default 'views',
    min_views bigint not null default 0,
    max_new_per_scan int not null default 25,
    last_scan_at timestamptz,
    last_scan_status text,
    last_scan_found int,
    created_at timestamptz not null default now(),
    unique (kind, channel_id)
  )`,
  `create table if not exists videos (
    id serial primary key,
    source_id int references sources(id) on delete set null,
    origin text not null,
    platform text not null,
    external_id text not null,
    source_url text not null,
    title text,
    description text,
    channel_name text,
    thumbnail_url text,
    duration_s double precision,
    source_views bigint,
    source_likes bigint,
    source_published_at timestamptz,
    tags jsonb not null default '[]'::jsonb,
    priority double precision not null default 0,
    status text not null default 'queued',
    scheduled_for timestamptz,
    manual_time boolean not null default false,
    attempts int not null default 0,
    next_attempt_at timestamptz,
    locked_at timestamptz,
    locked_by text,
    media_url text,
    media_bytes bigint,
    upload_blob_url text,
    caption text,
    caption_model text,
    caption_locked boolean not null default false,
    ig_container_id text,
    container_created_at timestamptz,
    ig_media_id text,
    ig_permalink text,
    published_at timestamptz,
    error text,
    meta jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (platform, external_id)
  )`,
  `alter table sources add column if not exists backfilled_at timestamptz`,
  `create index if not exists videos_status_sched_idx on videos (status, scheduled_for)`,
  `create index if not exists videos_priority_idx on videos (status, priority desc, created_at)`,
  `create table if not exists ig_posts (
    ig_media_id text primary key,
    video_id int references videos(id) on delete set null,
    caption text,
    media_type text,
    media_product_type text,
    permalink text,
    thumbnail_url text,
    posted_at timestamptz,
    like_count int,
    comments_count int,
    views bigint,
    reach bigint,
    likes int,
    comments int,
    shares int,
    saved int,
    total_interactions int,
    avg_watch_time_ms double precision,
    total_watch_time_ms double precision,
    skip_rate double precision,
    reposts int,
    metrics_updated_at timestamptz,
    raw jsonb not null default '{}'::jsonb
  )`,
  `create index if not exists ig_posts_posted_idx on ig_posts (posted_at desc)`,
  `create table if not exists ig_post_snapshots (
    ig_media_id text not null references ig_posts(ig_media_id) on delete cascade,
    taken_on date not null,
    views bigint,
    reach bigint,
    likes int,
    comments int,
    shares int,
    saved int,
    primary key (ig_media_id, taken_on)
  )`,
  `create table if not exists account_snapshots (
    taken_on date primary key,
    followers_count int,
    media_count int,
    reach bigint,
    views bigint,
    accounts_engaged bigint,
    total_interactions bigint,
    raw jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
  )`,
  `create table if not exists agent_reports (
    id serial primary key,
    agent text not null,
    created_at timestamptz not null default now(),
    headline text,
    report jsonb not null,
    model text
  )`,
  `create index if not exists agent_reports_agent_idx on agent_reports (agent, created_at desc)`,
  `create table if not exists events (
    id bigserial primary key,
    at timestamptz not null default now(),
    level text not null default 'info',
    kind text not null,
    message text not null,
    video_id int,
    data jsonb not null default '{}'::jsonb
  )`,
  `create index if not exists events_at_idx on events (at desc)`,
];

async function migrate(sql: Sql) {
  await sql.begin(async (tx) => {
    // Serialize concurrent first-boot migrations (Vercel + worker starting together).
    await tx`select pg_advisory_xact_lock(7240017)`;
    for (const statement of STATEMENTS) {
      await tx.unsafe(statement);
    }
    await tx`
      insert into rp_meta (key, value) values ('schema_version', ${SCHEMA_VERSION}::jsonb)
      on conflict (key) do update set value = excluded.value, updated_at = now()
    `;
  });
}
