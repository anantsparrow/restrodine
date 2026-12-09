"use client";
import { useEffect, useState } from "react";
import { api } from "./client";

/** The restaurant's permanent QR links (restrodine.net/q/CODE): its menu, each table, the waitlist and booking. */
export interface QrLinks { menu: string; wait?: string; book?: string; tables: Record<string, string> }

/**
 * What every printed or downloaded QR code should encode. The codes never change, so printed QR codes keep
 * working when the restaurant's address, domain or name changes. Pass a key that changes when tables are
 * added or a table's QR is replaced, so their codes are fetched again.
 */
export function useQrLinks(key = "", enabled = true) {
  const [links, setLinks] = useState<QrLinks | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    api<QrLinks>("/qr-links", { method: "POST" })
      .then((l) => { if (live) { setLinks(l); setError(null); } })
      .catch((e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [key, enabled]);
  return { links, error };
}
