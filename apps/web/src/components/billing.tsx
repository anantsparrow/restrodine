"use client";
import { useEffect, useState } from "react";
import { Banner, Button, Dialog, Field, Input, Segmented, Select } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { fromMinor, minorDigits, money, toMinor } from "@/lib/format";

export interface TaxLine { name: string; rateBp: number; base: number; amount: number }
export interface Payment {
  id: string; kind: "payment" | "refund"; method: string; amount: number; tendered: number | null; reference: string | null;
  reason: string | null; voided: boolean; voidReason: string | null; by: string | null; createdAt: string;
}
export interface Bill {
  billNo: string | null; billedAt: string | null; subtotal: number; discountKind: "percent" | "amount" | null; discountValue: number;
  discountAmount: number; discountReason: string | null; serviceCharge: number; serviceBp: number; deliveryFee?: number; taxInclusive: boolean;
  taxes: TaxLine[]; taxTotal: number; rounding: number; total: number; paid: number; balance: number; payments: Payment[];
  /** Set when the guest on the order can pay with loyalty points. maxPoints is 0 when this bill can't take any more. */
  loyalty?: { customer: string; points: number; pointValue: number; minRedeem: number; maxPoints: number } | null;
  /** A business guest's GST registration: the bill becomes a B2B tax invoice. */
  customerGstin?: string | null; customerCompany?: string | null;
  packaging?: number; complimentary?: boolean; compReason?: string | null; coupon?: string | null; covers?: number | null;
}

export const METHOD: Record<string, string> = { cash: "Cash", card: "Card", upi: "UPI", online: "Online", other: "Other", split: "Split", points: "Points" };
export const pct = (bp: number) => `${(bp / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}%`;

/** The money part of a bill: what it adds up to and what is still due. */
export function BillSummary({ bill, currency, compact = false }: { bill: Bill; currency: string; compact?: boolean }) {
  const m = (v: number) => money(v, currency, { exact: true });
  const row = "flex justify-between gap-3";
  return (
    <dl className={`space-y-1 ${compact ? "text-[13px]" : "text-sm"}`}>
      <div className={`${row} text-muted`}><dt>Items</dt><dd className="tabular-nums">{m(bill.subtotal)}</dd></div>
      {bill.discountAmount > 0 && (
        <div className={`${row} text-ok`}><dt className="truncate">{bill.complimentary ? `Complimentary${bill.compReason ? ` · ${bill.compReason}` : ""}` : bill.coupon ? `Coupon ${bill.coupon}` : <>Discount{bill.discountKind === "percent" ? ` ${pct(bill.discountValue)}` : ""}{bill.discountReason ? ` · ${bill.discountReason}` : ""}</>}</dt><dd className="tabular-nums">−{m(bill.discountAmount)}</dd></div>
      )}
      {bill.serviceCharge > 0 && <div className={`${row} text-muted`}><dt>Service charge {bill.serviceBp ? pct(bill.serviceBp) : ""}</dt><dd className="tabular-nums">{m(bill.serviceCharge)}</dd></div>}
      {(bill.deliveryFee ?? 0) > 0 && <div className={`${row} text-muted`}><dt>Delivery</dt><dd className="tabular-nums">{m(bill.deliveryFee!)}</dd></div>}
      {(bill.packaging ?? 0) > 0 && <div className={`${row} text-muted`}><dt>Packaging</dt><dd className="tabular-nums">{m(bill.packaging!)}</dd></div>}
      {bill.taxes.map((t) => (
        <div key={`${t.name}${t.rateBp}`} className={`${row} text-muted`}><dt>{t.name} {pct(t.rateBp)}{bill.taxInclusive ? " (included)" : ""}</dt><dd className="tabular-nums">{m(t.amount)}</dd></div>
      ))}
      {bill.rounding !== 0 && <div className={`${row} text-muted`}><dt>Rounding</dt><dd className="tabular-nums">{bill.rounding > 0 ? "" : "−"}{m(Math.abs(bill.rounding))}</dd></div>}
      <div className={`${row} items-baseline pt-1`}><dt className="font-medium text-heading">Total</dt><dd className={`${compact ? "text-lg" : "text-xl"} font-semibold text-heading tabular-nums`}>{m(bill.total)}</dd></div>
      {bill.paid !== 0 && <div className={`${row} text-muted`}><dt>Paid</dt><dd className="tabular-nums">{m(bill.paid)}</dd></div>}
      {bill.paid !== 0 && bill.balance !== 0 && <div className={`${row} font-medium ${bill.balance > 0 ? "text-warn" : "text-heading"}`}><dt>{bill.balance > 0 ? "Still due" : "Refunded"}</dt><dd className="tabular-nums">{m(Math.abs(bill.balance))}</dd></div>}
    </dl>
  );
}

