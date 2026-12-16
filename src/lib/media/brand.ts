import { stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { ffmpegFilters, ffmpegPath, run } from "./tools";

/**
 * "First-level" editing only: the original video is never trimmed or re-cut.
 *  - placed on a 1080x1920 (9:16) canvas (blurred background / black bars / crop)
 *  - your branding overlay (transparent PNG made in the dashboard) on top
 *  - re-encoded to Instagram's Reels spec: H.264 High, yuv420p, closed GOP, CFR 24-60 fps,
 *    AAC 48 kHz stereo 128 kbps, moov atom first, no edit lists, < 300 MB.
 */

export const OUT_W = 1080;
export const OUT_H = 1920;
const MAX_BYTES = 300 * 1024 * 1024;

export type ProbeInfo = { durationS: number; width: number; height: number; fps: number; hasAudio: boolean };

export async function probe(file: string): Promise<ProbeInfo> {
  const res = await run(await ffmpegPath(), ["-hide_banner", "-i", file], { timeoutMs: 60_000 });
  const text = res.stderr;
  const dur = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const video = text.split("\n").find((l) => /Stream #.*Video:/.test(l)) ?? "";
  const size = video.match(/,\s*(\d{2,5})x(\d{2,5})[\s,[]/);
  const fps = video.match(/,\s*(\d+(?:\.\d+)?)\s*fps/) ?? video.match(/,\s*(\d+(?:\.\d+)?)\s*tbr/);
  const rotate = text.match(/rotate\s*:\s*(-?\d+)/) ?? text.match(/rotation of (-?\d+(?:\.\d+)?) degrees/);
  if (!dur || !size) throw new Error("Could not read the video (unsupported or corrupt file).");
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

export type BrandOptions = {
  overlayPngDataUrl: string | null;
  fit: "blur" | "pad" | "crop";
  loudnorm: boolean;
  brandingEnabled: boolean;
};

function targetFps(src: number) {
  if (!Number.isFinite(src) || src <= 0) return 30;
  if (src > 60) return 60;
  if (src < 23) return 30;
  if (Math.abs(src - 29.97) < 0.05) return 30;
  if (Math.abs(src - 59.94) < 0.05) return 60;
  if (Math.abs(src - 23.976) < 0.05) return 24;
  return Math.round(src);
}

/** Writes the overlay PNG from a data URL; returns null if none/invalid. */
async function writeOverlay(dataUrl: string | null, workDir: string): Promise<string | null> {
  if (!dataUrl) return null;
  const m = dataUrl.match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return null;
  const buf = Buffer.from(m[1], "base64");
  // PNG signature check.
  if (buf.length < 100 || buf.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") return null;
  const file = path.join(workDir, "overlay.png");
  await writeFile(file, buf);
  return file;
}

function canvasGraph(fit: BrandOptions["fit"], info: ProbeInfo, fps: number): string {
  const ratio = info.width / info.height;
  const target = OUT_W / OUT_H;
  const nearVertical = Math.abs(ratio - target) / target < 0.02;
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
  // Blurred background: blur a small copy (fast), scale it up, put the sharp video on top.
  return [
    `${pre},split=2[bgsrc][fgsrc]`,
    `[bgsrc]scale=270:480:force_original_aspect_ratio=increase,crop=270:480,boxblur=12:2,eq=brightness=-0.06,scale=${OUT_W}:${OUT_H},setsar=1[bg]`,
    `[fgsrc]scale=${OUT_W}:${OUT_H}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,setsar=1[fg]`,
    `[bg][fg]overlay=(W-w)/2:(H-h)/2[base]`,
  ].join(";");
}

export async function brandVideo(inputPath: string, outputPath: string, workDirPath: string, opts: BrandOptions) {
  const input = path.resolve(inputPath);
  const output = path.resolve(outputPath);
  const workDir = path.resolve(workDirPath);
  const info = await probe(input);
  if (info.durationS < 3) throw new Error(`Video is ${info.durationS.toFixed(1)}s long; Instagram Reels need at least 3 seconds.`);
  if (info.durationS > 15 * 60) throw new Error("Video is longer than 15 minutes, the Reels maximum.");

  const fps = targetFps(info.fps);
  const overlay = opts.brandingEnabled ? await writeOverlay(opts.overlayPngDataUrl, workDir) : null;
  const filters = await ffmpegFilters();

  const inputs = ["-i", input];
  let graph = canvasGraph(opts.fit, info, fps);
  let videoOut = "[base]";
  if (overlay) {
    inputs.push("-i", overlay);
    graph += `;[1:v]format=rgba,scale=${OUT_W}:${OUT_H}[ov];[base][ov]overlay=0:0:format=auto[branded]`;
    videoOut = "[branded]";
  }
  graph += `;${videoOut}format=yuv420p[vout]`;

  let audioMap: string[];
  if (info.hasAudio) {
    audioMap = ["-map", "0:a:0"];
  } else {
    // Some players dislike silent-less reels; add a real silent track.
    inputs.push("-f", "lavfi", "-t", info.durationS.toFixed(3), "-i", "anullsrc=r=48000:cl=stereo");
    audioMap = ["-map", `${overlay ? 2 : 1}:a:0`];
  }

  // Keep the file well under 300 MB even for long videos.
  const maxKbps = Math.max(2500, Math.min(10_000, Math.floor(((MAX_BYTES * 0.85 * 8) / info.durationS) / 1000) - 160));
  const audioFilters = opts.loudnorm && filters.has("loudnorm") ? ["-af", "loudnorm=I=-14:TP=-1.5:LRA=11"] : [];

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
    ...audioFilters,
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
  if (res.code !== 0) throw new Error(`ffmpeg failed: ${res.stderr.slice(-600)}`);
  const s = await stat(output);
  if (s.size > MAX_BYTES) throw new Error("Processed video is larger than Instagram's 300 MB limit.");
  return {
    bytes: s.size,
    durationS: info.durationS,
    source: info,
    fps,
    seconds: Math.round((Date.now() - started) / 1000),
  };
}
