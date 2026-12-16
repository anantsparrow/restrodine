"use client";
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { createPortal } from "react-dom";
import { IconClose, IconDots } from "./icons";

/* ---------- Buttons: 32px default, 28px small. Secondary = white with border + hairline shadow. */
type Variant = "primary" | "secondary" | "danger" | "ghost";
const variants: Record<Variant, string> = {
  primary: "bg-brand text-brand-ink hover:bg-brand-hover shadow-control",
  secondary: "bg-bg text-ink ring-1 ring-inset ring-line-strong hover:bg-subtle shadow-control",
  danger: "bg-bg text-bad ring-1 ring-inset ring-line-strong hover:bg-bad-soft shadow-control",
  ghost: "text-muted hover:bg-hover hover:text-heading",
};
export function Button({
  variant = "secondary",
  size = "md",
  busy,
  className = "",
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm" | "md" | "lg"; busy?: boolean }) {
  const s = { sm: "h-7 px-2.5 text-[13px]", md: "h-8 px-3 text-sm", lg: "h-10 px-4 text-sm" }[size];
  return (
    <button
      {...rest}
      disabled={rest.disabled || busy}
      className={`inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${s} ${variants[variant]} ${className}`}
    >
      {busy && <span className="h-3 w-3 animate-spin rounded-full border-[1.5px] border-current border-t-transparent" aria-hidden="true" />}
      {children}
    </button>
  );
}

/* ---------- Form controls: 32px, hairline border, brand focus ring. */
const control = "rounded-md bg-bg text-sm text-heading ring-1 ring-inset ring-line-strong placeholder:text-faint shadow-control focus:outline-none focus:ring-2 focus:ring-brand disabled:bg-subtle disabled:text-muted";
export function Input({ className = "", invalid, ...rest }: InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }) {
  return <input {...rest} aria-invalid={invalid || undefined} className={`h-8 w-full px-2.5 ${control} ${invalid ? "ring-bad" : ""} ${className}`} />;
}
export function Textarea({ className = "", ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...rest} className={`w-full px-2.5 py-1.5 ${control} ${className}`} />;
}
/** Native select (keeps the OS option list and keyboard behaviour) with our own chevron instead of the browser arrow. */
export function Select({ className = "", children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  const width = /\bw-|\bmax-w-|\bmin-w-/.test(className) ? "" : "w-full";
  return (
    <span className={`relative inline-flex ${width} ${className}`}>
      <select {...rest} className={`h-8 w-full cursor-pointer appearance-none truncate pl-2.5 pr-8 ${control} disabled:cursor-not-allowed`}>
        {children}
      </select>
      <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="pointer-events-none absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 text-faint">
        <path d="m4.5 6.5 3.5 3.5 3.5-3.5" />
      </svg>
    </span>
  );
}
export function Field({ id, label, hint, error, children }: { id: string; label: string; hint?: ReactNode; error?: string | null; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-[13px] font-semibold text-heading">{label}</label>
      {children}
      {error ? <p className="mt-1.5 text-[13px] text-bad">{error}</p> : hint ? <p className="mt-1.5 text-[13px] text-muted">{hint}</p> : null}
    </div>
  );
}

/* ---------- Status badge */
type Tone = "ok" | "bad" | "warn" | "neutral" | "brand";
const tones: Record<Tone, string> = {
  ok: "bg-ok-soft text-ok",
  bad: "bg-bad-soft text-bad",
  warn: "bg-warn-soft text-warn",
  neutral: "bg-neutral-soft text-muted",
  brand: "bg-brand-soft text-brand",
};
export function Badge({ tone = "neutral", children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return <span title={title} className={`inline-flex h-5 items-center whitespace-nowrap rounded px-1.5 text-xs font-medium ${tones[tone]}`}>{children}</span>;
}

/* ---------- Page structure */
export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-8 flex flex-wrap items-start justify-between gap-4 max-lg:app:mb-5 max-lg:app:gap-3">
      <div className="min-w-0">
        <h1 className="text-[28px] font-bold leading-9 tracking-[-0.01em] rd-page-title max-lg:app:text-[22px] max-lg:app:leading-7">{title}</h1>
        {description && <p className="mt-1 text-sm text-muted">{description}</p>}
      </div>
      {actions && <div className="flex items-center gap-2 pt-1 max-lg:app:w-full max-lg:app:flex-wrap max-lg:app:pt-0">{actions}</div>}
    </div>
  );
}
export function Section({ title, actions, children, className = "" }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`min-w-0 ${className}`}>
      {(title || actions) && (
        <div className="mb-3 flex min-h-8 items-center justify-between gap-3">
          <h2 className="text-base font-semibold">{title}</h2>
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

/** Horizontal row of figures separated by hairlines; labels share the page's left edge. */
export function StatRow({ items }: { items: { label: string; value: ReactNode; sub?: ReactNode }[] }) {
  return (
    <dl className="grid grid-cols-2 border-y border-line sm:flex">
      {items.map((it, i) => (
        <div key={it.label} className={`min-w-0 py-4 sm:flex-1 ${i > 0 ? "sm:border-l sm:border-line sm:pl-6" : ""} ${i % 2 === 1 ? "border-l border-line pl-4 sm:pl-6" : ""} ${i > 1 ? "border-t border-line sm:border-t-0" : ""}`}>
          <dt className="text-[13px] text-muted">{it.label}</dt>
          <dd className="num mt-1 truncate text-xl font-semibold text-heading">{it.value}</dd>
          {it.sub && <dd className="mt-0.5 text-[13px]">{it.sub}</dd>}
        </div>
      ))}
    </dl>
  );
}

export function Banner({ tone = "neutral", children, onClose }: { tone?: "neutral" | "ok" | "bad" | "warn"; children: ReactNode; onClose?: () => void }) {
  const t = { neutral: "bg-subtle text-ink ring-line", ok: "bg-ok-soft text-ok ring-ok/20", bad: "bg-bad-soft text-bad ring-bad/20", warn: "bg-warn-soft text-warn ring-warn/20" }[tone];
  return (
    <div role={tone === "bad" ? "alert" : "status"} className={`flex items-start gap-3 rounded-md px-3.5 py-2.5 text-sm ring-1 ring-inset ${t}`}>
      <div className="min-w-0 flex-1">{children}</div>
      {onClose && (
        <button type="button" onClick={onClose} className="-mr-1 rounded p-0.5 opacity-70 hover:opacity-100" aria-label="Dismiss">
          <IconClose />
        </button>
      )}
    </div>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="border-b border-line py-12 text-center">
      <p className="font-medium text-heading">{title}</p>
      {children && <p className="mx-auto mt-1 max-w-sm text-sm text-muted">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <div className={`animate-pulse rounded bg-neutral-soft ${className}`} />;
}

export function SkeletonRows({ cols, rows = 5 }: { cols: number; rows?: number }) {
  return (
    <>
      {Array.from({ length: rows }).map((_, r) => (
        <tr key={r}>
          {Array.from({ length: cols }).map((__, c) => (
            <td key={c}><Skeleton className="h-3.5 w-3/4" /></td>
          ))}
        </tr>
      ))}
    </>
  );
}

/* ---------- Overlays */
function useEscape(open: boolean, onClose: () => void) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, onClose]);
}

export function Dialog({ open, onClose, title, children, footer, width = 480 }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; width?: number }) {
  useEscape(open, onClose);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-[rgb(26_31_54/0.32)] px-4 pt-[10vh] pb-8" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title} className="flex max-h-[calc(90dvh-2rem)] w-full flex-col rounded-lg bg-bg shadow-pop" style={{ maxWidth: width }}>
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-line px-5">
          <h2 className="text-base font-semibold">{title}</h2>
          <button type="button" onClick={onClose} className="rounded p-1 text-muted hover:bg-hover hover:text-heading" aria-label="Close"><IconClose /></button>
        </div>
        <div className="min-h-0 overflow-y-auto px-5 py-5">{children}</div>
        {footer && <div className="flex shrink-0 justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}

export function Drawer({ open, onClose, title, children, width = 440 }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; width?: number }) {
  useEscape(open, onClose);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside role="dialog" aria-modal="true" className="absolute inset-y-0 right-0 flex w-full flex-col bg-bg shadow-pop" style={{ maxWidth: width }}>
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-line px-5">
          <h2 className="min-w-0 truncate text-base font-semibold">{title}</h2>
          <button type="button" onClick={onClose} className="rounded p-1 text-muted hover:bg-hover hover:text-heading" aria-label="Close"><IconClose /></button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-5">{children}</div>
      </aside>
    </div>
  );
}

