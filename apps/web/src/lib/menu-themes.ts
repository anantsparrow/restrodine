/**
 * How the guest menu looks after a QR scan. Each theme sets the page's own palette (the same CSS
 * variables the app's tokens read, so every sheet and button follows), a heading font, and how dishes,
 * the header and the category tabs are laid out. The restaurant's accent colour still runs through all
 * of them. The server keeps the list of ids in step (menuThemes in server/internal/api/ordering.go).
 */
export type MenuLayout = "list" | "cards" | "grid" | "text";
export type MenuHeader = "cover" | "hero" | "centered" | "band";

export interface MenuTheme {
  id: string;
  name: string;
  hint: string;
  dark: boolean;
  /** CSS variables for the page: bg, subtle, hover, line, line-strong, heading, ink, muted, faint. */
  vars: Record<string, string>;
  /** Font for the restaurant name, section titles and dish names. Body text stays in the app font. */
  head: string;
  layout: MenuLayout;
  header: MenuHeader;
  tabs: "pill" | "underline";
  /** Corner radius of dish cards and photos, in px. */
  radius: number;
  /** Section titles in capitals with wide spacing. */
  caps?: boolean;
}

const SANS = "var(--font-sans)";
const SERIF = "var(--pf-serif), Georgia, serif";
const ELEGANT = "var(--pf-elegant), Georgia, serif";
const CONDENSED = "var(--pf-condensed), Impact, sans-serif";
const HAND = "var(--pf-hand), cursive";
const GROTESK = "var(--pf-grotesk), var(--font-sans)";

export const MENU_THEMES: MenuTheme[] = [
  { id: "classic", name: "Classic", hint: "Clean list with photos on the side", dark: false, vars: {}, head: SANS, layout: "list", header: "cover", tabs: "pill", radius: 12 },
  {
    id: "photo", name: "Photo first", hint: "Big dish photos, like a delivery app", dark: false, vars: {}, head: SANS, layout: "cards", header: "hero", tabs: "underline", radius: 16,
  },
  {
    id: "cafe", name: "Cafe", hint: "Warm cream, serif, two-column grid", dark: false, head: SERIF, layout: "grid", header: "hero", tabs: "pill", radius: 16,
    vars: { bg: "#f8f3ea", subtle: "#efe6d6", hover: "#eadfcb", line: "#e2d6c0", "line-strong": "#cdbd9f", heading: "#2b1d12", ink: "#3d2d20", muted: "#7a6a58", faint: "#a89886" },
  },
  {
    id: "fine", name: "Fine dining", hint: "Ivory, elegant serif, a printed price list", dark: false, head: ELEGANT, layout: "text", header: "centered", tabs: "underline", radius: 4, caps: true,
    vars: { bg: "#fbf8f2", subtle: "#f2ede3", hover: "#ece5d7", line: "#e6dfd0", "line-strong": "#d3c9b5", heading: "#1f1a14", ink: "#2f2922", muted: "#7d7466", faint: "#a69d8d" },
  },
  {
    id: "night", name: "Night", hint: "Dark, for bars and late kitchens", dark: true, head: GROTESK, layout: "list", header: "hero", tabs: "pill", radius: 12,
    vars: { bg: "#111214", subtle: "#1b1d21", hover: "#23262b", line: "#2a2d33", "line-strong": "#3a3e45", heading: "#f4f4f5", ink: "#d9dadd", muted: "#9a9ca3", faint: "#6b6e75" },
  },
  {
    id: "street", name: "Street food", hint: "Loud headline band, bold condensed type", dark: false, head: CONDENSED, layout: "cards", header: "band", tabs: "pill", radius: 10, caps: true,
    vars: { bg: "#fffaf0", subtle: "#fff1d6", hover: "#ffe9c2", line: "#f1dfb8", "line-strong": "#e2c88f", heading: "#1c1206", ink: "#2c2010", muted: "#6f5d40", faint: "#a08d6c" },
  },
  {
    id: "minimal", name: "Minimal", hint: "White, no photos, quick to read", dark: false, head: GROTESK, layout: "text", header: "centered", tabs: "underline", radius: 6,
    vars: { bg: "#ffffff", subtle: "#f5f5f5", hover: "#efefef", line: "#ececec", "line-strong": "#d9d9d9", heading: "#111111", ink: "#222222", muted: "#707070", faint: "#9e9e9e" },
  },
  {
    id: "chalk", name: "Chalkboard", hint: "Cafe board, handwritten headings", dark: true, head: HAND, layout: "text", header: "centered", tabs: "underline", radius: 8,
    vars: { bg: "#1f2a24", subtle: "#26332c", hover: "#2d3b33", line: "#34443a", "line-strong": "#45574b", heading: "#f3f1e7", ink: "#e2e0d4", muted: "#b5b8a8", faint: "#868a7c" },
  },
];

export function menuTheme(id: string | null | undefined): MenuTheme {
  return MENU_THEMES.find((t) => t.id === id) ?? MENU_THEMES[0];
}

/** The style for the element that wraps a themed page. */
export function themeStyle(t: MenuTheme, accent: string): React.CSSProperties {
  const s: Record<string, string> = { "--accent": accent, "--menu-head": t.head };
  for (const [k, v] of Object.entries(t.vars)) s[`--${k}`] = v;
  if (t.dark) s.colorScheme = "dark";
  return s as React.CSSProperties;
}