/** Payments and refunds on an order, with void for mistakes. */
export function PaymentList({ bill, currency, canVoid, onVoid }: { bill: Bill; currency: string; canVoid: boolean; onVoid: (p: Payment) => void }) {
  if (!bill.payments.length) return null;
  return (
    <ul className="space-y-1 text-[13px]">
      {bill.payments.map((p) => (
        <li key={p.id} className={`flex items-center gap-2 ${p.voided ? "text-faint line-through" : "text-ink"}`}>
          <span className="min-w-0 flex-1 truncate">
            {p.kind === "refund" ? "Refund · " : ""}{METHOD[p.method] ?? p.method}
            {p.reference && <span className="text-muted"> · {p.reference}</span>}
            {p.tendered != null && p.tendered > p.amount && <span className="text-muted"> · {money(p.tendered, currency)} given</span>}
          </span>
          <span className="tabular-nums">{money(p.amount, currency, { exact: true })}</span>
          {canVoid && !p.voided && p.kind === "payment" && (
            <button type="button" onClick={() => onVoid(p)} className="rounded px-1 text-[12px] text-muted no-underline hover:bg-hover hover:text-bad">Void</button>
          )}
        </li>
      ))}
    </ul>
  );
}

export function MoneyInput({ id, value, onChange, currency, invalid, autoFocus }: { id: string; value: string; onChange: (v: string) => void; currency: string; invalid?: boolean; autoFocus?: boolean }) {
  const symbol = money(0, currency).replace(/[\d.,\s]/g, "");
  return (
    <div className="relative">
      <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted">{symbol}</span>
      <Input id={id} inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} className="pl-7 tabular-nums" invalid={invalid} autoFocus={autoFocus} autoComplete="off" />
    </div>
  );
}

/** Quick cash amounts a guest is likely to hand over for this balance. */
function cashSuggestions(balance: number, currency: string) {
  const unit = 10 ** minorDigits(currency);
  const out = new Set<number>([balance]);
  for (const note of [10, 50, 100, 200, 500, 2000]) {
    const v = Math.ceil(balance / (note * unit)) * note * unit;
    if (v > balance) out.add(v);
    if (out.size >= 4) break;
  }
  return [...out].sort((a, b) => a - b);
}

