"use client";
import type { CSSProperties, ReactNode } from "react";
import { QR } from "@/components/qr";

/**
 * Printable QR designs: table tents, standees, posters, cards and stickers.
 *
 * Every design is drawn in container units (cqmin, cqw, cqh), so one design prints at any size and shape.
 * The card element sets `container-type: size`; nothing inside uses pixels or millimetres.
 * The QR code always sits on a light tile with dark modules, so it scans whatever the design looks like.
 */

export interface CardContent {
  restaurant: string;
  logoUrl: string | null;
  coverUrl: string | null;
  label: string;      // a table's name, or ""
  headline: string;   // "Scan to order"
  subline: string;    // "Your order goes straight to the kitchen"
  footer: string;     // "Free Wi-Fi: SpiceGuest · @spiceroute"
  qr: string;         // the link inside the code
  showLogo: boolean;
}

export interface Theme {
  bg: string; ink: string; accent: string; onAccent: string; muted: string;
  qrDark: string; qrLight: string;
  font: Font; headFont?: Font;
}
type Font = "sans" | "serif" | "elegant" | "condensed" | "hand" | "grotesk" | "mono";
export const FONT: Record<Font, string> = {
  sans: "var(--font-geist-sans), system-ui, sans-serif",
  serif: "var(--pf-serif), Georgia, serif",
  elegant: "var(--pf-elegant), Georgia, serif",
  condensed: "var(--pf-condensed), Impact, sans-serif",
  hand: "var(--pf-hand), 'Comic Sans MS', cursive",
  grotesk: "var(--pf-grotesk), system-ui, sans-serif",
  mono: "var(--font-geist-mono), ui-monospace, monospace",
};

type Layout = "classic" | "band" | "split" | "frame" | "arch" | "ticket" | "badge" | "chalk" | "photo" | "pattern" | "leaf" | "awning" | "neon" | "bold";
export interface Design { id: string; name: string; layout: Layout; theme: Theme; pattern?: "dots" | "grid" | "zigzag" | "checks" | "waves"; mood: string }

const T = (bg: string, ink: string, accent: string, onAccent: string, font: Font, extra: Partial<Theme> = {}): Theme =>
  ({ bg, ink, accent, onAccent, muted: extra.muted ?? ink, qrDark: extra.qrDark ?? "#14171f", qrLight: extra.qrLight ?? "#ffffff", font, headFont: extra.headFont });

