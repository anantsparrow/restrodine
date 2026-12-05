"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Notice } from "@/components/guest";
import { api, ApiError } from "@/lib/client";

interface View {
  name: string; status: string; partySize: number; startsAt: string; timezone: string; canCancel: boolean;
  restaurant: { name: string; slug: string; accent: string; logoUrl: string | null; phone: string | null; address: string | null };
}
const HEAD: Record<string, string> = {
  requested: "Booking requested", confirmed: "You're booked", seated: "Enjoy your meal", completed: "Thanks for coming", cancelled: "Booking cancelled", no_show: "We missed you",
};

export default function BookingView() {
  const { slug, token } = useParams<{ slug: string; token: string }>();
  const [v, setV] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api<View>(`/public/bookings/${token}`).then(setV, (e) => setError((e as ApiError).message)), [token]);
  useEffect(() => { void load(); }, [load]);
  if (error) return <Notice title="We couldn't find this booking" text={error} />;
  if (!v) return <div className="mx-auto max-w-[520px] animate-pulse px-5 pt-10"><div className="h-8 w-1/2 rounded bg-subtle" /><div className="mt-8 h-40 rounded-xl bg-subtle" /></div>;
  const at = new Date(v.startsAt);
  const when = at.toLocaleString("en-IN", { timeZone: v.timezone, weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" });
  const accent = v.restaurant.accent;

  async function cancel() {
    setBusy(true);
    try { await api(`/public/bookings/${token}/cancel`, { method: "POST" }); await load(); } catch (e) { setError((e as ApiError).message); }
    setBusy(false);
    setConfirming(false);
  }

  return (
    <div className="mx-auto min-h-dvh max-w-[520px] bg-bg px-5 pt-10 pb-16">
      <p className="text-[13px] text-muted">{v.restaurant.name}</p>
      <h1 className="mt-1 text-2xl font-semibold text-heading" aria-live="polite">{HEAD[v.status] ?? "Your booking"}</h1>
      {v.status === "requested" && <p className="mt-2 text-sm text-ink">The restaurant will confirm shortly. Keep this page to check.</p>}
      <dl className="mt-6 space-y-3 rounded-2xl p-5 ring-1 ring-line">
        <div className="flex justify-between gap-4"><dt className="text-muted">Name</dt><dd className="font-medium text-heading">{v.name}</dd></div>
        <div className="flex justify-between gap-4"><dt className="text-muted">When</dt><dd className="text-right font-medium text-heading">{when}</dd></div>
        <div className="flex justify-between gap-4"><dt className="text-muted">Guests</dt><dd className="font-medium text-heading">{v.partySize}</dd></div>
        {v.restaurant.address && <div className="flex justify-between gap-4"><dt className="text-muted">Where</dt><dd className="text-right text-heading">{v.restaurant.address}</dd></div>}
      </dl>
      {v.restaurant.phone && <p className="mt-4 text-sm text-muted">Running late or need to change it? Call <a href={`tel:${v.restaurant.phone}`} className="font-medium" style={{ color: accent }}>{v.restaurant.phone}</a>.</p>}
      {v.canCancel && (
        confirming ? (
          <div className="mt-6 rounded-xl bg-subtle p-4">
            <p className="text-sm text-heading">Cancel this booking?</p>
            <div className="mt-3 flex gap-2">
              <button type="button" onClick={() => setConfirming(false)} className="h-10 flex-1 rounded-xl text-sm font-medium text-heading ring-1 ring-line">Keep it</button>
              <button type="button" disabled={busy} onClick={() => void cancel()} className="h-10 flex-1 rounded-xl bg-bad text-sm font-medium text-white disabled:opacity-50">{busy ? "Cancelling…" : "Cancel booking"}</button>
            </div>
          </div>
        ) : <button type="button" onClick={() => setConfirming(true)} className="mt-6 text-sm text-muted underline underline-offset-2">Cancel booking</button>
      )}
      <p className="mt-10 text-center text-[12px] text-faint"><Link href={`/r/${slug}`}>See the menu</Link></p>
    </div>
  );
}
