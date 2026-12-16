import { db } from "./db";
import { decrypt, encrypt } from "./crypto";
import { ConfigError, env } from "./env";
import { redact } from "./log";

/**
 * Instagram API with Instagram Login (graph.instagram.com).
 * Works for Instagram Business and Creator accounts, no Facebook Page needed.
 * Docs: https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/
 */

export const IG_SCOPES = [
  "instagram_business_basic",
  "instagram_business_content_publish",
  "instagram_business_manage_insights",
];

export class IgApiError extends Error {
  code?: number;
  subcode?: number;
  type?: string;
  status: number;
  constructor(message: string, status: number, code?: number, subcode?: number, type?: string) {
    super(redact(message));
    this.name = "IgApiError";
    this.status = status;
    this.code = code;
    this.subcode = subcode;
    this.type = type;
  }
  get isAuthError() {
    return this.code === 190 || this.code === 102 || (this.type === "OAuthException" && this.status === 401);
  }
  get isRateLimit() {
    return [4, 17, 32, 613].includes(this.code ?? -1) || this.subcode === 2207042;
  }
}

/** Hosts are overridable only so the publishing flow can be tested against a local mock. */
function graphHost() {
  return (process.env.IG_API_BASE || "https://graph.instagram.com").replace(/\/+$/, "");
}

function oauthHost() {
  return (process.env.IG_OAUTH_BASE || "https://api.instagram.com").replace(/\/+$/, "");
}

function graphBase() {
  return `${graphHost()}/${env.igGraphVersion}`;
}

type Params = Record<string, string | number | boolean | undefined | null>;

function toForm(params: Params): URLSearchParams {
  const form = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) form.set(k, String(v));
  }
  return form;
}

async function parseIgResponse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // fallthrough
  }
  const body = (json ?? {}) as Record<string, unknown>;
  const err = (body.error ?? null) as Record<string, unknown> | null;
  if (!res.ok || err) {
    const message =
      (err?.error_user_msg as string) ||
      (err?.message as string) ||
      (body.error_message as string) ||
      text.slice(0, 300) ||
      `HTTP ${res.status}`;
    throw new IgApiError(
      `Instagram API: ${message}`,
      res.status,
      (err?.code as number) ?? (body.code as number | undefined),
      err?.error_subcode as number | undefined,
      (err?.type as string) ?? (body.error_type as string | undefined),
    );
  }
  return body as T;
}

export async function igGet<T>(path: string, token: string, params: Params = {}): Promise<T> {
  const url = new URL(path.startsWith("http") ? path : `${graphBase()}${path}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  url.searchParams.set("access_token", token);
  const res = await fetch(url, { method: "GET", signal: AbortSignal.timeout(30_000), cache: "no-store" });
  return parseIgResponse<T>(res);
}

export async function igPost<T>(path: string, token: string, params: Params = {}): Promise<T> {
  const res = await fetch(`${graphBase()}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: toForm({ ...params, access_token: token }),
    signal: AbortSignal.timeout(60_000),
    cache: "no-store",
  });
  return parseIgResponse<T>(res);
}

// ---------------------------------------------------------------- OAuth

export function oauthConfigured() {
  return Boolean(env.igAppId && env.igAppSecret);
}

