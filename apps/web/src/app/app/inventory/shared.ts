import { minorDigits } from "@/lib/format";

export type Unit = "g" | "kg" | "ml" | "l" | "pc";
export const UNITS: { value: Unit; label: string }[] = [
  { value: "kg", label: "Kilograms (kg)" }, { value: "g", label: "Grams (g)" },
  { value: "l", label: "Litres (l)" }, { value: "ml", label: "Millilitres (ml)" }, { value: "pc", label: "Pieces (pc)" },
];

export interface StockItem {
  id: string; name: string; unit: Unit; category: string; reorderLevel: number; cost: number; isActive: boolean;
  qty: number; value: number; usedIn: number; status: "ok" | "low" | "out"; lastMove: string | null;
}
export interface StockList {
  branchId: string; branches: { id: string; name: string }[]; items: StockItem[]; categories: string[];
  summary: { value: number; low: number; out: number };
}
export interface Movement {
  id: number; kind: string; item: string; itemId: string; unit: Unit; qty: number; unitCost: number; branch: string;
  orderNumber: number | null; orderId: string | null; supplier: string | null; reference: string | null; note: string | null; by: string | null; at: string;
}

export const KIND: Record<string, string> = {
  purchase: "Purchase", sale: "Used in orders", return: "Returned from order", waste: "Waste", count: "Stock count",
  transfer_in: "Transfer in", transfer_out: "Transfer out",
};

/** 1.5 kg, 250 g, 12 pc. Up to three decimals, trailing zeros dropped. */
export const qty = (v: number, unit: string) => `${v.toLocaleString("en-IN", { maximumFractionDigits: 3 })} ${unit}`;

/** A cost per unit: ₹0.09 per g. Small unit costs keep their extra decimals. */
export function unitCost(minor: number, currency: string) {
  const d = minorDigits(currency);
  const major = minor / 10 ** d;
  return new Intl.NumberFormat("en-IN", { style: "currency", currency, minimumFractionDigits: d, maximumFractionDigits: major > 0 && major < 1 ? Math.max(d, 4) : d }).format(major);
}

/** Major units typed by a person ("0.09") to minor units, allowing four decimals beyond the currency's. */
export function costToMinor(input: string, currency: string): number | null {
  const v = input.trim();
  if (v === "") return 0;
  if (!/^\d+(\.\d{0,6})?$/.test(v)) return null;
  return Number(v) * 10 ** minorDigits(currency);
}
