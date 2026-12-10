"use client";
import { useEffect, useRef, useState } from "react";
import { Button, Dialog, Input } from "@/components/ui";
import { api } from "@/lib/client";

/* The shared dish photo library: common dishes photographed on a light and a dark table. Picking one copies the
   photo into the restaurant's own images (POST /menu/library/use), so it behaves like an uploaded photo. */

export interface LibImage { look: "light" | "dark"; url: string; thumb: string }
export interface LibDish { slug: string; name: string; set: string; setName: string; veg: boolean; images: LibImage[] }
export interface LibSet { set: string; name: string; count: number }

export const thumbOf = (d: LibDish, look: string) => (d.images.find((i) => i.look === look) ?? d.images[0])?.thumb;

/** Library dishes for what's typed (after a short pause) or for one section. */
export function useLibrary(q: string, set = "") {
  const [state, setState] = useState<{ dishes: LibDish[]; sets: LibSet[]; total: number; loading: boolean }>({ dishes: [], sets: [], total: 0, loading: false });
  useEffect(() => {
    const term = q.trim();
    let gone = false;
    setState((s) => ({ ...s, loading: true }));
    const t = setTimeout(async () => {
      try {
        const qs = new URLSearchParams();
        if (term) qs.set("q", term);
        if (set) qs.set("set", set);
        const r = await api<{ dishes: LibDish[]; sets: LibSet[]; total: number }>(`/menu/library?${qs}`);
        if (!gone) setState({ ...r, loading: false });
      } catch {
        if (!gone) setState((s) => ({ ...s, loading: false }));
      }
    }, term ? 160 : 0);
    return () => { gone = true; clearTimeout(t); };
  }, [q, set]);
  return state;
}

export async function libraryPhoto(slug: string, look?: string) {
  return api<{ image: string; imageUrl: string }>("/menu/library/use", { method: "POST", body: { slug, look: look ?? "" } });
}

/** Suggestions under the dish name box: typing "dahi" offers Dahi Kulcha, Dahi Puri… with their photos. */
export function NameSuggestions({ query, open, onPick, onClose }: { query: string; open: boolean; onPick: (d: LibDish) => void; onClose: () => void }) {
  const { dishes } = useLibrary(open && query.trim().length >= 2 ? query : "");
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    if (!open || dishes.length === 0) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, dishes.length - 1)); }
      else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
      else if (e.key === "Enter" && document.activeElement?.id === "it-name") { e.preventDefault(); onPick(dishes[active]); }
      else if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [open, dishes, active, onPick, onClose]);
  if (!open || query.trim().length < 2 || dishes.length === 0) return null;
  return (
    <div ref={box} role="listbox" aria-label="Dishes from the photo library" className="absolute inset-x-0 top-full z-30 mt-1 max-h-80 overflow-y-auto rounded-md bg-bg py-1 shadow-pop ring-1 ring-line">
      <p className="px-3 pt-1 pb-1.5 text-[12px] text-muted">From the photo library: fills in the name, food type and photo</p>
      {dishes.slice(0, 8).map((d, i) => (
        <button key={d.slug} type="button" role="option" aria-selected={i === active} onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); onPick(d); }}
          className={`flex w-full items-center gap-3 px-3 py-1.5 text-left ${i === active ? "bg-subtle" : ""}`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={thumbOf(d, "light")} alt="" className="size-10 shrink-0 rounded object-cover ring-1 ring-line" loading="lazy" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-heading">{d.name}</span>
            <span className="block text-[12px] text-muted">{d.setName}</span>
          </span>
          <VegDot veg={d.veg} />
        </button>
      ))}
    </div>
  );
}

export function VegDot({ veg }: { veg: boolean }) {
  return (
    <span title={veg ? "Veg" : "Non-veg"} className={`grid size-3.5 shrink-0 place-items-center rounded-[3px] border ${veg ? "border-[#1a7f37]" : "border-[#b42318]"}`}>
      <span className={`size-1.5 rounded-full ${veg ? "bg-[#1a7f37]" : "bg-[#b42318]"}`} />
    </span>
  );
}

/** Search or browse the library and choose one photo (light or dark). */
export function LibraryPicker({ initial = "", onPick, onClose, title = "Choose a photo" }: { initial?: string; onPick: (d: LibDish, look: "light" | "dark") => void | Promise<void>; onClose: () => void; title?: string }) {
  const [q, setQ] = useState(initial);
  const [set, setSet] = useState("");
  const { dishes, sets, total, loading } = useLibrary(q, q.trim() ? "" : set);
  const [busy, setBusy] = useState<string | null>(null);
  async function pick(d: LibDish, look: "light" | "dark") {
    setBusy(d.slug + look);
    try { await onPick(d, look); } finally { setBusy(null); }
  }
  return (
    <Dialog open onClose={onClose} title={title} width={760}>
      <div className="space-y-3">
        <Input type="search" autoFocus placeholder={`Search ${total || ""} dishes: paneer, mojito, shawarma…`} value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search the photo library" />
        {!q.trim() && (
          <div className="flex flex-wrap gap-1.5">
            {sets.map((s) => (
              <button key={s.set} type="button" onClick={() => setSet(s.set === set ? "" : s.set)}
                className={`rounded-full px-2.5 py-1 text-[12px] ring-1 ring-inset ${s.set === set ? "bg-brand text-brand-ink ring-brand" : "text-muted ring-line hover:text-heading"}`}>{s.name}</button>
            ))}
          </div>
        )}
        {!loading && dishes.length === 0 && (q.trim() || set) && <p className="py-6 text-center text-sm text-muted">No photo for that yet. Upload your own photo instead.</p>}
        {!q.trim() && !set && <p className="py-4 text-center text-sm text-muted">Type a dish name, or choose a section.</p>}
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-3">
          {dishes.map((d) => (
            <li key={d.slug} className="rounded-md ring-1 ring-line">
              <div className="grid grid-cols-2 gap-px overflow-hidden rounded-t-md">
                {(["light", "dark"] as const).map((look) => {
                  const im = d.images.find((i) => i.look === look);
                  if (!im) return <div key={look} className="aspect-square bg-subtle" />;
                  return (
                    <button key={look} type="button" title={`Use the ${look} photo`} disabled={busy !== null} onClick={() => void pick(d, look)} className="relative aspect-square">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={im.thumb} alt={`${d.name}, ${look}`} className="h-full w-full object-cover hover:opacity-85" loading="lazy" />
                      {busy === d.slug + look && <span className="absolute inset-0 grid place-items-center bg-bg/70 text-[12px]">Adding…</span>}
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-2 px-2 py-1.5"><VegDot veg={d.veg} /><span className="truncate text-[13px] font-medium text-heading" title={d.name}>{d.name}</span></div>
            </li>
          ))}
        </ul>
        <p className="text-[12px] text-muted">Tap the light or dark photo to use it. The photo is copied to your menu, so you can replace it any time.</p>
        <div className="flex justify-end"><Button onClick={onClose}>Close</Button></div>
      </div>
    </Dialog>
  );
}
