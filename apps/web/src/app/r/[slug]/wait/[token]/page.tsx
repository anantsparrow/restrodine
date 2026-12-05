"use client";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Notice } from "@/components/guest";
import { api } from "@/lib/client";
import { onAccent } from "@/lib/guest";

interface Place {
  name: string; partySize: number; status: "waiting" | "called" | "seated" | "left" | "cancelled"; ahead: number; quotedMins: number | null; createdAt: string; calledAt: string | null; table: string | null;
  restaurant: { name: string; accent: string; logoUrl: string | null };
}

/** A waiting guest's place in the queue, refreshed every few seconds. */
export default function WaitStatus() {
  const { slug, token } = useParams<{ slug: string; token: string }>();
  const [p, setP] = useState<Place | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const load = useCallback(() => api<Place>(`/public/wait/${token}`).then(setP).catch((e) => setError((e as Error).message)), [token]);
  useEffect(() => {
    void load();
    const t = setInterval(() => { setNow(Date.now()); if (document.visibilityState === "visible") void load(); }, 10_000);
    return () => clearInterval(t);
  }, [load]);
  const prev = p?.status;
  useEffect(() => { if (prev === "called" && "vibrate" in navigator) navigator.vibrate?.([300, 150, 300]); }, [prev]);
  useEffect(() => { if (p && p.status !== "waiting" && p.status !== "called") localStorage.removeItem(`rd_wait:${slug}`); }, [p, slug]);
  if (error) return <Notice title="We couldn't find your place" text={error} />;
  if (!p) return null;
  const accent = p.restaurant.accent, ink = onAccent(accent);
  const waited = Math.max(0, Math.round((now - new Date(p.createdAt).getTime()) / 60000));
  async function leave() {
    if (!confirm("Leave the queue?")) return;
    await api(`/public/wait/${token}/cancel`, { method: "POST", body: {} }).catch(() => {});
    void load();
  }
  return (
    <div className="mx-auto min-h-dvh max-w-[480px] bg-bg px-5 pt-10 pb-16 text-center">
      <p className="text-sm text-muted">{p.restaurant.name}</p>
      {p.status === "called" ? (
        <div className="mt-8 rounded-2xl px-6 py-10" style={{ background: accent, color: ink }} aria-live="assertive">
          <p className="text-3xl font-semibold">Your table is ready</p>
          <p className="mt-2 text-[15px] opacity-90">{p.name}, please come to the host stand{p.table ? ` for table ${p.table}` : ""}.</p>
        </div>
      ) : p.status === "waiting" ? (
        <div className="mt-8" aria-live="polite">
          <p className="text-[15px] text-muted">{p.ahead === 0 ? "You're next" : "Parties ahead of you"}</p>
          <p className="mt-1 text-[88px] leading-none font-semibold tabular-nums" style={{ color: accent }}>{p.ahead === 0 ? "1st" : p.ahead}</p>
          <p className="mt-4 text-sm text-muted">{p.name} · {p.partySize} {p.partySize === 1 ? "guest" : "guests"} · waiting {waited} min{p.quotedMins != null ? ` of about ${p.quotedMins}` : ""}</p>
          <p className="mt-6 text-[13px] text-muted">Keep this page open. It updates by itself.</p>
          <button type="button" onClick={() => void leave()} className="mt-8 text-sm font-medium text-bad">Leave the queue</button>
        </div>
      ) : (
        <div className="mt-8"><p className="text-2xl font-semibold text-heading">{p.status === "seated" ? "Enjoy your meal" : "You've left the queue"}</p></div>
      )}
    </div>
  );
}
