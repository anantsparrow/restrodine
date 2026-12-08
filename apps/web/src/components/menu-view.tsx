"use client";
import type { ReactNode } from "react";
import { DietMark, JainTag } from "@/components/menu-bits";
import { money } from "@/lib/format";
import { onAccent } from "@/lib/guest";
import { type MenuItem, fromPrice } from "@/lib/menu";
import type { MenuTheme } from "@/lib/menu-themes";
import { VariantPrices } from "@/components/variant-prices";

/* The parts of the guest menu that change with the theme. The QR menu and the theme preview in
   settings both draw with these, so what an owner picks is exactly what guests see. */

const head = { fontFamily: "var(--menu-head)" };

export interface HeaderInfo { name: string; address: string | null; logoUrl: string | null; coverUrl: string | null; welcome: string }

export function MenuHeader({ theme: t, r, accent, table, children }: { theme: MenuTheme; r: HeaderInfo; accent: string; table: string | null; children?: ReactNode }) {
  const ink = onAccent(accent);
  const tableTag = table && <span className="shrink-0 rounded-full px-3 py-1 text-[13px] font-semibold" style={{ background: `${accent}1f`, color: accent }}>Table {table}</span>;
  const logo = (cls: string) => r.logoUrl && (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={r.logoUrl} alt="" className={`shrink-0 bg-bg object-cover ${cls}`} />
  );
  const name = (cls: string, style?: React.CSSProperties) => <h1 className={`leading-tight text-heading ${cls}`} style={{ ...head, ...style }}>{r.name}</h1>;
  const welcome = r.welcome && <p className="mt-3 text-sm text-ink">{r.welcome}</p>;

  if (t.header === "hero" && r.coverUrl) {
    return (
      <header>
        <div className="relative">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={r.coverUrl} alt="" className="aspect-[4/3] w-full object-cover sm:aspect-[16/9]" />
          <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/20 to-transparent" />
          <div className="absolute inset-x-0 bottom-0 flex items-end gap-3 px-5 pb-4">
            {logo("size-12 rounded-xl ring-2 ring-white/80")}
            <div className="min-w-0 flex-1">
              {name("text-[26px] font-semibold", { color: "#fff" })}
              {r.address && <p className="mt-0.5 truncate text-[13px] text-white/80">{r.address}</p>}
            </div>
            {table && <span className="shrink-0 rounded-full bg-white/90 px-3 py-1 text-[13px] font-semibold text-[#111]">Table {table}</span>}
          </div>
        </div>
        <div className="px-5">{welcome}{children}</div>
      </header>
    );
  }
  if (t.header === "hero") {
    // No cover photo yet: a header tinted with the restaurant's colour, so the theme still reads as its own.
    return (
      <header>
        <div className="px-5 pt-8 pb-5" style={{ background: `linear-gradient(180deg, ${accent}33, ${accent}0d)` }}>
          <div className="flex items-start gap-3">
            {logo("size-14 rounded-xl ring-1 ring-line")}
            <div className="min-w-0 flex-1">
              {name("text-[28px] font-semibold")}
              {r.address && <p className="mt-1 truncate text-[13px] text-muted">{r.address}</p>}
            </div>
            {tableTag}
          </div>
        </div>
        <div className="px-5">{welcome}{children}</div>
      </header>
    );
  }
  if (t.header === "band") {
    return (
      <header>
        <div className="px-5 pt-8 pb-6" style={{ background: accent, color: ink }}>
          <div className="flex items-center justify-between gap-3">
            {logo("size-11 rounded-lg")}
            {table && <span className="ml-auto rounded-full px-3 py-1 text-[13px] font-semibold" style={{ background: ink === "#ffffff" ? "rgba(255,255,255,.18)" : "rgba(0,0,0,.1)" }}>Table {table}</span>}
          </div>
          <h1 className={`mt-4 leading-[0.95] ${t.caps ? "uppercase" : ""}`} style={{ ...head, color: ink, fontSize: 46, letterSpacing: "0.01em" }}>{r.name}</h1>
          {r.address && <p className="mt-1 text-[13px] opacity-80">{r.address}</p>}
        </div>
        <div className="px-5">{welcome}{children}</div>
      </header>
    );
  }
  if (t.header === "centered") {
    return (
      <header className="px-5 pt-8 text-center">
        <div className="flex justify-end">{tableTag}</div>
        {logo("mx-auto mb-3 size-16 rounded-full ring-1 ring-line")}
        {name(`text-[30px] ${t.caps ? "tracking-wide" : ""} font-semibold`)}
        <div className="mx-auto mt-2 flex items-center justify-center gap-2" aria-hidden="true"><span className="h-px w-10" style={{ background: accent }} /><span className="size-1.5 rotate-45" style={{ background: accent }} /><span className="h-px w-10" style={{ background: accent }} /></div>
        {r.address && <p className="mt-2 text-[13px] text-muted">{r.address}</p>}
        <div className="text-left">{welcome}{children}</div>
      </header>
    );
  }
  // cover (also hero without a cover photo)
  return (
    <header>
      {r.coverUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={r.coverUrl} alt="" className="aspect-[16/7] w-full object-cover" />
      ) : (
        <div className="h-16" style={{ background: accent }} />
      )}
      <div className="px-5 pt-4">
        <div className="flex items-start gap-3">
          {logo(`size-14 rounded-xl ring-1 ring-line ${r.coverUrl ? "-mt-10 shadow-card ring-4 ring-bg" : ""}`)}
          <div className="min-w-0 flex-1">
            {name("text-[22px] font-semibold")}
            {r.address && <p className="mt-0.5 truncate text-[13px] text-muted">{r.address}</p>}
          </div>
          {tableTag}
        </div>
        {welcome}{children}
      </div>
    </header>
  );
}

