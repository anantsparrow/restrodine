"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Dialog, Field, Input, PageHeader, Select, Skeleton, StatRow, Textarea } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { CYCLE_LABEL, date, dateTime, fromMinor, money, STATUS, toMinor } from "@/lib/format";
import { countryName } from "@/lib/regions";
import { priceOf, type Cycle, type Payment, type Plan } from "@/lib/types";
import { MenuSetup } from "../menu-setup";

interface Detail {
  restaurant: { id: string; name: string; slug: string; ownerName: string; ownerEmail: string; plan: string; planId: string; status: string; billingCycle: Cycle | null; trialEndsAt: string | null; currentPeriodEnd: string | null; country: string; currency: string; createdAt: string };
  contact: { email: string | null; phone: string | null; address: string | null; taxId: string | null };
  suspendedReason: string | null;
  onboarded: boolean;
  usage: Record<string, number>;
  payments: Payment[];
  activity: { action: string; detail: unknown; ip: string | null; at: string; by: string | null }[];
}

export default function RestaurantDetail() {
  const { id } = useParams<{ id: string }>();
  const { data, reload } = useApi<Detail>(`/admin/restaurants/${id}`);
  const plans = useApi<{ plans: Plan[] }>("/admin/plans");
  const [dialog, setDialog] = useState<"edit" | "payment" | null>(null);
  const toast = useToast();
  if (!data) return <div><Skeleton className="h-9 w-64" /><Skeleton className="mt-8 h-24 w-full" /></div>;
  const r = data.restaurant;

  return (
    <div>
      <Link href="/admin/restaurants" className="text-sm text-muted hover:text-heading">← Restaurants</Link>
      <div className="mt-3" />
      <PageHeader
        title={r.name}
        description={<>{r.ownerName} · {r.ownerEmail} · joined {date(r.createdAt)}</>}
        actions={<><Button onClick={() => setDialog("payment")}>Record payment</Button><Button variant="primary" onClick={() => setDialog("edit")}>Change subscription</Button></>}
      />
      {r.status === "suspended" && <div className="mb-6"><Banner tone="bad">Suspended: {data.suspendedReason}</Banner></div>}
      <StatRow items={[
        { label: "Plan", value: r.plan, sub: <Badge tone={STATUS[r.status]?.tone}>{STATUS[r.status]?.label}</Badge> },
        { label: r.status === "trialing" ? "Trial ends" : "Paid until", value: r.status === "trialing" ? date(r.trialEndsAt) : date(r.currentPeriodEnd), sub: r.billingCycle ? <span className="text-muted">{CYCLE_LABEL[r.billingCycle]}</span> : undefined },
        { label: "Branches", value: data.usage.branches },
        { label: "Staff", value: data.usage.staff },
        { label: "Dishes", value: data.usage.menuItems ?? 0 },
      ]} />

      <div className="mt-8 grid items-start gap-6 lg:grid-cols-[1fr_320px]">
        <Card title="Payments" flush>
          {data.payments.length === 0 ? <p className="px-5 py-8 text-center text-sm text-muted">No payments yet.</p> : (
            <div className="overflow-x-auto">
              <table className="data-table in-card">
                <thead><tr><th>Date</th><th>Plan</th><th>Via</th><th className="r">Amount</th><th>Status</th></tr></thead>
                <tbody>
                  {data.payments.map((p) => (
                    <tr key={p.id}>
                      <td className="text-muted">{date(p.paidAt ?? p.createdAt)}</td>
                      <td>{p.plan} <span className="text-muted">· {CYCLE_LABEL[p.cycle]}</span>{p.note && <div className="text-[13px] text-muted">{p.note}</div>}</td>
                      <td className="text-muted">{p.gateway}</td>
                      <td className="r num">{money(p.amount, p.currency, { exact: true })}</td>
                      <td><Badge tone={STATUS[p.status]?.tone}>{STATUS[p.status]?.label}</Badge></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <div className="space-y-6">
        <MenuSetup id={r.id} slug={r.slug} currency={r.currency} items={data.usage.menuItems ?? 0} onDone={() => void reload()} />
        <Card title="Details">
          <dl className="space-y-2.5 text-[13px]">
            {[["Slug", r.slug], ["Country", countryName(r.country)], ["Currency", r.currency], ["Email", data.contact.email ?? "—"], ["Phone", data.contact.phone ?? "—"], ["Tax number", data.contact.taxId ?? "—"], ["Set up", data.onboarded ? "Finished" : "Not finished"]].map(([k, v]) => (
              <div key={k} className="flex justify-between gap-3"><dt className="text-muted">{k}</dt><dd className="truncate text-right text-heading">{v}</dd></div>
            ))}
          </dl>
        </Card>
        </div>
      </div>

      <Card title="Activity" description="The last 50 events." flush className="mt-6">
        <div className="overflow-x-auto">
          <table className="data-table in-card">
            <thead><tr><th>When</th><th>Event</th><th>By</th><th>IP</th></tr></thead>
            <tbody>
              {data.activity.map((a, i) => (
                <tr key={i}>
                  <td className="whitespace-nowrap text-muted">{dateTime(a.at)}</td>
                  <td>{EVENT[a.action] ?? a.action}</td>
                  <td className="text-muted">{a.by ?? "System"}</td>
                  <td className="text-muted">{a.ip || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {dialog === "edit" && <EditSubscription detail={data} plans={plans.data?.plans ?? []} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); void reload(); toast("Subscription updated"); }} />}
      {dialog === "payment" && <RecordPayment detail={data} plans={plans.data?.plans ?? []} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); void reload(); toast("Payment recorded and applied"); }} />}
    </div>
  );
}

const EVENT: Record<string, string> = {
  "restaurant.signup": "Signed up", "restaurant.updated": "Details changed", "user.login": "Signed in", "user.password_changed": "Password changed",
  "staff.invited": "Staff invited", "staff.joined": "Staff joined", "staff.updated": "Staff access changed", "staff.removed": "Staff removed",
  "role.created": "Role created", "role.updated": "Role changed", "branch.created": "Branch added", "branch.deleted": "Branch deleted",
  "billing.checkout": "Checkout started", "billing.paid": "Payment received", "admin.restaurant_updated": "Subscription changed by admin",
  "admin.payment_recorded": "Payment recorded by admin", "subscription.trial_ended": "Trial ended", "subscription.past_due": "Plan ran out", "subscription.expired": "Locked after grace period",
};

const day = (v: string | null) => (v ? v.slice(0, 10) : "");

function EditSubscription({ detail, plans, onClose, onSaved }: { detail: Detail; plans: Plan[]; onClose: () => void; onSaved: () => void }) {
  const r = detail.restaurant;
  const [f, setF] = useState({ planId: r.planId, status: r.status, billingCycle: r.billingCycle ?? "", trialEndsAt: day(r.trialEndsAt), currentPeriodEnd: day(r.currentPeriodEnd), suspendedReason: detail.suspendedReason ?? "" });
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  async function save() {
    setBusy(true);
    err.clear();
    try {
      await api(`/admin/restaurants/${r.id}`, { method: "PATCH", body: f });
      onSaved();
    } catch (e) {
      err.set(e);
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title="Change subscription" width={520} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={save}>Save</Button></>}>
      <div className="space-y-4">
        {err.general && <Banner tone="bad">{err.general}</Banner>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="plan" label="Plan" error={err.field("planId")}>
            <Select id="plan" value={f.planId} onChange={(e) => setF({ ...f, planId: e.target.value })}>{plans.map((p) => <option key={p.id} value={p.id}>{p.name}{p.archivedAt ? " (archived)" : ""}</option>)}</Select>
          </Field>
          <Field id="status" label="Status">
            <Select id="status" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>{["trialing", "active", "past_due", "expired", "suspended"].map((s) => <option key={s} value={s}>{STATUS[s].label}</option>)}</Select>
          </Field>
          <Field id="cycle" label="Billing cycle">
            <Select id="cycle" value={f.billingCycle} onChange={(e) => setF({ ...f, billingCycle: e.target.value })}><option value="">None (trial)</option>{(["monthly", "yearly"] as const).map((c) => <option key={c} value={c}>{CYCLE_LABEL[c]}</option>)}</Select>
          </Field>
          {f.status === "trialing" ? (
            <Field id="trial" label="Trial ends" error={err.field("trialEndsAt")}><Input id="trial" type="date" value={f.trialEndsAt} onChange={(e) => setF({ ...f, trialEndsAt: e.target.value })} /></Field>
          ) : (
            <Field id="end" label="Paid until" error={err.field("currentPeriodEnd")}><Input id="end" type="date" value={f.currentPeriodEnd} onChange={(e) => setF({ ...f, currentPeriodEnd: e.target.value })} /></Field>
          )}
        </div>
        {f.status === "suspended" && (
          <Field id="reason" label="Reason" hint="The restaurant sees this." error={err.field("suspendedReason")}><Textarea id="reason" rows={2} value={f.suspendedReason} onChange={(e) => setF({ ...f, suspendedReason: e.target.value })} /></Field>
        )}
      </div>
    </Dialog>
  );
}

function RecordPayment({ detail, plans, onClose, onSaved }: { detail: Detail; plans: Plan[]; onClose: () => void; onSaved: () => void }) {
  const active = plans.filter((p) => !p.archivedAt);
  const [planId, setPlanId] = useState(detail.restaurant.planId);
  const [cycle, setCycle] = useState<Cycle>(detail.restaurant.billingCycle ?? "monthly");
  const plan = active.find((p) => p.id === planId) ?? plans.find((p) => p.id === planId);
  const [amount, setAmount] = useState(plan ? fromMinor(priceOf(plan, cycle), plan.currency) : "");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  function pick(id: string, c: Cycle) {
    setPlanId(id);
    setCycle(c);
    const p = plans.find((x) => x.id === id);
    if (p) setAmount(fromMinor(priceOf(p, c), p.currency));
  }
  async function save() {
    if (!plan) return;
    const minor = toMinor(amount, plan.currency);
    setBusy(true);
    err.clear();
    try {
      await api(`/admin/restaurants/${detail.restaurant.id}/payments`, { method: "POST", body: { planId, cycle, amount: minor, note } });
      onSaved();
    } catch (e) {
      err.set(e);
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title="Record a payment" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={save}>Record and apply</Button></>}>
      <div className="space-y-4">
        <p className="text-[13px] text-muted">For money received outside the payment gateways, such as a bank transfer. The restaurant moves to this plan and gets a new period, just like an online payment.</p>
        {err.general && <Banner tone="bad">{err.general}</Banner>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="rp-plan" label="Plan"><Select id="rp-plan" value={planId} onChange={(e) => pick(e.target.value, cycle)}>{active.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
          <Field id="rp-cycle" label="Period"><Select id="rp-cycle" value={cycle} onChange={(e) => pick(planId, e.target.value as Cycle)}>{(["monthly", "yearly"] as const).map((c) => <option key={c} value={c}>{CYCLE_LABEL[c]}</option>)}</Select></Field>
        </div>
        <Field id="rp-amount" label={`Amount received (${plan?.currency ?? ""})`} error={err.field("amount")}><Input id="rp-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field id="rp-note" label="Note" hint="Bank reference or how it was paid." error={err.field("note")}><Input id="rp-note" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
    </Dialog>
  );
}
