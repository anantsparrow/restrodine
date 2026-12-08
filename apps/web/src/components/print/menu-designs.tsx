"use client";
import type { CSSProperties } from "react";
import { QR } from "@/components/qr";
import { money } from "@/lib/format";
import type { MenuData, MenuItem } from "@/lib/menu";
import { FONT, readableOn } from "./designs";

/** Printed menus: the restaurant's real menu on A4, in a few house styles. */
export const MENU_STYLES = [
  { id: "classic", name: "Classic", hint: "Two columns, dotted leaders" },
  { id: "elegant", name: "Elegant", hint: "Centred, serif, fine dining" },
  { id: "board", name: "Chalkboard", hint: "Cafe board, handwritten" },
  { id: "modern", name: "Modern", hint: "Bold headings, colour bars" },
  { id: "photos", name: "With photos", hint: "Dish photos where you have them" },
  { id: "compact", name: "Compact", hint: "Three columns, fits big menus" },
] as const;

type S = { page: CSSProperties; title: CSSProperties; cat: CSSProperties; name: CSSProperties; price: CSSProperties; desc: CSSProperties; cols: number; leader: boolean; ink: string; muted: string; centre?: boolean; photos?: boolean };

function styles(id: string, accent: string): S {
  const onA = readableOn(accent);
  switch (id) {
    case "elegant":
      return { page: { background: "#fbf7ef", color: "#2a2420", padding: "18mm 20mm", fontFamily: FONT.elegant }, title: { fontFamily: FONT.elegant, fontSize: "30pt", fontStyle: "italic", fontWeight: 600 },
        cat: { fontFamily: FONT.elegant, fontSize: "13pt", letterSpacing: ".3em", textTransform: "uppercase", color: "#8a6d3b", textAlign: "center", margin: "8mm 0 4mm" },
        name: { fontSize: "12pt", fontWeight: 600 }, price: { fontSize: "11pt", color: "#8a6d3b" }, desc: { fontSize: "9.5pt", fontStyle: "italic", color: "#6b6158" }, cols: 1, leader: false, ink: "#2a2420", muted: "#6b6158", centre: true };
    case "board":
      return { page: { background: "#232825", color: "#f2f1ea", padding: "16mm", fontFamily: FONT.hand, border: "5mm solid #6b4a2b" }, title: { fontFamily: FONT.hand, fontSize: "36pt", fontWeight: 700 },
        cat: { fontFamily: FONT.hand, fontSize: "20pt", fontWeight: 700, color: "#f2d16b", margin: "6mm 0 2mm" },
        name: { fontSize: "14pt", fontWeight: 700 }, price: { fontSize: "14pt", fontWeight: 700, color: "#f2d16b" }, desc: { fontSize: "11pt", color: "#c8cbc4" }, cols: 2, leader: true, ink: "#f2f1ea", muted: "#c8cbc4" };
    case "modern":
      return { page: { background: "#ffffff", color: "#14171f", padding: "16mm", fontFamily: FONT.grotesk }, title: { fontFamily: FONT.condensed, fontSize: "44pt", letterSpacing: ".02em", color: accent },
        cat: { fontFamily: FONT.condensed, fontSize: "18pt", letterSpacing: ".04em", background: accent, color: onA, padding: "1.5mm 3mm", display: "inline-block", margin: "6mm 0 3mm" },
        name: { fontSize: "11pt", fontWeight: 700 }, price: { fontSize: "11pt", fontWeight: 700 }, desc: { fontSize: "9pt", color: "#5b6170" }, cols: 2, leader: false, ink: "#14171f", muted: "#5b6170" };
    case "photos":
      return { page: { background: "#ffffff", color: "#14171f", padding: "14mm", fontFamily: FONT.sans }, title: { fontFamily: FONT.serif, fontSize: "30pt", fontWeight: 600 },
        cat: { fontFamily: FONT.serif, fontSize: "16pt", fontWeight: 600, borderBottom: `0.6mm solid ${accent}`, paddingBottom: "1.5mm", margin: "6mm 0 3mm" },
        name: { fontSize: "11pt", fontWeight: 600 }, price: { fontSize: "11pt", fontWeight: 600, color: accent }, desc: { fontSize: "8.5pt", color: "#5b6170" }, cols: 2, leader: false, ink: "#14171f", muted: "#5b6170", photos: true };
    case "compact":
      return { page: { background: "#ffffff", color: "#14171f", padding: "12mm", fontFamily: FONT.sans }, title: { fontFamily: FONT.grotesk, fontSize: "22pt", fontWeight: 700 },
        cat: { fontSize: "10.5pt", fontWeight: 700, textTransform: "uppercase", letterSpacing: ".12em", color: accent, margin: "4mm 0 1.5mm" },
        name: { fontSize: "9.5pt", fontWeight: 600 }, price: { fontSize: "9.5pt", fontWeight: 600 }, desc: { fontSize: "8pt", color: "#5b6170" }, cols: 3, leader: true, ink: "#14171f", muted: "#5b6170" };
    default:
      return { page: { background: "#ffffff", color: "#14171f", padding: "16mm", fontFamily: FONT.sans }, title: { fontFamily: FONT.serif, fontSize: "32pt", fontWeight: 600 },
        cat: { fontFamily: FONT.serif, fontSize: "16pt", fontWeight: 600, color: accent, margin: "6mm 0 2.5mm" },
        name: { fontSize: "11pt", fontWeight: 600 }, price: { fontSize: "11pt", fontWeight: 600 }, desc: { fontSize: "9pt", color: "#5b6170" }, cols: 2, leader: true, ink: "#14171f", muted: "#5b6170" };
  }
}