/** The catalogue. "{accent}" designs take the restaurant's own colour. */
export const DESIGNS: Design[] = [
  { id: "classic-brand", name: "Classic", layout: "classic", mood: "Clean", theme: T("#ffffff", "#14171f", "{accent}", "#ffffff", "sans") },
  { id: "classic-mono", name: "Monochrome", layout: "classic", mood: "Clean", theme: T("#ffffff", "#111111", "#111111", "#ffffff", "grotesk") },
  { id: "band-brand", name: "Colour band", layout: "band", mood: "Clean", theme: T("#ffffff", "#14171f", "{accent}", "#ffffff", "sans") },
  { id: "band-saffron", name: "Saffron", layout: "band", mood: "Warm", theme: T("#fff8ee", "#3b1d00", "#f08a00", "#ffffff", "grotesk") },
  { id: "split-forest", name: "Forest", layout: "split", mood: "Natural", theme: T("#f4f1e8", "#1d2b1f", "#1f4d36", "#f4f1e8", "serif") },
  { id: "split-ink", name: "Ink", layout: "split", mood: "Modern", theme: T("#ffffff", "#0d0f14", "#0d0f14", "#ffffff", "grotesk") },
  { id: "frame-gold", name: "Black and gold", layout: "frame", mood: "Fine dining", theme: T("#0f0f0f", "#efe6cf", "#c8a24a", "#0f0f0f", "elegant", { muted: "#bfb59c", qrLight: "#f7f1e1" }) },
  { id: "frame-ivory", name: "Ivory", layout: "frame", mood: "Fine dining", theme: T("#fbf7ef", "#2a2420", "#8a6d3b", "#fbf7ef", "elegant") },
  { id: "arch-terracotta", name: "Terracotta arch", layout: "arch", mood: "Cafe", theme: T("#fbefe6", "#40231a", "#c8643b", "#fff6ef", "serif") },
  { id: "arch-sage", name: "Sage arch", layout: "arch", mood: "Cafe", theme: T("#eef1e8", "#27321f", "#7e9467", "#f7f8f2", "serif") },
  { id: "ticket-kraft", name: "Kraft ticket", layout: "ticket", mood: "Street food", theme: T("#d8b98c", "#2b1c0d", "#2b1c0d", "#d8b98c", "mono", { qrLight: "#f6ead4" }) },
  { id: "ticket-mint", name: "Mint ticket", layout: "ticket", mood: "Fun", theme: T("#dff4ea", "#0f3b2c", "#18a375", "#ffffff", "grotesk") },
  { id: "badge-marigold", name: "Marigold badge", layout: "badge", mood: "Festive", theme: T("#fff6db", "#4a2600", "#f4a300", "#4a2600", "grotesk") },
  { id: "badge-navy", name: "Navy badge", layout: "badge", mood: "Modern", theme: T("#0e1a33", "#ffffff", "#ffd166", "#0e1a33", "grotesk", { muted: "#c2cbe0" }) },
  { id: "chalkboard", name: "Chalkboard", layout: "chalk", mood: "Cafe", theme: T("#232825", "#f2f1ea", "#f2d16b", "#232825", "hand", { muted: "#c8cbc4" }) },
  { id: "photo-cover", name: "Your photo", layout: "photo", mood: "Clean", theme: T("#ffffff", "#14171f", "{accent}", "#ffffff", "sans") },
  { id: "pattern-coral", name: "Coral dots", layout: "pattern", pattern: "dots", mood: "Fun", theme: T("#ffe9e3", "#3d1410", "#ff6b4a", "#ffffff", "grotesk") },
  { id: "pattern-midnight", name: "Midnight grid", layout: "pattern", pattern: "grid", mood: "Modern", theme: T("#121826", "#f4f6fb", "#6ea8ff", "#121826", "grotesk", { muted: "#aab4c8" }) },
  { id: "pattern-zigzag", name: "Zigzag", layout: "pattern", pattern: "zigzag", mood: "Fun", theme: T("#fff4cc", "#1f1a00", "#1f1a00", "#fff4cc", "condensed", { headFont: "condensed" }) },
  { id: "pattern-checks", name: "Picnic checks", layout: "pattern", pattern: "checks", mood: "Warm", theme: T("#fffaf2", "#5b0f12", "#d43a3f", "#ffffff", "serif") },
  { id: "leaf-banana", name: "Banana leaf", layout: "leaf", mood: "South Indian", theme: T("#f6fbef", "#173b12", "#2f8a2a", "#ffffff", "serif") },
  { id: "leaf-olive", name: "Olive", layout: "leaf", mood: "Natural", theme: T("#f7f5ec", "#33361f", "#6f7a3a", "#ffffff", "elegant") },
  { id: "awning-diner", name: "Diner", layout: "awning", mood: "Retro", theme: T("#fffdf7", "#1f1f1f", "#d6262b", "#ffffff", "condensed", { headFont: "condensed" }) },
  { id: "awning-teal", name: "Seaside", layout: "awning", mood: "Retro", theme: T("#f4fbfb", "#0d2f33", "#0f8b8d", "#ffffff", "condensed", { headFont: "condensed" }) },
  { id: "neon-pink", name: "Neon", layout: "neon", mood: "Night", theme: T("#0b0b10", "#ffffff", "#ff3ea5", "#0b0b10", "grotesk", { muted: "#b7b7c9" }) },
  { id: "neon-lime", name: "Neon lime", layout: "neon", mood: "Night", theme: T("#0b0f0a", "#ffffff", "#b6ff3b", "#0b0f0a", "condensed", { muted: "#b8c4b2", headFont: "condensed" }) },
  { id: "bold-brand", name: "Big type", layout: "bold", mood: "Modern", theme: T("{accent}", "#ffffff", "#ffffff", "{accent}", "condensed", { headFont: "condensed" }) },
  { id: "bold-latte", name: "Latte", layout: "bold", mood: "Cafe", theme: T("#efe4d6", "#3a2618", "#3a2618", "#efe4d6", "condensed", { headFont: "condensed" }) },
];

/** Puts the restaurant's colour into "{accent}" slots and keeps text readable on it. */
export function resolveTheme(t: Theme, accent: string): Theme {
  const fill = (v: string) => (v === "{accent}" ? accent : v);
  const r = { ...t, bg: fill(t.bg), ink: fill(t.ink), accent: fill(t.accent), onAccent: fill(t.onAccent), muted: fill(t.muted) };
  if (t.bg === "{accent}") r.ink = r.muted = readableOn(accent);
  if (t.accent === "{accent}") r.onAccent = readableOn(accent);
  return r;
}
export function readableOn(hex: string) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return "#ffffff";
  const n = parseInt(m[1], 16);
  const lum = (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
  return lum > 0.6 ? "#14171f" : "#ffffff";
}

