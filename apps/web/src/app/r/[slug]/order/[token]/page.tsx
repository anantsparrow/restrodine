"use client";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { AccentButton, Notice, startPayment } from "@/components/guest";
import { api, ApiError } from "@/lib/client";
import { money } from "@/lib/format";
import { type GuestCheckout, onAccent } from "@/lib/guest";
import { type Bill, BillSummary } from "@/components/billing";

interface GuestOrder {
  number: number; status: string; type: string; table: string | null; name: string | null; total: number; subtotal: number; currency: string;
  paymentStatus: string; createdAt: string; canPay: boolean; bill?: Bill; cancelReason: string | null; simulator: boolean;
  items: { name: string; variant: string | null; modifiers: { name: string }[]; quantity: number; note: string | null; lineTotal: number }[];
  restaurant: { name: string; slug: string; accent: string; logoUrl: string | null };
  delivery?: { status: string | null; address: string | null; driver: string | null };
}

const STEPS = [
  { key: "placed", title: "Sent to the restaurant", wait: "Waiting for the restaurant to accept it" },
  { key: "accepted", title: "Being prepared", wait: "The kitchen is on it" },
  { key: "ready", title: "Ready", wait: "Coming out to you" },
  { key: "served", title: "Served", wait: "Enjoy your meal" },
];
const RANK: Record<string, number> = { placed: 0, accepted: 1, preparing: 1, ready: 2, served: 3, completed: 3 };
const DELIVERY_STEPS = [
  { key: "placed", title: "Sent to the restaurant", wait: "Waiting for the restaurant to accept it" },
  { key: "cooking", title: "Being prepared", wait: "The kitchen is on it" },
  { key: "out", title: "Out for delivery", wait: "On its way to you" },
  { key: "delivered", title: "Delivered", wait: "Delivered. Enjoy your meal" },
];
function deliveryRank(status: string, d: string | null) {
  if (d === "delivered" || status === "completed") return 3;
  if (d === "picked_up") return 2;
  return status === "placed" ? 0 : 1;
}

