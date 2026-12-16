import { readFile, stat } from "node:fs/promises";
import { redact } from "./log";

/**
 * Instagram API with Instagram Login (graph.instagram.com): works for Creator and Business
 * accounts without a Facebook Page. Docs:
 * https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/
 */

const VERSION = process.env.IG_GRAPH_VERSION || "v27.0";

function graphHost() {
  return (process.env.IG_API_BASE || "https://graph.instagram.com").replace(/\/+$/, "");
}

function ruploadHost() {
  return (process.env.IG_RUPLOAD_BASE || "https://rupload.facebook.com").replace(/\/+$/, "");
}

function graph(path: string) {
  return path.startsWith("http") ? path : `${graphHost()}/${VERSION}${path}`;
}

export class IgApiError extends Error {
  status: number;
  code?: number;
  subcode?: number;
  type?: string;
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

type Params = Record<string, string | number | boolean | undefined | null>;

async function parse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    body = {};
  }
  const err = (body.error ?? null) as Record<string, unknown> | null;
  if (!res.ok || err) {
    const message =
      (err?.error_user_msg as string) || (err?.message as string) || (body.error_message as string) || text.slice(0, 300) || `HTTP ${res.status}`;
    throw new IgApiError(
      `Instagram: ${message}`,
      res.status,
      (err?.code as number) ?? (body.code as number | undefined),
      err?.error_subcode as number | undefined,
      (err?.type as string) ?? (body.error_type as string | undefined),
    );
  }
  return body as T;
}

async function get<T>(path: string, token: string, params: Params = {}): Promise<T> {
  const url = new URL(graph(path));
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  url.searchParams.set("access_token", token);
  return parse<T>(await fetch(url, { signal: AbortSignal.timeout(30_000) }));
}

async function post<T>(path: string, token: string, params: Params = {}): Promise<T> {
  const form = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) form.set(k, String(v));
  form.set("access_token", token);
  return parse<T>(
    await fetch(graph(path), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form,
      signal: AbortSignal.timeout(60_000),
    }),
  );
}

export type Creds = { token: string; userId: string };

export type Profile = {
  userId: string;
  username?: string;
  name?: string;
  accountType?: string;
  followers?: number;
  mediaCount?: number;
};

export async function fetchProfile(token: string): Promise<Profile> {
  type Raw = { user_id?: string | number; id?: string; username?: string; name?: string; account_type?: string; followers_count?: number; media_count?: number };
  const body = await get<Raw & { data?: Raw[] }>("/me", token, {
    fields: "user_id,username,name,account_type,followers_count,media_count",
  });
  const p = body.data?.[0] ?? body;
  const userId = String(p.user_id ?? body.id ?? "");
  if (!userId) throw new IgApiError("Instagram: could not read your account id", 500);
  return { userId, username: p.username, name: p.name, accountType: p.account_type, followers: p.followers_count, mediaCount: p.media_count };
}

export async function refreshLongLived(token: string) {
  const url = new URL(`${graphHost()}/refresh_access_token`);
  url.searchParams.set("grant_type", "ig_refresh_token");
  url.searchParams.set("access_token", token);
  const body = await parse<{ access_token: string; expires_in?: number }>(await fetch(url, { signal: AbortSignal.timeout(30_000) }));
  return { accessToken: body.access_token, expiresIn: body.expires_in ?? 60 * 86_400 };
}

// ------------------------------------------------------------------ publishing

type ReelOptions = { caption: string; shareToFeed: boolean; coverFrameMs: number };

/** Path A: send the file straight to Instagram's upload server (nothing is hosted anywhere). */
export async function createDirectUploadContainer(creds: Creds, file: string, opts: ReelOptions): Promise<string> {
  const body = await post<{ id: string; uri?: string }>(`/${creds.userId}/media`, creds.token, {
    media_type: "REELS",
    upload_type: "resumable",
    caption: opts.caption,
    share_to_feed: opts.shareToFeed,
    thumb_offset: opts.coverFrameMs,
  });
  if (!body.id) throw new IgApiError("Instagram did not return a container id", 500);
  const size = (await stat(file)).size;
  const uploadUrl = body.uri || `${ruploadHost()}/ig-api-upload/${VERSION}/${body.id}`;
  const res = await fetch(uploadUrl, {
    method: "POST",
    headers: { Authorization: `OAuth ${creds.token}`, offset: "0", file_size: String(size), "Content-Type": "application/octet-stream" },
    body: await readFile(file),
    signal: AbortSignal.timeout(15 * 60_000),
  });
  const text = await res.text();
  let ok = res.ok;
  try {
    const j = JSON.parse(text) as { success?: boolean; debug_info?: { message?: string } };
    if (j.success === false || j.debug_info) ok = false;
  } catch {
    // non-JSON body: rely on the status code
  }
  if (!ok) throw new IgApiError(`Instagram upload server: ${text.slice(0, 300)}`, res.status || 500);
  return body.id;
}