/* ---------------------------------------------------------------- shared pieces */

const u = (n: number) => `${n}cqmin`;

function QRTile({ c, t, size, round = 4, pad = 3, ring }: { c: CardContent; t: Theme; size: number; round?: number; pad?: number; ring?: string }) {
  return (
    <div style={{ background: t.qrLight, padding: u(pad), borderRadius: u(round), boxShadow: ring ? `0 0 0 ${u(0.8)} ${ring}` : undefined, lineHeight: 0 }}>
      <QR text={c.qr} size={u(size)} dark={t.qrDark} light={t.qrLight} margin={0} />
    </div>
  );
}

function Logo({ c, size, style }: { c: CardContent; size: number; style?: CSSProperties }) {
  if (!c.showLogo || !c.logoUrl) return null;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={c.logoUrl} alt="" style={{ width: u(size), height: u(size), objectFit: "cover", borderRadius: u(size / 4), ...style }} />;
}

function Text({ children, size, weight = 600, font, color, style, upper, tracking }: { children: ReactNode; size: number; weight?: number; font: Font; color: string; style?: CSSProperties; upper?: boolean; tracking?: number }) {
  if (!children) return null;
  return <div style={{ fontFamily: FONT[font], fontSize: u(size), fontWeight: weight, color, lineHeight: 1.12, textTransform: upper ? "uppercase" : undefined, letterSpacing: tracking ? `${tracking}em` : undefined, ...style }}>{children}</div>;
}

