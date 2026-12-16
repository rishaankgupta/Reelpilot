"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./client-api";

const W = 1080;
const H = 1920;
// Areas covered by Instagram's Reels UI (header, caption/buttons, right-side action icons).
const SAFE = { top: 230, bottom: 440, side: 48, rightButtons: 150 };

type Pos = `${"top" | "middle" | "bottom"}-${"left" | "center" | "right"}`;

export type EditorState = {
  text: string;
  fontSize: number;
  bold: boolean;
  textColor: string;
  pill: boolean;
  pillColor: string;
  pillOpacity: number;
  position: Pos;
  opacity: number;
  logo: string | null;
  logoSize: number;
};

const DEFAULTS: EditorState = {
  text: "@yourhandle",
  fontSize: 44,
  bold: true,
  textColor: "#ffffff",
  pill: true,
  pillColor: "#000000",
  pillOpacity: 0.35,
  position: "top-left",
  opacity: 0.9,
  logo: null,
  logoSize: 90,
};

function hexToRgba(hex: string, a: number) {
  const m = hex.replace("#", "").match(/^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) return `rgba(0,0,0,${a})`;
  return `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${a})`;
}

function draw(canvas: HTMLCanvasElement, st: EditorState, logo: HTMLImageElement | null) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, W, H);
  const family = getComputedStyle(document.body).fontFamily || "sans-serif";
  ctx.font = `${st.bold ? 800 : 500} ${st.fontSize}px ${family}`;
  const text = st.text.trim();
  const tw = text ? ctx.measureText(text).width : 0;
  const logoW = logo ? st.logoSize : 0;
  const logoH = logo ? st.logoSize * (logo.naturalHeight / Math.max(1, logo.naturalWidth)) : 0;
  if (!text && !logo) return;
  const gap = logo && text ? 18 : 0;
  const padX = st.pill ? 26 : 0;
  const padY = st.pill ? 16 : 0;
  const contentH = Math.max(text ? st.fontSize * 1.3 : 0, logoH);
  const boxW = padX * 2 + logoW + gap + tw;
  const boxH = padY * 2 + contentH;
  const [row, col] = st.position.split("-") as ["top" | "middle" | "bottom", "left" | "center" | "right"];
  const x = col === "left" ? SAFE.side : col === "center" ? (W - boxW) / 2 : W - SAFE.side - boxW - (row === "top" ? 0 : SAFE.rightButtons);
  const y = row === "top" ? SAFE.top : row === "middle" ? (H - boxH) / 2 : H - SAFE.bottom - boxH;

  ctx.save();
  ctx.globalAlpha = st.opacity;
  if (st.pill) {
    ctx.fillStyle = hexToRgba(st.pillColor, st.pillOpacity);
    ctx.beginPath();
    ctx.roundRect(x, y, boxW, boxH, Math.min(boxH / 2, 40));
    ctx.fill();
  }
  if (logo) ctx.drawImage(logo, x + padX, y + (boxH - logoH) / 2, logoW, logoH);
  if (text) {
    ctx.fillStyle = st.textColor;
    ctx.textBaseline = "middle";
    if (!st.pill) {
      ctx.shadowColor = "rgba(0,0,0,0.55)";
      ctx.shadowBlur = 10;
      ctx.shadowOffsetY = 2;
    }
    ctx.fillText(text, x + padX + logoW + gap, y + boxH / 2 + 1);
  }
  ctx.restore();
}

