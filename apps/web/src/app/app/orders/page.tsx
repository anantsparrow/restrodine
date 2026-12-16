"use client";
import { useEffect, useRef, useState } from "react";
import { can, useMe } from "@/components/app-shell";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Dialog, Empty, Field, Input, Menu, PageHeader, Segmented, Select, Skeleton, Switch } from "@/components/ui";
import { api, useApi } from "@/lib/client";
import { printBill } from "@/lib/print";
import { money } from "@/lib/format";
import { METHOD } from "@/components/billing";
import { type Order, chime, minsSince, sinceLabel, useLive, useNow } from "@/lib/orders";
import Link from "next/link";

interface WaiterRequest { id: string; branchId: string; table: string; kind: "waiter" | "bill" | "water"; createdAt: string }
interface OrdersData { orders: Order[]; requests: WaiterRequest[] }

const COLUMNS = [
  { key: "new", title: "New", statuses: ["placed"] },
  { key: "kitchen", title: "In the kitchen", statuses: ["accepted", "preparing"] },
  { key: "ready", title: "Ready to serve", statuses: ["ready"] },
  { key: "served", title: "Served", statuses: ["served"] },
] as const;

const NEXT: Record<string, { status: string; label: string }> = {
  placed: { status: "accepted", label: "Accept" },
  accepted: { status: "ready", label: "Mark ready" },
  preparing: { status: "ready", label: "Mark ready" },
  ready: { status: "served", label: "Served" },
  served: { status: "completed", label: "Close order" },
};
const STATUS_LABEL: Record<string, string> = { placed: "New", accepted: "Accepted", preparing: "Preparing", ready: "Ready", served: "Served", completed: "Closed", cancelled: "Cancelled" };
const REQUEST_LABEL = { waiter: "needs a waiter", bill: "asked for the bill", water: "asked for water" };

const mins = minsSince;
const since = sinceLabel;

