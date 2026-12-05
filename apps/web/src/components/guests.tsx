"use client";
import { useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui";
import { api } from "@/lib/client";

export interface FoundCustomer {
  customer: { id: string; name: string | null; phone: string | null; visits: number; spent: number; tags: string[]; notes: string | null };
  addresses: { address: string; landmark: string | null }[];
}

/** Phone and name fields that suggest known customers as you type. */
export function CustomerFields({ name, phone, onChange, onPick, required, autoFocus }: {
  name: string; phone: string; onChange: (v: { name: string; phone: string }) => void; onPick?: (c: FoundCustomer) => void; required?: boolean; autoFocus?: boolean;
}) {
  const [found, setFound] = useState<FoundCustomer[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const picked = useRef<string | null>(null);
  useEffect(() => {
    const q = phone.replace(/\D/g, "").length >= 3 ? phone : name.trim().length >= 2 ? name : "";
    if (!q || picked.current === q) { setFound([]); return; }
    const t = setTimeout(async () => {
      try {
        const r = await api<{ customers: FoundCustomer[] }>(`/customers/lookup?q=${encodeURIComponent(q)}`);
        setFound(r.customers);
        setActive(0);
        setOpen(r.customers.length > 0);
      } catch { setFound([]); }
    }, 200);
    return () => clearTimeout(t);
  }, [name, phone]);
  function pick(c: FoundCustomer) {
    const p = fmtPhone(c.customer.phone);
    picked.current = p.replace(/\D/g, "").length >= 3 ? p : c.customer.name ?? "";
    onChange({ name: c.customer.name ?? "", phone: p });
    onPick?.(c);
    setOpen(false);
  }
  function keys(e: React.KeyboardEvent) {
    if (!open || !found.length) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(found.length - 1, a + 1)); }
    if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    if (e.key === "Enter") { e.preventDefault(); pick(found[active]); }
    if (e.key === "Escape") { e.stopPropagation(); setOpen(false); }
  }
  return (
    <div className="relative" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false); }}>
      <div className="grid grid-cols-2 gap-2">
        <Input placeholder={required ? "Phone" : "Phone (optional)"} aria-label="Guest phone" type="tel" inputMode="tel" autoComplete="off" value={phone} autoFocus={autoFocus}
          onChange={(e) => { picked.current = null; onChange({ name, phone: e.target.value }); }} onKeyDown={keys} onFocus={() => found.length && setOpen(true)} />
        <Input placeholder={required ? "Name" : "Name (optional)"} aria-label="Guest name" autoComplete="off" value={name}
          onChange={(e) => { picked.current = null; onChange({ name: e.target.value, phone }); }} onKeyDown={keys} />
      </div>
      {open && (
        <ul role="listbox" aria-label="Known customers" className="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-md bg-bg shadow-pop ring-1 ring-line">
          {found.map((c, i) => (
            <li key={c.customer.id} role="option" aria-selected={i === active}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(c)} onMouseEnter={() => setActive(i)}
                className={`flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm ${i === active ? "bg-subtle" : ""}`}>
                <span className="min-w-0">
                  <span className="block truncate text-heading">{c.customer.name ?? "No name"}</span>
                  <span className="block text-[12px] text-muted tabular-nums">{fmtPhone(c.customer.phone)}{c.addresses[0] ? ` · ${c.addresses[0].address}` : ""}</span>
                </span>
                <span className="shrink-0 text-[12px] text-muted">{c.customer.visits ? `${c.customer.visits} order${c.customer.visits === 1 ? "" : "s"}` : "New"}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Digits stored with country code shown in readable groups: 919845022222 -> +91 98450 22222. */
export function fmtPhone(p: string | null | undefined) {
  if (!p) return "";
  const d = p.replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) return `+91 ${d.slice(2, 7)} ${d.slice(7)}`;
  if (d.length === 10) return `${d.slice(0, 5)} ${d.slice(5)}`;
  return d.length > 10 ? `+${d}` : d;
}
