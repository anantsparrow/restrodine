"use client";
import { api } from "./client";

/**
 * Prints on the restaurant's own printer through its print agent when one is set up; otherwise opens the
 * browser's print page. Returns a short line for a toast.
 */
async function viaAgent(path: string, fallback: string): Promise<string> {
  const w = window.open("", "_blank"); // open now, while the click still counts, so pop-up blockers allow it
  try {
    const r = await api<{ queued: number }>(path, { method: "POST", body: {} });
    if (r.queued > 0) {
      w?.close();
      return r.queued === 1 ? "Sent to the printer" : `Sent to ${r.queued} printers`;
    }
  } catch {
    /* fall back to the browser */
  }
  if (w) w.location.href = fallback;
  else window.open(fallback, "_blank");
  return "Opened the print page";
}

export const printBill = (orderId: string) => viaAgent(`/orders/${orderId}/print`, `/app/orders/${orderId}/bill`);
export const printKot = (kotId: string) => viaAgent(`/kots/${kotId}/print`, `/app/kots/${kotId}/print`);