async function shrinkLogo(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("Could not read that image"));
      i.src = url;
    });
    const scale = Math.min(1, 400 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * scale);
    c.height = Math.round(img.naturalHeight * scale);
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/png");
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function BrandingEditor({
  initialEditor,
  enabled: initialEnabled,
  fit: initialFit,
  loudnorm: initialLoud,
  hasOverlay,
  sampleImage,
}: {
  initialEditor: Partial<EditorState>;
  enabled: boolean;
  fit: "blur" | "pad" | "crop";
  loudnorm: boolean;
  hasOverlay: boolean;
  sampleImage: string | null;
}) {
  const router = useRouter();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [st, setSt] = useState<EditorState>({ ...DEFAULTS, ...initialEditor });
  const [logoImg, setLogoImg] = useState<HTMLImageElement | null>(null);
  const [enabled, setEnabled] = useState(initialEnabled);
  const [fit, setFit] = useState(initialFit);
  const [loudnorm, setLoudnorm] = useState(initialLoud);
  const [showUi, setShowUi] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const set = <K extends keyof EditorState>(k: K, v: EditorState[K]) => setSt((p) => ({ ...p, [k]: v }));

  // Decode the saved/uploaded logo; state is only set from the image's load callback.
  useEffect(() => {
    if (!st.logo) return;
    const i = new Image();
    i.onload = () => setLogoImg(i);
    i.src = st.logo;
  }, [st.logo]);

  const redraw = useCallback(() => {
    if (canvas.current) draw(canvas.current, st, st.logo ? logoImg : null);
  }, [st, logoImg]);

  useEffect(() => {
    redraw();
    document.fonts?.ready.then(redraw).catch(() => {});
  }, [redraw]);

  async function save(remove = false) {
    setBusy(true);
    setMsg(null);
    try {
      redraw();
      const overlayPng = remove || (!st.text.trim() && !st.logo) ? null : canvas.current!.toDataURL("image/png");
      await api("/api/settings", { method: "PUT", body: { branding: { overlayPng, editor: st, enabled, fit, loudnorm } } });
      setMsg({ ok: true, text: remove ? "Watermark removed" : "Branding saved — used for every reel prepared from now on." });
      router.refresh();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "Failed" });
    } finally {
      setBusy(false);
    }
  }

  const positions: Pos[] = ["top-left", "top-center", "top-right", "middle-left", "middle-center", "middle-right", "bottom-left", "bottom-center", "bottom-right"];

  return (
    <div className="grid gap-6 md:grid-cols-[280px_1fr]">
      <div>
        <div
          className="relative mx-auto aspect-[9/16] w-[270px] overflow-hidden rounded-2xl border border-zinc-300 bg-cover bg-center shadow-inner dark:border-zinc-700"
          style={{
            backgroundImage: sampleImage ? `url(${sampleImage})` : "linear-gradient(160deg,#334155,#0f172a 60%,#4c1d95)",
          }}
        >
          <canvas ref={canvas} width={W} height={H} className="absolute inset-0 h-full w-full" data-testid="brand-canvas" />
          {showUi ? (
            <div className="pointer-events-none absolute inset-0 text-white">
              <div className="absolute left-3 top-3 text-sm font-bold drop-shadow">Reels</div>
              <div className="absolute bottom-24 right-2.5 flex flex-col items-center gap-3 opacity-90">
                {[0, 1, 2, 3].map((i) => (
                  <span key={i} className="h-4 w-4 rounded-full border-2 border-white/90 shadow" />
                ))}
              </div>
              <div className="absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-black/60 to-transparent p-3 text-[10px] leading-tight">
                <div className="font-semibold">your_account · Follow</div>
                <div className="opacity-80">Caption appears here…</div>
              </div>
            </div>
          ) : null}
        </div>
        <label className="mt-2 flex items-center justify-center gap-2 text-xs text-zinc-500">
          <input type="checkbox" checked={showUi} onChange={(e) => setShowUi(e.target.checked)} /> show Instagram UI (preview only)
        </label>
      </div>

      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="label">Watermark text</label>
            <input className="input" value={st.text} maxLength={60} onChange={(e) => set("text", e.target.value)} placeholder="@yourhandle (leave empty for logo only)" />
          </div>
          <div>
            <label className="label">Text size: {st.fontSize}px</label>
            <input type="range" min={24} max={96} value={st.fontSize} onChange={(e) => set("fontSize", Number(e.target.value))} className="w-full accent-pink-600" />
          </div>
          <div>
            <label className="label">Opacity: {Math.round(st.opacity * 100)}%</label>
            <input type="range" min={0.2} max={1} step={0.05} value={st.opacity} onChange={(e) => set("opacity", Number(e.target.value))} className="w-full accent-pink-600" />
          </div>
          <div className="flex items-end gap-3">
            <div>
              <label className="label">Text color</label>
              <input type="color" value={st.textColor} onChange={(e) => set("textColor", e.target.value)} className="h-9 w-14 rounded" />
            </div>
            <label className="mb-2 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={st.bold} onChange={(e) => set("bold", e.target.checked)} /> Bold
            </label>
          </div>
          <div className="flex items-end gap-3">
            <label className="mb-2 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={st.pill} onChange={(e) => set("pill", e.target.checked)} /> Background pill
            </label>
            {st.pill ? (
              <>
                <input type="color" value={st.pillColor} onChange={(e) => set("pillColor", e.target.value)} className="h-9 w-14 rounded" />
                <input type="range" min={0.1} max={1} step={0.05} value={st.pillOpacity} onChange={(e) => set("pillOpacity", Number(e.target.value))} className="w-24 accent-pink-600" title="pill opacity" />
              </>
            ) : null}
          </div>
          <div>
            <label className="label">Logo (PNG with transparency works best)</label>
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="block w-full text-xs"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                try {
                  set("logo", await shrinkLogo(f));
                } catch (err) {
                  setMsg({ ok: false, text: err instanceof Error ? err.message : "Bad image" });
                }
              }}
            />
            {st.logo ? (
              <button type="button" className="mt-1 text-xs text-red-600 underline" onClick={() => set("logo", null)}>
                remove logo
              </button>
            ) : null}
          </div>
          {st.logo ? (
            <div>
              <label className="label">Logo size: {st.logoSize}px</label>
              <input type="range" min={40} max={300} value={st.logoSize} onChange={(e) => set("logoSize", Number(e.target.value))} className="w-full accent-pink-600" />
            </div>
          ) : null}
        </div>

        <div>
          <label className="label">Position (kept inside Instagram&apos;s safe area)</label>
          <div className="grid w-44 grid-cols-3 gap-1">
            {positions.map((p) => (
              <button
                key={p}
                type="button"
                title={p}
                onClick={() => set("position", p)}
                className={`flex h-9 items-center justify-center rounded-lg border ${st.position === p ? "border-pink-600 bg-pink-600" : "border-zinc-300 dark:border-zinc-700"}`}
              >
                <span className={`h-2 w-2 rounded-full ${st.position === p ? "bg-white" : "bg-zinc-400"}`} />
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label">Non-vertical videos</label>
            <select className="input" value={fit} onChange={(e) => setFit(e.target.value as "blur" | "pad" | "crop")}>
              <option value="blur">Fit on blurred background (nothing cut)</option>
              <option value="pad">Fit with black bars (nothing cut)</option>
              <option value="crop">Crop to fill 9:16 (cuts the sides)</option>
            </select>
          </div>
          <div className="space-y-2 pt-5">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Apply branding overlay
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={loudnorm} onChange={(e) => setLoudnorm(e.target.checked)} /> Normalize loudness (-14 LUFS)
            </label>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button className="btn-primary" disabled={busy} onClick={() => save(false)} type="button">
            {busy ? "Saving…" : "Save branding"}
          </button>
          {hasOverlay ? (
            <button className="btn" disabled={busy} onClick={() => save(true)} type="button">
              Remove watermark
            </button>
          ) : null}
          {msg ? <span className={`text-sm ${msg.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-600"}`}>{msg.text}</span> : null}
        </div>
        <p className="text-xs text-zinc-500">
          The video itself is never trimmed or re-cut. ReelPilot only places it on a 1080×1920 canvas, adds this overlay and re-encodes it to Instagram&apos;s spec.
        </p>
      </div>
    </div>
  );
}