export function PaymentDialog({ orderId, bill, currency, registerOpen, terminalId, onClose, onDone }: {
  orderId: string; bill: Bill; currency: string; registerOpen: boolean | null; terminalId?: string; onClose: () => void; onDone: (b: Bill, change: number) => void;
}) {
  const [method, setMethod] = useState<"cash" | "card" | "upi" | "other" | "points">("cash");
  const loyalty = bill.loyalty ?? null;
  const [points, setPoints] = useState(loyalty?.maxPoints ? String(loyalty.maxPoints) : "");
  const [amount, setAmount] = useState(fromMinor(bill.balance, currency));
  const [tendered, setTendered] = useState("");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const pts = /^\d+$/.test(points.trim()) ? Number(points.trim()) : NaN;
  const amt = method === "points" ? (Number.isNaN(pts) ? NaN : pts * (loyalty?.pointValue ?? 0)) : toMinor(amount, currency);
  const given = toMinor(tendered, currency);
  const change = method === "cash" && amt != null && given != null && !Number.isNaN(given) && given > amt ? given - amt : 0;
  const partial = amt != null && amt < bill.balance;
  // Card machines and UPI QR connected under Integrations.
  const devs = useApi<{ devices: PayDevice[]; waiting: DevicePayment | null }>(`/orders/${orderId}/payment-devices`);
  const [sending, setSending] = useState<DevicePayment | null>(null);
  const [devBusy, setDevBusy] = useState<string | null>(null);
  const waiting = sending ?? devs.data?.waiting ?? null;
  const usable = (devs.data?.devices ?? []).filter((d) => (method === "card" ? d.kind === "card" : method === "upi"));

  async function send(d: PayDevice) {
    err.clear();
    if (amt == null || Number.isNaN(amt) || amt <= 0) return err.set({ field: "amount", message: "Enter an amount." });
    if (amt > bill.balance) return err.set({ field: "amount", message: `That's more than the ${money(bill.balance, currency, { exact: true })} due.` });
    setDevBusy(d.id);
    try {
      const r = await api<{ payment: DevicePayment }>(`/orders/${orderId}/device-payments`, { method: "POST", body: { deviceId: d.id, amount: amt, method: d.kind === "qr" ? "upi" : method } });
      setSending(r.payment);
    } catch (e) { err.set(e); }
    setDevBusy(null);
  }

  if (waiting) {
    return <DeviceWait payment={waiting} currency={currency} onClose={onClose}
      onPaid={(b) => onDone(b, 0)}
      onEnded={(p) => { setSending(null); void devs.reload(); err.set({ message: p.status === "cancelled" ? `Cancelled on ${p.deviceName}.` : `${p.deviceName}: ${p.message ?? "the payment didn't go through"}.` }); }} />;
  }

  async function pay() {
    err.clear();
    if (method === "points") {
      if (!loyalty || Number.isNaN(pts) || pts <= 0) return err.set({ field: "points", message: "Enter how many points to use." });
      if (pts > loyalty.maxPoints) return err.set({ field: "points", message: `This bill can take up to ${loyalty.maxPoints} points.` });
      if (pts < loyalty.minRedeem) return err.set({ field: "points", message: `Use at least ${loyalty.minRedeem} points at a time.` });
    }
    if (amt == null || Number.isNaN(amt) || amt <= 0) return err.set({ field: "amount", message: "Enter an amount." });
    if (amt > bill.balance) return err.set({ field: "amount", message: `That's more than the ${money(bill.balance, currency, { exact: true })} due.` });
    if (method === "cash" && given != null && (Number.isNaN(given) || given < amt)) return err.set({ field: "tendered", message: "That's less than the amount being paid." });
    setBusy(true);
    try {
      const r = await api<{ bill: Bill; change: number }>(`/orders/${orderId}/payments`, { method: "POST", body: { method, amount: amt, tendered: method === "cash" ? given ?? 0 : 0, reference, points: method === "points" ? pts : 0, terminalId: terminalId ?? "" } });
      onDone(r.bill, r.change);
    } catch (e) {
      err.set(e);
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={onClose} title="Take payment" width={460} footer={<>
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" busy={busy} onClick={() => void pay()}>{partial ? "Take part payment" : "Take payment"}{amt && !Number.isNaN(amt) ? ` · ${money(amt, currency, { exact: true })}` : ""}</Button>
    </>}>
      <div className="space-y-4">
        <div className="flex items-baseline justify-between rounded-md bg-subtle px-3.5 py-2.5">
          <span className="text-sm text-muted">Due</span>
          <span className="text-xl font-semibold text-heading tabular-nums">{money(bill.balance, currency, { exact: true })}</span>
        </div>
        <Segmented label="How they pay" value={method} onChange={setMethod} options={[{ value: "cash", label: "Cash" }, { value: "card", label: "Card" }, { value: "upi", label: "UPI" }, { value: "other", label: "Other" }, ...(loyalty ? [{ value: "points" as const, label: "Points" }] : [])]} />
        {method === "cash" && registerOpen === false && <Banner tone="warn">The cash register is closed. Open it on the Register page to take cash.</Banner>}
        {method === "points" && loyalty ? (
          <>
            <p className="text-sm text-muted">
              {loyalty.customer || "This guest"} has <span className="font-medium text-heading tabular-nums">{loyalty.points.toLocaleString("en-IN")}</span> points, worth {money(loyalty.points * loyalty.pointValue, currency, { exact: true })}.
            </p>
            {loyalty.maxPoints === 0 ? (
              <Banner tone="warn">{loyalty.points < loyalty.minRedeem ? `Points can be used from ${loyalty.minRedeem} at a time.` : "This bill can't take any more points. Take the rest another way."}</Banner>
            ) : (
              <Field id="pay-points" label="Points to use" error={err.field("points")} hint={`Up to ${loyalty.maxPoints.toLocaleString("en-IN")} on this bill. Each point is ${money(loyalty.pointValue, currency, { exact: true })}.`}>
                <Input id="pay-points" inputMode="numeric" value={points} onChange={(e) => setPoints(e.target.value.replace(/[^\d]/g, ""))} invalid={!!err.field("points")} autoFocus className="tabular-nums" />
              </Field>
            )}
          </>
        ) : (
          <Field id="pay-amount" label="Amount" hint="Change it to split the bill across payments." error={err.field("amount")}>
            <MoneyInput id="pay-amount" value={amount} onChange={setAmount} currency={currency} invalid={!!err.field("amount")} />
          </Field>
        )}
        {usable.length > 0 && (
          <div className="rounded-md ring-1 ring-line">
            <p className="border-b border-line px-3.5 py-2 text-[12px] font-medium text-muted">{method === "card" ? "Send to a card machine" : "Send to a machine or show a QR"}</p>
            <div className="flex flex-wrap gap-2 p-3">
              {usable.map((d) => (
                <Button key={d.id} busy={devBusy === d.id} disabled={!!devBusy} onClick={() => void send(d)}>
                  {d.kind === "qr" ? `Show UPI QR` : `Send to ${d.name}`}{amt && !Number.isNaN(amt) ? ` · ${money(amt, currency, { exact: true })}` : ""}
                </Button>
              ))}
            </div>
            <p className="px-3.5 pb-3 text-[12px] text-muted">The bill closes by itself when the guest pays. If they paid some other way, record it by hand.</p>
          </div>
        )}
        {method === "points" ? null : method === "cash" ? (
          <Field id="pay-given" label="Cash given" error={err.field("tendered")} hint={change > 0 ? undefined : "Optional. Enter it to work out the change."}>
            <MoneyInput id="pay-given" value={tendered} onChange={setTendered} currency={currency} invalid={!!err.field("tendered")} autoFocus />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {amt != null && !Number.isNaN(amt) && amt > 0 && cashSuggestions(amt, currency).map((v) => (
                <button key={v} type="button" onClick={() => setTendered(fromMinor(v, currency))} className="rounded-md px-2.5 py-1 text-[13px] tabular-nums ring-1 ring-line-strong hover:bg-subtle">{money(v, currency)}</button>
              ))}
            </div>
            {change > 0 && <p className="mt-3 flex items-baseline justify-between rounded-md bg-ok-soft px-3.5 py-2.5 text-ok"><span className="text-sm font-medium">Change to give</span><span className="text-xl font-semibold tabular-nums">{money(change, currency, { exact: true })}</span></p>}
          </Field>
        ) : (
          <Field id="pay-ref" label={method === "card" ? "Last 4 digits or approval code" : method === "upi" ? "UPI reference" : "Reference"} hint="Optional. Shows on the payment record.">
            <Input id="pay-ref" value={reference} onChange={(e) => setReference(e.target.value)} maxLength={80} autoComplete="off" />
          </Field>
        )}
        {err.general && <Banner tone="bad">{err.general}</Banner>}
      </div>
    </Dialog>
  );
}

export interface PayDevice { id: string; provider: string; kind: "card" | "qr"; name: string }
export interface DevicePayment {
  id: string; orderId: string; deviceId: string | null; deviceName: string; provider: string; kind: "card" | "qr"; amount: number;
  method: string | null; status: "pending" | "paid" | "failed" | "cancelled"; message: string | null; qrImage: string | null; paidRef: string | null;
}

/** Waits on a card machine or QR: asks every few seconds until the provider says paid, failed or cancelled. */
function DeviceWait({ payment, currency, onClose, onPaid, onEnded }: { payment: DevicePayment; currency: string; onClose: () => void; onPaid: (b: Bill) => void; onEnded: (p: DevicePayment) => void }) {
  const [p, setP] = useState(payment);
  const [busy, setBusy] = useState<"cancel" | "paid" | "failed" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const settle = (r: { payment: DevicePayment; bill?: Bill }) => {
    setP(r.payment);
    if (r.payment.status === "paid" && r.bill) onPaid(r.bill);
    else if (r.payment.status === "failed" || r.payment.status === "cancelled") onEnded(r.payment);
  };
  useEffect(() => {
    let live = true;
    const id = setInterval(() => {
      api<{ payment: DevicePayment; bill?: Bill }>(`/device-payments/${payment.id}`).then((r) => { if (live) settle(r); }).catch(() => {});
    }, 3000);
    return () => { live = false; clearInterval(id); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payment.id]);
  async function act(kind: "cancel" | "paid" | "failed") {
    setBusy(kind);
    setError(null);
    try {
      settle(await api<{ payment: DevicePayment; bill?: Bill }>(`/device-payments/${p.id}/${kind === "cancel" ? "cancel" : "simulate"}`, { method: "POST", body: kind === "cancel" ? {} : { outcome: kind } }));
    } catch (e) { setError((e as Error).message); }
    setBusy(null);
  }
  const qr = p.kind === "qr";
  return (
    <Dialog open onClose={onClose} title={qr ? "Scan to pay" : `Waiting on ${p.deviceName}`} width={440} footer={<>
      <Button onClick={onClose}>Hide</Button>
      <Button busy={busy === "cancel"} disabled={!!busy} onClick={() => void act("cancel")}>Cancel payment</Button>
    </>}>
      <div className="space-y-4 text-center">
        <p className="text-3xl font-semibold text-heading tabular-nums">{money(p.amount, currency, { exact: true })}</p>
        {qr && p.qrImage ? (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={p.qrImage} alt="UPI QR code for this amount" className="mx-auto w-60 rounded-md ring-1 ring-line" />
            <p className="text-sm text-muted">The guest scans with any UPI app. It's also on the customer display. <a href={p.qrImage} target="_blank" rel="noreferrer" className="underline underline-offset-2">Open the QR</a></p>
          </>
        ) : (
          <p className="text-sm text-muted">Sent to {p.deviceName}. Ask the guest to tap, insert or scan on the machine.</p>
        )}
        <p className="flex items-center justify-center gap-2 text-[13px] text-muted"><span className="size-2 animate-pulse rounded-full bg-brand" />Waiting for the payment. The bill closes by itself.</p>
        {p.message && <p className="text-[13px] text-muted">{p.message}</p>}
        {p.provider === "test" && (
          <div className="flex justify-center gap-2 rounded-md bg-subtle p-3">
            <span className="self-center text-[12px] text-muted">Test machine:</span>
            <Button size="sm" variant="primary" busy={busy === "paid"} disabled={!!busy} onClick={() => void act("paid")}>Guest pays</Button>
            <Button size="sm" busy={busy === "failed"} disabled={!!busy} onClick={() => void act("failed")}>Decline</Button>
          </div>
        )}
        {error && <Banner tone="bad">{error}</Banner>}
      </div>
    </Dialog>
  );
}

const DISCOUNT_REASONS = ["Regular guest", "Staff meal", "Complaint", "Promotion", "Manager's call"];

export function DiscountDialog({ orderId, bill, currency, onClose, onDone }: { orderId: string; bill: Bill; currency: string; onClose: () => void; onDone: (b: Bill) => void }) {
  const [kind, setKind] = useState<"percent" | "amount">(bill.discountKind ?? "percent");
  const [value, setValue] = useState(bill.discountKind === "percent" ? String(bill.discountValue / 100) : bill.discountKind === "amount" ? fromMinor(bill.discountValue, currency) : "");
  const [reason, setReason] = useState(bill.discountReason ?? DISCOUNT_REASONS[0]);
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  async function save(remove = false) {
    err.clear();
    let v = 0;
    if (!remove) {
      const n = Number(value.replace(/[, ]/g, ""));
      if (!value.trim() || Number.isNaN(n) || n <= 0) return err.set({ field: "value", message: "Enter the discount." });
      if (kind === "percent") {
        if (n > 100) return err.set({ field: "value", message: "Up to 100%." });
        v = Math.round(n * 100);
      } else v = toMinor(value, currency) ?? 0;
    }
    setBusy(true);
    try {
      const r = await api<{ bill: Bill }>(`/orders/${orderId}/discount`, { method: "POST", body: remove ? { kind: "" } : { kind, value: v, reason } });
      onDone(r.bill);
    } catch (e) {
      err.set(e);
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title="Discount" width={420} footer={<>
      {bill.discountKind && <Button variant="ghost" className="mr-auto" onClick={() => void save(true)}>Remove discount</Button>}
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" busy={busy} onClick={() => void save()}>Apply</Button>
    </>}>
      <div className="space-y-4">
        <Segmented label="Discount type" value={kind} onChange={(k) => { setKind(k); setValue(""); }} options={[{ value: "percent", label: "Percentage" }, { value: "amount", label: "Amount" }]} />
        <Field id="disc-value" label={kind === "percent" ? "Percentage off" : "Amount off"} error={err.field("value")} hint={`On ${money(bill.subtotal, currency, { exact: true })} of items, before tax.`}>
          {kind === "percent" ? (
            <div className="relative"><Input id="disc-value" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} className="pr-8 tabular-nums" autoFocus invalid={!!err.field("value")} /><span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-muted">%</span></div>
          ) : (
            <MoneyInput id="disc-value" value={value} onChange={setValue} currency={currency} invalid={!!err.field("value")} autoFocus />
          )}
        </Field>
        <Field id="disc-reason" label="Reason" hint="Shows on the end-of-day report." error={err.field("reason")}>
          <Select id="disc-reason" value={DISCOUNT_REASONS.includes(reason) ? reason : "__other"} onChange={(e) => setReason(e.target.value === "__other" ? "" : e.target.value)}>
            {DISCOUNT_REASONS.map((r) => <option key={r}>{r}</option>)}
            <option value="__other">Something else</option>
          </Select>
          {!DISCOUNT_REASONS.includes(reason) && <Input className="mt-2" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason" maxLength={200} aria-label="Reason" />}
        </Field>
        {err.general && <Banner tone="bad">{err.general}</Banner>}
      </div>
    </Dialog>
  );
}

export function RefundDialog({ orderId, bill, currency, terminalId, onClose, onDone }: { orderId: string; bill: Bill; currency: string; terminalId?: string; onClose: () => void; onDone: (b: Bill) => void }) {
  const methods = [...new Set(bill.payments.filter((p) => !p.voided && p.kind === "payment").map((p) => p.method))];
  const [method, setMethod] = useState(methods[0] ?? "cash");
  const [amount, setAmount] = useState(fromMinor(bill.paid, currency));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  async function go() {
    err.clear();
    const amt = toMinor(amount, currency);
    if (amt == null || Number.isNaN(amt) || amt <= 0 || amt > bill.paid) return err.set({ field: "amount", message: `Enter up to ${money(bill.paid, currency, { exact: true })}.` });
    if (!reason.trim()) return err.set({ field: "reason", message: "Say why." });
    setBusy(true);
    try {
      const r = await api<{ bill: Bill }>(`/orders/${orderId}/refund${terminalId ? `?terminalId=${terminalId}` : ""}`, { method: "POST", body: { amount: amt, method, reason } });
      onDone(r.bill);
    } catch (e) {
      err.set(e);
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title="Refund" width={440} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="danger" busy={busy} onClick={() => void go()}>Refund</Button></>}>
      <div className="space-y-4">
        <p className="text-sm text-muted">The refund is recorded against this order and shows on the end-of-day report. {method === "online" ? "Send the money back from your payment gateway's dashboard too." : method === "cash" ? "Cash comes out of the open register." : ""}</p>
        <Field id="ref-method" label="Give it back as">
          <Select id="ref-method" value={method} onChange={(e) => setMethod(e.target.value)}>
            {[...new Set([...methods, "cash", "card", "upi"])].map((m) => <option key={m} value={m}>{METHOD[m] ?? m}</option>)}
          </Select>
        </Field>
        <Field id="ref-amount" label="Amount" error={err.field("amount")}><MoneyInput id="ref-amount" value={amount} onChange={setAmount} currency={currency} /></Field>
        <Field id="ref-reason" label="Reason" error={err.field("reason")}><Input id="ref-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="Dish sent back" /></Field>
        {err.general && <Banner tone="bad">{err.general}</Banner>}
      </div>
    </Dialog>
  );
}

export function VoidPaymentDialog({ payment, currency, onClose, onDone }: { payment: Payment; currency: string; onClose: () => void; onDone: (b: Bill) => void }) {
  const [reason, setReason] = useState("Entered by mistake");
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  async function go() {
    setBusy(true);
    try {
      const r = await api<{ bill: Bill }>(`/order-payments/${payment.id}/void`, { method: "POST", body: { reason } });
      onDone(r.bill);
    } catch (e) {
      err.set(e);
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title={`Void ${METHOD[payment.method] ?? payment.method} payment of ${money(payment.amount, currency, { exact: true })}`} width={440}
      footer={<><Button onClick={onClose}>Keep it</Button><Button variant="danger" busy={busy} onClick={() => void go()}>Void payment</Button></>}>
      <p className="mb-4 text-sm text-muted">Use this for a payment entered by mistake. The amount goes back to due, and the void is recorded with your name.</p>
      <Field id="void-pay-reason" label="Reason" error={err.field("reason")}><Input id="void-pay-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} /></Field>
      {err.general && <div className="mt-3"><Banner tone="bad">{err.general}</Banner></div>}
    </Dialog>
  );
}

/** A business guest's GSTIN on the bill, so they can claim input credit. The bill prints as a B2B tax invoice. */
export function GstinDialog({ orderId, bill, onClose, onDone }: { orderId: string; bill: Bill; onClose: () => void; onDone: (b: Bill) => void }) {
  const [gstin, setGstin] = useState(bill.customerGstin ?? "");
  const [company, setCompany] = useState(bill.customerCompany ?? "");
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  async function save(clear = false) {
    err.clear();
    setBusy(true);
    try {
      const r = await api<{ bill: Bill }>(`/orders/${orderId}/gst`, { method: "POST", body: clear ? { gstin: "", company: "" } : { gstin, company } });
      onDone(r.bill);
    } catch (e) {
      err.set(e);
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title="Business GSTIN" width={440} footer={<>
      {bill.customerGstin && <Button variant="ghost" className="mr-auto" onClick={() => void save(true)}>Remove</Button>}
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" busy={busy} onClick={() => void save()}>Save</Button>
    </>}>
      <div className="space-y-4">
        <p className="text-sm text-muted">For a guest billing to their company. Their GSTIN and name print on the bill, and it goes into GSTR-1 as a B2B invoice.</p>
        <Field id="cust-gstin" label="GSTIN" error={err.field("gstin")}>
          <Input id="cust-gstin" value={gstin} onChange={(e) => setGstin(e.target.value.toUpperCase())} maxLength={15} className="font-mono uppercase" autoFocus invalid={!!err.field("gstin")} placeholder="15 characters" />
        </Field>
        <Field id="cust-company" label="Business name" hint="As on their GST registration." error={err.field("company")}>
          <Input id="cust-company" value={company} onChange={(e) => setCompany(e.target.value)} maxLength={120} invalid={!!err.field("company")} />
        </Field>
        {err.general && <Banner tone="bad">{err.general}</Banner>}
      </div>
    </Dialog>
  );
}

/** Apply a coupon code to the order, or take it off. It replaces a manual discount. */
export function CouponDialog({ orderId, bill, onClose, onDone }: { orderId: string; bill: Bill; onClose: () => void; onDone: (b: Bill) => void }) {
  const [code, setCode] = useState(bill.coupon ?? "");
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  async function save(clear = false) {
    err.clear();
    setBusy(true);
    try {
      const r = await api<{ bill: Bill }>(`/orders/${orderId}/coupon`, { method: "POST", body: { code: clear ? "" : code } });
      onDone(r.bill);
    } catch (e) {
      err.set(e);
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title="Coupon" width={400} footer={<>
      {bill.coupon && <Button variant="ghost" className="mr-auto" onClick={() => void save(true)}>Remove</Button>}
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" busy={busy} disabled={!code.trim()} onClick={() => void save()}>Apply</Button>
    </>}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Field id="coupon-code" label="Coupon code" hint={bill.discountKind && !bill.coupon ? "It replaces the discount on this bill." : undefined} error={err.any}>
          <Input id="coupon-code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={20} autoFocus className="font-mono uppercase" invalid={!!err.any} />
        </Field>
      </form>
    </Dialog>
  );
}

/** On the house: the bill goes to zero, with a reason, and the order is marked complimentary in reports. */
export function CompDialog({ orderId, bill, onClose, onDone }: { orderId: string; bill: Bill; onClose: () => void; onDone: (b: Bill) => void }) {
  const [reason, setReason] = useState(bill.compReason ?? "");
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  async function save(on: boolean) {
    err.clear();
    setBusy(true);
    try {
      const r = await api<{ bill: Bill }>(`/orders/${orderId}/complimentary`, { method: "POST", body: { on, reason } });
      onDone(r.bill);
    } catch (e) {
      err.set(e);
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title={bill.complimentary ? "On the house" : "Make it on the house"} width={420} footer={<>
      {bill.complimentary && <Button variant="ghost" className="mr-auto" onClick={() => void save(false)}>Charge it again</Button>}
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" busy={busy} onClick={() => void save(true)}>{bill.complimentary ? "Save" : "Make complimentary"}</Button>
    </>}>
      <div className="space-y-3">
        <p className="text-sm text-muted">The bill comes to zero, with no service charge, packaging or delivery fee. It stays in your reports as complimentary, with your name and the reason.</p>
        <Field id="comp-reason" label="Why" error={err.field("reason")}>
          <Input id="comp-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} autoFocus placeholder="Owner's guest, long wait, staff meal" invalid={!!err.field("reason")} />
        </Field>
        {err.general && <Banner tone="bad">{err.general}</Banner>}
      </div>
    </Dialog>
  );
}

/** How many guests sit at the table, for covers and spend per guest. */
export function CoversDialog({ orderId, covers, onClose, onDone }: { orderId: string; covers: number | null; onClose: () => void; onDone: (n: number | null) => void }) {
  const [n, setN] = useState(covers ? String(covers) : "");
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  async function save() {
    err.clear();
    setBusy(true);
    try {
      const v = n.trim() === "" ? null : Number(n);
      await api(`/orders/${orderId}/covers`, { method: "POST", body: { covers: v } });
      onDone(v);
    } catch (e) {
      err.set(e);
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title="Guests at the table" width={360} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={() => void save()}>Save</Button></>}>
      <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="mb-3 grid grid-cols-6 gap-1.5">
          {[1, 2, 3, 4, 5, 6].map((k) => (
            <button key={k} type="button" aria-pressed={n === String(k)} onClick={() => setN(String(k))} className={`h-11 rounded-md text-base font-medium tabular-nums ring-1 ring-inset ${n === String(k) ? "bg-brand text-brand-ink ring-brand" : "text-heading ring-line-strong hover:bg-subtle"}`}>{k}</button>
          ))}
        </div>
        <Field id="covers" label="Or type the number" error={err.field("covers")}>
          <Input id="covers" inputMode="numeric" value={n} onChange={(e) => setN(e.target.value.replace(/\D/g, "").slice(0, 3))} className="max-w-[120px]" invalid={!!err.field("covers")} />
        </Field>
      </form>
    </Dialog>
  );
}
