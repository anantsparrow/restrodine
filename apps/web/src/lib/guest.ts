"use client";
import { useEffect, useState } from "react";
import type { Category, Group } from "./menu";
import type { RazorpayOrder } from "./razorpay";

export interface GuestMenu {
  restaurant: { name: string; slug: string; currency: string; address: string | null; phone: string | null; logoUrl: string | null; coverUrl: string | null; accent: string; theme?: string; welcome: string };
  table: string | null;
  ordering: { open: boolean; reason: string; payMode: "later" | "now" | "either"; askName: boolean; askPhone: boolean; waiter: boolean; takeaway?: boolean;
    delivery: null | { fee: number; freeAbove: number | null; minOrder: number; areaNote: string; etaMinutes: number } };
  booking?: boolean;
  coupons?: boolean;
  branch?: { id: string; name: string };
  branches?: { id: string; name: string }[] | null;
  pairings?: Record<string, string[]>;
  categories: Category[];
  groups: Group[];
}

export interface CartLine { key: string; itemId: string; variantId: string; options: string[]; quantity: number; note: string; name: string; detail: string; unit: number }

export interface GuestCheckout { gateway: string; url?: string; razorpay?: RazorpayOrder }

/** The cart lives in this browser only, per restaurant and table, so a refresh or a closed tab keeps it. */
export function useCart(slug: string, table: string) {
  const key = `rd_cart:${slug}:${table}`;
  const [lines, setLines] = useState<CartLine[]>([]);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const v = JSON.parse(raw) as { at: number; lines: CartLine[] };
        // A cart from yesterday's visit is stale.
        if (Date.now() - v.at < 6 * 3600_000) setLines(v.lines);
      }
    } catch { /* start empty */ }
    setReady(true);
  }, [key]);
  useEffect(() => {
    if (ready) localStorage.setItem(key, JSON.stringify({ at: Date.now(), lines }));
  }, [key, lines, ready]);
  return {
    lines,
    add(l: Omit<CartLine, "key">) {
      const k = `${l.itemId}|${l.variantId}|${[...l.options].sort().join(",")}|${l.note.trim()}`;
      setLines((ls) => (ls.some((x) => x.key === k) ? ls.map((x) => (x.key === k ? { ...x, quantity: Math.min(99, x.quantity + l.quantity) } : x)) : [...ls, { ...l, key: k }]));
    },
    setQty(k: string, q: number) {
      setLines((ls) => (q <= 0 ? ls.filter((x) => x.key !== k) : ls.map((x) => (x.key === k ? { ...x, quantity: Math.min(99, q) } : x))));
    },
    clear: () => setLines([]),
    count: lines.reduce((s, l) => s + l.quantity, 0),
    total: lines.reduce((s, l) => s + l.unit * l.quantity, 0),
  };
}

/** White or near-black text, whichever reads better on the accent. */
export function onAccent(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.45 ? "#14171f" : "#ffffff";
}

/** My recent orders at this restaurant, so a guest who closed the tab can get back to the status page. */
export function rememberOrder(slug: string, token: string, number: number) {
  try {
    const k = `rd_orders:${slug}`;
    const list = (JSON.parse(localStorage.getItem(k) ?? "[]") as { token: string; number: number; at: number }[]).filter((o) => Date.now() - o.at < 12 * 3600_000);
    localStorage.setItem(k, JSON.stringify([{ token, number, at: Date.now() }, ...list.filter((o) => o.token !== token)].slice(0, 5)));
  } catch { /* optional */ }
}
export function recentOrders(slug: string): { token: string; number: number; at: number }[] {
  try {
    return (JSON.parse(localStorage.getItem(`rd_orders:${slug}`) ?? "[]") as { token: string; number: number; at: number }[]).filter((o) => Date.now() - o.at < 12 * 3600_000);
  } catch {
    return [];
  }
}
