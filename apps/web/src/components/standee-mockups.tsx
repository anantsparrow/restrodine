"use client";
import { useEffect, useId, useState } from "react";
import { readableOn } from "@/components/print/designs";
import { qrSvg } from "@/lib/qr";

/** The physical standees a restaurant can order. Sizes are the printed piece, in mm. */
export type Product = "tent" | "acrylic" | "block" | "sticker";
export type Finish = "black" | "white" | "brand";

export const PRODUCTS: { id: Product; name: string; size: string; text: string }[] = [
  { id: "tent", name: "A-frame tent", size: "10 × 10 cm, both sides", text: "Folded matte board that stands on its own. Seen from both sides of the table." },
  { id: "acrylic", name: "Acrylic stand", size: "A5 card in clear acrylic", text: "Clear L-shaped stand with a printed card. Wipes clean, lasts for years." },
  { id: "block", name: "Wooden block", size: "A6 card on a wooden base", text: "A small wooden block with a slot that holds the card upright. Warm, cafe look." },
  { id: "sticker", name: "Table sticker", size: "9 cm round, waterproof", text: "Sticks flat on the table. Nothing to knock over or go missing." },
];
export const FINISHES: { id: Finish; name: string }[] = [
  { id: "black", name: "Black" },
  { id: "white", name: "White" },
  { id: "brand", name: "Your colour" },
];

export interface StandeeText { headline: string; subline: string; label: string; restaurant: string; logoUrl: string | null }

/** Colours for a finish: background, text, softer text, and the panel edge. */
export function finishColours(finish: Finish, accent: string) {
  if (finish === "white") return { bg: "#fbfbfa", ink: "#141414", sub: "#5c5c5c", edge: "#d6d4cf", back: "#e4e2dd" };
  if (finish === "brand") {
    const ink = readableOn(accent);
    return { bg: accent, ink, sub: ink, edge: shade(accent, -0.25), back: shade(accent, -0.35) };
  }
  return { bg: "#151515", ink: "#ffffff", sub: "#c8c8c8", edge: "#000000", back: "#0a0a0a" };
}

function shade(hex: string, by: number) {
  const n = parseInt(hex.slice(1), 16);
  const f = (c: number) => Math.max(0, Math.min(255, Math.round(c + c * by)));
  return `#${[(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => f(c).toString(16).padStart(2, "0")).join("")}`;
}

