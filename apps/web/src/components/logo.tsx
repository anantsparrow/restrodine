/** Restrodine's logo colour. The mark keeps it everywhere, whatever the app's theme. */
export const LOGO_COLOR = "#3b3a8f";

/** Mark: a cup seen from above, with its handle, on a rounded square. */
export function Mark({ size = 24, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className={`shrink-0 ${className}`}>
      <rect width="64" height="64" rx="16" fill={LOGO_COLOR} />
      <circle cx="30" cy="32" r="19" fill="none" stroke="#fff" strokeWidth="3" />
      <circle cx="30" cy="32" r="11" fill="#fff" />
      <path d="M41 32h9a5 5 0 0 1 0 10h-3" stroke="#fff" strokeWidth="4.5" strokeLinecap="round" fill="none" />
      <path d="M26 30c2-3 6-3 8 0" stroke={LOGO_COLOR} strokeWidth="2.2" strokeLinecap="round" fill="none" />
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
