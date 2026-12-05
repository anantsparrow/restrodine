"use client";
import { useRef, useState } from "react";
import { IconTrash, IconUpload } from "./icons";
import { Button } from "./ui";
import { type Diet, dietLabel, uploadImage } from "@/lib/menu";

/** The food-type mark printed on menus: a square with a dot (veg, egg, vegan) or a triangle (non-veg). */
export function DietMark({ diet, size = 14 }: { diet: Diet | null; size?: number }) {
  if (!diet) return null;
  const color = { veg: "#1a8a3a", vegan: "#1a8a3a", egg: "#c58a00", non_veg: "#b3261e" }[diet];
  return (
    <span title={dietLabel(diet)} aria-label={dietLabel(diet)} role="img" className="inline-flex shrink-0 items-center justify-center rounded-[3px] border-[1.5px]" style={{ width: size, height: size, borderColor: color }}>
      {diet === "non_veg" ? (
        <svg viewBox="0 0 10 10" width={size * 0.55} height={size * 0.55} aria-hidden="true"><path d="M5 1 9.2 8.6H.8Z" fill={color} /></svg>
      ) : (
        <span className="rounded-full" style={{ width: size * 0.45, height: size * 0.45, background: color }} />
      )}
      {diet === "vegan" && <span className="sr-only">Vegan</span>}
    </span>
  );
}

/** Made the Jain way: no onion, garlic or root vegetables. */
export function JainTag() {
  return <span title="Jain: no onion, garlic or root vegetables" className="shrink-0 rounded-[3px] px-1 py-px text-[10px] leading-none font-semibold tracking-wide text-[#1a8a3a] ring-1 ring-[#1a8a3a]/50 ring-inset">JAIN</span>;
}

/** Pick, preview and remove one image. value is the stored file name; url the preview. */
export function ImagePicker({ url, onChange, aspect = "aspect-[4/3]", label = "Photo", hint }: { url: string | null; onChange: (v: { name: string; url: string } | null) => void; aspect?: string; label?: string; hint?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function pick(f: File | undefined) {
    if (!f) return;
    setBusy(true);
    setErr(null);
    try {
      onChange(await uploadImage(f));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }
  return (
    <div>
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => void pick(e.target.files?.[0])} aria-label={label} />
      {url ? (
        <div className={`group relative w-full overflow-hidden rounded-md bg-subtle ring-1 ring-line ${aspect}`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={url} alt="" className="h-full w-full object-cover" />
          <div className="absolute right-2 bottom-2 flex gap-1.5">
            <Button size="sm" busy={busy} onClick={() => input.current?.click()}>Replace</Button>
            <Button size="sm" variant="danger" aria-label={`Remove ${label.toLowerCase()}`} onClick={() => onChange(null)}><IconTrash /></Button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => input.current?.click()}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => { e.preventDefault(); void pick(e.dataTransfer.files?.[0]); }}
          className={`flex w-full flex-col items-center justify-center gap-1.5 rounded-md border border-dashed border-line-strong bg-subtle text-[13px] text-muted hover:border-brand hover:text-heading ${aspect}`}
        >
          {busy ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" /> : <IconUpload className="size-5" />}
          <span className="font-medium">{busy ? "Uploading…" : `Add ${label.toLowerCase()}`}</span>
          <span className="text-faint">{hint ?? "JPG, PNG or WebP, up to 5 MB"}</span>
        </button>
      )}
      {err && <p role="alert" className="mt-1.5 text-[13px] text-bad">{err}</p>}
    </div>
  );
}

/** A price field in major units ("140" or "140.50"); the parent keeps the text and converts on save. */
export function PriceInput({ value, onChange, currency, id, invalid, placeholder = "0" }: { value: string; onChange: (v: string) => void; currency: string; id?: string; invalid?: boolean; placeholder?: string }) {
  const symbol = new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en-US", { style: "currency", currency }).formatToParts(0).find((p) => p.type === "currency")?.value ?? currency;
  return (
    <div className={`flex h-8 items-center rounded-md bg-bg shadow-control ring-1 ring-inset focus-within:ring-2 focus-within:ring-brand ${invalid ? "ring-bad" : "ring-line-strong"}`}>
      <span className="pl-3 text-sm text-muted">{symbol}</span>
      <input id={id} inputMode="decimal" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} className="h-full w-full min-w-0 bg-transparent px-2 text-sm tabular-nums outline-none" />
    </div>
  );
}