const col = (gap: number, extra: CSSProperties = {}): CSSProperties => ({ display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center", gap: u(gap), ...extra });
const fill: CSSProperties = { position: "absolute", inset: 0 };

function Pattern({ kind, color }: { kind: Design["pattern"]; color: string }) {
  const id = `p-${kind}-${color.replace("#", "")}`;
  const shapes: Record<string, ReactNode> = {
    dots: <circle cx="6" cy="6" r="1.6" fill={color} />,
    grid: <path d="M12 0V12H0" fill="none" stroke={color} strokeWidth="0.6" />,
    zigzag: <path d="M0 9l3-3 3 3 3-3 3 3" fill="none" stroke={color} strokeWidth="1.2" />,
    checks: <><rect width="6" height="6" fill={color} /><rect x="6" y="6" width="6" height="6" fill={color} /></>,
    waves: <path d="M0 6c2-3 4-3 6 0s4 3 6 0" fill="none" stroke={color} strokeWidth="1" />,
  };
  return (
    <svg style={fill} width="100%" height="100%" aria-hidden="true">
      <defs><pattern id={id} width="12" height="12" patternUnits="userSpaceOnUse" patternTransform="scale(1.6)">{shapes[kind ?? "dots"]}</pattern></defs>
      <rect width="100%" height="100%" fill={`url(#${id})`} />
    </svg>
  );
}

function Leaf({ color, style }: { color: string; style: CSSProperties }) {
  return (
    <svg viewBox="0 0 100 100" style={{ position: "absolute", width: u(34), height: u(34), ...style }} aria-hidden="true">
      <path d="M8 92C10 50 40 14 92 8 88 58 52 90 8 92Z" fill={color} />
      <path d="M8 92C30 66 56 40 86 14" fill="none" stroke="rgba(255,255,255,.55)" strokeWidth="2" />
      {[20, 34, 48, 62].map((p) => <path key={p} d={`M${p} ${100 - p * 0.9}l${10 - p / 12} -${14 + p / 10}`} stroke="rgba(255,255,255,.4)" strokeWidth="1.4" fill="none" />)}
    </svg>
  );
}

/* ---------------------------------------------------------------- layouts */

type L = { c: CardContent; t: Theme; land: boolean; design: Design };
const head = (t: Theme) => t.headFont ?? t.font;

const LAYOUTS: Record<Layout, (p: L) => ReactNode> = {
  classic: ({ c, t, land }) => (
    <div style={{ ...fill, background: t.bg, padding: u(7), display: "flex", flexDirection: land ? "row" : "column", alignItems: "center", justifyContent: "center", gap: u(land ? 8 : 4) }}>
      <div style={col(2.5, land ? { flex: 1 } : {})}>
        <Logo c={c} size={12} />
        <Text size={4} font={t.font} color={t.muted} upper tracking={0.18} weight={500}>{c.restaurant}</Text>
        {c.label && <Text size={13} font={head(t)} color={t.ink} weight={700}>{c.label}</Text>}
        {land && <Text size={7} font={head(t)} color={t.accent} weight={700}>{c.headline}</Text>}
        {land && <Text size={3.6} font={t.font} color={t.muted} weight={400}>{c.subline}</Text>}
      </div>
      <QRTile c={c} t={t} size={land ? 48 : 46} ring={t.accent} />
      {!land && <div style={col(1.5)}><Text size={6.5} font={head(t)} color={t.accent} weight={700}>{c.headline}</Text><Text size={3.4} font={t.font} color={t.muted} weight={400}>{c.subline}</Text></div>}
      {c.footer && <Text size={2.8} font={t.font} color={t.muted} weight={400} style={{ position: "absolute", bottom: u(4), left: 0, right: 0 }}>{c.footer}</Text>}
    </div>
  ),

  band: ({ c, t, land }) => (
    <div style={{ ...fill, background: t.bg, display: "flex", flexDirection: "column" }}>
      <div style={{ background: t.accent, color: t.onAccent, padding: `${u(5)} ${u(6)}`, display: "flex", alignItems: "center", justifyContent: "center", gap: u(3) }}>
        <Logo c={c} size={10} />
        <Text size={6} font={head(t)} color={t.onAccent} weight={700}>{c.restaurant}</Text>
      </div>
      <div style={{ flex: 1, display: "flex", flexDirection: land ? "row" : "column", alignItems: "center", justifyContent: "center", gap: u(5), padding: u(5) }}>
        <QRTile c={c} t={t} size={land ? 44 : 44} />
        <div style={col(2, land ? { alignItems: "flex-start", textAlign: "left" } : {})}>
          {c.label && <Text size={9} font={head(t)} color={t.ink} weight={700}>{c.label}</Text>}
          <Text size={6} font={head(t)} color={t.ink} weight={700}>{c.headline}</Text>
          <Text size={3.4} font={t.font} color={t.muted} weight={400}>{c.subline}</Text>
        </div>
      </div>
      {c.footer && <div style={{ borderTop: `${u(0.5)} solid ${t.accent}`, padding: u(3) }}><Text size={2.8} font={t.font} color={t.muted} weight={500}>{c.footer}</Text></div>}
    </div>
  ),

  split: ({ c, t, land }) => (
    <div style={{ ...fill, background: t.bg, display: "flex", flexDirection: land ? "row" : "column" }}>
      <div style={{ flex: 1, background: t.accent, padding: u(7), display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
        <div style={{ display: "flex", alignItems: "center", gap: u(2.5) }}><Logo c={c} size={9} /><Text size={3.8} font={t.font} color={t.onAccent} upper tracking={0.14} weight={600}>{c.restaurant}</Text></div>
        <Text size={11} font={head(t)} color={t.onAccent} weight={700} style={{ textAlign: "left" }}>{c.headline}</Text>
        <Text size={3.4} font={t.font} color={t.onAccent} weight={400} style={{ textAlign: "left", opacity: 0.85 }}>{c.subline}</Text>
      </div>
      <div style={{ flex: 1, ...col(3), justifyContent: "center", padding: u(6) }}>
        {c.label && <Text size={9} font={head(t)} color={t.ink} weight={700}>{c.label}</Text>}
        <QRTile c={c} t={t} size={land ? 40 : 34} round={2} />
        {c.footer && <Text size={2.8} font={t.font} color={t.muted} weight={400}>{c.footer}</Text>}
      </div>
    </div>
  ),

  frame: ({ c, t, land }) => (
    <div style={{ ...fill, background: t.bg, padding: u(4) }}>
      <div style={{ position: "absolute", inset: u(4), border: `${u(0.6)} solid ${t.accent}` }} />
      <div style={{ position: "absolute", inset: u(5.6), border: `${u(0.25)} solid ${t.accent}` }} />
      <div style={{ ...fill, ...col(land ? 2.4 : 3), justifyContent: "center", padding: u(10), flexDirection: land ? "row" : "column", gap: u(land ? 7 : 3) }}>
        <div style={col(1.6)}>
          <Logo c={c} size={10} />
          <Text size={7} font="elegant" color={t.ink} weight={600} style={{ fontStyle: "italic" }}>{c.restaurant}</Text>
          <Text size={3} font={t.font} color={t.accent} weight={500} tracking={0.4}>✦ ✦ ✦</Text>
          {c.label && <Text size={4.2} font={t.font} color={t.muted} upper tracking={0.25} weight={500}>{`Table ${c.label}`}</Text>}
          {land && <Text size={4.5} font="elegant" color={t.ink} weight={400}>{c.headline}</Text>}
        </div>
        <QRTile c={c} t={t} size={land ? 40 : 38} round={0} pad={2.5} />
        {!land && <Text size={4.5} font="elegant" color={t.ink} weight={400}>{c.headline}</Text>}
        {!land && <Text size={3} font={t.font} color={t.muted} weight={400}>{c.footer || c.subline}</Text>}
      </div>
    </div>
  ),

  arch: ({ c, t, land }) => (
    <div style={{ ...fill, background: t.accent, display: "flex", alignItems: "center", justifyContent: "center", padding: u(6) }}>
      <div style={{ background: t.bg, width: land ? "60%" : "84%", height: "88%", borderRadius: `${u(land ? 26 : 40)} ${u(land ? 26 : 40)} ${u(2)} ${u(2)}`, ...col(2.5), justifyContent: "center", padding: u(6) }}>
        <Logo c={c} size={10} />
        <Text size={5.5} font={head(t)} color={t.ink} weight={600}>{c.restaurant}</Text>
        {c.label && <Text size={4} font={t.font} color={t.accent} upper tracking={0.2} weight={700}>{`Table ${c.label}`}</Text>}
        <QRTile c={c} t={t} size={land ? 30 : 38} round={3} />
        <Text size={4.6} font={head(t)} color={t.ink} weight={600} style={{ fontStyle: "italic" }}>{c.headline}</Text>
        {c.footer && <Text size={2.8} font={t.font} color={t.muted} weight={400}>{c.footer}</Text>}
      </div>
    </div>
  ),

  ticket: ({ c, t, land }) => (
    <div style={{ ...fill, background: t.bg, padding: u(5) }}>
      <div style={{ position: "absolute", inset: u(5), border: `${u(0.4)} dashed ${t.ink}`, borderRadius: u(2) }} />
      {[{ left: u(1.5) }, { right: u(1.5) }].map((s, i) => <div key={i} style={{ position: "absolute", top: "50%", width: u(7), height: u(7), marginTop: u(-3.5), borderRadius: "50%", background: "#ffffff", ...s }} />)}
      <div style={{ ...fill, padding: u(10), display: "flex", flexDirection: land ? "row" : "column", alignItems: "center", justifyContent: "center", gap: u(5) }}>
        <div style={col(1.5)}>
          <Text size={3.4} font="mono" color={t.ink} upper tracking={0.3} weight={600}>Admit one hungry guest</Text>
          <Text size={8} font={head(t)} color={t.ink} weight={700} upper>{c.restaurant}</Text>
          {c.label && <div style={{ background: t.accent, color: t.onAccent, padding: `${u(1)} ${u(3)}`, borderRadius: u(1.2) }}><Text size={4.5} font="mono" color={t.onAccent} weight={700}>{`TABLE ${c.label}`}</Text></div>}
        </div>
        <QRTile c={c} t={t} size={land ? 40 : 40} round={1.5} />
        <div style={col(1)}><Text size={4.6} font={head(t)} color={t.ink} weight={700} upper>{c.headline}</Text>{c.footer && <Text size={2.8} font="mono" color={t.ink} weight={400}>{c.footer}</Text>}</div>
      </div>
    </div>
  ),

  badge: ({ c, t, land, design }) => {
    const ring = `${c.headline} · ${c.restaurant} · `.toUpperCase();
    const pid = `ring-${design.id}`;
    return (
      <div style={{ ...fill, background: t.bg, display: "flex", flexDirection: land ? "row" : "column", alignItems: "center", justifyContent: "center", gap: u(5), padding: u(5) }}>
        <div style={{ position: "relative", width: u(land ? 70 : 72), height: u(land ? 70 : 72), flexShrink: 0 }}>
          <div style={{ position: "absolute", inset: 0, borderRadius: "50%", background: t.accent }} />
          <svg viewBox="0 0 200 200" style={{ position: "absolute", inset: 0 }} aria-hidden="true">
            <defs><path id={pid} d="M100,100 m-82,0 a82,82 0 1,1 164,0 a82,82 0 1,1 -164,0" /></defs>
            <text fill={t.onAccent} style={{ fontFamily: FONT[t.font], fontWeight: 700, fontSize: 12.5 }}><textPath href={`#${pid}`} textLength={510} lengthAdjust="spacing">{ring.repeat(Math.max(1, Math.round(62 / ring.length)))}</textPath></text>
          </svg>
          <div style={{ position: "absolute", inset: "18%", borderRadius: "50%", background: t.qrLight, display: "flex", alignItems: "center", justifyContent: "center" }}>
            <QR text={c.qr} size={u(land ? 34 : 35)} dark={t.qrDark} light={t.qrLight} margin={0} />
          </div>
        </div>
        <div style={col(1.5)}>
          {c.label && <Text size={9} font={head(t)} color={t.ink} weight={700}>{c.label}</Text>}
          <Text size={3.6} font={t.font} color={t.muted} weight={400}>{c.subline}</Text>
          {c.footer && <Text size={2.8} font={t.font} color={t.muted} weight={400}>{c.footer}</Text>}
        </div>
      </div>
    );
  },

  chalk: ({ c, t, land }) => (
    <div style={{ ...fill, background: t.bg, border: `${u(2.4)} solid #6b4a2b`, boxShadow: `inset 0 0 ${u(10)} rgba(0,0,0,.6)` }}>
      <svg style={fill} width="100%" height="100%" aria-hidden="true"><filter id="chalk-n"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" /><feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 .05 0" /></filter><rect width="100%" height="100%" filter="url(#chalk-n)" /></svg>
      <div style={{ ...fill, display: "flex", flexDirection: land ? "row" : "column", alignItems: "center", justifyContent: "center", gap: u(4), padding: u(8) }}>
        <div style={col(1)}>
          <Text size={8} font="hand" color={t.ink} weight={700}>{c.restaurant}</Text>
          <svg viewBox="0 0 100 8" style={{ width: u(36), height: u(3) }} aria-hidden="true"><path d="M2 5c20-4 40 3 60-1s26 0 36-1" stroke={t.accent} strokeWidth="2" fill="none" strokeLinecap="round" /></svg>
          {c.label && <Text size={7} font="hand" color={t.accent} weight={700}>{`Table ${c.label}`}</Text>}
        </div>
        <QRTile c={c} t={t} size={40} round={2} />
        <div style={col(1)}><Text size={6.4} font="hand" color={t.ink} weight={700}>{c.headline}</Text><Text size={4} font="hand" color={t.muted} weight={500}>{c.footer || c.subline}</Text></div>
      </div>
    </div>
  ),

  photo: ({ c, t, land }) => (
    <div style={{ ...fill, background: t.bg, display: "flex", flexDirection: land ? "row" : "column" }}>
      <div style={{ flex: land ? 1 : 0.9, position: "relative", background: c.coverUrl ? `center/cover no-repeat url("${c.coverUrl}")` : t.accent }}>
        <div style={{ ...fill, background: "linear-gradient(to top, rgba(0,0,0,.55), rgba(0,0,0,0) 60%)" }} />
        <div style={{ position: "absolute", left: u(5), right: u(5), bottom: u(4), display: "flex", alignItems: "center", gap: u(2.5) }}>
          <Logo c={c} size={10} style={{ boxShadow: "0 0 0 2px #fff" }} />
          <Text size={6} font={head(t)} color="#ffffff" weight={700} style={{ textAlign: "left" }}>{c.restaurant}</Text>
        </div>
      </div>
      <div style={{ flex: 1, ...col(2.5), justifyContent: "center", padding: u(5) }}>
        {c.label && <Text size={8} font={head(t)} color={t.ink} weight={700}>{c.label}</Text>}
        <QRTile c={c} t={t} size={land ? 40 : 32} ring={t.accent} />
        <Text size={5} font={head(t)} color={t.accent} weight={700}>{c.headline}</Text>
        {c.footer && <Text size={2.8} font={t.font} color={t.muted} weight={400}>{c.footer}</Text>}
      </div>
    </div>
  ),

  pattern: ({ c, t, land, design }) => (
    <div style={{ ...fill, background: t.bg }}>
      <div style={{ ...fill, opacity: design.pattern === "checks" ? 0.9 : 0.35 }}><Pattern kind={design.pattern} color={t.accent} /></div>
      <div style={{ position: "absolute", inset: u(7), background: t.bg, borderRadius: u(4), boxShadow: `0 0 0 ${u(0.6)} ${t.accent}`, display: "flex", flexDirection: land ? "row" : "column", alignItems: "center", justifyContent: "center", gap: u(4), padding: u(5) }}>
        <div style={col(1.5)}>
          <Logo c={c} size={10} />
          <Text size={design.theme.headFont === "condensed" ? 9 : 6} font={head(t)} color={t.ink} weight={700} upper={design.theme.headFont === "condensed"}>{c.restaurant}</Text>
          {c.label && <Text size={4.5} font={t.font} color={t.accent} weight={700} upper tracking={0.12}>{`Table ${c.label}`}</Text>}
        </div>
        <QRTile c={c} t={t} size={land ? 38 : 38} />
        <div style={col(1)}><Text size={design.theme.headFont === "condensed" ? 7 : 5} font={head(t)} color={t.ink} weight={700} upper={design.theme.headFont === "condensed"}>{c.headline}</Text>{c.footer && <Text size={2.8} font={t.font} color={t.muted} weight={400}>{c.footer}</Text>}</div>
      </div>
    </div>
  ),

  leaf: ({ c, t, land }) => (
    <div style={{ ...fill, background: t.bg, overflow: "hidden" }}>
      <Leaf color={t.accent} style={{ left: u(-6), top: u(-6), transform: "rotate(90deg)" }} />
      <Leaf color={t.accent} style={{ right: u(-6), bottom: u(-6), transform: "rotate(-90deg)" }} />
      <div style={{ ...fill, display: "flex", flexDirection: land ? "row" : "column", alignItems: "center", justifyContent: "center", gap: u(4), padding: u(12) }}>
        <div style={col(1.4)}>
          <Logo c={c} size={10} />
          <Text size={7} font={head(t)} color={t.ink} weight={600}>{c.restaurant}</Text>
          {c.label && <Text size={4.2} font={t.font} color={t.accent} upper tracking={0.2} weight={700}>{`Table ${c.label}`}</Text>}
        </div>
        <QRTile c={c} t={t} size={38} round={3} ring={t.accent} />
        <div style={col(1)}><Text size={4.8} font={head(t)} color={t.ink} weight={500} style={{ fontStyle: "italic" }}>{c.headline}</Text>{c.footer && <Text size={2.8} font={t.font} color={t.muted} weight={400}>{c.footer}</Text>}</div>
      </div>
    </div>
  ),

  awning: ({ c, t, land }) => (
    <div style={{ ...fill, background: t.bg, overflow: "hidden" }}>
      <div style={{ position: "absolute", left: 0, right: 0, top: 0, height: u(14), background: `repeating-linear-gradient(90deg, ${t.accent} 0 ${u(7)}, ${t.bg} ${u(7)} ${u(14)})` }} />
      <svg viewBox="0 0 100 6" preserveAspectRatio="none" style={{ position: "absolute", left: 0, right: 0, top: u(14), width: "100%", height: u(3.5) }} aria-hidden="true">
        {Array.from({ length: 10 }, (_, i) => <path key={i} d={`M${i * 10} 0a5 5 0 0 0 10 0Z`} fill={i % 2 ? t.bg : t.accent} stroke={t.accent} strokeWidth=".3" />)}
      </svg>
      <div style={{ position: "absolute", inset: `${u(20)} ${u(6)} ${u(5)}`, display: "flex", flexDirection: land ? "row" : "column", alignItems: "center", justifyContent: "center", gap: u(4) }}>
        <div style={col(0.5)}>
          <Text size={11} font="condensed" color={t.accent} weight={400} upper>{c.restaurant}</Text>
          {c.label && <Text size={6} font="condensed" color={t.ink} weight={400} upper tracking={0.06}>{`Table ${c.label}`}</Text>}
        </div>
        <QRTile c={c} t={t} size={36} round={2} ring={t.ink} />
        <div style={col(0.5)}><Text size={7} font="condensed" color={t.ink} weight={400} upper tracking={0.04}>{c.headline}</Text>{c.footer && <Text size={2.8} font={t.font} color={t.muted} weight={500}>{c.footer}</Text>}</div>
      </div>
    </div>
  ),

  neon: ({ c, t, land }) => {
    const glow = `0 0 ${u(1)} ${t.accent}, 0 0 ${u(3)} ${t.accent}, 0 0 ${u(6)} ${t.accent}`;
    return (
      <div style={{ ...fill, background: t.bg, display: "flex", flexDirection: land ? "row" : "column", alignItems: "center", justifyContent: "center", gap: u(5), padding: u(7) }}>
        <div style={col(1.5)}>
          <Text size={8} font={head(t)} color="#ffffff" weight={700} upper={t.headFont === "condensed"} style={{ textShadow: glow }}>{c.restaurant}</Text>
          {c.label && <Text size={5} font={t.font} color={t.accent} weight={700} upper tracking={0.2}>{`Table ${c.label}`}</Text>}
        </div>
        <div style={{ padding: u(2), borderRadius: u(4), boxShadow: `0 0 0 ${u(0.6)} ${t.accent}, 0 0 ${u(5)} ${t.accent}` }}><QRTile c={c} t={t} size={38} round={2.5} /></div>
        <div style={col(1)}><Text size={6} font={head(t)} color={t.accent} weight={700} upper={t.headFont === "condensed"} style={{ textShadow: glow }}>{c.headline}</Text>{c.footer && <Text size={2.8} font={t.font} color={t.muted} weight={400}>{c.footer}</Text>}</div>
      </div>
    );
  },

  bold: ({ c, t, land }) => (
    <div style={{ ...fill, background: t.bg, padding: u(7), display: "flex", flexDirection: land ? "row" : "column", justifyContent: "space-between", gap: u(4) }}>
      <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", flex: 1 }}>
        <Text size={4} font="grotesk" color={t.ink} weight={600} upper tracking={0.2}>{c.restaurant}{c.label ? ` · Table ${c.label}` : ""}</Text>
        <Text size={land ? 15 : 17} font="condensed" color={t.ink} weight={400} upper style={{ lineHeight: 0.9, textAlign: "left" }}>{c.headline}</Text>
      </div>
      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: u(4) }}>
        <Text size={3.2} font="grotesk" color={t.ink} weight={400} style={{ textAlign: "left", maxWidth: u(40) }}>{c.footer || c.subline}</Text>
        <QRTile c={c} t={{ ...t, qrDark: "#14171f", qrLight: "#ffffff" }} size={land ? 36 : 34} round={2} />
      </div>
    </div>
  ),
};

/** One printed card. Its size comes from the parent; the design scales to fit. */
export function Card({ design, content, accent, landscape, style }: { design: Design; content: CardContent; accent: string; landscape: boolean; style?: CSSProperties }) {
  const t = resolveTheme(design.theme, accent);
  const land = landscape;
  return (
    <div style={{ position: "relative", overflow: "hidden", containerType: "size", background: t.bg, color: t.ink, fontFamily: FONT[t.font], printColorAdjust: "exact", WebkitPrintColorAdjust: "exact", ...style }}>
      {LAYOUTS[design.layout]({ c: content, t, land: Boolean(land), design })}
    </div>
  );
}

/* ---------------------------------------------------------------- formats */

export interface Format {
  id: string; name: string; hint: string;
  card: [number, number];             // mm
  sheet: [number, number];            // mm, the paper
  cols: number; rows: number; gap: number;
  fold?: boolean;                     // a tent: two faces, the top one upside down
}
export const FORMATS: Format[] = [
  { id: "tent", name: "Table tent", hint: "A4 folded in half. Stands on the table, readable from both sides.", card: [210, 148.5], sheet: [210, 297], cols: 1, rows: 1, gap: 0, fold: true },
  { id: "standee", name: "Standee (A5)", hint: "For acrylic or card standees. Two per A4 sheet.", card: [148.5, 210], sheet: [297, 210], cols: 2, rows: 1, gap: 0 },
  { id: "card", name: "Table card (A6)", hint: "Small cards for table stands. Four per A4 sheet.", card: [105, 148.5], sheet: [210, 297], cols: 2, rows: 2, gap: 0 },
  { id: "poster", name: "Poster (A4)", hint: "For the door, window or counter.", card: [210, 297], sheet: [210, 297], cols: 1, rows: 1, gap: 0 },
  { id: "landscape", name: "Counter card", hint: "Wide A5 card for the counter or a frame. Two per A4 sheet.", card: [210, 148.5], sheet: [210, 297], cols: 1, rows: 2, gap: 0 },
  { id: "sticker", name: "Stickers", hint: "8 cm square stickers, six per A4 sticker sheet.", card: [80, 80], sheet: [210, 297], cols: 2, rows: 3, gap: 10 },
];