export function authorizeUrl(state: string, redirectUri: string): string {
  if (!oauthConfigured()) throw new ConfigError("IG_APP_ID and IG_APP_SECRET are not set.");
  const url = new URL("https://www.instagram.com/oauth/authorize");
  url.searchParams.set("enable_fb_login", "0");
  url.searchParams.set("force_reauth", "true");
  url.searchParams.set("client_id", env.igAppId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", IG_SCOPES.join(","));
  url.searchParams.set("state", state);
  return url.toString();
}

export async function exchangeCodeForToken(code: string, redirectUri: string) {
  const res = await fetch(`${oauthHost()}/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: toForm({
      client_id: env.igAppId,
      client_secret: env.igAppSecret,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
      code: code.replace(/#_$/, ""),
    }),
    signal: AbortSignal.timeout(30_000),
  });
  type R = { access_token?: string; user_id?: string | number; permissions?: string | string[]; data?: R[] };
  const body = await parseIgResponse<R>(res);
  const first = body.data?.[0] ?? body;
  if (!first.access_token) throw new IgApiError("Instagram did not return an access token", 500);
  return { accessToken: first.access_token, userId: String(first.user_id ?? "") };
}

export async function exchangeForLongLived(shortToken: string) {
  const url = new URL(`${graphHost()}/access_token`);
  url.searchParams.set("grant_type", "ig_exchange_token");
  url.searchParams.set("client_secret", env.igAppSecret);
  url.searchParams.set("access_token", shortToken);
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000), cache: "no-store" });
  const body = await parseIgResponse<{ access_token: string; expires_in?: number }>(res);
  return { accessToken: body.access_token, expiresIn: body.expires_in ?? 60 * 24 * 3600 };
}

export async function refreshLongLived(token: string) {
  const url = new URL(`${graphHost()}/refresh_access_token`);
  url.searchParams.set("grant_type", "ig_refresh_token");
  url.searchParams.set("access_token", token);
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000), cache: "no-store" });
  const body = await parseIgResponse<{ access_token: string; expires_in?: number }>(res);
  return { accessToken: body.access_token, expiresIn: body.expires_in ?? 60 * 24 * 3600 };
}

// ---------------------------------------------------------------- account storage

export type IgProfile = {
  user_id: string;
  username?: string;
  name?: string;
  account_type?: string;
  profile_picture_url?: string;
  followers_count?: number;
  media_count?: number;
};

export async function fetchProfile(token: string): Promise<IgProfile> {
  type R = IgProfile & { id?: string; data?: IgProfile[] };
  const body = await igGet<R>("/me", token, {
    fields: "user_id,username,name,account_type,profile_picture_url,followers_count,media_count",
  });
  const p = body.data?.[0] ?? body;
  const userId = String(p.user_id ?? body.id ?? "");
  if (!userId) throw new IgApiError("Could not read the Instagram account id from /me", 500);
  return { ...p, user_id: userId };
}

export type IgAccountRow = {
  ig_user_id: string;
  username: string | null;
  name: string | null;
  account_type: string | null;
  profile_picture_url: string | null;
  followers_count: number | null;
  media_count: number | null;
  token_enc: string;
  token_expires_at: Date | null;
  token_refreshed_at: Date | null;
  connected_via: string;
  status: string;
  last_error: string | null;
  connected_at: Date;
  updated_at: Date;
};

export async function getAccount(): Promise<IgAccountRow | null> {
  const sql = await db();
  const rows = await sql<IgAccountRow[]>`select * from ig_account where id = 1`;
  return rows[0] ?? null;
}

/** Public, non-secret view of the connected account. */
export async function getAccountPublic() {
  const a = await getAccount();
  if (!a) return null;
  const { token_enc: _t, ...rest } = a;
  void _t;
  return rest;
}

export async function saveAccount(token: string, expiresInSec: number, via: "oauth" | "token") {
  const profile = await fetchProfile(token);
  if (profile.account_type && !/business|creator|media_creator/i.test(profile.account_type)) {
    throw new IgApiError(
      `This Instagram account type (${profile.account_type}) cannot publish via the API. Switch it to a Professional (Creator or Business) account.`,
      400,
    );
  }
  const sql = await db();
  const expires = new Date(Date.now() + expiresInSec * 1000);
  await sql`
    insert into ig_account (id, ig_user_id, username, name, account_type, profile_picture_url, followers_count,
      media_count, token_enc, token_expires_at, token_refreshed_at, connected_via, status, last_error, connected_at, updated_at)
    values (1, ${profile.user_id}, ${profile.username ?? null}, ${profile.name ?? null}, ${profile.account_type ?? null},
      ${profile.profile_picture_url ?? null}, ${profile.followers_count ?? null}, ${profile.media_count ?? null},
      ${encrypt(token)}, ${expires}, now(), ${via}, 'ok', null, now(), now())
    on conflict (id) do update set
      ig_user_id = excluded.ig_user_id, username = excluded.username, name = excluded.name,
      account_type = excluded.account_type, profile_picture_url = excluded.profile_picture_url,
      followers_count = excluded.followers_count, media_count = excluded.media_count,
      token_enc = excluded.token_enc, token_expires_at = excluded.token_expires_at,
      token_refreshed_at = excluded.token_refreshed_at, connected_via = excluded.connected_via,
      status = 'ok', last_error = null, updated_at = now()
  `;
  return profile;
}

/** Connect with a token pasted from the Meta App Dashboard ("Generate token" gives a 60-day token). */
export async function connectWithToken(rawToken: string) {
  const token = rawToken.trim();
  if (token.length < 20 || /\s/.test(token)) throw new IgApiError("That does not look like an Instagram access token.", 400);
  // Validate first; a fresh dashboard token cannot be refreshed until it is 24h old.
  await fetchProfile(token);
  let finalToken = token;
  let expiresIn = 59 * 24 * 3600;
  if (oauthConfigured()) {
    try {
      const ll = await exchangeForLongLived(token);
      finalToken = ll.accessToken;
      expiresIn = ll.expiresIn;
    } catch {
      // Already long-lived (dashboard tokens are). Keep as is.
    }
  }
  return saveAccount(finalToken, expiresIn, "token");
}

export async function disconnectAccount() {
  const sql = await db();
  await sql`delete from ig_account where id = 1`;
}

export async function markAccountError(message: string, needsReconnect: boolean) {
  const sql = await db();
  await sql`
    update ig_account set last_error = ${redact(message).slice(0, 500)},
      status = ${needsReconnect ? "needs_reconnect" : "ok"}, updated_at = now()
    where id = 1
  `;
}

let maskedOnce = false;

/** Returns { token, igUserId } for API calls, or throws if no account is connected. */
export async function getCredentials(): Promise<{ token: string; igUserId: string; account: IgAccountRow }> {
  const account = await getAccount();
  if (!account) throw new ConfigError("No Instagram account connected yet. Open Settings → Instagram.");
  const token = decrypt(account.token_enc);
  if (env.isGithubActions && !maskedOnce) {
    // Prevent the decrypted token from ever appearing in public workflow logs.
    process.stdout.write(`::add-mask::${token}\n`);
    maskedOnce = true;
  }
  return { token, igUserId: account.ig_user_id, account };
}

/** Refreshes the long-lived token when it is older than `minAgeDays` (and at least 24h old). */
export async function refreshTokenIfDue(minAgeDays = 5): Promise<"refreshed" | "skipped" | "no-account"> {
  const account = await getAccount();
  if (!account) return "no-account";
  const refreshedAt = account.token_refreshed_at ?? account.connected_at;
  const ageMs = Date.now() - new Date(refreshedAt).getTime();
  const expiresSoon =
    account.token_expires_at && new Date(account.token_expires_at).getTime() - Date.now() < 10 * 24 * 3600 * 1000;
  if (ageMs < 24 * 3600 * 1000) return "skipped";
  if (ageMs < minAgeDays * 24 * 3600 * 1000 && !expiresSoon) return "skipped";
  const { token } = await getCredentials();
  const next = await refreshLongLived(token);
  const sql = await db();
  await sql`
    update ig_account set token_enc = ${encrypt(next.accessToken)},
      token_expires_at = ${new Date(Date.now() + next.expiresIn * 1000)},
      token_refreshed_at = now(), status = 'ok', last_error = null, updated_at = now()
    where id = 1
  `;
  return "refreshed";
}

// ---------------------------------------------------------------- publishing

export async function createReelContainer(
  creds: { token: string; igUserId: string },
  input: { videoUrl: string; caption: string; shareToFeed: boolean; thumbOffsetMs: number },
): Promise<string> {
  const body = await igPost<{ id: string }>(`/${creds.igUserId}/media`, creds.token, {
    media_type: "REELS",
    video_url: input.videoUrl,
    caption: input.caption,
    share_to_feed: input.shareToFeed,
    thumb_offset: input.thumbOffsetMs,
  });
  if (!body.id) throw new IgApiError("Instagram did not return a container id", 500);
  return body.id;
}

export type ContainerStatus = "EXPIRED" | "ERROR" | "FINISHED" | "IN_PROGRESS" | "PUBLISHED" | string;

export async function getContainerStatus(creds: { token: string }, containerId: string) {
  const body = await igGet<{ status_code?: ContainerStatus; status?: string }>(`/${containerId}`, creds.token, {
    fields: "status_code,status",
  });
  return { code: body.status_code ?? "IN_PROGRESS", detail: body.status ?? "" };
}

export async function publishContainer(creds: { token: string; igUserId: string }, containerId: string) {
  const body = await igPost<{ id: string }>(`/${creds.igUserId}/media_publish`, creds.token, {
    creation_id: containerId,
  });
  return body.id;
}

export async function publishingQuota(creds: { token: string; igUserId: string }) {
  try {
    const body = await igGet<{ data?: { quota_usage?: number; config?: { quota_total?: number } }[] }>(
      `/${creds.igUserId}/content_publishing_limit`,
      creds.token,
      { fields: "quota_usage,config" },
    );
    const row = body.data?.[0];
    return { used: row?.quota_usage ?? 0, total: row?.config?.quota_total ?? 50 };
  } catch {
    return null;
  }
}

export type IgMedia = {
  id: string;
  caption?: string;
  media_type?: string;
  media_product_type?: string;
  permalink?: string;
  thumbnail_url?: string;
  media_url?: string;
  timestamp?: string;
  like_count?: number;
  comments_count?: number;
};

const MEDIA_FIELDS =
  "id,caption,media_type,media_product_type,permalink,thumbnail_url,timestamp,like_count,comments_count";

export async function getMedia(creds: { token: string }, mediaId: string): Promise<IgMedia> {
  return igGet<IgMedia>(`/${mediaId}`, creds.token, { fields: MEDIA_FIELDS });
}

export async function listRecentMedia(creds: { token: string; igUserId: string }, limit = 50): Promise<IgMedia[]> {
  const out: IgMedia[] = [];
  let next: string | null = null;
  let page = 0;
  do {
    const body: { data?: IgMedia[]; paging?: { next?: string } } = next
      ? await igGet(next, creds.token)
      : await igGet(`/${creds.igUserId}/media`, creds.token, { fields: MEDIA_FIELDS, limit: Math.min(limit, 50) });
    out.push(...(body.data ?? []));
    next = body.paging?.next ?? null;
    page += 1;
  } while (next && out.length < limit && page < 5);
  return out.slice(0, limit);
}

type InsightRow = { name: string; values?: { value: number }[]; total_value?: { value: number } };

function insightValue(row: InsightRow): number | null {
  if (row.total_value && typeof row.total_value.value === "number") return row.total_value.value;
  const v = row.values?.[0]?.value;
  return typeof v === "number" ? v : null;
}

export const REEL_METRICS = [
  "views",
  "reach",
  "likes",
  "comments",
  "shares",
  "saved",
  "total_interactions",
  "ig_reels_avg_watch_time",
  "ig_reels_video_view_total_time",
];

/**
 * Fetches media insights. Some metrics are unavailable for some media/accounts,
 * so on error we retry metric-by-metric and keep whatever works.
 */
export async function mediaInsights(creds: { token: string }, mediaId: string, metrics = REEL_METRICS) {
  const result: Record<string, number> = {};
  try {
    const body = await igGet<{ data?: InsightRow[] }>(`/${mediaId}/insights`, creds.token, { metric: metrics.join(",") });
    for (const row of body.data ?? []) {
      const v = insightValue(row);
      if (v !== null) result[row.name] = v;
    }
    return result;
  } catch (err) {
    if (err instanceof IgApiError && err.isAuthError) throw err;
  }
  for (const metric of metrics) {
    try {
      const body = await igGet<{ data?: InsightRow[] }>(`/${mediaId}/insights`, creds.token, { metric });
      for (const row of body.data ?? []) {
        const v = insightValue(row);
        if (v !== null) result[row.name] = v;
      }
    } catch (err) {
      if (err instanceof IgApiError && err.isAuthError) throw err;
    }
  }
  return result;
}

/** Account-level totals for a time range (metric_type=total_value). Missing metrics are skipped. */
export async function accountInsights(
  creds: { token: string; igUserId: string },
  since: Date,
  until: Date,
  metrics = ["reach", "views", "accounts_engaged", "total_interactions"],
) {
  const result: Record<string, number> = {};
  for (const metric of metrics) {
    try {
      const body = await igGet<{ data?: InsightRow[] }>(`/${creds.igUserId}/insights`, creds.token, {
        metric,
        period: "day",
        metric_type: "total_value",
        since: Math.floor(since.getTime() / 1000),
        until: Math.floor(until.getTime() / 1000),
      });
      for (const row of body.data ?? []) {
        const v = insightValue(row);
        if (v !== null) result[row.name] = v;
      }
    } catch (err) {
      if (err instanceof IgApiError && err.isAuthError) throw err;
    }
  }
  return result;
}

/** Hourly "online followers" (only for accounts with 100+ followers; may be unavailable). */
export async function onlineFollowers(creds: { token: string; igUserId: string }): Promise<number[] | null> {
  try {
    const body = await igGet<{ data?: { values?: { value: Record<string, number> }[] }[] }>(
      `/${creds.igUserId}/insights`,
      creds.token,
      { metric: "online_followers", period: "lifetime" },
    );
    const values = body.data?.[0]?.values ?? [];
    const hours = new Array<number>(24).fill(0);
    let any = false;
    for (const v of values) {
      for (const [h, n] of Object.entries(v.value ?? {})) {
        const idx = Number(h);
        if (idx >= 0 && idx < 24 && typeof n === "number") {
          hours[idx] += n;
          any = true;
        }
      }
    }
    return any ? hours : null;
  } catch {
    return null;
  }
}
