/** Dependency-free SVG charts (server components). */

export function LineChart({ points, height = 160, color = "#dd2a7b" }: { points: { label: string; value: number }[]; height?: number; color?: string }) {
  if (points.length < 2) {
    return <div className="flex h-32 items-center justify-center text-sm text-zinc-500">Needs at least 2 days of data.</div>;
  }
  const w = 600;
  const pad = 28;
  const values = points.map((p) => p.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const x = (i: number) => pad + (i * (w - pad * 2)) / (points.length - 1);
  const y = (v: number) => height - pad - ((v - min) / span) * (height - pad * 2);
  const d = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const area = `${d} L${x(points.length - 1)},${height - pad} L${x(0)},${height - pad} Z`;
  return (
    <svg viewBox={`0 0 ${w} ${height}`} className="w-full" role="img" aria-label="trend chart">
      <defs>
        <linearGradient id="lc-fill" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.25" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill="url(#lc-fill)" />
      <path d={d} fill="none" stroke={color} strokeWidth="2.5" strokeLinejoin="round" />
      <text x={pad} y={14} fontSize="11" fill="currentColor" opacity="0.6">{Math.round(max).toLocaleString("en-US")}</text>
      <text x={pad} y={height - 8} fontSize="11" fill="currentColor" opacity="0.6">{points[0].label}</text>
      <text x={w - pad} y={height - 8} fontSize="11" textAnchor="end" fill="currentColor" opacity="0.6">{points.at(-1)!.label}</text>
    </svg>
  );
}

export function HourBars({ scores, highlight = [] }: { scores: { hour: number; score: number; posts: number }[]; highlight?: number[] }) {
  const max = Math.max(...scores.map((s) => s.score), 0.0001);
  return (
    <div className="flex h-36 items-end gap-[3px]">
      {scores.map((s) => (
        <div key={s.hour} className="flex flex-1 flex-col items-center gap-1" title={`${s.hour}:00 · score ${s.score.toFixed(2)} · ${s.posts} post(s)`}>
          <div
            className={`w-full rounded-t ${highlight.includes(s.hour) ? "bg-gradient-to-t from-[#dd2a7b] to-[#f58529]" : "bg-zinc-300 dark:bg-zinc-700"}`}
            style={{ height: `${Math.max(4, (s.score / max) * 110)}px` }}
          />
          <span className="text-[9px] text-zinc-500">{s.hour}</span>
        </div>
      ))}
    </div>
  );
}

export function HBar({ value, max }: { value: number; max: number }) {
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
      <div className="h-full rounded-full bg-gradient-to-r from-[#f58529] to-[#dd2a7b]" style={{ width: `${max ? Math.max(2, (value / max) * 100) : 0}%` }} />
    </div>
  );
}
