"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { useMe } from "@/components/app-shell";
import { CycleSwitch, PlanCards, cyclesOf } from "@/components/plan-cards";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Dialog, Empty, PageHeader, Skeleton, SkeletonRows } from "@/components/ui";
import { api, useApi } from "@/lib/client";
import { loadRazorpay, type RazorpayOrder } from "@/lib/razorpay";
import { CYCLE_LABEL, date, money, STATUS } from "@/lib/format";
import { priceOf, type Cycle, type Feature, type LimitDef, type Payment, type Plan, type Restaurant } from "@/lib/types";

interface BillingData {
  restaurant: Restaurant;
  currentPlan: Plan;
  plans: Plan[];
  usage: Record<string, number>;
  payments: Payment[];
  gateways: { id: string; label: string }[];
  features: Feature[];
  limits: LimitDef[];
  graceDays: number;
  taxRateBp: number;
}

function BillingInner() {
  const { data, loading, reload } = useApi<BillingData>("/billing");
  const { refreshMe } = useMe();
  const params = useSearchParams();
  const router = useRouter();
  const toast = useToast();
  const [cycle, setCycle] = useState<Cycle | null>(null);
  const [buying, setBuying] = useState<Plan | null>(null);
  const [confirming, setConfirming] = useState<string | null>(params.get("payment"));

  useEffect(() => {
    if (data && !cycle) setCycle(data.restaurant.billingCycle && cyclesOf(data.plans).includes(data.restaurant.billingCycle) ? data.restaurant.billingCycle : cyclesOf(data.plans)[0] ?? "monthly");
  }, [data, cycle]);

  // Back from a gateway: wait for the payment to be confirmed (by webhook or by asking the gateway).
  useEffect(() => {
    if (!confirming) return;
    let stop = false;
    let tries = 0;
    const tick = async () => {
      const r = await api<{ status: string }>(`/billing/payments/${confirming}`).catch(() => null);
      if (stop) return;
      if (r?.status === "paid") {
        toast("Payment received. Your plan is active.");
        setConfirming(null);
        router.replace("/app/billing");
        void reload();
        void refreshMe();
      } else if (r?.status === "failed" || ++tries > 20) {
        if (r?.status === "failed") toast("The payment didn't go through.", "bad");
        setConfirming(null);
        router.replace("/app/billing");
        void reload();
      } else setTimeout(tick, 2000);
    };
    void tick();
    return () => { stop = true; };
  }, [confirming, router, reload, refreshMe, toast]);

  if (loading && !data) return <div><Skeleton className="h-9 w-48" /><Skeleton className="mt-8 h-40 w-full" /></div>;
  if (!data || !cycle) return null;
  const r = data.restaurant;

  return (
    <div>
      <PageHeader title="Billing" description="Your plan, what you're using, and past payments." />
      {params.get("expired") && r.status === "expired" && <div className="mb-6"><Banner tone="bad">Your subscription has ended, so the rest of Restrodine is paused. Choose a plan below to carry on where you left off. Your data is safe.</Banner></div>}
      {params.get("canceled") && <div className="mb-6"><Banner onClose={() => router.replace("/app/billing")}>The payment was cancelled. Nothing was charged.</Banner></div>}
      {confirming && <div className="mb-6"><Banner>Confirming your payment…</Banner></div>}

      <Card flush>
        <div className="grid divide-y divide-line md:grid-cols-[1.2fr_1fr] md:divide-x md:divide-y-0">
          <div className="p-5">
            <p className="text-[13px] text-muted">Current plan</p>
            <div className="mt-1 flex items-center gap-2">
              <span className="text-xl font-semibold text-heading">{data.currentPlan.name}</span>
              <Badge tone={STATUS[r.status]?.tone}>{STATUS[r.status]?.label}</Badge>
            </div>
            <p className="mt-2 text-sm text-muted">
              {r.status === "trialing" && `Free trial until ${date(r.trialEndsAt)}. Choose a plan before then to keep everything running.`}
              {r.status === "active" && `${CYCLE_LABEL[r.billingCycle ?? "monthly"]}, paid until ${date(r.currentPeriodEnd)}. Renew early and the new period starts when this one ends.`}
              {r.status === "past_due" && `Ran out on ${date(r.currentPeriodEnd)}. You have ${data.graceDays} days from then to renew before the account pauses.`}
              {r.status === "expired" && "Ended. Choose a plan to unlock the account."}
              {r.status === "suspended" && "Suspended by the platform. Contact support."}
            </p>
          </div>
          <div className="p-5">
            <p className="mb-3 text-[13px] text-muted">Usage</p>
            <ul className="space-y-3">
              {data.limits.filter((l) => data.usage[l.key] != null).map((l) => {
                const used = data.usage[l.key];
                const lim = l.key === "branches" && !r.plan.features.includes("multi_branch") ? 1 : data.currentPlan.limits[l.key];
                const pct = lim ? Math.min(100, (used / lim) * 100) : 0;
                return (
                  <li key={l.key}>
                    <div className="flex justify-between text-[13px]"><span className="text-ink">{l.label}</span><span className="num text-muted">{used}{lim != null ? ` of ${lim}` : " · unlimited"}</span></div>
                    {lim != null && <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-neutral-soft"><div className={`h-full rounded-full ${pct >= 100 ? "bg-warn" : "bg-brand"}`} style={{ width: `${pct}%` }} /></div>}
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      </Card>

      <div className="mb-4 mt-10 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold">{r.status === "active" ? "Change or renew" : "Choose a plan"}</h2>
        <CycleSwitch plans={data.plans} value={cycle} onChange={setCycle} />
      </div>
      <PlanCards
        plans={data.plans}
        features={data.features}
        limits={data.limits}
        cycle={cycle}
        currentPlanId={r.status === "trialing" ? undefined : data.currentPlan.id}
        showTrial={false}
        taxRateBp={data.taxRateBp}
        action={(p) => {
          const price = priceOf(p, cycle);
          const isCurrent = p.id === data.currentPlan.id && r.status !== "trialing";
          return (
            <Button className="w-full" variant={isCurrent || (r.status === "trialing" && p.id === data.currentPlan.id) ? "primary" : "secondary"} disabled={price == null || !!confirming} onClick={() => setBuying(p)}>
              {isCurrent ? (r.billingCycle === cycle ? "Renew" : `Switch to ${CYCLE_LABEL[cycle].toLowerCase()}`) : `Choose ${p.name}`}
            </Button>
          );
        }}
      />

      <Card title="Payments" flush className="mt-10">
        {data.payments.length === 0 ? (
          <div className="px-5"><Empty title="No payments yet">Payments and invoices appear here.</Empty></div>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table in-card">
              <thead><tr><th>Date</th><th>Plan</th><th>Period</th><th className="r">Amount</th><th>Status</th><th /></tr></thead>
              <tbody>
                {loading ? <SkeletonRows cols={6} rows={2} /> : data.payments.map((p) => (
                  <tr key={p.id}>
                    <td className="text-muted">{date(p.paidAt ?? p.createdAt)}</td>
                    <td>{p.plan} <span className="text-muted">· {CYCLE_LABEL[p.cycle]}</span></td>
                    <td className="text-muted">{p.periodStart ? `${date(p.periodStart)} – ${p.periodEnd ? date(p.periodEnd) : "forever"}` : "—"}</td>
                    <td className="r num">{money(p.amount, p.currency, { exact: true })}</td>
                    <td><Badge tone={STATUS[p.status]?.tone}>{STATUS[p.status]?.label}</Badge></td>
                    <td className="r">{p.status === "paid" && <Link href={`/app/billing/invoices/${p.id}`} className="text-[13px] font-medium text-brand hover:underline">Invoice</Link>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {buying && (
        <CheckoutDialog
          plan={buying}
          cycle={cycle}
          gateways={data.gateways}
          taxRateBp={data.taxRateBp}
          switching={buying.id !== data.currentPlan.id && r.status === "active"}
          onClose={() => setBuying(null)}
          onPaid={(paymentId) => { setBuying(null); setConfirming(paymentId); }}
        />
      )}
    </div>
  );
}

function CheckoutDialog({ plan, cycle, gateways, taxRateBp, switching, onClose, onPaid }: { plan: Plan; cycle: Cycle; gateways: { id: string; label: string }[]; taxRateBp: number; switching: boolean; onClose: () => void; onPaid: (paymentId: string) => void }) {
  const base = priceOf(plan, cycle) ?? 0;
  // Same rounding as the server: GST on the plan price, to the paisa.
  const gst = Math.round((base * taxRateBp) / 10000);
  const price = base + gst;
  const [gateway, setGateway] = useState(gateways[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pay() {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ gateway: string; url?: string; razorpay?: RazorpayOrder; payu?: { url: string; fields: Record<string, string> }; paymentId: string; paid?: boolean }>("/billing/checkout", { method: "POST", body: { planId: plan.id, cycle, gateway } });
      if (res.paid) return onPaid(res.paymentId);
      if (res.url) return void (window.location.href = res.url);
      if (res.payu) {
        // PayU's hosted checkout takes a signed form post; it sends the browser back to us when done.
        const form = document.createElement("form");
        form.method = "POST";
        form.action = res.payu.url;
        for (const [k, v] of Object.entries(res.payu.fields)) {
          const input = document.createElement("input");
          input.type = "hidden";
          input.name = k;
          input.value = v;
          form.appendChild(input);
        }
        document.body.appendChild(form);
        return form.submit();
      }
      if (res.razorpay) {
        await loadRazorpay();
        const o = res.razorpay;
        const rzp = new window.Razorpay!({
          key: o.keyId, order_id: o.orderId, amount: o.amount, currency: o.currency, name: "Restrodine", description: `${plan.name} · ${CYCLE_LABEL[cycle]}`,
          handler: async (resp: { razorpay_payment_id: string; razorpay_order_id: string; razorpay_signature: string }) => {
            await api("/billing/razorpay/verify", { method: "POST", body: { paymentId: res.paymentId, orderId: resp.razorpay_order_id, razorpayPaymentId: resp.razorpay_payment_id, signature: resp.razorpay_signature } }).catch(() => null);
            onPaid(res.paymentId);
          },
          modal: { ondismiss: () => setBusy(false) },
        });
        rzp.open();
      }
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={onClose} title={`${plan.name} · ${CYCLE_LABEL[cycle]}`} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} disabled={price > 0 && !gateway} onClick={pay}>{price === 0 ? "Switch plan" : `Pay ${money(price, plan.currency, { exact: true })}`}</Button></>}>
      <div className="space-y-4">
        {error && <Banner tone="bad">{error}</Banner>}
        {gst > 0 && (
          <dl className="space-y-1.5 text-sm">
            <div className="flex justify-between"><dt className="text-muted">{plan.name} plan</dt><dd className="num text-ink">{money(base, plan.currency, { exact: true })}</dd></div>
            <div className="flex justify-between"><dt className="text-muted">GST {taxRateBp / 100}%</dt><dd className="num text-ink">{money(gst, plan.currency, { exact: true })}</dd></div>
          </dl>
        )}
        <div className="flex items-baseline justify-between border-b border-line pb-4">
          <span className="text-sm text-muted">Total</span>
          <span className="num text-xl font-semibold text-heading">{price === 0 ? "Free" : money(price, plan.currency, { exact: true })}</span>
        </div>
        {switching && <p className="text-[13px] text-muted">Switching plans starts a new {cycle === "yearly" ? "year" : "month"} today. Time left on your current plan isn&apos;t carried over.</p>}
        {price > 0 && (
          gateways.length === 0 ? (
            <Banner tone="warn">Online payment isn&apos;t set up on this platform yet. Contact support to pay by bank transfer.</Banner>
          ) : (
            <fieldset className="space-y-2">
              <legend className="mb-2 text-[13px] font-semibold text-heading">Pay with</legend>
              {gateways.map((g) => (
                <label key={g.id} className={`flex h-11 cursor-pointer items-center gap-3 rounded-md px-3 text-sm ring-1 ring-inset ${gateway === g.id ? "bg-brand-soft ring-brand" : "ring-line-strong hover:bg-subtle"}`}>
                  <input type="radio" name="gateway" className="accent-[var(--brand)]" checked={gateway === g.id} onChange={() => setGateway(g.id)} />
                  {g.label}
                </label>
              ))}
            </fieldset>
          )
        )}
      </div>
    </Dialog>
  );
}

export default function BillingPage() {
  return <Suspense><BillingInner /></Suspense>;
}
