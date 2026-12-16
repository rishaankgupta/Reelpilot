import { access, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Config } from "../config";
import { ffmpegPath, run } from "./tools";

/**
 * "First-level" editing only: the original video is never trimmed or re-cut.
 *  - placed on a 1080x1920 (9:16) canvas: blurred background, black bars, or crop
 *  - your watermark text (rendered with the bundled font) and/or logo on top,
 *    kept out of the areas Instagram covers with its own buttons and caption
 *  - re-encoded to Instagram's Reels spec: H.264 High, yuv420p, closed GOP, constant
 *    frame rate 24-60, AAC 48 kHz stereo 128 kbps, moov atom first, no edit lists, < 300 MB
 */

export const OUT_W = 1080;
export const OUT_H = 1920;
const MAX_BYTES = 300 * 1024 * 1024;
const SAFE = { top: 230, bottom: 440, side: 48, rightButtons: 150 };
export const FONTS_DIR = path.resolve("branding", "fonts");
const FONT_NAME = "Poppins";

export type ProbeInfo = { durationS: number; width: number; height: number; fps: number; hasAudio: boolean };

export async function probe(file: string): Promise<ProbeInfo> {
  const res = await run(await ffmpegPath(), ["-hide_banner", "-i", file], { timeoutMs: 60_000 });
  const text = res.stderr;
  const dur = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const video = text.split("\n").find((l) => /Stream #.*Video:/.test(l)) ?? "";
  const size = video.match(/,\s*(\d{2,5})x(\d{2,5})[\s,[]/);
  const fps = video.match(/,\s*(\d+(?:\.\d+)?)\s*fps/) ?? video.match(/,\s*(\d+(?:\.\d+)?)\s*tbr/);
  const rotate = text.match(/rotate\s*:\s*(-?\d+)/) ?? text.match(/rotation of (-?\d+(?:\.\d+)?) degrees/);
  if (!dur || !size) throw new Error("Could not read the video (unsupported or damaged file).");
  let width = Number(size[1]);
  let height = Number(size[2]);
  if (rotate && Math.abs(Number(rotate[1])) % 180 === 90) [width, height] = [height, width];
  return {
    durationS: Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3]),
    width,
    height,
    fps: fps ? Number(fps[1]) : 30,
    hasAudio: /Stream #.*Audio:/.test(text),
  };
}

function targetFps(src: number) {
  if (!Number.isFinite(src) || src <= 0) return 30;
  if (src > 60) return 60;
  if (src < 23) return 30;
  if (Math.abs(src - 29.97) < 0.05) return 30;
  if (Math.abs(src - 59.94) < 0.05) return 60;
  if (Math.abs(src - 23.976) < 0.05) return 24;
  return Math.round(src);
}

