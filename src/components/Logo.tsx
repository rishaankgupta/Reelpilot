export function Logo({ size = 40 }: { size?: number }) {
  return (
    <div
      className="flex items-center justify-center rounded-xl bg-gradient-to-br from-[#f58529] via-[#dd2a7b] to-[#8134af] text-white shadow"
      style={{ width: size, height: size }}
    >
      <svg viewBox="0 0 24 24" style={{ width: size / 2, height: size / 2 }} fill="currentColor" aria-hidden>
        <path d="M8 5.5v13a1 1 0 0 0 1.53.85l10.4-6.5a1 1 0 0 0 0-1.7L9.53 4.65A1 1 0 0 0 8 5.5Z" />
      </svg>
    </div>
  );
}