export function CategoryTab({ theme: t, name, active, accent, onClick, tabId }: { theme: MenuTheme; name: string; active: boolean; accent: string; onClick: () => void; tabId: string }) {
  if (t.tabs === "underline") {
    return (
      <a data-tab={tabId} href={`#cat-${tabId}`} onClick={(e) => { e.preventDefault(); onClick(); }}
        className={`shrink-0 border-b-2 px-2.5 py-1.5 text-[13px] font-medium whitespace-nowrap ${active ? "text-heading" : "border-transparent text-muted"} ${t.caps ? "tracking-wider uppercase" : ""}`}
        style={active ? { borderColor: accent } : undefined}>{name}</a>
    );
  }
  return (
    <a data-tab={tabId} href={`#cat-${tabId}`} onClick={(e) => { e.preventDefault(); onClick(); }}
      className={`shrink-0 rounded-full px-3 py-1.5 text-[13px] font-medium whitespace-nowrap ${active ? "" : "text-muted"}`}
      style={active ? { background: accent, color: onAccent(accent) } : undefined}>{name}</a>
  );
}

export function SectionTitle({ theme: t, name, description }: { theme: MenuTheme; name: string; description?: string | null }) {
  const centred = t.header === "centered";
  return (
    <div className={centred ? "text-center" : ""}>
      <h2 className={`text-heading ${t.caps ? "text-[15px] tracking-[0.2em] uppercase" : "text-[20px]"} ${t.head.includes("hand") ? "text-[28px]" : ""} font-semibold`} style={head}>{name}</h2>
      {description && <p className="mt-0.5 text-[13px] text-muted">{description}</p>}
    </div>
  );
}

/** The list wrapper: a grid for the grid layout, a ruled list otherwise. */
export function DishList({ theme: t, children }: { theme: MenuTheme; children: ReactNode }) {
  if (t.layout === "grid") return <ul className="mt-3 grid grid-cols-2 gap-3">{children}</ul>;
  if (t.layout === "cards") return <ul className="mt-3 space-y-4">{children}</ul>;
  return <ul className="mt-2 divide-y divide-line">{children}</ul>;
}

// In the settings preview the dish sits inside the theme's own button, so it can't be a button itself.
function Tap({ className, style, children, preview, onOpen, disabled }: { className: string; style?: React.CSSProperties; children: ReactNode; preview?: boolean; onOpen: () => void; disabled: boolean }) {
  return preview ? <div className={className} style={style}>{children}</div>
    : <button type="button" onClick={onOpen} disabled={disabled} className={className} style={style}>{children}</button>;
}

