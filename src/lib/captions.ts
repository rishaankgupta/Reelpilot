import { db } from "./db";
import { chatJson, LlmUnavailableError } from "./llm";
import type { CaptionSettings } from "./settings";

/** Instagram rule since Dec 2025: max 5 hashtags per post/reel. Caption max 2,200 characters. */
export const MAX_HASHTAGS = 5;
export const MAX_CAPTION = 2200;

const STOPWORDS = new Set(
  "the a an and or but of to in on for with at by from is are was were be been this that these those it its you your our we my me i they them their how what why when who which not no yes so if do does did just get got make made new best top video short shorts reel reels watch full part official vs".split(
    " ",
  ),
);
const BANNED_TAGS = new Set(["shorts", "youtubeshorts", "ytshorts", "short", "subscribe", "viral", "fyp", "foryou", "foryoupage", "trending", "explorepage"]);

export type CaptionInput = {
  title: string | null;
  description: string | null;
  tags: string[];
  channelName: string | null;
  platform: string;
  durationS: number | null;
};

function cleanTag(t: string) {
  return t.replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "").toLowerCase();
}

function stripHashtags(s: string) {
  return s.replace(/(^|\s)#[\p{L}\p{N}_]+/gu, " ").replace(/[ \t]+/g, " ").trim();
}

function cleanSourceText(s: string | null | undefined) {
  return (s ?? "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\b(subscribe|like and subscribe|link in (the )?description)\b[^\n]*/gi, "")
    .replace(/[ \t]+/g, " ")
    .trim();
}

/** Builds the final hashtag list: fixed tags first, then generated ones, deduped, max 5. */
export function mergeHashtags(fixed: string[], generated: string[], count: number): string[] {
  const out: string[] = [];
  for (const t of [...fixed, ...generated]) {
    const c = cleanTag(t);
    if (!c || c.length < 2 || c.length > 40 || BANNED_TAGS.has(c) || out.includes(c)) continue;
    out.push(c);
  }
  return out.slice(0, Math.min(MAX_HASHTAGS, Math.max(fixed.length, count)));
}

export function assembleCaption(body: string, hashtags: string[], settings: CaptionSettings, channelName: string | null) {
  const parts = [stripHashtags(body)];
  if (settings.cta && !body.toLowerCase().includes(settings.cta.toLowerCase().slice(0, 12))) parts.push(settings.cta);
  if (settings.creditLine) parts.push(settings.creditLine.replace(/\{channel\}/g, channelName ?? "").trim());
  const tagLine = hashtags.map((t) => `#${t}`).join(" ");
  let caption = parts.filter(Boolean).join("\n\n");
  const room = MAX_CAPTION - (tagLine ? tagLine.length + 2 : 0);
  if (caption.length > room) caption = `${caption.slice(0, room - 1).trimEnd()}…`;
  return tagLine ? `${caption}\n\n${tagLine}` : caption;
}

/** Deterministic caption used when AI is disabled or every provider is unavailable. */
export function templateCaption(input: CaptionInput, settings: CaptionSettings) {
  const desc = stripHashtags(cleanSourceText(input.description));
  const rawTitle = stripHashtags(cleanSourceText(input.title));
  const title = /^video by /i.test(rawTitle) ? "" : rawTitle;
  const firstDescLine = desc.split("\n").map((l) => l.trim()).find((l) => l.length > 8) ?? "";
  let body = title || firstDescLine || "New reel just dropped";
  if (title && firstDescLine && !firstDescLine.toLowerCase().includes(title.toLowerCase().slice(0, 20))) {
    body = `${title}\n${firstDescLine}`.slice(0, 600);
  }
  if (settings.emojis && !/\p{Extended_Pictographic}/u.test(body)) body = `${body} ✨`;
  const fromText = `${input.title ?? ""} ${input.description ?? ""}`.match(/#[\p{L}\p{N}_]+/gu) ?? [];
  const words = (input.title ?? "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 4 && !STOPWORDS.has(w) && !/^\d+$/.test(w));
  const hashtags = mergeHashtags(settings.fixedHashtags, [...input.tags, ...fromText, ...words], settings.hashtagCount);
  return assembleCaption(body, hashtags, settings, input.channelName);
}

async function bestExamples(limit = 3): Promise<string[]> {
  try {
    const sql = await db();
    const rows = await sql<{ caption: string }[]>`
      select caption from ig_posts
      where caption is not null and views is not null and posted_at > now() - interval '120 days'
      order by views desc limit ${limit}
    `;
    return rows.map((r) => r.caption.slice(0, 400));
  } catch {
    return [];
  }
}

/** Caption agent: writes a hook + short body + hashtags using a free LLM, with template fallback. */
export async function generateCaption(
  input: CaptionInput,
  settings: CaptionSettings,
): Promise<{ caption: string; model: string }> {
  if (!settings.useAi) return { caption: templateCaption(input, settings), model: "template" };
  const examples = await bestExamples();
  const system = [
    "You are an expert Instagram Reels copywriter.",
    "Write a caption for a short vertical video that is being cross-posted to Instagram Reels.",
    "Rules: open with a scroll-stopping hook line (max 12 words); then 1-2 short lines of context;",
    "do not invent facts that are not in the source text; no links; no 'subscribe' or YouTube-specific wording;",
    `write in ${settings.language}; tone: ${settings.tone || "friendly"};`,
    settings.emojis ? "use 1-3 fitting emojis;" : "do not use emojis;",
    `suggest exactly ${MAX_HASHTAGS} specific, searchable hashtags (no generic ones like #viral #fyp #reels).`,
    settings.niche ? `The account niche is: ${settings.niche}.` : "",
    settings.extraInstructions ? `Extra instructions from the account owner: ${settings.extraInstructions}` : "",
    'Return JSON: {"caption": string (without hashtags and without the call-to-action), "hashtags": string[]}.',
  ]
    .filter(Boolean)
    .join(" ");
  const user = JSON.stringify({
    source_platform: input.platform,
    title: cleanSourceText(input.title).slice(0, 300),
    description: cleanSourceText(input.description).slice(0, 1500),
    tags: input.tags.slice(0, 20),
    creator: input.channelName,
    duration_seconds: input.durationS,
    top_performing_captions_on_this_account: examples,
  });
  try {
    const { data, provider, model } = await chatJson<{ caption?: string; hashtags?: string[] }>(system, user, {
      temperature: 0.8,
    });
    const body = (data.caption ?? "").toString().replace(/https?:\/\/\S+/g, "").trim();
    if (body.length < 3) throw new Error("empty caption");
    const tags = Array.isArray(data.hashtags) ? data.hashtags.map(String) : [];
    const hashtags = mergeHashtags(settings.fixedHashtags, [...tags, ...input.tags], settings.hashtagCount);
    return { caption: assembleCaption(body.slice(0, 1500), hashtags, settings, input.channelName), model: `${provider}:${model}` };
  } catch (err) {
    const reason = err instanceof LlmUnavailableError ? "AI unavailable" : "AI output invalid";
    console.warn(`Caption fallback (${reason}):`, err instanceof Error ? err.message.slice(0, 200) : err);
    return { caption: templateCaption(input, settings), model: `template (${reason})` };
  }
}