function OrderStatus() {
  const { slug, token } = useParams<{ slug: string; token: string }>();
  const sp = useSearchParams();
  const router = useRouter();
  const simulate = sp.get("simulate");
  const [o, setO] = useState<GuestOrder | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [payErr, setPayErr] = useState<string | null>(null);
  const [menuHref, setMenuHref] = useState(`/r/${slug}`);
  useEffect(() => {
    const t = localStorage.getItem(`rd_table:${slug}`);
    if (t) setMenuHref(`/r/${slug}?t=${encodeURIComponent(t)}`);
  }, [slug]);

  const load = useCallback(async () => {
    try {
      setO(await api<GuestOrder>(`/public/orders/${token}`));
    } catch (e) {
      setError((e as ApiError).message);
    }
  }, [token]);

  useEffect(() => {
    void load();
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 8000);
    return () => clearInterval(t);
  }, [load]);
  useEffect(() => { if (o) document.title = `Order #${o.number} · ${o.restaurant.name}`; }, [o]);

  if (error) return <Notice title="We couldn't find this order" text={error} />;
  if (!o) return <div className="mx-auto max-w-[520px] animate-pulse px-5 pt-10"><div className="h-8 w-1/2 rounded bg-subtle" /><div className="mt-8 h-48 rounded-xl bg-subtle" /></div>;

  const accent = o.restaurant.accent, ink = onAccent(accent);
  const cancelled = o.status === "cancelled";
  const isDelivery = o.type === "delivery";
  const steps = isDelivery ? DELIVERY_STEPS : STEPS;
  const rank = isDelivery ? deliveryRank(o.status, o.delivery?.status ?? null) : RANK[o.status] ?? 0;
  const done = o.status === "completed" && !isDelivery;

  async function pay() {
    setBusy(true);
    setPayErr(null);
    try {
      const co = await api<GuestCheckout>(`/public/orders/${token}/pay`, { method: "POST", body: {} });
      const ok = await startPayment(co, token, { name: o!.restaurant.name, color: accent });
      if (!co.url) { await load(); if (!ok) setBusy(false); }
    } catch (e) {
      setPayErr((e as Error).message);
      setBusy(false);
    }
  }
  async function finishTest(outcome: "paid" | "failed") {
    setBusy(true);
    try {
      await api(`/public/orders/${token}/simulate`, { method: "POST", body: { paymentId: simulate, outcome } });
    } catch (e) {
      setPayErr((e as Error).message);
    }
    router.replace(`/r/${slug}/order/${token}`);
    await load();
    setBusy(false);
  }

  return (
    <div className="mx-auto min-h-dvh max-w-[520px] bg-bg pb-16">
      <header className="flex items-center gap-3 border-b border-line px-5 py-4">
        {o.restaurant.logoUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={o.restaurant.logoUrl} alt="" className="size-9 rounded-lg object-cover ring-1 ring-line" />
        )}
        <p className="min-w-0 flex-1 truncate text-[15px] font-semibold text-heading">{o.restaurant.name}</p>
        <Link href={menuHref} className="text-sm font-medium" style={{ color: accent }}>Menu</Link>
      </header>

      {simulate && o.simulator && o.paymentStatus === "pending" && (
        <section className="mx-5 mt-5 rounded-xl border border-dashed border-warn/60 bg-warn-soft p-4" aria-label="Test payment">
          <p className="text-sm font-semibold text-heading">Test payment</p>
          <p className="mt-0.5 text-[13px] text-muted">This restaurant hasn&apos;t connected a payment account, and this is a test server, so no real money moves. Choose what happens.</p>
          <div className="mt-3 flex gap-2">
            <AccentButton accent={accent} ink={ink} className="h-10 flex-1 text-sm" disabled={busy} onClick={() => void finishTest("paid")}>Pay {money(o.total, o.currency)}</AccentButton>
            <button type="button" disabled={busy} onClick={() => void finishTest("failed")} className="h-10 flex-1 rounded-xl text-sm font-semibold text-heading ring-1 ring-line-strong">Payment fails</button>
          </div>
        </section>
      )}

      <section className="px-5 pt-6">
        <p className="text-[13px] text-muted">{o.table ? `Table ${o.table}` : isDelivery ? "Delivery" : "Takeaway"} · Order #{o.number}</p>
        <h1 className="mt-1 text-2xl font-semibold text-heading" aria-live="polite">
          {cancelled ? "Order cancelled" : done ? "Thank you" : o.delivery?.status === "failed" ? "We couldn't reach you" : steps[rank].wait}
        </h1>
        {isDelivery && !cancelled && o.delivery?.address && <p className="mt-2 text-sm text-ink">To {o.delivery.address}{o.delivery.driver && rank === 2 ? `. ${o.delivery.driver} is bringing it.` : ""}</p>}
        {o.delivery?.status === "failed" && <p className="mt-2 text-sm text-ink">The driver couldn&apos;t deliver your order. The restaurant will call you.</p>}
        {cancelled && <p className="mt-2 text-sm text-ink">{o.cancelReason ?? "The restaurant cancelled this order."} {o.paymentStatus === "paid" && "You paid online; the restaurant will refund you."}</p>}
        {!cancelled && o.type === "takeaway" && o.name && rank >= 2 && !done && <p className="mt-2 text-sm text-ink">We&apos;ll call out <span className="font-semibold">{o.name}</span> at the counter.</p>}

        {!cancelled && (
          <ol className="mt-6">
            {steps.map((s, i) => {
              const reached = i <= rank;
              const current = i === rank && !done;
              return (
                <li key={s.key} className="relative flex gap-3 pb-5 last:pb-0">
                  {i < steps.length - 1 && <span className="absolute top-5 left-[9px] h-[calc(100%-12px)] w-0.5" style={{ background: i < rank ? accent : "var(--color-line)" }} aria-hidden="true" />}
                  <span className={`relative mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full ${reached ? "" : "ring-2 ring-line-strong"}`} style={reached ? { background: accent } : undefined}>
                    {current && <span className="absolute inset-0 animate-ping rounded-full opacity-40" style={{ background: accent }} />}
                    {reached && <svg viewBox="0 0 16 16" className="size-3" fill="none" stroke={ink} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7" /></svg>}
                  </span>
                  <span className={`text-[15px] ${reached ? "font-medium text-heading" : "text-muted"}`}>{s.title}</span>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      <section className="mx-5 mt-8 rounded-xl ring-1 ring-line">
        <ul className="divide-y divide-line px-4">
          {o.items.map((l, i) => (
            <li key={i} className="flex gap-3 py-3 text-sm">
              <span className="w-6 shrink-0 font-semibold text-heading tabular-nums">{l.quantity}×</span>
              <span className="min-w-0 flex-1">
                <span className="text-heading">{l.name}</span>
                {(l.variant || l.modifiers.length > 0) && <span className="block text-[13px] text-muted">{[l.variant, ...l.modifiers.map((m) => m.name)].filter(Boolean).join(", ")}</span>}
                {l.note && <span className="block text-[13px] text-muted">&ldquo;{l.note}&rdquo;</span>}
              </span>
              <span className="text-heading tabular-nums">{money(l.lineTotal, o.currency)}</span>
            </li>
          ))}
        </ul>
        <div className="border-t border-line px-4 py-3">
          {o.bill ? <BillSummary bill={o.bill} currency={o.currency} compact /> : (
            <div className="flex items-center justify-between"><span className="text-sm text-muted">Total</span><span className="text-base font-semibold text-heading tabular-nums">{money(o.total, o.currency)}</span></div>
          )}
        </div>
        <div className="border-t border-line px-4 py-3">
          {o.paymentStatus === "paid" ? (
            <p className="text-sm font-medium text-ok">Paid. Thank you.</p>
          ) : o.paymentStatus === "pending" && !simulate ? (
            <p className="text-sm text-muted">Waiting for your payment to finish. If you closed the payment page, pay again below.</p>
          ) : !cancelled ? (
            <p className="text-sm text-muted">{isDelivery ? (o.canPay ? "Pay now, or pay the driver when your order arrives." : "Pay the driver when your order arrives.") : o.canPay ? "Pay now, or pay at your table or the counter." : "Pay at your table or the counter."}</p>
          ) : null}
          {o.canPay && !simulate && o.paymentStatus !== "paid" && (
            <AccentButton accent={accent} ink={ink} className="mt-3 w-full" disabled={busy} onClick={() => void pay()}>{busy ? "Opening payment…" : `Pay ${money(o.total, o.currency)} now`}</AccentButton>
          )}
          {payErr && <p role="alert" className="mt-2 text-[13px] text-bad">{payErr}</p>}
        </div>
      </section>

      <p className="mt-6 text-center text-[13px] text-muted">
        <Link href={menuHref} className="font-medium" style={{ color: accent }}>Order something else</Link>
      </p>
    </div>
  );
}

export default function Page() {
  return <Suspense fallback={null}><OrderStatus /></Suspense>;
}
