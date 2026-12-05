"use client";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { type Bill, BillSummary } from "@/components/billing";
import { api, type ApiError } from "@/lib/client";
import { money } from "@/lib/format";
import { useLive } from "@/lib/orders";
import { qrSvg } from "@/lib/qr";

interface Line { id: string; name: string; quantity: number; variant: string | null; modifiers: { name: string }[]; lineTotal: number }
interface Data {
  branchId: string; upiId: string | null;
  restaurant: { name: string; accent: string; logoUrl: string | null; currency: string };
  order: null | { id: string; number: number; status: string; type: string; table: string | null; items: Line[]; bill: Bill };
  /** A Razorpay QR sent from the POS for this bill: it confirms itself. */
  devicePayment?: { status: string; qrImage: string | null; amount: number } | null;
}

/** The screen that faces the guest at the counter. It follows whatever order the POS has open. */
function Display() {
  const sp = useSearchParams();
  const branch = sp.get("branchId") ?? "";
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [qr, setQr] = useState("");
  const load = useCallback(async () => {
    try { setData(await api<Data>(`/display${branch ? `?branchId=${branch}` : ""}`)); setErr(null); }
    catch (e) { setErr((e as ApiError).message); }
  }, [branch]);
  useEffect(() => { void load(); }, [load]);
  useLive(() => void load());

  const o = data?.order;
  const due = o?.bill.balance ?? 0;
  const upi = data?.upiId && o && due > 0 && data.restaurant.currency === "INR"
    ? `upi://pay?pa=${encodeURIComponent(data.upiId)}&pn=${encodeURIComponent(data.restaurant.name)}&am=${(due / 100).toFixed(2)}&cu=INR&tn=${encodeURIComponent(`Order ${o.number}`)}`
    : "";
  useEffect(() => { if (upi) void qrSvg(upi).then(setQr); else setQr(""); }, [upi]);

  if (err) return <main className="flex min-h-screen items-center justify-center p-8 text-center text-muted">{err}</main>;
  if (!data) return <main className="min-h-screen bg-app" />;
  const accent = data.restaurant.accent;
  const cur = data.restaurant.currency;
  const paid = o && o.bill.total > 0 && due <= 0;

  if (!o || o.items.length === 0) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-6 bg-app p-10 text-center">
        {data.restaurant.logoUrl ? <img src={data.restaurant.logoUrl} alt="" className="size-24 rounded-2xl object-cover" /> : <span className="flex size-24 items-center justify-center rounded-2xl text-4xl font-semibold text-white" style={{ background: accent }}>{data.restaurant.name[0]}</span>}
        <h1 className="text-5xl font-semibold tracking-tight text-heading">Welcome to {data.restaurant.name}</h1>
        <p className="text-xl text-muted">Your order will show here as it&apos;s taken.</p>
      </main>
    );
  }

  return (
    <main className="grid min-h-screen grid-cols-[1fr_minmax(380px,34%)] bg-app">
      <section className="flex min-h-0 flex-col p-10">
        <header className="mb-8 flex items-center gap-4">
          {data.restaurant.logoUrl && <img src={data.restaurant.logoUrl} alt="" className="size-12 rounded-xl object-cover" />}
          <div>
            <p className="text-lg text-muted">{data.restaurant.name}</p>
            <h1 className="text-3xl font-semibold tracking-tight text-heading">Order #{o.number}{o.table ? ` · Table ${o.table}` : ""}</h1>
          </div>
        </header>
        <ul className="min-h-0 flex-1 space-y-4 overflow-hidden text-2xl">
          {o.items.map((i) => (
            <li key={i.id} className="flex items-baseline gap-4">
              <span className="w-12 shrink-0 font-semibold text-heading tabular-nums">{i.quantity}×</span>
              <span className="min-w-0 flex-1">
                <span className="text-heading">{i.name}</span>
                {(i.variant || i.modifiers.length > 0) && <span className="block text-lg text-muted">{[i.variant, ...i.modifiers.map((m) => m.name)].filter(Boolean).join(", ")}</span>}
              </span>
              <span className="text-ink tabular-nums">{money(i.lineTotal, cur, { exact: true })}</span>
            </li>
          ))}
        </ul>
      </section>
      <aside className="flex flex-col justify-between bg-bg p-10 shadow-card ring-1 ring-line">
        <div className="text-xl [&_dd]:text-xl [&_dt]:text-xl"><BillSummary bill={o.bill} currency={cur} /></div>
        {paid ? (
          <div className="rounded-2xl p-8 text-center text-white" style={{ background: accent }}>
            <p className="text-4xl font-semibold">Thank you</p>
            <p className="mt-2 text-lg opacity-90">Paid {money(o.bill.paid, cur, { exact: true })}. See you again soon.</p>
          </div>
        ) : (
          <div className="text-center">
            <p className="text-lg text-muted">To pay</p>
            <p className="text-6xl font-semibold tracking-tight text-heading tabular-nums">{money(due, cur, { exact: true })}</p>
            {data.devicePayment?.status === "pending" && data.devicePayment.qrImage ? (
              <figure className="mt-6 flex flex-col items-center">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={data.devicePayment.qrImage} alt="UPI QR code for this amount" className="w-64 rounded-xl bg-white ring-1 ring-line" />
                <figcaption className="mt-3 text-base text-muted">Scan with any UPI app. {money(data.devicePayment.amount, cur, { exact: true })} is filled in, and the bill closes when you pay.</figcaption>
              </figure>
            ) : qr && (
              <figure className="mt-6 flex flex-col items-center">
                <div className="size-56 rounded-xl bg-white p-3 ring-1 ring-line [&_svg]:size-full" dangerouslySetInnerHTML={{ __html: qr }} />
                <figcaption className="mt-3 text-base text-muted">Scan with any UPI app · {data.upiId}</figcaption>
              </figure>
            )}
          </div>
        )}
      </aside>
    </main>
  );
}

export default function DisplayPage() {
  return <Suspense fallback={<main className="min-h-screen bg-app" />}><Display /></Suspense>;
}