export function Dish({ theme: t, item: it, currency, accent, inCart, canOrder, onOpen, preview }: { theme: MenuTheme; item: MenuItem; currency: string; accent: string; inCart: number; canOrder: boolean; onOpen: () => void; preview?: boolean }) {
  const p = fromPrice(it);
  const price = it.variants.length > 0 ? <VariantPrices variants={it.variants} currency={currency} className="text-[13px] font-normal" /> : <>{money(p.price, currency)}</>;
  const soldOut = !it.isAvailable && <span className="text-[12px] font-medium text-bad">Sold out</span>;
  const add = canOrder && it.isAvailable;
  const r = t.radius;
  const nameEl = (cls = "") => <p className={`font-semibold text-heading ${cls}`} style={head}>{it.name}</p>;
  const big = t.head.includes("condensed") || t.head.includes("hand");

  if (t.layout === "text") {
    return (
      <li>
        <Tap preview={preview} onOpen={onOpen} disabled={!it.isAvailable} className="flex w-full items-start gap-3 py-3.5 text-left disabled:opacity-60">
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <DietMark diet={it.diet} size={12} />{it.jain && <JainTag />}
              {nameEl(big ? "text-[20px]" : "text-[16px]")}
              {it.variants.length === 0 && <span className="min-w-4 flex-1 translate-y-[-3px] border-b border-dotted border-line-strong" aria-hidden="true" />}
              {it.variants.length === 0 && <span className="text-[15px] text-heading tabular-nums">{price}</span>}
            </div>
            {it.variants.length > 0 && <div className="mt-1 text-heading">{price}</div>}
            {it.description && <p className="mt-1 pr-10 text-[13px] text-muted">{it.description}</p>}
            {soldOut}
          </div>
          {add && <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full text-[14px] font-semibold" style={{ color: accent, border: `1.5px solid ${accent}` }} aria-hidden="true">{inCart || "+"}</span>}
        </Tap>
      </li>
    );
  }

  if (t.layout === "grid") {
    return (
      <li>
        <Tap preview={preview} onOpen={onOpen} disabled={!it.isAvailable} className="flex h-full w-full flex-col overflow-hidden bg-bg text-left ring-1 ring-line disabled:opacity-60" style={{ borderRadius: r }}>
          {it.imageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={it.imageUrl} alt="" loading="lazy" className="aspect-square w-full object-cover" />
          ) : (
            <span className="h-1 w-full" style={{ background: accent }} aria-hidden="true" />
          )}
          <span className="flex flex-1 flex-col p-3">
            <span className="flex items-center gap-1.5"><DietMark diet={it.diet} size={11} />{it.jain && <JainTag />}{soldOut}</span>
            {nameEl("mt-1 line-clamp-2 text-[15px] leading-snug")}
            {!it.imageUrl && it.description && <span className="mt-1 line-clamp-3 text-[12px] text-muted">{it.description}</span>}
            <span className="mt-auto flex items-end justify-between gap-2 pt-2">
              <span className="text-[14px] text-heading tabular-nums">{price}</span>
              {add && <span className="grid h-7 min-w-7 place-items-center rounded-full px-2 text-[13px] font-semibold" style={{ background: accent, color: onAccent(accent) }} aria-hidden="true">{inCart || "+"}</span>}
            </span>
          </span>
        </Tap>
      </li>
    );
  }

  if (t.layout === "cards") {
    return (
      <li>
        <Tap preview={preview} onOpen={onOpen} disabled={!it.isAvailable} className="block w-full overflow-hidden bg-bg text-left shadow-card ring-1 ring-line disabled:opacity-60" style={{ borderRadius: r }}>
          {it.imageUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={it.imageUrl} alt="" loading="lazy" className="aspect-[16/9] w-full object-cover" />
          )}
          <span className="flex items-start gap-3 p-4">
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2"><DietMark diet={it.diet} size={12} />{it.jain && <JainTag />}{soldOut}</span>
              {nameEl(`mt-1 ${big ? "text-[24px] leading-none tracking-wide" : "text-[17px]"} ${t.caps ? "uppercase" : ""}`)}
              {it.description && <span className="mt-1 line-clamp-2 block text-[13px] text-muted">{it.description}</span>}
              <span className="mt-2 block text-[16px] font-semibold text-heading tabular-nums">{price}</span>
            </span>
            {add && <span className="mt-1 flex h-9 min-w-[76px] items-center justify-center rounded-lg px-3 text-sm font-semibold" style={{ background: accent, color: onAccent(accent) }} aria-hidden="true">{inCart ? `${inCart} added` : "Add"}</span>}
          </span>
        </Tap>
      </li>
    );
  }

  // list (Classic)
  return (
    <li>
      <Tap preview={preview} onOpen={onOpen} disabled={!it.isAvailable} className="flex w-full gap-4 py-4 text-left disabled:opacity-60">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2"><DietMark diet={it.diet} size={13} />{it.jain && <JainTag />}{soldOut}</div>
          {nameEl("mt-1 text-[15px]")}
          <p className="mt-0.5 text-[15px] text-heading tabular-nums">{price}</p>
          {it.description && <p className="mt-1 line-clamp-2 text-[13px] text-muted">{it.description}</p>}
        </div>
        <div className="relative w-28 shrink-0">
          {it.imageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={it.imageUrl} alt="" loading="lazy" className="aspect-square w-28 object-cover" style={{ borderRadius: r }} />
          ) : <div className="h-14" />}
          {add && (
            <span className={`absolute left-1/2 flex h-9 min-w-[84px] -translate-x-1/2 items-center justify-center rounded-lg bg-bg px-3 text-sm font-semibold shadow-card ring-1 ring-line ${it.imageUrl ? "-bottom-3" : "top-2"}`} style={{ color: accent }}>
              {inCart ? `${inCart} added` : "Add"}
            </span>
          )}
        </div>
      </Tap>
    </li>
  );
}
