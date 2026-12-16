const youtubeApiKey = () => (process.env.YOUTUBE_API_KEY ?? "").trim();

/**
 * Finding a channel's Shorts (works from GitHub's servers, tested):
 *  1. No key: the public feed of the channel's Shorts playlist (latest 15, with view counts),
 *     plus a one-time yt-dlp listing of older Shorts (see media/download.ts).
 *  2. Optional YOUTUBE_API_KEY secret: YouTube Data API v3 with the full history.
 */

export type ChannelRef = { channelId: string; title: string | null; handle: string | null };

export type ShortInfo = {
  videoId: string;
  url: string;
  title: string;
  description: string;
  publishedAt: string | null;
  views: number | null;
  likes: number | null;
  durationS: number | null;
  thumbnail: string | null;
  tags: string[];
  channelTitle: string | null;
};

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

export function parseChannelInput(raw: string): { kind: "id" | "handle" | "user" | "custom"; value: string } {
  const input = raw.trim();
  if (/^UC[\w-]{22}$/.test(input)) return { kind: "id", value: input };
  if (/^@[\w.\-·]{2,}$/.test(input)) return { kind: "handle", value: input };
  let url: URL | null = null;
  try {
    url = new URL(input.startsWith("http") ? input : `https://${input}`);
  } catch {
    url = null;
  }
  if (url && /(^|\.)youtube\.com$/.test(url.hostname)) {
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[0]?.startsWith("@")) return { kind: "handle", value: decodeURIComponent(parts[0]) };
    if (parts[0] === "channel" && parts[1]) return { kind: "id", value: parts[1] };
    if (parts[0] === "user" && parts[1]) return { kind: "user", value: parts[1] };
    if (parts[0] === "c" && parts[1]) return { kind: "custom", value: parts[1] };
  }
  if (/^[\w.\-]{3,}$/.test(input)) return { kind: "handle", value: `@${input}` };
  throw new Error("Enter a YouTube channel as @handle, a channel URL, or a UC… channel id.");
}

async function ytApi<T>(path: string, params: Record<string, string>): Promise<T> {
  const url = new URL(`https://www.googleapis.com/youtube/v3/${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set("key", youtubeApiKey());
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000), cache: "no-store" });
  const body = (await res.json()) as T & { error?: { message?: string } };
  if (!res.ok || body.error) throw new Error(`YouTube API: ${body.error?.message ?? res.status}`);
  return body;
}

export async function resolveChannel(raw: string): Promise<ChannelRef> {
  const parsed = parseChannelInput(raw);
  if (youtubeApiKey()) {
    const params: Record<string, string> = { part: "snippet" };
    if (parsed.kind === "id") params.id = parsed.value;
    else if (parsed.kind === "handle") params.forHandle = parsed.value;
    else if (parsed.kind === "user") params.forUsername = parsed.value;
    if (parsed.kind !== "custom") {
      type R = { items?: { id: string; snippet?: { title?: string; customUrl?: string } }[] };
      const body = await ytApi<R>("channels", params);
      const item = body.items?.[0];
      if (item) return { channelId: item.id, title: item.snippet?.title ?? null, handle: item.snippet?.customUrl ?? null };
    }
  }
  if (parsed.kind === "id") {
    return { channelId: parsed.value, title: null, handle: null };
  }
  // Keyless: read the public channel page.
  const path =
    parsed.kind === "handle" ? parsed.value : parsed.kind === "user" ? `user/${parsed.value}` : `c/${parsed.value}`;
  const res = await fetch(`https://www.youtube.com/${encodeURI(path)}`, {
    headers: { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9", Cookie: "CONSENT=YES+1" },
    signal: AbortSignal.timeout(20_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Could not open the channel page (HTTP ${res.status}). Check the handle.`);
  const html = await res.text();
  const id =
    html.match(/"externalId":"(UC[\w-]{22})"/)?.[1] ??
    html.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/)?.[1] ??
    html.match(/"channelId":"(UC[\w-]{22})"/)?.[1];
  if (!id) throw new Error("Could not find the channel id on that page. Try the channel URL or UC… id instead.");
  const title = html.match(/<meta property="og:title" content="([^"]*)"/)?.[1] ?? null;
  return { channelId: id, title: title ? decodeEntities(title) : null, handle: parsed.kind === "handle" ? parsed.value : null };
}

export function shortsPlaylistId(channelId: string) {
  return `UUSH${channelId.slice(2)}`;
}

function parseIsoDuration(iso: string | undefined): number | null {
  if (!iso) return null;
  const m = iso.match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?/);
  if (!m) return null;
  const [, d, h, mi, s] = m;
  return Number(d ?? 0) * 86400 + Number(h ?? 0) * 3600 + Number(mi ?? 0) * 60 + Number(s ?? 0);
}

async function listViaApi(channelId: string, max: number): Promise<ShortInfo[]> {
  const ids: string[] = [];
  let pageToken = "";
  type PI = { items?: { contentDetails?: { videoId?: string } }[]; nextPageToken?: string };
  for (let page = 0; page < 20 && ids.length < max; page++) {
    const body = await ytApi<PI>("playlistItems", {
      part: "contentDetails",
      playlistId: shortsPlaylistId(channelId),
      maxResults: "50",
      ...(pageToken ? { pageToken } : {}),
    });
    for (const it of body.items ?? []) if (it.contentDetails?.videoId) ids.push(it.contentDetails.videoId);
    if (!body.nextPageToken) break;
    pageToken = body.nextPageToken;
  }
  const out: ShortInfo[] = [];
  for (let i = 0; i < Math.min(ids.length, max); i += 50) {
    const chunk = ids.slice(i, i + 50);
    type V = {
      items?: {
        id: string;
        snippet?: {
          title?: string;
          description?: string;
          publishedAt?: string;
          tags?: string[];
          channelTitle?: string;
          thumbnails?: Record<string, { url: string }>;
        };
        statistics?: { viewCount?: string; likeCount?: string };
        contentDetails?: { duration?: string };
      }[];
    };
    const body = await ytApi<V>("videos", { part: "snippet,statistics,contentDetails", id: chunk.join(",") });
    for (const v of body.items ?? []) {
      const th = v.snippet?.thumbnails ?? {};
      out.push({
        videoId: v.id,
        url: `https://www.youtube.com/shorts/${v.id}`,
        title: v.snippet?.title ?? "",
        description: v.snippet?.description ?? "",
        publishedAt: v.snippet?.publishedAt ?? null,
        views: v.statistics?.viewCount ? Number(v.statistics.viewCount) : null,
        likes: v.statistics?.likeCount ? Number(v.statistics.likeCount) : null,
        durationS: parseIsoDuration(v.contentDetails?.duration),
        thumbnail: (th.high ?? th.medium ?? th.default)?.url ?? `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`,
        tags: v.snippet?.tags ?? [],
        channelTitle: v.snippet?.channelTitle ?? null,
      });
    }
  }
  return out;
}

