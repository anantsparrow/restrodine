/** Mark: a serving cloche on a plate, drawn on a rounded square in the brand colour. */
export function Mark({ size = 24, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className={`shrink-0 ${className}`}>
      <rect width="24" height="24" rx="6" fill="var(--brand)" />
      <path d="M6 15.5a6 6 0 0 1 12 0Z" fill="var(--brand-ink)" />
      <circle cx="12" cy="8.4" r="1.1" fill="var(--brand-ink)" />
      <rect x="4.5" y="16.6" width="15" height="1.6" rx=".8" fill="var(--brand-ink)" />
    </svg>
  );
}

export function Logo({ size = 24, className = "" }: { size?: number; className?: string }) {
  return (
    <span className={`flex items-center gap-2 ${className}`}>
      <Mark size={size} />
      <span className="font-semibold tracking-[-0.02em] text-heading" style={{ fontSize: Math.round(size * 0.68) }}>Restrodine</span>
    </span>
  );
}