export function Menu({ items, label = "More actions" }: { items: { label: string; onSelect: () => void; danger?: boolean }[]; label?: string }) {
  // The list is drawn in a portal with fixed positioning: inside a scrolling table (overflow-x-auto) an absolute
  // list was clipped, and the browser scrolled the table to reveal it, which hid the header row. It follows the
  // button when the page scrolls and closes once the button is off screen.
  const [pos, setPos] = useState<{ top?: number; bottom?: number; right: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null), list = useRef<HTMLDivElement>(null);
  const open = pos !== null;
  // Below the button, or above it when there is no room below. Null once the button is off screen.
  function place() {
    const r = btn.current?.getBoundingClientRect();
    if (!r || r.bottom < 0 || r.top > window.innerHeight) return null;
    const need = items.length * 34 + 12, right = window.innerWidth - r.right;
    return window.innerHeight - r.bottom < need + 8 && r.top > need + 8 ? { bottom: window.innerHeight - r.top + 4, right } : { top: r.bottom + 4, right };
  }
  function toggle() { setPos(open ? null : place()); }
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { const t = e.target as Node; if (!btn.current?.contains(t) && !list.current?.contains(t)) setPos(null); };
    const follow = () => setPos(place());
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setPos(null); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    window.addEventListener("scroll", follow, true);
    window.addEventListener("resize", follow);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); window.removeEventListener("scroll", follow, true); window.removeEventListener("resize", follow); };
  }, [open]);
  return (
    <div className="relative inline-block">
      <button ref={btn} type="button" aria-label={label} aria-expanded={open} aria-haspopup="menu" onClick={toggle} className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-heading">
        <IconDots />
      </button>
      {open && createPortal(
        <div ref={list} role="menu" style={{ position: "fixed", top: pos.top, bottom: pos.bottom, right: pos.right }} className="z-50 min-w-[168px] rounded-md bg-bg py-1 text-left shadow-pop">
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              onClick={() => { setPos(null); it.onSelect(); }}
              className={`block w-full px-3 py-1.5 text-left text-sm hover:bg-hover ${it.danger ? "text-bad" : "text-ink"}`}
            >
              {it.label}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
}

/** Two-option or multi-option segmented control. */
export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[]; label: string }) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-md bg-subtle p-0.5 ring-1 ring-inset ring-line">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={`h-7 rounded-[5px] px-3 text-[13px] font-medium ${value === o.value ? "bg-bg text-heading shadow-control ring-1 ring-line" : "text-muted hover:text-heading"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** On/off switch. 36x20, brand when on. */
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${checked ? "bg-brand" : "bg-line-strong"}`}
    >
      <span className={`inline-block size-4 rounded-full bg-white shadow-control transition-transform ${checked ? "translate-x-[18px]" : "translate-x-0.5"}`} />
    </button>
  );
}

/* ---------- Cards: white on the light-grey app background, hairline border, faint shadow. */
export function Card({ title, description, actions, children, className = "", flush = false }: { title?: ReactNode; description?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; flush?: boolean }) {
  return (
    <section className={`min-w-0 overflow-hidden rounded-[10px] bg-bg shadow-card ring-1 ring-line ${className}`}>
      {(title || actions) && (
        <header className="flex min-h-[52px] items-center justify-between gap-3 border-b border-line px-5 py-3 max-lg:app:flex-wrap max-lg:app:px-4">
          <div className="min-w-0 max-lg:app:min-w-[60%] max-lg:app:flex-1">
            <h2 className="text-sm font-semibold text-heading">{title}</h2>
            {description && <p className="mt-0.5 text-[13px] text-muted">{description}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2 max-lg:app:w-full max-lg:app:shrink max-lg:app:flex-wrap max-lg:app:[&>*]:flex-wrap">{actions}</div>}
        </header>
      )}
      <div className={flush ? "" : "p-5"}>{children}</div>
    </section>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded border border-line-strong bg-bg px-1 font-sans text-[11px] font-medium text-muted">{children}</kbd>;
}

/** Change vs the previous period. Up is good or bad depending on the metric. */
export function Delta({ current, previous, upIsGood = true }: { current: number; previous: number; upIsGood?: boolean }) {
  if (previous === 0 && current === 0) return <span className="text-[13px] text-faint">No change</span>;
  if (previous === 0) return <span className="text-[13px] text-faint">New this period</span>;
  const pct = ((current - previous) / previous) * 100;
  const good = pct === 0 ? null : (pct > 0) === upIsGood;
  const cls = good === null ? "text-muted" : good ? "text-ok" : "text-bad";
  return (
    <span className={`num text-[13px] font-medium ${cls}`}>
      {pct > 0 ? "+" : ""}{Math.abs(pct) >= 1000 ? ">999" : pct.toFixed(1)}%
      <span className="ml-1 font-normal text-faint">vs previous</span>
    </span>
  );
}