export default function OrdersPage() {
  const { me } = useMe();
  const [view, setView] = useState<"board" | "today" | "closed">("board");
  const [day, setDay] = useState(localDay);
  const { data: dayClose } = useApi<{ orders: unknown[]; registers: unknown[] }>(me && can(me, "orders.manage") ? "/day-close" : null);
  const { data, loading, reload, setData } = useApi<OrdersData>(view === "board" ? "/orders?view=active" : view === "today" ? "/orders?view=today" : `/orders?view=today&date=${day}&status=closed`);
  const toast = useToast();
  const now = useNow();
  const [sound, setSound] = useState(true);
  const [cancelling, setCancelling] = useState<Order | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const seen = useRef<Set<string> | null>(null);
  const soundRef = useRef(sound);
  soundRef.current = sound;
  const manage = can(me, "orders.manage");
  const takePay = can(me, "payments.take");

  useEffect(() => {
    const s = localStorage.getItem("rd_order_sound");
    if (s) setSound(s === "on");
  }, []);

  // Chime once for each order or waiter call we haven't shown before (not on the first load).
  useEffect(() => {
    if (!data) return;
    const ids = new Set([...data.orders.filter((o) => o.status === "placed").map((o) => o.id), ...data.requests.map((r) => r.id)]);
    if (seen.current && [...ids].some((id) => !seen.current!.has(id)) && soundRef.current) chime();
    seen.current = new Set([...(seen.current ?? []), ...ids]);
  }, [data]);

  // Live updates: the server nudges, we reload.
  const live = useLive(() => void reload());

  async function advance(o: Order, status: string, reason?: string) {
    setBusy(o.id);
    // Move the card right away; the reload confirms it.
    setData((d) => d && { ...d, orders: d.orders.map((x) => (x.id === o.id ? { ...x, status } : x)).filter((x) => view === "today" || (x.status !== "completed" && x.status !== "cancelled")) });
    try {
      await api(`/orders/${o.id}/status`, { method: "POST", body: { status, reason } });
      if (status === "cancelled") toast(`Order #${o.number} cancelled`);
    } catch (e) {
      toast((e as Error).message, "bad");
    } finally {
      setBusy(null);
      void reload();
    }
  }
  async function paid(o: Order, method: string) {
    try {
      await api(`/orders/${o.id}/paid`, { method: "POST", body: { method } });
      toast(`Order #${o.number} marked paid by ${method === "upi" ? "UPI" : method}`);
      void reload();
    } catch (e) {
      toast((e as Error).message, "bad");
    }
  }
  async function resolve(r: WaiterRequest) {
    setData((d) => d && { ...d, requests: d.requests.filter((x) => x.id !== r.id) });
    try {
      await api(`/waiter-requests/${r.id}/done`, { method: "POST", body: {} });
    } catch (e) {
      toast((e as Error).message, "bad");
      void reload();
    }
  }

  const orders = data?.orders ?? [];
  const requests = data?.requests ?? [];
  const leftover = dayClose ? dayClose.orders.length + dayClose.registers.length : 0;

  return (
    <div>
      <PageHeader
        title="Orders"
        description={<span className="inline-flex items-center gap-2">
          <span className={`size-2 rounded-full ${live === "live" ? "bg-ok" : live === "offline" ? "bg-warn" : "bg-line-strong"}`} aria-hidden="true" />
          {live === "live" ? "Live. New orders appear on their own." : live === "offline" ? "Reconnecting. Checking for new orders every 20 seconds." : "Connecting…"}
        </span>}
        actions={<>
          <label className="flex items-center gap-2 text-[13px] text-muted"><Switch checked={sound} onChange={(v) => { setSound(v); localStorage.setItem("rd_order_sound", v ? "on" : "off"); if (v) chime(); }} label="Sound for new orders" />Sound</label>
          <div className="max-lg:app:order-first max-lg:app:w-full max-lg:app:[&>*]:flex max-lg:app:[&_button]:h-10 max-lg:app:[&_button]:flex-1"><Segmented label="View" value={view} onChange={setView} options={[{ value: "board", label: "Board" }, { value: "today", label: "Today" }, { value: "closed", label: "Closed" }]} /></div>
        </>}
      />

      {leftover > 0 && (
        <div className="mb-5"><Banner tone="warn">
          {dayClose!.orders.length > 0 ? `${dayClose!.orders.length} order${dayClose!.orders.length === 1 ? " is" : "s are"} still open from before today` : "A cash drawer is still open from before today"}.{" "}
          <Link href="/app/close-day" className="font-medium underline underline-offset-2">Close the day</Link>
        </Banner></div>
      )}
      {requests.length > 0 && (
        <div className="mb-5 flex flex-wrap gap-2" role="status" aria-live="polite">
          {requests.map((r) => (
            <div key={r.id} className="flex items-center gap-3 rounded-lg bg-warn-soft py-1.5 pr-1.5 pl-3 ring-1 ring-warn/30">
              <span className="text-sm text-heading"><span className="font-semibold">{r.table}</span> {REQUEST_LABEL[r.kind]}</span>
              <span className="text-[12px] text-muted tabular-nums">{since(mins(now, r.createdAt))}</span>
              <Button size="sm" onClick={() => void resolve(r)}>Done</Button>
            </div>
          ))}
        </div>
      )}

      {loading && !data ? (
        <div className="grid gap-4 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-72" />)}</div>
      ) : view === "today" ? (
        <TodayList orders={orders} now={now} />
      ) : view === "closed" ? (
        <ClosedList orders={orders} day={day} setDay={setDay} loading={loading} />
      ) : (
        <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-4">
          {COLUMNS.map((col) => {
            const list = orders.filter((o) => (col.statuses as readonly string[]).includes(o.status)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
            return (
              <section key={col.key} aria-label={col.title} className="min-w-0 rounded-[10px] bg-subtle p-2 ring-1 ring-line">
                <header className="flex items-center justify-between px-2 pt-1 pb-2">
                  <h2 className="text-[13px] font-semibold text-heading">{col.title}</h2>
                  <span className="text-[12px] text-muted tabular-nums">{list.length}</span>
                </header>
                <div className="space-y-2">
                  {list.length === 0 && <p className="px-2 py-6 text-center text-[13px] text-faint max-lg:app:py-1 max-lg:app:text-left">Nothing here</p>}
                  {list.map((o) => (
                    <OrderCard key={o.id} o={o} now={now} busy={busy === o.id} manage={manage} takePay={takePay} pos={can(me, "pos.use")}
                      onNext={() => void advance(o, NEXT[o.status].status)} onCancel={() => setCancelling(o)} onPaid={(m) => void paid(o, m)} />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {cancelling && <CancelDialog order={cancelling} onClose={() => setCancelling(null)} onConfirm={(reason) => { const o = cancelling; setCancelling(null); void advance(o, "cancelled", reason); }} />}
    </div>
  );
}

function OrderCard({ o, now, busy, manage, takePay, pos, onNext, onCancel, onPaid }: { o: Order; now: number; busy: boolean; manage: boolean; takePay: boolean; pos: boolean; onNext: () => void; onCancel: () => void; onPaid: (method: string) => void }) {
  const toast = useToast();
  const m = mins(now, o.createdAt);
  const late = o.status === "placed" ? m >= 3 : m >= 25;
  const next = NEXT[o.status];
  const waiting = o.awaitingPayment && o.paymentStatus !== "paid";
  const menu = [
    ...(o.status !== "cancelled" ? [{ label: "Print bill", onSelect: () => void printBill(o.id).then((m) => toast(m)) }] : []),
    ...(takePay && o.paymentStatus !== "paid" && o.paymentStatus !== "partial" ? [
      { label: "Paid in cash", onSelect: () => onPaid("cash") },
      { label: "Paid by card", onSelect: () => onPaid("card") },
      { label: "Paid by UPI", onSelect: () => onPaid("upi") },
    ] : []),
    ...(manage ? [{ label: "Cancel order", danger: true, onSelect: onCancel }] : []),
  ];
  return (
    <article className={`rounded-lg bg-bg shadow-card ring-1 ${o.status === "placed" ? "ring-brand/50" : "ring-line"}`}>
      <header className="flex items-start justify-between gap-2 px-3 pt-2.5">
        <div className="min-w-0">
          <p className="flex items-baseline gap-2">
            {pos ? <Link href={`/app/pos?order=${o.id}`} className="text-base font-semibold text-heading hover:underline">{o.table ?? "Takeaway"}</Link> : <span className="text-base font-semibold text-heading">{o.table ?? "Takeaway"}</span>}
            <span className="text-[13px] text-muted tabular-nums">#{o.number}</span>
          </p>
          <p className="mt-0.5 flex min-w-0 items-center gap-2">
            <span className="truncate text-[12px] text-muted">{[o.customerName, o.customerPhone].filter(Boolean).join(" · ") || (o.source === "qr" ? "QR order" : o.source)}</span>
            <PayBadge o={o} />
          </p>
        </div>
        <span className={`shrink-0 text-[12px] font-medium tabular-nums ${late ? "text-bad" : "text-muted"}`} title={new Date(o.createdAt).toLocaleTimeString()}>{since(m)}</span>
      </header>
      <ul className="space-y-1 px-3 py-2 text-[13px]">
        {o.items.map((l, i) => (
          <li key={i}>
            <div className="flex gap-2">
              <span className="w-5 shrink-0 font-semibold text-heading tabular-nums">{l.quantity}×</span>
              <span className="min-w-0 text-heading">{l.name}{l.variant && <span className="text-muted"> ({l.variant})</span>}</span>
            </div>
            {(l.modifiers.length > 0 || l.note) && (
              <div className="pl-7 text-[12px] text-muted">
                {l.modifiers.map((x) => x.name).join(", ")}
                {l.note && <p className="font-medium text-warn">&ldquo;{l.note}&rdquo;</p>}
              </div>
            )}
          </li>
        ))}
      </ul>
      {o.note && <p className="mx-3 mb-2 rounded bg-warn-soft px-2 py-1 text-[12px] text-warn">Note: {o.note}</p>}
      <footer className="flex items-center gap-2 border-t border-line px-3 py-2">
        <span className="flex-1 text-[13px] font-medium text-heading tabular-nums">{money(o.total, o.currency)}</span>
        {menu.length > 0 && <Menu label={`Order ${o.number} actions`} items={menu} />}
        {next && manage && (o.status === "placed" && waiting
          ? <Button size="sm" busy={busy} title="The guest hasn't finished paying online" onClick={() => window.confirm("The guest hasn't paid yet. Send this order to the kitchen anyway?") && onNext()}>Accept anyway</Button>
          : <Button size="sm" variant={o.status === "placed" ? "primary" : "secondary"} busy={busy} onClick={onNext}>{next.label}</Button>)}
      </footer>
    </article>
  );
}

function PayBadge({ o }: { o: Order }) {
  const how = o.paymentMethod ? METHOD[o.paymentMethod] ?? o.paymentMethod : "";
  if (o.paymentStatus === "paid") return <Badge tone="ok">{o.paymentMethod === "online" ? "Paid online" : `Paid${how ? ` · ${how}` : ""}`}</Badge>;
  if (o.paymentStatus === "partial") return <Badge tone="warn" title="Part of the bill is paid">Part paid</Badge>;
  if (o.paymentStatus === "refunded") return <Badge tone="bad">Refunded</Badge>;
  if (o.awaitingPayment) return <Badge tone="warn" title="The guest chose to pay online; the kitchen waits until they have">Waiting for payment</Badge>;
  if (o.paymentStatus === "pending") return <Badge tone="warn" title="The guest chose to pay online and hasn't finished yet">Paying online</Badge>;
  return <Badge>Unpaid</Badge>;
}

function TodayList({ orders, now }: { orders: Order[]; now: number }) {
  if (!orders.length) return <Card><Empty title="No orders yet today">Orders from QR codes show up here as they come in.</Empty></Card>;
  const cur = orders[0].currency;
  const done = orders.filter((o) => o.status !== "cancelled");
  const sales = done.reduce((s, o) => s + o.total, 0);
  const unpaid = done.filter((o) => o.paymentStatus !== "paid").reduce((s, o) => s + o.total, 0);
  return (
    <Card flush title={`${orders.length} order${orders.length === 1 ? "" : "s"} today`} description={`${money(sales, cur)} ordered · ${money(unpaid, cur)} still unpaid`}>
      <div className="overflow-x-auto max-lg:app:hidden">
        <table className="data-table in-card">
          <thead><tr><th>Order</th><th>Table</th><th>Items</th><th>Status</th><th>Payment</th><th className="text-right">Total</th><th className="text-right">Placed</th><th className="w-10" /></tr></thead>
          <tbody>
            {orders.map((o) => (
              <tr key={o.id}>
                <td className="font-medium text-heading tabular-nums">#{o.number}</td>
                <td>{o.table ?? "Takeaway"}</td>
                <td className="max-w-[320px] truncate text-muted">{o.items.map((l) => `${l.quantity}× ${l.name}`).join(", ")}</td>
                <td>{o.status === "cancelled" ? <span title={o.cancelReason ?? ""}><Badge tone="bad">Cancelled</Badge></span> : <Badge tone={o.status === "completed" ? "ok" : "neutral"}>{STATUS_LABEL[o.status]}</Badge>}</td>
                <td><PayBadge o={o} /></td>
                <td className="text-right tabular-nums">{money(o.total, o.currency)}</td>
                <td className="text-right text-muted tabular-nums">{new Date(o.createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}{mins(now, o.createdAt) < 60 && <span className="text-faint"> · {since(mins(now, o.createdAt))}</span>}</td>
                <td className="r">{o.status !== "cancelled" && <PrintBillButton o={o} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <PhoneRows orders={orders} now={now} />
    </Card>
  );
}

/** On an Android phone a list of orders is cards, not a table. */
function PhoneRows({ orders, now, empty }: { orders: Order[]; now?: number; empty?: string }) {
  return (
    <ul className="hidden divide-y divide-line max-lg:app:block">
      {orders.length === 0 && empty && <li className="px-4 py-8 text-center text-sm text-muted">{empty}</li>}
      {orders.map((o) => (
        <li key={o.id} className="px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="text-[16px] font-semibold text-heading">{o.table ?? (o.type === "delivery" ? "Delivery" : "Takeaway")}</span>
            <span className="text-[13px] text-muted tabular-nums">#{o.number}</span>
            <span className="ml-auto">{o.status === "cancelled" ? <Badge tone="bad">Cancelled</Badge> : <Badge tone={o.status === "completed" ? "ok" : "neutral"}>{STATUS_LABEL[o.status]}</Badge>}</span>
          </div>
          <p className="mt-1 line-clamp-2 text-[14px] text-ink">{o.items.map((l) => `${l.name} ×${l.quantity}`).join(", ")}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="font-semibold text-heading tabular-nums">{money(o.total, o.currency)}</span>
            <span className="text-[13px] text-muted tabular-nums">· {new Date(o.createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}{now !== undefined && mins(now, o.createdAt) < 60 ? ` · ${since(mins(now, o.createdAt))}` : ""}</span>
            <PayBadge o={o} />
            {o.status !== "cancelled" && <span className="ml-auto"><PrintBillButton o={o} /></span>}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Today's date where this device is, as 2026-12-11. */
function localDay() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function PrintBillButton({ o }: { o: Order }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <Button size="sm" className="whitespace-nowrap" busy={busy} title={`Print the bill for order #${o.number} again`}
      onClick={() => { setBusy(true); void printBill(o.id).then((m) => toast(m)).catch((e: Error) => toast(e.message, "bad")).finally(() => setBusy(false)); }}>
      Print bill
    </Button>
  );
}

/** Closed and cancelled orders for one day, to look one up and print its bill again. */
function ClosedList({ orders, day, setDay, loading }: { orders: Order[]; day: string; setDay: (d: string) => void; loading: boolean }) {
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase().replace(/^#/, "");
  const list = needle ? orders.filter((o) => String(o.number) === needle || [o.table, o.customerName, o.customerPhone].some((x) => x?.toLowerCase().includes(needle))) : orders;
  const closed = orders.filter((o) => o.status === "completed");
  const cur = orders[0]?.currency;
  const sales = closed.reduce((s, o) => s + o.total, 0);
  return (
    <Card flush title={`${closed.length} closed order${closed.length === 1 ? "" : "s"}${orders.length > closed.length ? ` · ${orders.length - closed.length} cancelled` : ""}`}
      description={cur ? `${money(sales, cur)} in closed orders on this day` : "Orders closed or cancelled on this day. Print any bill again."}
      actions={<div className="flex items-center gap-2 max-lg:app:w-full">
        <Input type="search" aria-label="Find an order" placeholder="Order #, table, guest" value={q} onChange={(e) => setQ(e.target.value)} className="w-48 max-lg:app:min-w-0 max-lg:app:flex-1" />
        <Input type="date" aria-label="Day" value={day} max={localDay()} onChange={(e) => e.target.value && setDay(e.target.value)} className="w-40 max-lg:app:w-[150px]" />
      </div>}>
      <div className="overflow-x-auto max-lg:app:hidden">
        <table className="data-table in-card">
          <thead><tr><th>Order</th><th>Table</th><th>Items</th><th>Status</th><th>Payment</th><th className="text-right">Total</th><th className="text-right">Placed</th><th className="w-10" /></tr></thead>
          <tbody>
            {loading && !orders.length ? <tr><td colSpan={8} className="py-8 text-center text-muted">Loading…</td></tr>
              : list.length === 0 ? <tr><td colSpan={8} className="py-8 text-center text-muted">{orders.length ? "No closed order matches that." : "No closed orders on this day."}</td></tr>
              : list.map((o) => (
                <tr key={o.id}>
                  <td className="font-medium text-heading tabular-nums">#{o.number}</td>
                  <td>{o.table ?? (o.type === "delivery" ? "Delivery" : "Takeaway")}</td>
                  <td className="max-w-[320px] truncate text-muted">{o.items.map((l) => `${l.quantity}× ${l.name}`).join(", ")}</td>
                  <td>{o.status === "cancelled" ? <span title={o.cancelReason ?? ""}><Badge tone="bad">Cancelled</Badge></span> : <Badge tone="ok">Closed</Badge>}</td>
                  <td><PayBadge o={o} /></td>
                  <td className="text-right tabular-nums">{money(o.total, o.currency)}</td>
                  <td className="text-right text-muted tabular-nums">{new Date(o.createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</td>
                  <td className="r">{o.status !== "cancelled" && <PrintBillButton o={o} />}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      {loading && !orders.length ? <p className="hidden py-8 text-center text-sm text-muted max-lg:app:block">Loading…</p>
        : <PhoneRows orders={list} empty={orders.length ? "No closed order matches that." : "No closed orders on this day."} />}
    </Card>
  );
}

const REASONS = ["Item sold out", "Guest asked to cancel", "Kitchen closed", "Duplicate order"];

function CancelDialog({ order, onClose, onConfirm }: { order: Order; onClose: () => void; onConfirm: (reason: string) => void }) {
  const [pick, setPick] = useState(REASONS[0]);
  const [other, setOther] = useState("");
  const reason = pick === "other" ? other.trim() : pick;
  return (
    <Dialog open onClose={onClose} title={`Cancel order #${order.number}`} width={420} footer={<><Button onClick={onClose}>Keep order</Button><Button variant="danger" disabled={!reason} onClick={() => onConfirm(reason)}>Cancel order</Button></>}>
      <div className="space-y-4">
        <p className="text-sm text-muted">The guest sees the reason on their phone.{order.paymentStatus === "paid" && order.paymentMethod === "online" && " They paid online, so refund them from your payment gateway."}</p>
        <Field id="c-reason" label="Reason">
          <Select id="c-reason" value={pick} onChange={(e) => setPick(e.target.value)}>{REASONS.map((r) => <option key={r}>{r}</option>)}<option value="other">Something else</option></Select>
        </Field>
        {pick === "other" && <Field id="c-other" label="Say what happened"><Input id="c-other" autoFocus value={other} onChange={(e) => setOther(e.target.value)} maxLength={200} /></Field>}
      </div>
    </Dialog>
  );
}