/** Escapes a path for use inside an ffmpeg filtergraph option value. */
function filterPath(p: string) {
  return p.replace(/[\\:'[\],;]/g, (c) => `\\${c}`);
}

function assColor(hexRgb: string, opacity: number) {
  const m = hexRgb.replace("#", "").match(/^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i) ?? ["", "ff", "ff", "ff"];
  const alpha = Math.round((1 - Math.min(1, Math.max(0, opacity))) * 255)
    .toString(16)
    .padStart(2, "0");
  return `&H${alpha}${m[3]}${m[2]}${m[1]}`.toUpperCase();
}

type Corner = { vertical: "top" | "bottom"; horizontal: "left" | "center" | "right" };

function corner(position: string): Corner {
  const [v, h] = position.split("-") as [Corner["vertical"], Corner["horizontal"]];
  return { vertical: v === "top" ? "top" : "bottom", horizontal: h === "left" || h === "right" ? h : "center" };
}

function textBlockHeight(wm: Config["watermark"]) {
  const pad = wm.background ? Math.round(wm.size * 0.32) : 0;
  return Math.round(wm.size * 1.3) + pad * 2;
}

/** Builds an .ass subtitle file that draws the watermark text for the whole video. */
function watermarkAss(wm: Config["watermark"], logoHeight: number): string {
  const c = corner(wm.position);
  const align = { bottom: { left: 1, center: 2, right: 3 }, top: { left: 7, center: 8, right: 9 } }[c.vertical][c.horizontal];
  const pad = wm.background ? Math.round(wm.size * 0.32) : 0;
  const marginL = SAFE.side + pad;
  const marginR = SAFE.side + pad + (c.vertical === "bottom" && c.horizontal === "right" ? SAFE.rightButtons : 0);
  const marginV = (c.vertical === "top" ? SAFE.top + (logoHeight ? logoHeight + 16 : 0) : SAFE.bottom) + pad;
  const text = wm.text.replace(/[{}\\]/g, "").replace(/\s+/g, " ").trim();
  const primary = assColor("#ffffff", wm.opacity);
  const box = assColor("#000000", wm.opacity * 0.45);
  const style = wm.background
    ? `Style: WM,${FONT_NAME},${wm.size},${primary},&H000000FF,${box},${box},-1,0,0,0,100,100,0,0,3,${pad},0,${align},${marginL},${marginR},${marginV},1`
    : `Style: WM,${FONT_NAME},${wm.size},${primary},&H000000FF,${assColor("#000000", wm.opacity * 0.8)},${assColor("#000000", wm.opacity * 0.5)},-1,0,0,0,100,100,0,0,1,2.5,1.5,${align},${marginL},${marginR},${marginV},1`;
  return [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${OUT_W}`,
    `PlayResY: ${OUT_H}`,
    "WrapStyle: 2",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    style,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    `Dialogue: 0,0:00:00.00,9:59:59.00,WM,,0,0,0,,${text}`,
    "",
  ].join("\n");
}

function canvasGraph(fit: Config["fit"], info: ProbeInfo, fps: number): string {
  const ratio = info.width / info.height;
  const nearVertical = Math.abs(ratio - OUT_W / OUT_H) / (OUT_W / OUT_H) < 0.02;
  const pre = `[0:v]fps=${fps},setsar=1`;
  if (nearVertical || fit === "crop") {
    const scale =
      fit === "crop" && !nearVertical
        ? `scale=${OUT_W}:${OUT_H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${OUT_W}:${OUT_H}`
        : `scale=${OUT_W}:${OUT_H}:flags=lanczos`;
    return `${pre},${scale},setsar=1[base]`;
  }
  if (fit === "pad") {
    return `${pre},scale=${OUT_W}:${OUT_H}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,pad=${OUT_W}:${OUT_H}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1[base]`;
  }
  return [
    `${pre},split=2[bgsrc][fgsrc]`,
    `[bgsrc]scale=270:480:force_original_aspect_ratio=increase,crop=270:480,boxblur=12:2,eq=brightness=-0.06,scale=${OUT_W}:${OUT_H},setsar=1[bg]`,
    `[fgsrc]scale=${OUT_W}:${OUT_H}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,setsar=1[fg]`,
    `[bg][fg]overlay=(W-w)/2:(H-h)/2[base]`,
  ].join(";");
}

/** Size of an image (pictures have no duration, so probe() does not apply). */
async function logoSize(file: string, width: number): Promise<{ w: number; h: number } | null> {
  const res = await run(await ffmpegPath(), ["-hide_banner", "-i", file], { timeoutMs: 30_000 }).catch(() => null);
  const line = res?.stderr.split("\n").find((l) => /Stream #.*Video:/.test(l)) ?? "";
  const m = line.match(/,\s*(\d{1,5})x(\d{1,5})[\s,[]/);
  if (!m || Number(m[1]) <= 0) return null;
  const w = Math.round(width / 2) * 2;
  return { w, h: Math.max(2, Math.round((Number(m[2]) * w) / Number(m[1]) / 2) * 2) };
}

export type BrandResult = { bytes: number; durationS: number; fps: number; seconds: number; source: ProbeInfo };

export async function brandVideo(inputPath: string, outputPath: string, workDirPath: string, cfg: Config): Promise<BrandResult> {
  const input = path.resolve(inputPath);
  const output = path.resolve(outputPath);
  const workDir = path.resolve(workDirPath);
  const info = await probe(input);
  if (info.durationS < 3) throw new Error(`The video is ${info.durationS.toFixed(1)} s long; Instagram Reels must be at least 3 seconds.`);
  if (info.durationS > 15 * 60) throw new Error("The video is longer than 15 minutes, the Reels maximum.");

  const fps = targetFps(info.fps);
  const wm = cfg.watermark;
  const inputs = ["-i", input];
  let graph = canvasGraph(cfg.fit, info, fps);
  let current = "[base]";
  let nextInput = 1;

  // Logo (optional): branding/logo.png or whatever reelpilot.yml points to.
  let logo: { w: number; h: number } | null = null;
  if (wm.logo) {
    const logoPath = path.resolve(wm.logo);
    if (
      await access(logoPath).then(
        () => true,
        () => false,
      )
    ) {
      logo = await logoSize(logoPath, wm.logo_width);
      if (logo) {
        inputs.push("-loop", "1", "-i", logoPath);
        const c = corner(wm.position);
        const x =
          c.horizontal === "left"
            ? SAFE.side
            : c.horizontal === "center"
              ? Math.round((OUT_W - logo.w) / 2)
              : OUT_W - SAFE.side - logo.w - (c.vertical === "bottom" ? SAFE.rightButtons : 0);
        const below = wm.text.trim() ? textBlockHeight(wm) + 16 : 0;
        const y = c.vertical === "top" ? SAFE.top : OUT_H - SAFE.bottom - below - logo.h;
        graph += `;[${nextInput}:v]scale=${logo.w}:${logo.h},format=rgba,colorchannelmixer=aa=${wm.opacity.toFixed(2)}[logo];${current}[logo]overlay=${x}:${y}:shortest=1:format=auto[withlogo]`;
        current = "[withlogo]";
        nextInput++;
      }
    }
  }

  // Watermark text, drawn with libass using the font shipped in branding/fonts.
  if (wm.text.trim()) {
    const ass = path.join(workDir, "watermark.ass");
    await writeFile(ass, watermarkAss(wm, logo && corner(wm.position).vertical === "top" ? logo.h : 0));
    graph += `;${current}ass=filename=${filterPath(ass)}:fontsdir=${filterPath(FONTS_DIR)}[withtext]`;
    current = "[withtext]";
  }
  graph += `;${current}format=yuv420p[vout]`;

  let audioMap: string[];
  if (info.hasAudio) {
    audioMap = ["-map", "0:a:0"];
  } else {
    inputs.push("-f", "lavfi", "-t", info.durationS.toFixed(3), "-i", "anullsrc=r=48000:cl=stereo");
    audioMap = ["-map", `${nextInput}:a:0`];
  }

  const maxKbps = Math.max(2500, Math.min(10_000, Math.floor((MAX_BYTES * 0.85 * 8) / info.durationS / 1000) - 160));
  const args = [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    ...inputs,
    "-filter_complex",
    graph,
    "-map",
    "[vout]",
    ...audioMap,
    "-c:v",
    "libx264",
    "-preset",
    process.env.REELPILOT_X264_PRESET || "veryfast",
    "-crf",
    "20",
    "-maxrate",
    `${maxKbps}k`,
    "-bufsize",
    `${maxKbps * 2}k`,
    "-profile:v",
    "high",
    "-level:v",
    "4.2",
    "-pix_fmt",
    "yuv420p",
    "-r",
    String(fps),
    "-fps_mode",
    "cfr",
    "-g",
    String(fps * 2),
    "-keyint_min",
    String(fps),
    "-sc_threshold",
    "0",
    "-flags",
    "+cgop",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-ar",
    "48000",
    "-ac",
    "2",
    "-map_metadata",
    "-1",
    "-movflags",
    "+faststart",
    "-use_editlist",
    "0",
    "-t",
    info.durationS.toFixed(3),
    output,
  ];
  const started = Date.now();
  const res = await run(await ffmpegPath(), args, { cwd: workDir, timeoutMs: 40 * 60_000 });
  if (res.code !== 0) throw new Error(`Video processing failed: ${res.stderr.slice(-500)}`);
  const s = await stat(output);
  if (s.size > MAX_BYTES) throw new Error("The processed video is larger than Instagram's 300 MB limit.");
  return { bytes: s.size, durationS: info.durationS, fps, seconds: Math.round((Date.now() - started) / 1000), source: info };
}
