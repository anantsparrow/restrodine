"use client";
import Link from "next/link";
import { useState } from "react";
import { can, useMe } from "@/components/app-shell";
import { fmtPhone } from "@/components/guests";
import { IconGear, IconPlus, IconPrint } from "@/components/icons";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Dialog, Field, Input, Select, Skeleton, Switch } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { printBill } from "@/lib/print";
import { fromMinor, money, toMinor } from "@/lib/format";
import { DELIVERY_STATUS, type Order, minsSince, sinceLabel, useLive, useNow } from "@/lib/orders";

interface Driver { id: string; branchId: string | null; name: string; phone: string; vehicle: string | null; active: boolean; onTrip: number; today: number }
interface DSettings { enabled: boolean; fee: number; freeAbove: number | null; minOrder: number; feeTaxable: boolean; areaNote: string; etaMinutes: number }
interface Data { branchId: string; branches: { id: string; name: string }[]; orders: Order[]; paid: Record<string, number>; drivers: Driver[]; settings: DSettings }

const COLUMNS = [
  { key: "pending", title: "Needs a driver" },
  { key: "assigned", title: "Driver assigned" },
  { key: "picked_up", title: "Out for delivery" },
] as const;

export default function DeliveriesPage() {
  const { me } = useMe();
  const cur = me?.restaurant?.currency ?? "INR";
  const [branchId, setBranchId] = useState("");
  const { data, reload } = useApi<Data>(`/deliveries${branchId ? `?branchId=${branchId}` : ""}`);
  const [driver, setDriver] = useState<Driver | "new" | null>(null);
  const [settings, setSettings] = useState(false);
  const [failing, setFailing] = useState<Order | null>(null);
  const toast = useToast();
  const now = useNow();
  const live = useLive(() => void reload());
  if (!data) return <div className="space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-96" /></div>;

  const active = data.drivers.filter((d) => d.active);
  const done = data.orders.filter((o) => o.deliveryStatus === "delivered" || (o.deliveryStatus === "failed" && o.status === "cancelled"));
  const failed = data.orders.filter((o) => o.deliveryStatus === "failed" && o.status !== "cancelled");

  async function move(o: Order, status: string, extra: Record<string, string> = {}, msg = "Updated") {
    try { await api(`/orders/${o.id}/delivery`, { method: "POST", body: { status, ...extra } }); toast(msg); void reload(); }
    catch (e) { toast((e as Error).message, "bad"); }
  }

  function card(o: Order) {
    const due = o.total - (data!.paid[o.id] ?? 0);
    const age = minsSince(now, o.createdAt);
    const late = age > data!.settings.etaMinutes && o.deliveryStatus !== "delivered";
    return (
      <li key={o.id} className="rounded-[10px] bg-bg p-3.5 shadow-card ring-1 ring-line">
        <div className="flex items-start justify-between gap-2">
          <Link href={`/app/pos?order=${o.id}`} className="text-[15px] font-semibold text-heading hover:underline">#{o.number} · {o.customerName ?? "Guest"}</Link>
          <span className="flex shrink-0 items-center gap-1.5">
            <span className={`text-[12px] tabular-nums ${late ? "font-medium text-bad" : "text-muted"}`}>{sinceLabel(age)}</span>
            <button type="button" onClick={() => void printBill(o.id).then((m) => toast(m))} className="rounded p-0.5 text-muted hover:bg-subtle hover:text-heading" aria-label="Print bill" title="Print bill"><IconPrint /></button>
          </span>
        </div>
        <p className="mt-0.5 text-[13px] text-muted tabular-nums">{fmtPhone(o.customerPhone)}</p>
        <p className="mt-2 text-[13px] text-ink">{o.deliveryAddress}</p>
        {o.deliveryLandmark && <p className="text-[12px] text-muted">{o.deliveryLandmark}</p>}
        <p className="mt-2 line-clamp-2 text-[12px] text-muted">{o.items.map((i) => `${i.quantity}× ${i.name}`).join(", ")}</p>
        <div className="mt-2.5 flex items-center justify-between text-[13px]">
          <span className="font-medium text-heading tabular-nums">{money(o.total, cur, { exact: true })}</span>
          {due > 0 ? <Badge tone="warn">Collect {money(due, cur, { exact: true })}</Badge> : <Badge tone="ok">Paid</Badge>}
        </div>
        {o.status === "placed" && <p className="mt-2 rounded bg-warn-soft px-2 py-1 text-[12px] text-warn">Not accepted yet. Accept it in the POS or Orders.</p>}
        <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-line pt-3">
          {o.deliveryStatus === "pending" && (
            active.length ? (
              <Select aria-label={`Driver for order ${o.number}`} value="" onChange={(e) => e.target.value && void move(o, "assigned", { driverId: e.target.value }, "Driver assigned")} className="h-7 flex-1 text-[13px]">
                <option value="">Assign a driver…</option>
                {active.map((d) => <option key={d.id} value={d.id}>{d.name}{d.onTrip ? ` · ${d.onTrip} on the way` : " · free"}</option>)}
              </Select>
            ) : <span className="text-[12px] text-muted">Add a driver to dispatch.</span>
          )}
          {o.deliveryStatus === "assigned" && <>
            <span className="mr-auto min-w-0 truncate text-[13px] text-heading">{o.driver}</span>
            <Button size="sm" onClick={() => void move(o, "pending", {}, "Driver removed")}>Change</Button>
            <Button size="sm" variant="primary" onClick={() => void move(o, "picked_up", {}, `Order #${o.number} is out for delivery`)}>Picked up</Button>
          </>}
          {o.deliveryStatus === "picked_up" && <>
            <span className="mr-auto min-w-0 truncate text-[13px] text-heading">{o.driver}</span>
            <Button size="sm" onClick={() => setFailing(o)}>Not delivered</Button>
            <Button size="sm" variant="primary" onClick={() => void move(o, "delivered", {}, due > 0 ? `Delivered. Take the ${money(due, cur, { exact: true })} payment to close it.` : `Order #${o.number} delivered`)}>Delivered</Button>
          </>}
          {o.deliveryStatus === "failed" && <Button size="sm" onClick={() => void move(o, "pending", {}, "Back in the queue")}>Try again</Button>}
        </div>
      </li>
    );
  }

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="rd-page-title text-[28px] leading-tight font-semibold tracking-tight text-heading">Deliveries</h1>
          <p className="mt-1 flex items-center gap-2 text-sm text-muted">
            <span className={`size-2 rounded-full ${live === "live" ? "bg-ok" : "bg-warn"}`} aria-hidden="true" />
            {data.settings.enabled ? `Guests can order delivery online · fee ${money(data.settings.fee, cur)}${data.settings.freeAbove != null ? `, free over ${money(data.settings.freeAbove, cur)}` : ""}` : "Online delivery orders are off. Take delivery orders in the POS."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {data.branches.length > 1 && (
            <Select aria-label="Branch" value={data.branchId} onChange={(e) => setBranchId(e.target.value)} className="w-auto min-w-[150px]">{data.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>
          )}
          {can(me, "settings.manage") && <Button onClick={() => setSettings(true)}><IconGear />Settings</Button>}
          <Link href="/app/pos"><Button variant="primary"><IconPlus />New delivery</Button></Link>
        </div>
      </div>

      {failed.length > 0 && <div className="mb-4"><Banner tone="bad">{failed.length === 1 ? `Order #${failed[0].number} couldn't be delivered.` : `${failed.length} orders couldn't be delivered.`} Try again, or cancel and refund from the order.</Banner></div>}

      <div className="grid gap-5 xl:grid-cols-[1fr_300px]">
        <div className="grid gap-4 md:grid-cols-3">
          {COLUMNS.map((c) => {
            const list = data.orders.filter((o) => o.deliveryStatus === c.key && o.status !== "cancelled").concat(c.key === "pending" ? failed : []);
            return (
              <section key={c.key} aria-label={c.title} className="min-w-0">
                <h2 className="mb-2.5 flex items-center justify-between text-sm font-semibold text-heading">{c.title}<span className="text-[13px] font-normal text-muted tabular-nums">{list.length}</span></h2>
                {list.length === 0 ? <p className="rounded-[10px] border border-dashed border-line-strong px-4 py-8 text-center text-[13px] text-faint">Nothing here</p> : <ul className="space-y-3">{list.map(card)}</ul>}
              </section>
            );
          })}
        </div>

        <aside className="space-y-5">
          <section className="rounded-[10px] bg-bg shadow-card ring-1 ring-line">
            <header className="flex items-center justify-between border-b border-line px-4 py-3">
              <h2 className="text-sm font-semibold text-heading">Drivers</h2>
              <Button size="sm" onClick={() => setDriver("new")}><IconPlus />Add</Button>
            </header>
            {data.drivers.length === 0 ? <p className="px-4 py-6 text-center text-[13px] text-muted">No drivers yet.</p> : (
              <ul className="divide-y divide-line">
                {data.drivers.map((d) => (
                  <li key={d.id}>
                    <button type="button" onClick={() => setDriver(d)} className={`flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left hover:bg-subtle ${d.active ? "" : "opacity-50"}`}>
                      <span className="min-w-0"><span className="block truncate text-sm text-heading">{d.name}</span><span className="block text-[12px] text-muted tabular-nums">{fmtPhone(d.phone)}{d.vehicle ? ` · ${d.vehicle}` : ""}</span></span>
                      <span className="shrink-0 text-right text-[12px]">{!d.active ? <span className="text-muted">Off</span> : d.onTrip ? <span className="text-brand">{d.onTrip} on the way</span> : <span className="text-ok">Free</span>}<span className="block text-muted">{d.today} today</span></span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {done.length > 0 && (
            <section className="rounded-[10px] bg-bg shadow-card ring-1 ring-line">
              <h2 className="border-b border-line px-4 py-3 text-sm font-semibold text-heading">Done today</h2>
              <ul className="divide-y divide-line text-[13px]">
                {done.map((o) => (
                  <li key={o.id} className="flex items-center justify-between gap-2 px-4 py-2">
                    <Link href={`/app/pos?order=${o.id}`} className="min-w-0 truncate hover:underline">#{o.number} · {o.customerName}</Link>
                    <span className="shrink-0 text-muted">{o.driver ?? ""} <Badge tone={DELIVERY_STATUS[o.deliveryStatus!].tone}>{DELIVERY_STATUS[o.deliveryStatus!].label}</Badge></span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      </div>

      {driver && <DriverDialog driver={driver === "new" ? null : driver} branches={data.branches} onClose={() => setDriver(null)} onDone={(m) => { setDriver(null); toast(m); void reload(); }} />}
      {settings && <SettingsDialog initial={data.settings} cur={cur} onClose={() => setSettings(false)} onDone={() => { setSettings(false); toast("Delivery settings saved"); void reload(); }} />}
      {failing && <FailDialog order={failing} onClose={() => setFailing(null)} onDone={() => { setFailing(null); toast("Marked as not delivered"); void reload(); }} />}
    </div>
  );
}

function DriverDialog({ driver, branches, onClose, onDone }: { driver: Driver | null; branches: { id: string; name: string }[]; onClose: () => void; onDone: (m: string) => void }) {
  const [f, setF] = useState({ name: driver?.name ?? "", phone: driver?.phone ?? "", vehicle: driver?.vehicle ?? "", branchId: driver?.branchId ?? "", active: driver?.active ?? true });
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  async function go() {
    err.clear();
    setBusy(true);
    try {
      if (driver) await api(`/drivers/${driver.id}`, { method: "PATCH", body: f });
      else await api("/drivers", { method: "POST", body: f });
      onDone(driver ? "Driver saved" : "Driver added");
    } catch (e) { err.set(e); setBusy(false); }
  }
  return (
    <Dialog open onClose={onClose} title={driver ? driver.name : "Add driver"} width={460} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={() => void go()}>{driver ? "Save" : "Add driver"}</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="d-name" label="Name" error={err.field("name")}><Input id="d-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={60} autoFocus /></Field>
        <Field id="d-phone" label="Phone" error={err.field("phone")}><Input id="d-phone" type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        <Field id="d-veh" label="Vehicle" error={err.field("vehicle")}><Input id="d-veh" value={f.vehicle} onChange={(e) => setF({ ...f, vehicle: e.target.value })} maxLength={40} placeholder="KA01 AB 1234" /></Field>
        {branches.length > 1 ? (
          <Field id="d-branch" label="Branch"><Select id="d-branch" value={f.branchId} onChange={(e) => setF({ ...f, branchId: e.target.value })}><option value="">Any branch</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
        ) : <div />}
        {driver && <div className="flex items-center justify-between gap-4 sm:col-span-2"><div><p className="text-sm font-medium text-heading">On duty</p><p className="text-[13px] text-muted">Off-duty drivers can&apos;t be assigned.</p></div><Switch checked={f.active} onChange={(v) => setF({ ...f, active: v })} label="On duty" /></div>}
      </div>
      {err.general && <div className="mt-4"><Banner tone="bad">{err.general}</Banner></div>}
    </Dialog>
  );
}

function FailDialog({ order, onClose, onDone }: { order: Order; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState("No one at the address");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Dialog open onClose={onClose} title={`Order #${order.number} not delivered`} width={440}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="danger" busy={busy} onClick={async () => {
        setBusy(true);
        try { await api(`/orders/${order.id}/delivery`, { method: "POST", body: { status: "failed", note } }); onDone(); } catch (e) { setErr((e as Error).message); setBusy(false); }
      }}>Mark not delivered</Button></>}>
      <Field id="f-note" label="What happened"><Select id="f-note" value={note} onChange={(e) => setNote(e.target.value)}>{["No one at the address", "Customer not answering", "Wrong address", "Customer refused the order", "Vehicle problem"].map((x) => <option key={x}>{x}</option>)}</Select></Field>
      {err && <p role="alert" className="mt-3 text-sm text-bad">{err}</p>}
    </Dialog>
  );
}

function SettingsDialog({ initial, cur, onClose, onDone }: { initial: DSettings; cur: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ enabled: initial.enabled, fee: fromMinor(initial.fee, cur), freeAbove: fromMinor(initial.freeAbove, cur), minOrder: fromMinor(initial.minOrder, cur), feeTaxable: initial.feeTaxable, areaNote: initial.areaNote, etaMinutes: String(initial.etaMinutes) });
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  async function go() {
    err.clear();
    const fee = toMinor(f.fee || "0", cur), min = toMinor(f.minOrder || "0", cur), free = f.freeAbove.trim() ? toMinor(f.freeAbove, cur) : null;
    if (fee == null || Number.isNaN(fee)) return err.set({ field: "fee", message: "Enter a fee, or 0." });
    if (min == null || Number.isNaN(min)) return err.set({ field: "minOrder", message: "Enter an amount, or 0." });
    if (free != null && Number.isNaN(free)) return err.set({ field: "freeAbove", message: "Enter an amount, or leave it empty." });
    setBusy(true);
    try { await api("/delivery-settings", { method: "PUT", body: { ...f, fee, minOrder: min, freeAbove: free, etaMinutes: Number(f.etaMinutes) } }); onDone(); } catch (e) { err.set(e); setBusy(false); }
  }
  return (
    <Dialog open onClose={onClose} title="Delivery settings" width={520} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={() => void go()}>Save</Button></>}>
      <div className="space-y-5">
        <div className="flex items-center justify-between gap-4"><div><p className="text-sm font-medium text-heading">Delivery from your menu link</p><p className="text-[13px] text-muted">Guests opening your menu without a table QR can order delivery.</p></div><Switch checked={f.enabled} onChange={(v) => setF({ ...f, enabled: v })} label="Online delivery" /></div>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field id="ds-fee" label="Delivery fee" error={err.field("fee")}><Input id="ds-fee" inputMode="decimal" value={f.fee} onChange={(e) => setF({ ...f, fee: e.target.value })} /></Field>
          <Field id="ds-free" label="Free over" hint="Empty: never free." error={err.field("freeAbove")}><Input id="ds-free" inputMode="decimal" value={f.freeAbove} onChange={(e) => setF({ ...f, freeAbove: e.target.value })} /></Field>
          <Field id="ds-min" label="Minimum order" error={err.field("minOrder")}><Input id="ds-min" inputMode="decimal" value={f.minOrder} onChange={(e) => setF({ ...f, minOrder: e.target.value })} /></Field>
        </div>
        <div className="flex items-center justify-between gap-4"><div><p className="text-sm font-medium text-heading">Charge tax on the fee</p><p className="text-[13px] text-muted">At your default tax group&apos;s rates.</p></div><Switch checked={f.feeTaxable} onChange={(v) => setF({ ...f, feeTaxable: v })} label="Tax the delivery fee" /></div>
        <div className="grid gap-4 sm:grid-cols-[1fr_160px]">
          <Field id="ds-area" label="Where you deliver" error={err.field("areaNote")}><Input id="ds-area" value={f.areaNote} onChange={(e) => setF({ ...f, areaNote: e.target.value })} maxLength={200} placeholder="Within 5 km of the restaurant" /></Field>
          <Field id="ds-eta" label="Usual time (min)" hint="Late orders turn red." error={err.field("etaMinutes")}><Input id="ds-eta" type="number" min={5} max={240} value={f.etaMinutes} onChange={(e) => setF({ ...f, etaMinutes: e.target.value })} /></Field>
        </div>
      </div>
      {err.general && <div className="mt-4"><Banner tone="bad">{err.general}</Banner></div>}
    </Dialog>
  );
}
