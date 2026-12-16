import { askJson, AiUnavailableError } from "./ai/llm";
import type { Config } from "./config";
import type { Db } from "./store";

/** Instagram rules since Dec 2025: max 5 hashtags per post/reel. Captions max 2,200 characters. */
export const MAX_HASHTAGS = 5;
export const MAX_CAPTION = 2200;

type CaptionSettings = Config["captions"];

const STOPWORDS = new Set(
  "the a an and or but of to in on for with at by from is are was were be been this that these those it its you your our we my me i they them their how what why when who which not no yes so if do does did just get got make made new best top video short shorts reel reels watch full part official vs".split(
    " ",
  ),
);
const BANNED_TAGS = new Set([
  "shorts",
  "youtubeshorts",
  "ytshorts",
  "short",
  "subscribe",
  "viral",
  "fyp",
  "foryou",
  "foryoupage",
  "trending",
  "explorepage",
  "reels",
  "reel",
]);

export type CaptionInput = {
  title?: string;
  description?: string;
  tags?: string[];
  channelName?: string;
  platform: string;
  durationS?: number;
};

const cleanTag = (t: string) => t.replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "").toLowerCase();
const stripHashtags = (s: string) => s.replace(/(^|\s)#[\p{L}\p{N}_]+/gu, " ").replace(/[ \t]+/g, " ").trim();

function cleanSource(s: string | undefined) {
  return (s ?? "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\b(subscribe|like and subscribe|link in (the )?description)\b[^\n]*/gi, "")
    .replace(/[ \t]+/g, " ")
    .trim();
}

/** Fixed hashtags first, then suggested ones; de-duplicated; never more than 5. */
export function mergeHashtags(fixed: string[], suggested: string[], count: number): string[] {
  const out: string[] = [];
  for (const t of [...fixed, ...suggested]) {
    const c = cleanTag(t);
    if (!c || c.length < 2 || c.length > 40 || /^\d+$/.test(c) || BANNED_TAGS.has(c) || out.includes(c)) continue;
    out.push(c);
  }
  return out.slice(0, Math.min(MAX_HASHTAGS, Math.max(fixed.length, count)));
}

export function assembleCaption(body: string, hashtags: string[], s: CaptionSettings, channelName?: string) {
  const parts = [stripHashtags(body)];
  if (s.call_to_action && !body.toLowerCase().includes(s.call_to_action.toLowerCase().slice(0, 12))) parts.push(s.call_to_action);
  if (s.extra_line) parts.push(s.extra_line.replace(/\{channel\}/g, channelName ?? "").trim());
  const tagLine = hashtags.map((t) => `#${t}`).join(" ");
  let caption = parts.filter(Boolean).join("\n\n");
  const room = MAX_CAPTION - (tagLine ? tagLine.length + 2 : 0);
  if (caption.length > room) caption = `${caption.slice(0, room - 1).trimEnd()}…`;
  return tagLine ? `${caption}\n\n${tagLine}` : caption;
}

/** Simple caption from the video's own title/description/tags (used when AI is off or unavailable). */
export function templateCaption(input: CaptionInput, s: CaptionSettings) {
  const desc = stripHashtags(cleanSource(input.description));
  const rawTitle = stripHashtags(cleanSource(input.title));
  const title = /^video by /i.test(rawTitle) ? "" : rawTitle;
  const firstLine = desc.split("\n").map((l) => l.trim()).find((l) => l.length > 8) ?? "";
  let body = title || firstLine || "New reel";
  if (title && firstLine && !firstLine.toLowerCase().includes(title.toLowerCase().slice(0, 20))) body = `${title}\n${firstLine}`.slice(0, 600);
  if (s.emojis && !/\p{Extended_Pictographic}/u.test(body)) body = `${body} ✨`;
  const fromText = `${input.title ?? ""} ${input.description ?? ""}`.match(/#[\p{L}\p{N}_]+/gu) ?? [];
  const words = (input.title ?? "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 4 && !STOPWORDS.has(w));
  return assembleCaption(body, mergeHashtags(s.always_hashtags, [...(input.tags ?? []), ...fromText, ...words], s.hashtags), s, input.channelName);
}

function bestCaptions(db: Db, limit = 3) {
  return Object.values(db.stats.posts)
    .filter((p) => p.caption && typeof p.views === "number")
    .sort((a, b) => (b.views ?? 0) - (a.views ?? 0))
    .slice(0, limit)
    .map((p) => (p.caption ?? "").slice(0, 300));
}

/** Writes a hook + short text + hashtags with AI; falls back to the template. */
export async function writeCaption(db: Db, input: CaptionInput, s: CaptionSettings): Promise<{ caption: string; by: string }> {
  if (!s.ai) return { caption: templateCaption(input, s), by: "template" };
  const system = [
    "You are an expert Instagram Reels copywriter.",
    "Write a caption for a short vertical video that is being posted as an Instagram Reel.",
    "Rules: start with a scroll-stopping hook line (max 12 words), then 1-2 short lines of context.",
    "Do not invent facts that are not in the source text. No links. No 'subscribe' or YouTube wording.",
    `Write in ${s.language}. Tone: ${s.tone || "friendly"}.`,
    s.emojis ? "Use 1-3 fitting emojis." : "Do not use emojis.",
    `Suggest exactly ${MAX_HASHTAGS} specific, searchable hashtags (not generic ones like #viral #fyp #reels).`,
    s.niche ? `The account's niche: ${s.niche}.` : "",
    s.extra_instructions ? `Extra instructions from the account owner: ${s.extra_instructions}` : "",
    'Return JSON: {"caption": string (no hashtags, no call to action), "hashtags": string[]}.',
  ]
    .filter(Boolean)
    .join(" ");
  const user = JSON.stringify({
    source: input.platform,
    title: cleanSource(input.title).slice(0, 300),
    description: cleanSource(input.description).slice(0, 1500),
    tags: (input.tags ?? []).slice(0, 20),
    creator: input.channelName,
    duration_seconds: input.durationS ? Math.round(input.durationS) : undefined,
    top_captions_on_this_account: bestCaptions(db),
  });
  try {
    const { data, model } = await askJson<{ caption?: unknown; hashtags?: unknown }>(system, user, 0.8);
    const body = String(data.caption ?? "")
      .replace(/https?:\/\/\S+/g, "")
      .trim();
    if (body.length < 3) throw new Error("empty caption");
    const tags = Array.isArray(data.hashtags) ? data.hashtags.map(String) : [];
    return { caption: assembleCaption(body.slice(0, 1500), mergeHashtags(s.always_hashtags, [...tags, ...(input.tags ?? [])], s.hashtags), s, input.channelName), by: model };
  } catch (err) {
    const reason = err instanceof AiUnavailableError ? "AI unavailable" : "AI answer unusable";
    console.warn(`Caption fallback (${reason}): ${err instanceof Error ? err.message.slice(0, 200) : err}`);
    return { caption: templateCaption(input, s), by: `template (${reason})` };
  }
}
