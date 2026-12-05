/** Digits after the decimal point for each currency (KWD, BHD and OMR use three). */
const DIGITS: Record<string, number> = { KWD: 3, BHD: 3, OMR: 3 };
export const minorDigits = (currency: string) => DIGITS[currency] ?? 2;

const cache = new Map<string, Intl.NumberFormat>();
function nf(currency: string, digits: number) {
  const k = `${currency}|${digits}`;
  let f = cache.get(k);
  if (!f) {
    f = new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en-US", { style: "currency", currency, minimumFractionDigits: digits, maximumFractionDigits: digits });
    cache.set(k, f);
  }
  return f;
}

/** Money stored in minor units (paise, cents): money(99900, "INR") → ₹999. Whole amounts drop the decimals. */
export function money(minor: number, currency: string, opts?: { exact?: boolean }) {
  const d = minorDigits(currency);
  const v = minor / 10 ** d;
  return nf(currency, !opts?.exact && Number.isInteger(v) ? 0 : d).format(v);
}

/** A typed price ("999.50") to minor units, or null when it isn't a number. */
export function toMinor(input: string, currency: string): number | null {
  const s = input.replace(/[, ]/g, "").trim();
  if (s === "") return null;
  if (!/^\d+(\.\d+)?$/.test(s)) return NaN;
  return Math.round(Number(s) * 10 ** minorDigits(currency));
}
export const fromMinor = (minor: number | null | undefined, currency: string) => (minor == null ? "" : String(minor / 10 ** minorDigits(currency)));

export function date(v: string | null | undefined) {
  if (!v) return "—";
  return new Date(v).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}
export function dateTime(v: string | null | undefined) {
  if (!v) return "—";
  return new Date(v).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
}
/** Whole days from now until v (negative once passed). */
export function daysUntil(v: string | null | undefined) {
  if (!v) return null;
  return Math.ceil((new Date(v).getTime() - Date.now()) / 86_400_000);
}
export function ago(v: string | null | undefined) {
  if (!v) return "Never";
  const s = (Date.now() - new Date(v).getTime()) / 1000;
  if (s < 60) return "Just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
  return date(v);
}

export const CYCLE_LABEL: Record<string, string> = { monthly: "Monthly", yearly: "Yearly" };
export const STATUS: Record<string, { label: string; tone: "ok" | "bad" | "warn" | "neutral" | "brand" }> = {
  trialing: { label: "Trial", tone: "brand" },
  active: { label: "Active", tone: "ok" },
  past_due: { label: "Past due", tone: "warn" },
  expired: { label: "Expired", tone: "bad" },
  suspended: { label: "Suspended", tone: "bad" },
  paid: { label: "Paid", tone: "ok" },
  pending: { label: "Pending", tone: "neutral" },
  failed: { label: "Failed", tone: "bad" },
  canceled: { label: "Canceled", tone: "neutral" },
};
