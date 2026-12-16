import { z } from "zod";
import { getMeta, setMeta } from "./meta";
import { isValidZone } from "./time";

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

const hashtag = z
  .string()
  .trim()
  .transform((s) => s.replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, ""))
  .pipe(z.string().min(1).max(60));

export const BrandingSchema = z.object({
  enabled: z.boolean().default(true),
  /** How to place a non-vertical video on the 9:16 canvas. */
  fit: z.enum(["blur", "pad", "crop"]).default("blur"),
  /** Transparent 1080x1920 PNG (data URL) composed in the dashboard editor. */
  overlayPng: z.string().max(3_000_000).nullable().default(null),
  /** Editor state so the overlay can be edited again later. */
  editor: z.record(z.string(), z.unknown()).default({}),
  /** Optional EBU R128 loudness normalisation of the audio track. */
  loudnorm: z.boolean().default(false),
});

export const CaptionSchema = z.object({
  useAi: z.boolean().default(true),
  niche: z.string().max(200).default(""),
  tone: z.string().max(120).default("friendly, energetic, concise"),
  language: z.string().max(60).default("English"),
  cta: z.string().max(200).default("Follow for more!"),
  /** Always-included hashtags (Instagram allows max 5 per post since Dec 2025). */
  fixedHashtags: z.array(hashtag).max(5).default([]),
  hashtagCount: z.number().int().min(0).max(5).default(5),
  emojis: z.boolean().default(true),
  /** Optional line appended to every caption, e.g. "Full video on YouTube: {channel}". */
  creditLine: z.string().max(200).default(""),
  extraInstructions: z.string().max(1000).default(""),
});

export const SettingsSchema = z.object({
  timezone: z
    .string()
    .default("UTC")
    .refine((tz) => isValidZone(tz), "Unknown time zone"),
  dailyLimit: z.number().int().min(0).max(25).default(3),
  slotMode: z.enum(["auto", "manual"]).default("auto"),
  manualSlots: z.array(z.string().regex(HHMM)).max(25).default(["09:00", "13:00", "19:00"]),
  minGapMinutes: z.number().int().min(15).max(720).default(90),
  prepareHorizonHours: z.number().int().min(1).max(72).default(24),
  paused: z.boolean().default(false),
  /** Publishing is blocked until the owner confirms they own / have rights to the content. */
  rightsConfirmed: z.boolean().default(false),
  shareToFeed: z.boolean().default(true),
  thumbOffsetMs: z.number().int().min(0).max(60_000).default(1000),
  branding: BrandingSchema.prefault({}),
  captions: CaptionSchema.prefault({}),
});

export type Settings = z.infer<typeof SettingsSchema>;
export type BrandingSettings = z.infer<typeof BrandingSchema>;
export type CaptionSettings = z.infer<typeof CaptionSchema>;

/** Partial update shape accepted by the API (nested objects are merged). */
export const SettingsPatchSchema = z.object({
  timezone: z.string().optional(),
  dailyLimit: z.number().int().min(0).max(25).optional(),
  slotMode: z.enum(["auto", "manual"]).optional(),
  manualSlots: z.array(z.string().regex(HHMM)).max(25).optional(),
  minGapMinutes: z.number().int().min(15).max(720).optional(),
  prepareHorizonHours: z.number().int().min(1).max(72).optional(),
  paused: z.boolean().optional(),
  rightsConfirmed: z.boolean().optional(),
  shareToFeed: z.boolean().optional(),
  thumbOffsetMs: z.number().int().min(0).max(60_000).optional(),
  branding: BrandingSchema.partial().optional(),
  captions: CaptionSchema.partial().optional(),
});

export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;

const KEY = "settings";

export function defaultSettings(): Settings {
  return SettingsSchema.parse({});
}

export async function getSettings(): Promise<Settings> {
  const stored = await getMeta<unknown>(KEY, {});
  const parsed = SettingsSchema.safeParse(stored ?? {});
  if (parsed.success) return parsed.data;
  // Stored data is invalid (e.g. after a schema change): keep valid parts, reset the rest.
  const base = defaultSettings();
  const raw = (stored ?? {}) as Record<string, unknown>;
  for (const key of Object.keys(base) as (keyof Settings)[]) {
    const single = SettingsSchema.shape[key].safeParse(raw[key]);
    if (single.success) (base as Record<string, unknown>)[key] = single.data;
  }
  return base;
}

export async function updateSettings(patch: SettingsPatch): Promise<Settings> {
  const current = await getSettings();
  const merged = {
    ...current,
    ...patch,
    branding: { ...current.branding, ...(patch.branding ?? {}) },
    captions: { ...current.captions, ...(patch.captions ?? {}) },
  };
  const next = SettingsSchema.parse(merged);
  next.manualSlots = [...new Set(next.manualSlots)].sort();
  await setMeta(KEY, next);
  return next;
}
