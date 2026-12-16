import { readFile } from "node:fs/promises";
import { IANAZone } from "luxon";
import { parse } from "yaml";
import { z } from "zod";

/**
 * Settings live in reelpilot.yml at the repository root, so you change them on GitHub
 * like any other file. A broken or invalid value never stops the bot: it falls back
 * to the default for that one setting and reports the problem in STATUS.md.
 */

export const CONFIG_FILE = "reelpilot.yml";

const HHMM = /^([01]?\d|2[0-3]):[0-5]\d$/;
const POSITIONS = ["top-left", "top-center", "top-right", "bottom-left", "bottom-center", "bottom-right"] as const;

const hashtag = z
  .string()
  .transform((s) => s.trim().replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, ""))
  .pipe(z.string().min(1).max(60));

const WatermarkSchema = z.object({
  text: z.string().max(60).default(""),
  position: z.enum(POSITIONS).default("bottom-left"),
  size: z.number().int().min(16).max(120).default(44),
  opacity: z.number().min(0.2).max(1).default(0.9),
  background: z.boolean().default(true),
  logo: z.string().max(200).default(""),
  logo_width: z.number().int().min(40).max(600).default(140),
});

const CaptionsSchema = z.object({
  ai: z.boolean().default(true),
  language: z.string().max(60).default("English"),
  tone: z.string().max(120).default("friendly, energetic"),
  niche: z.string().max(200).default(""),
  call_to_action: z.string().max(200).default("Follow for more!"),
  always_hashtags: z.array(hashtag).max(5).default([]),
  hashtags: z.number().int().min(0).max(5).default(5),
  emojis: z.boolean().default(true),
  extra_line: z.string().max(200).default(""),
  extra_instructions: z.string().max(1000).default(""),
});

export const ConfigSchema = z.object({
  timezone: z
    .string()
    .default("UTC")
    .refine((tz) => IANAZone.isValidZone(tz), "unknown time zone"),
  reels_per_day: z.number().int().min(0).max(25).default(3),
  post_times: z
    .union([z.literal("auto"), z.array(z.string().regex(HHMM, "use HH:MM, e.g. 09:00")).max(25)])
    .default("auto"),
  min_gap_minutes: z.number().int().min(15).max(720).default(90),
  paused: z.boolean().default(false),
  youtube_channels: z.array(z.string().min(2).max(200)).max(20).default([]),
  channel_order: z.enum(["most_viewed", "newest"]).default("most_viewed"),
  include_old_shorts: z.boolean().default(true),
  watermark: WatermarkSchema.prefault({}),
  fit: z.enum(["blur", "pad", "crop"]).default("blur"),
  captions: CaptionsSchema.prefault({}),
  share_to_feed: z.boolean().default(true),
  cover_frame_ms: z.number().int().min(0).max(60_000).default(1000),
  // Advanced: route YouTube downloads through Cloudflare WARP when YouTube blocks GitHub's servers.
  youtube_via_warp: z.boolean().default(true),
});

export type Config = z.infer<typeof ConfigSchema>;

export function defaultConfig(): Config {
  return ConfigSchema.parse({});
}

function normalizeTimes(times: string[]): string[] {
  return [...new Set(times.map((t) => (t.length === 4 ? `0${t}` : t)))].sort();
}

/** Loads reelpilot.yml. Invalid values are replaced by defaults one by one, with a warning each. */
export async function loadConfig(file = CONFIG_FILE): Promise<{ config: Config; warnings: string[] }> {
  const warnings: string[] = [];
  let raw: unknown = {};
  try {
    raw = parse(await readFile(file, "utf8")) ?? {};
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") warnings.push(`${file} could not be read (${err instanceof Error ? err.message.split("\n")[0] : err}); using default settings.`);
    raw = {};
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    warnings.push(`${file} should contain settings like "reels_per_day: 3"; using defaults.`);
    raw = {};
  }
  const input = raw as Record<string, unknown>;
  const parsed = ConfigSchema.safeParse(input);
  let config: Config;
  if (parsed.success) {
    config = parsed.data;
  } else {
    // Keep every valid setting; reset only the broken ones.
    config = defaultConfig();
    const bad = new Set(parsed.error.issues.map((i) => String(i.path[0] ?? "")));
    for (const issue of parsed.error.issues) {
      warnings.push(`Setting "${issue.path.join(".")}" is invalid (${issue.message}); using the default.`);
    }
    for (const key of Object.keys(ConfigSchema.shape) as (keyof Config)[]) {
      if (bad.has(key) || !(key in input)) continue;
      const one = ConfigSchema.shape[key].safeParse(input[key]);
      if (one.success) (config as Record<string, unknown>)[key] = one.data;
    }
    // Nested objects: keep their valid fields too.
    for (const key of ["watermark", "captions"] as const) {
      if (!bad.has(key) || typeof input[key] !== "object" || input[key] === null) continue;
      const schema = key === "watermark" ? WatermarkSchema : CaptionsSchema;
      const merged: Record<string, unknown> = { ...config[key] };
      for (const [field, value] of Object.entries(input[key] as Record<string, unknown>)) {
        const fieldSchema = (schema.shape as Record<string, z.ZodType>)[field];
        if (!fieldSchema) continue;
        const one = fieldSchema.safeParse(value);
        if (one.success) merged[field] = one.data;
      }
      (config as Record<string, unknown>)[key] = schema.parse(merged);
    }
  }
  if (Array.isArray(config.post_times)) config.post_times = normalizeTimes(config.post_times);
  const known = new Set(Object.keys(ConfigSchema.shape));
  for (const key of Object.keys(input)) {
    if (!known.has(key)) warnings.push(`Unknown setting "${key}" in ${file} (ignored). Check the spelling.`);
  }
  return { config, warnings };
}