/** A QR code as an SVG data URI, for drawing inside other SVGs at any size without blurring. */
export function useQrUri(text: string) {
  const [uri, setUri] = useState("");
  useEffect(() => {
    let live = true;
    if (!text) { setUri(""); return; }
    void qrSvg(text, "#111111", "#ffffff", 0).then((s) => live && setUri(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(s)}`));
    return () => { live = false; };
  }, [text]);
  return uri;
}

const FONT_STACK = "var(--font-sans), ui-sans-serif, system-ui, sans-serif";

/** Text that shrinks to fit a width when it's long. */
function Fit({ x, y, w, size, weight = 700, fill, children, spacing = -0.2 }: { x: number; y: number; w: number; size: number; weight?: number; fill: string; children: string; spacing?: number }) {
  const long = children.length * size * 0.55 > w;
  return (
    <text x={x} y={y} textAnchor="middle" fontSize={size} fontWeight={weight} fill={fill} letterSpacing={spacing} style={{ fontFamily: FONT_STACK }}
      {...(long ? { textLength: w, lengthAdjust: "spacingAndGlyphs" } : {})}>{children}</text>
  );
}

/** The QR on a white rounded tile: a white quiet zone scans reliably on any colour. */
function QrTile({ x, y, s, uri }: { x: number; y: number; s: number; uri: string }) {
  const pad = s * 0.085;
  return (
    <g>
      <rect x={x} y={y} width={s} height={s} rx={s * 0.09} fill="#ffffff" />
      {uri ? <image href={uri} x={x + pad} y={y + pad} width={s - pad * 2} height={s - pad * 2} /> : <rect x={x + pad} y={y + pad} width={s - pad * 2} height={s - pad * 2} rx={2} fill="#ececec" />}
    </g>
  );
}

/** The printed face: optional name, the QR, the headline and the second line, centred on cx. */
function Face({ cx, top, w, qr, uri, t, c, scale = 1, name = false }: { cx: number; top: number; w: number; qr: number; uri: string; t: StandeeText; c: ReturnType<typeof finishColours>; scale?: number; name?: boolean }) {
  let y = top;
  const out: React.ReactNode[] = [];
  if (name && t.restaurant) { out.push(<Fit key="n" x={cx} y={y + 7 * scale} w={w * 0.8} size={7 * scale} weight={600} fill={c.sub} spacing={0.6}>{t.restaurant.toUpperCase()}</Fit>); y += 14 * scale; }
  if (t.label) { out.push(<Fit key="l" x={cx} y={y + 8 * scale} w={w} size={8 * scale} weight={600} fill={c.sub}>{t.label}</Fit>); y += 13 * scale; }
  out.push(<QrTile key="q" x={cx - qr / 2} y={y} s={qr} uri={uri} />);
  y += qr + 19 * scale;
  out.push(<Fit key="h" x={cx} y={y} w={w} size={15 * scale} fill={c.ink}>{t.headline || "See Our Menu"}</Fit>);
  if (t.subline) out.push(<Fit key="s" x={cx} y={y + 12 * scale} w={w} size={7.5 * scale} weight={500} fill={c.sub} spacing={0}>{t.subline}</Fit>);
  return <>{out}</>;
}

/** Fixed, warm, out-of-focus cafe lights behind the table. */
const BOKEH: [number, number, number, string, number][] = [
  [28, 40, 16, "#ffb36b", 0.32], [70, 96, 10, "#ffd49a", 0.22], [262, 34, 20, "#ff9f5a", 0.26], [300, 108, 12, "#ffcf8a", 0.24],
  [214, 82, 8, "#ffe2b8", 0.18], [128, 22, 9, "#ffc27a", 0.16], [176, 128, 6, "#ffd9a6", 0.14], [12, 140, 9, "#ffb36b", 0.18],
];

/** A drawn scene of the standee on a cafe table: no photos, just shapes, with the restaurant's real QR and words. */
export function StandeeMockup({ product, finish, accent, text, qr, className = "" }: { product: Product; finish: Finish; accent: string; text: StandeeText; qr: string; className?: string }) {
  const uri = useQrUri(qr);
  const c = finishColours(finish, accent);
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const u = (n: string) => `url(#${id}${n})`;
  const flat = product === "sticker";
  const horizon = flat ? 70 : 172;
  const light = finish === "white";
  return (
    <svg viewBox="0 0 320 260" className={className} role="img" aria-label={`${PRODUCTS.find((p) => p.id === product)?.name} preview`}>
      <defs>
        <radialGradient id={`${id}wall`} cx="0.5" cy="0.35" r="0.85"><stop offset="0" stopColor="#5a4a3d" /><stop offset="0.6" stopColor="#33291f" /><stop offset="1" stopColor="#1a1512" /></radialGradient>
        <linearGradient id={`${id}table`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#9c6e45" /><stop offset="0.35" stopColor="#b88456" /><stop offset="1" stopColor="#7a5232" /></linearGradient>
        <radialGradient id={`${id}pool`} cx="0.42" cy="0.2" r="0.7"><stop offset="0" stopColor="#ffe7c4" stopOpacity="0.35" /><stop offset="1" stopColor="#ffe7c4" stopOpacity="0" /></radialGradient>
        <radialGradient id={`${id}vig`} cx="0.5" cy="0.5" r="0.75"><stop offset="0.6" stopColor="#000" stopOpacity="0" /><stop offset="1" stopColor="#000" stopOpacity="0.45" /></radialGradient>
        <filter id={`${id}grain`} x="0" y="0" width="1" height="1">
          <feTurbulence type="fractalNoise" baseFrequency="0.012 0.35" numOctaves="3" seed="7" />
          <feColorMatrix values="0 0 0 0 0.25  0 0 0 0 0.14  0 0 0 0 0.06  0 0 0 0.9 -0.25" />
          <feComposite in2="SourceGraphic" operator="in" />
        </filter>
        <filter id={`${id}blur`} x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="4" /></filter>
        <filter id={`${id}soft`} x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="1.6" /></filter>
        <filter id={`${id}bokeh`} x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="3.5" /></filter>
        <linearGradient id={`${id}panel`} x1="0" y1="0" x2="0.35" y2="1"><stop offset="0" stopColor="#fff" stopOpacity={light ? 0 : 0.1} /><stop offset="0.5" stopColor="#fff" stopOpacity="0" /><stop offset="1" stopColor="#000" stopOpacity={light ? 0.08 : 0.18} /></linearGradient>
        <linearGradient id={`${id}sheen`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#fff" stopOpacity="0" /><stop offset="0.42" stopColor="#fff" stopOpacity="0" /><stop offset="0.5" stopColor="#fff" stopOpacity={light ? 0.25 : 0.09} /><stop offset="0.62" stopColor="#fff" stopOpacity="0" /></linearGradient>
        <linearGradient id={`${id}wood`} x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#8b5a2b" /><stop offset="0.45" stopColor="#b97d45" /><stop offset="1" stopColor="#8f5d2f" /></linearGradient>
        <linearGradient id={`${id}woodTop`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#d9a46b" /><stop offset="1" stopColor="#c48d55" /></linearGradient>
        <linearGradient id={`${id}fade`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#fff" stopOpacity="0.22" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></linearGradient>
        <mask id={`${id}refl`}><rect x="0" y="216" width="320" height="44" fill={u("fade")} /></mask>
        <clipPath id={`${id}frame`}><rect width="320" height="260" /></clipPath>
      </defs>

      <g clipPath={u("frame")}>
        {/* Room: a dim wall with warm lights out of focus, then the table top with grain and a pool of light. */}
        <rect width="320" height={horizon} fill={u("wall")} />
        {!flat && <g filter={u("bokeh")}>{BOKEH.map(([x, y, r, col, o], i) => <circle key={i} cx={x} cy={y} r={r} fill={col} opacity={o} />)}</g>}
        <rect y={horizon} width="320" height={260 - horizon} fill={u("table")} />
        <rect y={horizon} width="320" height={260 - horizon} fill={u("table")} filter={u("grain")} opacity="0.55" />
        <rect y={horizon} width="320" height={260 - horizon} fill={u("pool")} />
        <rect y={horizon} width="320" height="1.2" fill="#f4cf9e" opacity="0.5" />
        <rect y={horizon - 10} width="320" height="10" fill="#000" opacity="0.25" filter={u("blur")} />

        {product === "tent" && (
          <g>
            {/* Shadow cast back and to the right, then a tight contact shadow at the feet. */}
            <path d="M92 214 L 244 214 L 286 190 L 150 186 Z" fill="#000" opacity="0.32" filter={u("blur")} />
            <ellipse cx="164" cy="217" rx="82" ry="4" fill="#000" opacity="0.55" filter={u("soft")} />
            {/* The back leaf, seen as a sliver on the left. */}
            <path d="M101 50 Q 92 54 90 64 L 74 210 L 86 216 Z" fill={c.back} />
            <path d="M101 50 Q 92 54 90 64 L 74 210" fill="none" stroke="#fff" strokeOpacity={light ? 0.6 : 0.08} strokeWidth="0.8" />
            {/* The front leaf, leaning back: narrower at the top. */}
            <path d="M104 48 L 222 48 Q 228 48 229 54 L 240 216 L 86 216 L 98 54 Q 99 48 104 48 Z" fill={c.bg} />
            <path d="M104 48 L 222 48 Q 228 48 229 54 L 240 216 L 86 216 L 98 54 Q 99 48 104 48 Z" fill={u("panel")} />
            <path d="M104 48 L 222 48 Q 228 48 229 54 L 240 216 L 86 216 L 98 54 Q 99 48 104 48 Z" fill={u("sheen")} />
            <path d="M100 51 Q 104 47 110 47 L 220 47 Q 227 47 229 53" fill="none" stroke="#fff" strokeOpacity={light ? 0.95 : 0.22} strokeWidth="1.6" strokeLinecap="round" />
            <path d="M240 216 L 86 216" stroke="#000" strokeOpacity="0.35" strokeWidth="1" />
            <path d="M229 54 L 240 216" stroke="#fff" strokeOpacity={light ? 0 : 0.14} strokeWidth="1" />
            <Face cx={163} top={66} w={124} qr={84} uri={uri} t={text} c={c} />
          </g>
        )}

        {product === "acrylic" && (
          <g>
            <path d="M70 222 L 250 222 L 296 198 L 120 196 Z" fill="#000" opacity="0.22" filter={u("blur")} />
            {/* Reflection of the card in the varnished table. */}
            <g mask={u("refl")} transform="translate(0 438) scale(1 -1)">
              <rect x="104" y="28" width="112" height="190" fill={c.bg} />
            </g>
            {/* Base plate in perspective, with a bright front edge. */}
            <path d="M74 206 L 246 206 L 262 222 L 58 222 Z" fill="#fff" fillOpacity="0.16" />
            <path d="M58 222 L 262 222 L 262 225 L 58 225 Z" fill="#fff" fillOpacity="0.55" />
            <path d="M74 206 L 246 206" stroke="#fff" strokeOpacity="0.5" strokeWidth="0.8" />
            {/* The clear sheet: thickness on the right edge, the printed card inside. */}
            <rect x="96" y="20" width="128" height="196" rx="2.5" fill="#fff" fillOpacity="0.07" />
            <rect x="224" y="21" width="3.5" height="195" fill="#fff" fillOpacity="0.35" />
            <rect x="104" y="28" width="112" height="180" fill={c.bg} />
            <rect x="104" y="28" width="112" height="180" fill={u("panel")} />
            <Face cx={160} top={44} w={96} qr={76} uri={uri} t={text} c={c} scale={0.92} name />
            <rect x="96" y="20" width="128" height="196" rx="2.5" fill="none" stroke="#fff" strokeOpacity="0.7" strokeWidth="1" />
            <path d="M100 24 L 140 24 L 100 112 Z" fill="#fff" fillOpacity="0.13" />
            <path d="M188 216 L 222 120 L 222 216 Z" fill="#fff" fillOpacity="0.05" />
            <rect x="96" y="20" width="128" height="196" rx="2.5" fill={u("sheen")} />
          </g>
        )}

        {product === "block" && (
          <g>
            <path d="M88 220 L 236 220 L 284 200 L 140 196 Z" fill="#000" opacity="0.3" filter={u("blur")} />
            <ellipse cx="164" cy="221" rx="74" ry="3.5" fill="#000" opacity="0.5" filter={u("soft")} />
            {/* The card, slotted into the top of the block. */}
            <rect x="108" y="44" width="106" height="148" fill={c.bg} />
            <rect x="108" y="44" width="106" height="148" fill={u("panel")} />
            <rect x="108" y="44" width="106" height="148" fill={u("sheen")} />
            <path d="M108 44.5 L 214 44.5" stroke="#fff" strokeOpacity={light ? 0.9 : 0.2} />
            <path d="M214 44.5 L 214 192" stroke="#fff" strokeOpacity={light ? 0 : 0.12} />
            <Face cx={161} top={56} w={88} qr={66} uri={uri} t={text} c={c} scale={0.82} name />
            {/* The block: top face, front face with grain, right side in shade. */}
            <path d="M92 192 L 226 192 L 236 182 L 102 182 Z" fill={u("woodTop")} />
            <path d="M108 187 L 214 187" stroke="#3b2210" strokeWidth="2" strokeOpacity="0.55" />
            <rect x="92" y="192" width="134" height="28" fill={u("wood")} />
            <rect x="92" y="192" width="134" height="28" fill={u("wood")} filter={u("grain")} opacity="0.7" />
            <path d="M226 192 L 236 182 L 236 210 L 226 220 Z" fill="#6d4421" />
            <path d="M92 192 L 226 192" stroke="#f3c48f" strokeOpacity="0.7" strokeWidth="0.8" />
          </g>
        )}

        {product === "sticker" && (
          <g>
            {/* Seen from above: a cup for scale, then the sticker laminated flat on the wood. */}
            <ellipse cx="270" cy="118" rx="40" ry="30" fill="#000" opacity="0.3" filter={u("blur")} />
            <ellipse cx="264" cy="110" rx="36" ry="27" fill="#f4f1ec" />
            <ellipse cx="264" cy="108" rx="28" ry="20" fill="#5a3820" />
            <ellipse cx="258" cy="104" rx="12" ry="6" fill="#c69a6d" opacity="0.6" />
            <ellipse cx="160" cy="172" rx="94" ry="74" fill="#000" opacity="0.25" filter={u("soft")} />
            <g transform="translate(160 170) scale(1 0.78)">
              <circle r="94" fill={c.bg} />
              <circle r="94" fill={u("panel")} />
              <circle r="93.4" fill="none" stroke={c.edge} strokeWidth="1.2" />
              <g transform="translate(-160 -82)">
                <Face cx={160} top={6} w={110} qr={100} uri={uri} t={{ ...text, subline: "" }} c={c} scale={1.12} />
              </g>
              <path d="M-80 -48 A 94 94 0 0 1 20 -92" fill="none" stroke="#fff" strokeOpacity={light ? 0.9 : 0.25} strokeWidth="3" strokeLinecap="round" />
            </g>
          </g>
        )}
        <rect width="320" height="260" fill={u("vig")} />
      </g>
    </svg>
  );
}

/** The flat artwork at real size, for printing an order. The tent prints both sides with a fold between. */
export const PRINT_SIZE: Record<Product, [number, number]> = { tent: [100, 200], acrylic: [148, 210], block: [105, 148], sticker: [90, 90] };

export function StandeeArt({ product, finish, accent, text, qr }: { product: Product; finish: Finish; accent: string; text: StandeeText; qr: string }) {
  const uri = useQrUri(qr);
  const c = finishColours(finish, accent);
  const [w, h] = PRINT_SIZE[product];
  const face = (flip: boolean, fh: number) => {
    const qrMm = product === "sticker" ? 46 : Math.min(w * 0.62, fh * 0.5);
    return (
      <div style={{ width: `${w}mm`, height: `${fh}mm`, background: c.bg, color: c.ink, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
        transform: flip ? "rotate(180deg)" : undefined, borderRadius: product === "sticker" ? "50%" : 0, fontFamily: FONT_STACK,
        printColorAdjust: "exact", WebkitPrintColorAdjust: "exact", textAlign: "center", padding: "4mm", boxSizing: "border-box" }}>
        {product !== "sticker" && product !== "tent" && (text.logoUrl
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={text.logoUrl} alt="" style={{ maxHeight: `${h * 0.08}mm`, maxWidth: "60%", objectFit: "contain", marginBottom: "4mm" }} />
          : text.restaurant ? <div style={{ fontSize: `${w * 0.045}mm`, fontWeight: 600, color: c.sub, marginBottom: "4mm" }}>{text.restaurant}</div> : null)}
        {text.label && <div style={{ fontSize: `${w * 0.05}mm`, fontWeight: 600, color: c.sub, marginBottom: "2mm" }}>{text.label}</div>}
        <div style={{ width: `${qrMm}mm`, height: `${qrMm}mm`, background: "#fff", borderRadius: `${qrMm * 0.08}mm`, padding: `${qrMm * 0.08}mm`, boxSizing: "border-box" }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {uri && <img src={uri} alt="" style={{ width: "100%", height: "100%", display: "block" }} />}
        </div>
        <div style={{ fontSize: `${product === "sticker" ? 6 : w * 0.085}mm`, fontWeight: 700, marginTop: "3mm", lineHeight: 1.1 }}>{text.headline || "See Our Menu"}</div>
        {text.subline && product !== "sticker" && <div style={{ fontSize: `${w * 0.04}mm`, color: c.sub, marginTop: "1.5mm" }}>{text.subline}</div>}
      </div>
    );
  };
  if (product === "tent") {
    return (
      <div style={{ width: `${w}mm`, height: `${h}mm`, outline: "0.2mm dashed #bbb" }}>
        {face(true, h / 2)}
        <div style={{ height: 0, borderTop: "0.2mm dashed #999" }} />
        {face(false, h / 2)}
      </div>
    );
  }
  return <div style={{ outline: product === "sticker" ? undefined : "0.2mm dashed #bbb", borderRadius: product === "sticker" ? "50%" : 0 }}>{face(false, h)}</div>;
}