/** Path B: Instagram downloads the video from a public link. */
export async function createUrlContainer(creds: Creds, videoUrl: string, opts: ReelOptions): Promise<string> {
  const body = await post<{ id: string }>(`/${creds.userId}/media`, creds.token, {
    media_type: "REELS",
    video_url: videoUrl,
    caption: opts.caption,
    share_to_feed: opts.shareToFeed,
    thumb_offset: opts.coverFrameMs,
  });
  if (!body.id) throw new IgApiError("Instagram did not return a container id", 500);
  return body.id;
}

export async function containerStatus(creds: Creds, containerId: string) {
  const body = await get<{ status_code?: string; status?: string }>(`/${containerId}`, creds.token, { fields: "status_code,status" });
  return { code: body.status_code ?? "IN_PROGRESS", detail: body.status ?? "" };
}

export async function publishContainer(creds: Creds, containerId: string): Promise<string> {
  const body = await post<{ id: string }>(`/${creds.userId}/media_publish`, creds.token, { creation_id: containerId });
  return body.id;
}

export async function publishingQuota(creds: Creds) {
  try {
    const body = await get<{ data?: { quota_usage?: number; config?: { quota_total?: number } }[] }>(
      `/${creds.userId}/content_publishing_limit`,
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
  timestamp?: string;
  like_count?: number;
  comments_count?: number;
};

const MEDIA_FIELDS = "id,caption,media_type,media_product_type,permalink,thumbnail_url,timestamp,like_count,comments_count";

export async function getMedia(creds: Creds, id: string): Promise<IgMedia> {
  return get<IgMedia>(`/${id}`, creds.token, { fields: MEDIA_FIELDS });
}

export async function recentMedia(creds: Creds, limit = 40): Promise<IgMedia[]> {
  const out: IgMedia[] = [];
  let next: string | null = null;
  for (let page = 0; page < 4 && out.length < limit; page++) {
    const body: { data?: IgMedia[]; paging?: { next?: string } } = next
      ? await get(next, creds.token)
      : await get(`/${creds.userId}/media`, creds.token, { fields: MEDIA_FIELDS, limit: Math.min(limit, 50) });
    out.push(...(body.data ?? []));
    next = body.paging?.next ?? null;
    if (!next) break;
  }
  return out.slice(0, limit);
}

type InsightRow = { name: string; values?: { value: number }[]; total_value?: { value: number } };

function value(row: InsightRow): number | null {
  if (row.total_value && typeof row.total_value.value === "number") return row.total_value.value;
  const v = row.values?.[0]?.value;
  return typeof v === "number" ? v : null;
}

const REEL_METRICS = ["views", "reach", "likes", "comments", "shares", "saved", "total_interactions", "ig_reels_avg_watch_time"];

/** Reel metrics; unavailable metrics are skipped (retries one by one if the batch call fails). */
export async function mediaInsights(creds: Creds, id: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  const collect = (rows: InsightRow[] | undefined) => {
    for (const r of rows ?? []) {
      const v = value(r);
      if (v !== null) out[r.name] = v;
    }
  };
  try {
    collect((await get<{ data?: InsightRow[] }>(`/${id}/insights`, creds.token, { metric: REEL_METRICS.join(",") })).data);
    return out;
  } catch (err) {
    if (err instanceof IgApiError && err.isAuthError) throw err;
  }
  for (const metric of REEL_METRICS) {
    try {
      collect((await get<{ data?: InsightRow[] }>(`/${id}/insights`, creds.token, { metric })).data);
    } catch (err) {
      if (err instanceof IgApiError && err.isAuthError) throw err;
    }
  }
  return out;
}

export async function accountInsights(creds: Creds, since: Date, until: Date): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const metric of ["reach", "views", "accounts_engaged", "total_interactions"]) {
    try {
      const body = await get<{ data?: InsightRow[] }>(`/${creds.userId}/insights`, creds.token, {
        metric,
        period: "day",
        metric_type: "total_value",
        since: Math.floor(since.getTime() / 1000),
        until: Math.floor(until.getTime() / 1000),
      });
      for (const r of body.data ?? []) {
        const v = value(r);
        if (v !== null) out[r.name] = v;
      }
    } catch (err) {
      if (err instanceof IgApiError && err.isAuthError) throw err;
    }
  }
  return out;
}

/** Hourly online followers (accounts with 100+ followers only). null if unavailable. */
export async function onlineFollowers(creds: Creds): Promise<number[] | null> {
  try {
    const body = await get<{ data?: { values?: { value: Record<string, number> }[] }[] }>(`/${creds.userId}/insights`, creds.token, {
      metric: "online_followers",
      period: "lifetime",
    });
    const hours = new Array<number>(24).fill(0);
    let any = false;
    for (const v of body.data?.[0]?.values ?? []) {
      for (const [h, n] of Object.entries(v.value ?? {})) {
        const i = Number(h);
        if (i >= 0 && i < 24 && typeof n === "number") {
          hours[i] += n;
          any = true;
        }
      }
    }
    return any ? hours : null;
  } catch {
    return null;
  }
}