function decodeEntities(s: string) {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}

function tag(xml: string, name: string): string | null {
  const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`));
  return m ? decodeEntities(m[1].trim()) : null;
}

async function listViaRss(channelId: string): Promise<ShortInfo[]> {
  const urls = [
    `https://www.youtube.com/feeds/videos.xml?playlist_id=${shortsPlaylistId(channelId)}`,
    `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`,
  ];
  for (const [index, url] of urls.entries()) {
    const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20_000), cache: "no-store" });
    if (!res.ok) continue;
    const xml = await res.text();
    const header = xml.split("<entry>")[0];
    // The feed title is the playlist name ("Short videos"); the channel name is the feed author.
    const feedAuthor = tag(header.split("<author>")[1] ?? "", "name") ?? tag(header, "title");
    const entries = xml.split("<entry>").slice(1);
    const out: ShortInfo[] = [];
    for (const e of entries) {
      const videoId = tag(e, "yt:videoId");
      if (!videoId) continue;
      const link = e.match(/<link rel="alternate" href="([^"]+)"/)?.[1] ?? "";
      // The channel feed mixes long videos and Shorts; keep only /shorts/ links there.
      if (index === 1 && !link.includes("/shorts/")) continue;
      const views = e.match(/<media:statistics views="(\d+)"/)?.[1];
      out.push({
        videoId,
        url: `https://www.youtube.com/shorts/${videoId}`,
        title: tag(e, "title") ?? "",
        description: tag(e, "media:description") ?? "",
        publishedAt: tag(e, "published"),
        views: views ? Number(views) : null,
        likes: null,
        durationS: null,
        thumbnail: e.match(/<media:thumbnail url="([^"]+)"/)?.[1] ?? null,
        tags: [],
        channelTitle: feedAuthor,
      });
    }
    if (out.length || index === 1) return out;
  }
  throw new Error("YouTube feed unavailable right now.");
}

export async function listChannelShorts(channelId: string, max = 50): Promise<{ items: ShortInfo[]; via: string }> {
  if (youtubeApiKey()) {
    try {
      return { items: await listViaApi(channelId, max), via: "youtube-data-api" };
    } catch (err) {
      console.warn("YouTube Data API listing failed, falling back to RSS:", err instanceof Error ? err.message : err);
    }
  }
  return { items: (await listViaRss(channelId)).slice(0, max), via: "rss (latest 15)" };
}

/** Recognise the platform + stable id of a pasted link (used for de-duplication). */
export function identifyLink(raw: string): { platform: string; externalId: string; url: string } {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error(`Not a valid URL: ${raw.slice(0, 80)}`);
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error("Only http(s) links are supported.");
  const host = url.hostname.replace(/^www\.|^m\./, "");
  if (host === "youtu.be") {
    const id = url.pathname.slice(1).split("/")[0];
    if (id) return { platform: "youtube", externalId: id, url: `https://www.youtube.com/shorts/${id}` };
  }
  if (host.endsWith("youtube.com")) {
    const parts = url.pathname.split("/").filter(Boolean);
    const id = parts[0] === "shorts" || parts[0] === "live" ? parts[1] : url.searchParams.get("v");
    if (id) return { platform: "youtube", externalId: id, url: `https://www.youtube.com/shorts/${id}` };
  }
  if (host.endsWith("instagram.com")) {
    const m = url.pathname.match(/\/(reel|reels|p|tv)\/([\w-]+)/);
    if (m) return { platform: "instagram", externalId: m[2], url: `https://www.instagram.com/reel/${m[2]}/` };
  }
  if (host === "github.com" && url.pathname.startsWith("/user-attachments/assets/")) {
    // A video file you dragged into the issue.
    const id = url.pathname.split("/").pop() ?? url.pathname;
    return { platform: "upload", externalId: id, url: url.toString() };
  }
  if (host.endsWith("tiktok.com")) {
    const m = url.pathname.match(/\/video\/(\d+)/);
    if (m) return { platform: "tiktok", externalId: m[1], url: url.toString() };
  }
  const normalized = `${url.hostname}${url.pathname}${url.search}`.replace(/\/+$/, "");
  return { platform: "other", externalId: normalized.slice(0, 300), url: url.toString() };
}
