"use client";
import { useEffect, useMemo, useState } from "react";
import { has, useMe } from "@/components/app-shell";
import { IconCheck } from "@/components/icons";
import { FINISHES, PRODUCTS, StandeeMockup, finishColours, type Finish, type Product } from "@/components/standee-mockups";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Field, Input, PageHeader, Skeleton, Textarea } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { useQrLinks } from "@/lib/qr-links";
import type { TablesData } from "@/lib/tables";

interface Order {
  id: string; number: number; product: Product; finish: Finish; accent: string; headline: string; subline: string;
  items: { kind: "menu" | "table"; label: string; code: string; qty: number }[]; pieces: number;
  contactName: string; phone: string; address: string; city: string; state: string; pincode: string;
  status: "received" | "printing" | "shipped" | "delivered" | "cancelled"; tracking: string; createdAt: string; statusAt: string;
}
interface OrdersData { orders: Order[]; maxPieces: number; lastAddress: Record<string, string> | null }
interface Look { settings: { accent: string }; logoUrl: string | null }

const STEPS: Order["status"][] = ["received", "printing", "shipped", "delivered"];
const STATUS: Record<Order["status"], string> = { received: "Received", printing: "Printing", shipped: "On the way", delivered: "Delivered", cancelled: "Cancelled" };

/** Free printed QR standees, made and posted by Restrodine. Each carries the restaurant's own permanent code. */
export default function OrderStandeesPage() {
  const { me } = useMe();
  const r = me?.restaurant;
  const withTables = has(me, "tables", "qr_ordering");
  const { data, loading, reload } = useApi<OrdersData>("/standee-orders");
  const { data: look } = useApi<Look>(has(me, "qr_ordering") ? "/ordering" : "/menu-look");
  const { data: tables } = useApi<TablesData>(withTables ? "/tables" : null);
  const { links } = useQrLinks();
  const accent = look?.settings?.accent ?? "#0e7470";
  const open = data?.orders.find((o) => o.status === "received" || o.status === "printing");
  const [ordering, setOrdering] = useState(false);

  if (loading || !data) return <div className="space-y-4"><Skeleton className="h-10 w-72" /><Skeleton className="h-96" /></div>;
  const showForm = ordering || (data.orders.length === 0 && !open);

  return (
    <div className="space-y-6">
      <PageHeader title="Order standees" description="Printed QR standees for your tables, made and delivered by Restrodine. Free."
        actions={!showForm && !open ? <Button variant="primary" onClick={() => setOrdering(true)}>Order standees</Button> : undefined} />
      {showForm && !open
        ? <OrderForm restaurant={r?.name ?? ""} accent={accent} logoUrl={look?.logoUrl ?? null} menuLink={links?.menu ?? ""} tables={withTables ? (tables?.tables ?? []).filter((t) => t.isActive !== false) : []}
            max={data.maxPieces} last={data.lastAddress} onCancel={data.orders.length ? () => setOrdering(false) : undefined} onPlaced={() => { setOrdering(false); reload(); }} />
        : null}
      {data.orders.length > 0 && <Orders orders={data.orders} reload={reload} />}
    </div>
  );
}