const DIET_DOT: Record<string, string> = { veg: "#1f9d4c", vegan: "#1f9d4c", egg: "#d9a400", non_veg: "#c0392b" };

function price(it: MenuItem, cur: string) {
  if (it.variants.length) return it.variants.map((v) => `${v.name} ${money(v.price, cur)}`).join(" · ");
  return money(it.price, cur);
}

export function MenuPrint({ menu, styleId, accent, restaurant, logoUrl, qr, screen }: { menu: MenuData; styleId: string; accent: string; restaurant: string; logoUrl: string | null; qr: string; screen?: boolean }) {
  const s = styles(styleId, accent);
  const cats = menu.categories.filter((c) => c.isActive).map((c) => ({ ...c, items: c.items.filter((i) => i.isActive) })).filter((c) => c.items.length > 0);
  const cur = menu.currency;
  return (
    <div style={{ ...s.page, width: "210mm", minHeight: "297mm", boxSizing: "border-box", printColorAdjust: "exact", WebkitPrintColorAdjust: "exact" }}>
      {!screen && <style>{`@page { size: A4; margin: 0 } @media print { html, body { background: ${String(s.page.background)} !important } }`}</style>}
      <header style={{ display: "flex", alignItems: "center", justifyContent: s.centre ? "center" : "space-between", gap: "6mm", textAlign: s.centre ? "center" : "left", flexDirection: s.centre ? "column" : "row", marginBottom: "4mm" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "4mm", flexDirection: s.centre ? "column" : "row" }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {logoUrl && <img src={logoUrl} alt="" style={{ width: "16mm", height: "16mm", objectFit: "contain", borderRadius: "3mm" }} />}
          <div><div style={{ lineHeight: 1.08, ...s.title }}>{restaurant}</div>{s.centre && <div style={{ color: accent, letterSpacing: ".4em", fontSize: "10pt", marginTop: "2mm" }}>✦ ✦ ✦</div>}</div>
        </div>
        {!s.centre && (
          <div style={{ display: "flex", alignItems: "center", gap: "3mm", fontSize: "8.5pt", color: s.muted, maxWidth: "60mm" }}>
            <span style={{ textAlign: "right" }}>Scan to order from your table, or see photos of every dish</span>
            <div style={{ background: "#fff", padding: "1.5mm", borderRadius: "1.5mm", lineHeight: 0 }}><QR text={qr} size="20mm" margin={0} /></div>
          </div>
        )}
      </header>
      <div style={{ columnCount: s.cols, columnGap: "10mm", columnFill: "balance" }}>
        {cats.map((c) => (
          <section key={c.id} style={{ breakInside: "avoid-column" }}>
            <h2 style={{ ...s.cat, breakAfter: "avoid" }}>{c.name}</h2>
            {c.description && <p style={{ ...s.desc, margin: "0 0 2mm", textAlign: s.centre ? "center" : "left" }}>{c.description}</p>}
            {c.items.map((it) => (
              <div key={it.id} style={{ breakInside: "avoid", margin: s.cols === 3 ? "0 0 2mm" : "0 0 3.2mm", textAlign: s.centre ? "center" : "left", display: s.photos && it.imageUrl ? "flex" : "block", gap: "3mm" }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {s.photos && it.imageUrl && <img src={it.imageUrl} alt="" style={{ width: "18mm", height: "18mm", objectFit: "cover", borderRadius: "2mm", flexShrink: 0 }} />}
                <div style={{ flex: 1, minWidth: 0 }}>
                  {s.centre ? (
                    <div style={s.name}>{it.name} <span style={s.price}>{price(it, cur)}</span></div>
                  ) : (
                    <div style={{ display: "flex", alignItems: "baseline", gap: "2mm" }}>
                      {it.diet && <span aria-hidden="true" style={{ width: "2.4mm", height: "2.4mm", borderRadius: "50%", background: DIET_DOT[it.diet] ?? "transparent", flexShrink: 0, alignSelf: "center" }} />}
                      <span style={s.name}>{it.name}</span>
                      {it.variants.length === 0 && (s.leader ? <span style={{ flex: 1, borderBottom: `0.3mm dotted ${s.muted}`, transform: "translateY(-1mm)", minWidth: "4mm" }} /> : <span style={{ flex: 1 }} />)}
                      {it.variants.length === 0 && <span style={{ ...s.price, whiteSpace: "nowrap" }}>{price(it, cur)}</span>}
                    </div>
                  )}
                  {/* Sizes go on their own line and wrap, so a long list (Small, Medium, Large, XL) never runs into the next column. */}
                  {!s.centre && it.variants.length > 0 && (
                    <div style={{ display: "flex", flexWrap: "wrap", columnGap: "3mm", rowGap: "0.6mm", marginTop: "0.8mm", paddingLeft: it.diet ? "4.4mm" : 0 }}>
                      {it.variants.map((v) => <span key={v.id ?? v.name} style={{ ...s.price, whiteSpace: "nowrap" }}><span style={{ fontWeight: 400, color: s.muted }}>{v.name}</span> {money(v.price, cur)}</span>)}
                    </div>
                  )}
                  {it.description && <div style={{ ...s.desc, marginTop: "0.6mm" }}>{it.description}</div>}
                </div>
              </div>
            ))}
          </section>
        ))}
      </div>
      <footer style={{ marginTop: "8mm", display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: "6mm", fontSize: "8pt", color: s.muted, breakInside: "avoid" }}>
        <span>{Object.keys(DIET_DOT).length > 0 && <><span style={{ color: DIET_DOT.veg }}>●</span> Vegetarian · <span style={{ color: DIET_DOT.egg }}>●</span> Egg · <span style={{ color: DIET_DOT.non_veg }}>●</span> Non-vegetarian · Prices in {cur}. Tell us about any allergies.</>}</span>
        {s.centre && <div style={{ background: "#fff", padding: "1.5mm", lineHeight: 0 }}><QR text={qr} size="18mm" margin={0} /></div>}
      </footer>
    </div>
  );
}