function OrderForm({ restaurant, accent, logoUrl, menuLink, tables, max, last, onCancel, onPlaced }: {
  restaurant: string; accent: string; logoUrl: string | null; menuLink: string; tables: { id: string; name: string }[]; max: number;
  last: Record<string, string> | null; onCancel?: () => void; onPlaced: () => void;
}) {
  const [product, setProduct] = useState<Product>("tent");
  const [finish, setFinish] = useState<Finish>("black");
  const [headline, setHeadline] = useState("See Our Menu");
  const [subline, setSubline] = useState("");
  const [menuQty, setMenuQty] = useState(4);
  const [picked, setPicked] = useState<string[]>([]);
  const [addr, setAddr] = useState({ contactName: "", phone: "", address: "", city: "", state: "", pincode: "", notes: "" });
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const toast = useToast();
  useEffect(() => { if (last) setAddr((a) => ({ ...a, ...last })); }, [last]);
  const pieces = menuQty + picked.length;
  const text = useMemo(() => ({ headline, subline, label: "", restaurant, logoUrl }), [headline, subline, restaurant, logoUrl]);

  async function place() {
    err.clear();
    if (pieces === 0) return err.set({ field: "menuQty", message: "Choose how many standees you need." });
    if (pieces > max) return err.set({ field: "menuQty", message: `One order can have up to ${max} standees.` });
    setBusy(true);
    try {
      const res = await api<{ number: number }>("/standee-orders", { method: "POST", body: { product, finish, headline, subline, menuQty, tableIds: picked, ...addr } });
      toast(`Order SO-${res.number} placed. We'll email you when it ships.`);
      onPlaced();
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }
  const set = (k: keyof typeof addr, v: string) => setAddr((a) => ({ ...a, [k]: v }));

  return (
    <div className="space-y-6">
      <Card title="1. Choose a standee" description="Every one carries your own QR code. It never changes, so it keeps working when you edit your menu.">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {PRODUCTS.map((p) => {
            const on = p.id === product;
            return (
              <button key={p.id} type="button" onClick={() => setProduct(p.id)} aria-pressed={on}
                className={`group flex flex-col overflow-hidden rounded-lg border text-left transition-colors ${on ? "border-brand ring-2 ring-brand/30" : "border-line hover:border-strong"}`}>
                <StandeeMockup product={p.id} finish={finish} accent={accent} text={text} qr={menuLink} className="block aspect-[32/26] w-full" />
                <div className="space-y-1 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-heading">{p.name}</span>
                    {on ? <span className="text-brand"><IconCheck /></span> : <Badge tone="ok">Free</Badge>}
                  </div>
                  <div className="text-xs text-muted">{p.size}</div>
                  <p className="text-sm text-body">{p.text}</p>
                </div>
              </button>
            );
          })}
        </div>
      </Card>

      <div className="grid gap-6 xl:grid-cols-[1fr_420px]">
        <div className="space-y-6">
          <Card title="2. Colour and words">
            <div className="space-y-4">
              <div>
                <div className="mb-2 text-sm font-medium text-heading">Colour</div>
                <div className="flex flex-wrap gap-2">
                  {FINISHES.map((f) => {
                    const c = finishColours(f.id, accent);
                    return (
                      <button key={f.id} type="button" onClick={() => setFinish(f.id)} aria-pressed={finish === f.id}
                        className={`flex h-9 items-center gap-2 rounded-md border px-3 text-sm ${finish === f.id ? "border-brand bg-brand-soft text-heading" : "border-line text-body hover:border-strong"}`}>
                        <span className="h-4 w-4 rounded-full border border-line" style={{ background: c.bg }} />{f.name}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field id="s-head" label="Main line" error={err.field("headline")}><Input id="s-head" maxLength={30} value={headline} onChange={(e) => setHeadline(e.target.value)} /></Field>
                <Field id="s-sub" label="Second line" hint="Optional, like your Wi-Fi or Instagram." error={err.field("subline")}><Input id="s-sub" maxLength={60} value={subline} onChange={(e) => setSubline(e.target.value)} /></Field>
              </div>
            </div>
          </Card>

          <Card title="3. How many" description={`Mix both kinds. Up to ${max} in one order.`}>
            <div className="space-y-3">
              <div className={`flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center ${menuQty > 0 ? "border-brand bg-brand-soft/40" : "border-line"}`}>
                <div className="min-w-0 flex-1">
                  <div className="font-medium text-heading">Menu standees</div>
                  <p className="text-sm text-muted">Open your menu. Not tied to any table, so put them anywhere: on tables, the counter or the door. The same QR code on every one.</p>
                </div>
                <Stepper id="s-menu" label="Menu standees" value={menuQty} max={max} onChange={setMenuQty} />
              </div>
              {tables.length > 0 && (
                <div className={`rounded-lg border p-4 ${picked.length > 0 ? "border-brand bg-brand-soft/40" : "border-line"}`}>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="font-medium text-heading">Table standees <span className="font-normal text-muted">· {picked.length} of {tables.length}</span></div>
                      <p className="text-sm text-muted">Printed with the table name. Guests who scan one order straight to that table.</p>
                    </div>
                    <button type="button" className="shrink-0 text-sm text-brand hover:underline" onClick={() => setPicked(picked.length === tables.length ? [] : tables.map((t) => t.id))}>
                      {picked.length === tables.length ? "Clear" : "All tables"}
                    </button>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {tables.map((t) => {
                      const on = picked.includes(t.id);
                      return (
                        <button key={t.id} type="button" aria-pressed={on} onClick={() => setPicked(on ? picked.filter((x) => x !== t.id) : [...picked, t.id])}
                          className={`h-8 rounded-md border px-2.5 text-sm ${on ? "border-brand bg-bg text-heading" : "border-line bg-bg text-muted hover:border-strong"}`}>{t.name}</button>
                      );
                    })}
                  </div>
                  {err.field("tableIds") && <p className="mt-1 text-sm text-bad">{err.field("tableIds")}</p>}
                </div>
              )}
              {err.field("menuQty") && <p className="text-sm text-bad">{err.field("menuQty")}</p>}
            </div>
          </Card>

          <Card title="4. Where to send them">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="a-name" label="Name" error={err.field("contactName")}><Input id="a-name" autoComplete="name" value={addr.contactName} onChange={(e) => set("contactName", e.target.value)} /></Field>
              <Field id="a-phone" label="Phone" hint="For the courier." error={err.field("phone")}><Input id="a-phone" type="tel" autoComplete="tel" inputMode="tel" value={addr.phone} onChange={(e) => set("phone", e.target.value)} /></Field>
              <div className="sm:col-span-2">
                <Field id="a-addr" label="Address" error={err.field("address")}><Textarea id="a-addr" rows={2} autoComplete="street-address" value={addr.address} onChange={(e) => set("address", e.target.value)} /></Field>
              </div>
              <Field id="a-city" label="City" error={err.field("city")}><Input id="a-city" autoComplete="address-level2" value={addr.city} onChange={(e) => set("city", e.target.value)} /></Field>
              <div className="grid grid-cols-2 gap-4">
                <Field id="a-state" label="State"><Input id="a-state" autoComplete="address-level1" value={addr.state} onChange={(e) => set("state", e.target.value)} /></Field>
                <Field id="a-pin" label="PIN code" error={err.field("pincode")}><Input id="a-pin" inputMode="numeric" autoComplete="postal-code" value={addr.pincode} onChange={(e) => set("pincode", e.target.value)} /></Field>
              </div>
              <div className="sm:col-span-2">
                <Field id="a-notes" label="Notes" hint="Optional. Landmark, delivery hours."><Input id="a-notes" value={addr.notes} onChange={(e) => set("notes", e.target.value)} /></Field>
              </div>
            </div>
          </Card>
        </div>

        <div className="xl:sticky xl:top-6 xl:self-start">
          <Card title="Your order">
            <div className="space-y-4">
              <div className="overflow-hidden rounded-lg border border-line">
                <StandeeMockup product={product} finish={finish} accent={accent} text={text} qr={menuLink} className="block w-full" />
              </div>
              <dl className="space-y-1.5 text-sm">
                <Row k="Standee" v={`${PRODUCTS.find((p) => p.id === product)?.name}, ${FINISHES.find((f) => f.id === finish)?.name.toLowerCase()}`} />
                {menuQty > 0 && <Row k="Menu standees" v={String(menuQty)} />}
                {picked.length > 0 && <Row k="Table standees" v={String(picked.length)} />}
                <Row k="Printing and delivery" v="Free" />
              </dl>
              <p className="text-xs text-muted">Usually delivered in 5 to 7 working days. We&apos;ll email you when it ships, with tracking.</p>
              {err.general && <Banner tone="bad">{err.general}</Banner>}
              <div className="flex gap-2">
                <Button variant="primary" className="flex-1" onClick={place} disabled={busy}>{busy ? "Placing order..." : `Order ${pieces} standee${pieces === 1 ? "" : "s"}`}</Button>
                {onCancel && <Button variant="secondary" onClick={onCancel}>Cancel</Button>}
              </div>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}

function Stepper({ id, label, value, max, onChange }: { id: string; label: string; value: number; max: number; onChange: (n: number) => void }) {
  const clamp = (n: number) => Math.max(0, Math.min(max, n));
  return (
    <div className="flex shrink-0 items-center gap-1">
      <Button aria-label={`Fewer ${label.toLowerCase()}`} onClick={() => onChange(clamp(value - 1))} disabled={value <= 0}>−</Button>
      <Input id={id} aria-label={label} type="number" min={0} max={max} inputMode="numeric" className="w-16 text-center" value={value} onChange={(e) => onChange(clamp(Number(e.target.value) || 0))} />
      <Button aria-label={`More ${label.toLowerCase()}`} onClick={() => onChange(clamp(value + 1))} disabled={value >= max}>+</Button>
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return <div className="flex justify-between gap-4"><dt className="text-muted">{k}</dt><dd className="text-right font-medium text-heading">{v}</dd></div>;
}

function Orders({ orders, reload }: { orders: Order[]; reload: () => void }) {
  const toast = useToast();
  async function cancel(o: Order) {
    try {
      await api(`/standee-orders/${o.id}/cancel`, { method: "POST" });
      toast("Order cancelled.");
      reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't cancel.", "bad");
    }
  }
  return (
    <Card title="Your orders">
      <ul className="divide-y divide-line">
        {orders.map((o) => (
          <li key={o.id} className="flex flex-col gap-4 py-4 first:pt-0 last:pb-0 sm:flex-row">
            <div className="w-full shrink-0 overflow-hidden rounded-md border border-line sm:w-40">
              <StandeeMockup product={o.product} finish={o.finish} accent={o.accent} text={{ headline: o.headline, subline: o.subline, label: "", restaurant: "", logoUrl: null }} qr={o.items[0] ? `${location.origin}/q/${o.items[0].code}` : ""} className="block w-full" />
            </div>
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-heading">SO-{o.number}</span>
                <Badge tone={o.status === "delivered" ? "ok" : o.status === "cancelled" ? "neutral" : "brand"}>{STATUS[o.status]}</Badge>
                <span className="text-sm text-muted">{o.pieces} × {PRODUCTS.find((p) => p.id === o.product)?.name} · {new Date(o.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}</span>
              </div>
              {o.status !== "cancelled" && <Progress status={o.status} />}
              {o.tracking && <p className="text-sm text-body">Tracking: <span className="font-mono">{o.tracking}</span></p>}
              <p className="text-sm text-muted">To {o.contactName}, {o.address}, {o.city} {o.pincode}</p>
              {o.status === "received" && <Button variant="secondary" size="sm" onClick={() => cancel(o)}>Cancel order</Button>}
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Progress({ status }: { status: Order["status"] }) {
  const at = STEPS.indexOf(status);
  return (
    <ol className="flex max-w-md items-center gap-1" aria-label={`Status: ${STATUS[status]}`}>
      {STEPS.map((s, i) => (
        <li key={s} className="flex flex-1 flex-col gap-1">
          <span className={`h-1.5 rounded-full ${i <= at ? "bg-brand" : "bg-line"}`} />
          <span className={`text-xs ${i <= at ? "text-heading" : "text-muted"}`}>{STATUS[s]}</span>
        </li>
      ))}
    </ol>
  );
}
