"use client";
import Link from "next/link";
import { itemGroups } from "@/lib/menu";
import { VariantPrices } from "@/components/variant-prices";
import { useCallback, useMemo, useState } from "react";
import { IconArrowLeft, IconPrint, IconSearch } from "@/components/icons";
import { Mark } from "@/components/logo";
import { OptionsDialog, type PickedLine } from "@/components/options-dialog";
import { MoveDialog } from "@/components/table-moves";
import { useToast } from "@/components/toast";
import { Badge, Button, Empty, Select, Skeleton } from "@/components/ui";
import { api, type ApiError, useApi } from "@/lib/client";
import { money } from "@/lib/format";
import type { Category, Group, MenuItem } from "@/lib/menu";
import { type Order, minsSince, sentSound, sinceLabel, useLive, useNow } from "@/lib/orders";
import { printBill } from "@/lib/print";

/**
 * The captain app: a waiter's phone at the table. Pick a table, add dishes with their sizes and add-ons,
 * send them to the kitchen, ask for the bill. Payments stay at the counter.
 */
interface OpenOrder { id: string; tableId: string | null; number: number; status: string; total: number; createdAt: string }
interface Floor {
  branchId: string; branches: { id: string; name: string }[]; areas: { id: string; name: string }[];
  tables: { id: string; areaId: string | null; name: string; seats: number }[]; open: OpenOrder[];
  categories: Category[]; groups: Group[]; currency: string; kitchen: boolean;
}
interface Line extends PickedLine { key: string }

export default function Captain() {
  const [branchId, setBranchId] = useState("");
  const { data, error, reload } = useApi<Floor>(`/captain${branchId ? `?branchId=${branchId}` : ""}`);
  const [table, setTable] = useState<{ id: string; name: string } | null>(null);
  const [area, setArea] = useState("all");
  const now = useNow();
  const live = useLive(() => void reload());

  if (error && !data) return <div className="p-6"><Empty title="The captain app isn't available">{error.message}</Empty></div>;
  if (!data) return <div className="space-y-3 p-4"><Skeleton className="h-10" /><Skeleton className="h-64" /></div>;
  if (table) return <TableView floor={data} table={table} onBack={() => { setTable(null); void reload(); }} />;

  const byTable = new Map<string, OpenOrder[]>();
  for (const o of data.open) if (o.tableId) byTable.set(o.tableId, [...(byTable.get(o.tableId) ?? []), o]);
  const tables = data.tables.filter((t) => area === "all" || t.areaId === area);

  return (
    <div className="pb-10">
      <header className="sticky top-0 z-10 border-b border-line bg-bg">
       <div className="mx-auto flex max-w-[720px] items-center gap-3 px-4 py-3">
        <Mark className="size-7" />
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-semibold text-heading">Tables</p>
          <p className="flex items-center gap-1.5 text-[12px] text-muted"><span className={`size-1.5 rounded-full ${live === "live" ? "bg-ok" : "bg-warn"}`} />{byTable.size} of {data.tables.length} seated</p>
        </div>
        {data.branches.length > 1 && (
          <Select aria-label="Branch" title="Branch" value={data.branchId} onChange={(e) => setBranchId(e.target.value)} className="w-auto min-w-[110px] max-w-[40vw] sm:max-w-[200px]">
            {data.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        )}
        <Link href="/app?home=1" className="inline-flex h-8 items-center rounded-md px-2.5 text-[13px] font-medium text-muted ring-1 ring-line hover:bg-hover hover:text-heading">Exit</Link>
       </div>
      </header>
      <div className="mx-auto max-w-[720px]">
      {data.areas.length > 0 && (
        <div className="flex gap-2 overflow-x-auto px-4 pt-3">
          {[{ id: "all", name: "All" }, ...data.areas].map((a) => (
            <button key={a.id} type="button" onClick={() => setArea(a.id)} className={`h-9 shrink-0 rounded-full px-4 text-sm font-medium ring-1 ring-inset ${area === a.id ? "bg-heading text-bg ring-heading" : "bg-bg text-body ring-line-strong"}`}>{a.name}</button>
          ))}
        </div>
      )}
      {data.tables.length === 0 ? (
        <div className="p-6"><Empty title="No tables yet">A manager adds tables under Tables in the app.</Empty></div>
      ) : (
        <ul className="grid grid-cols-3 gap-2.5 p-4 sm:grid-cols-4">
          {tables.map((t) => {
            const os = byTable.get(t.id) ?? [];
            const first = os[0];
            const ready = os.some((o) => o.status === "ready");
            const placed = os.some((o) => o.status === "placed");
            return (
              <li key={t.id}>
                <button type="button" onClick={() => setTable({ id: t.id, name: t.name })}
                  className={`flex h-[92px] w-full flex-col rounded-[10px] p-2.5 text-left ring-1 active:scale-[.98] ${first ? "bg-brand-soft ring-brand/50" : "bg-bg ring-line"}`}>
                  <span className="flex items-start justify-between gap-1">
                    <span className="text-lg font-semibold text-heading">{t.name}</span>
                    {placed ? <Badge tone="warn">New</Badge> : ready ? <Badge tone="ok">Ready</Badge> : null}
                  </span>
                  {first ? (
                    <span className="mt-auto text-[12px] text-muted tabular-nums">{money(os.reduce((s, o) => s + o.total, 0), data.currency)} · {sinceLabel(minsSince(now, first.createdAt))}</span>
                  ) : <span className="mt-auto text-[12px] text-faint">{t.seats} seats</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      </div>
    </div>
  );
}

function TableView({ floor, table, onBack }: { floor: Floor; table: { id: string; name: string }; onBack: () => void }) {
  const toast = useToast();
  const orderId = floor.open.find((o) => o.tableId === table.id)?.id ?? null;
  const { data: orderData, reload } = useApi<{ order: Order }>(orderId ? `/orders/${orderId}` : null);
  const order = orderData?.order;
  const [lines, setLines] = useState<Line[]>([]);
  const [cat, setCat] = useState(floor.categories[0]?.id ?? "");
  const [q, setQ] = useState("");
  const [picking, setPicking] = useState<MenuItem | null>(null);
  const [showTicket, setShowTicket] = useState(false);
  const [moving, setMoving] = useState(false);
  const [busy, setBusy] = useState(false);
  // Guests at the table: picked before the first order, changed later on the open order.
  const [covers, setCovers] = useState<number | null>(null);
  const shownCovers = covers ?? order?.covers ?? null;
  async function changeCovers(n: number) {
    const v = Math.max(1, Math.min(50, n));
    setCovers(v);
    if (order) await api(`/orders/${order.id}/covers`, { method: "POST", body: { covers: v } }).catch((e) => toast((e as Error).message, "bad"));
  }
  const cur = floor.currency;

  const items = useMemo(() => {
    const all = floor.categories.flatMap((c) => c.items.filter((i) => i.isActive));
    const s = q.trim().toLowerCase();
    if (s) return all.filter((i) => i.name.toLowerCase().includes(s) || i.code?.toLowerCase() === s);
    return floor.categories.find((c) => c.id === cat)?.items.filter((i) => i.isActive) ?? [];
  }, [floor.categories, cat, q]);

  const addLine = useCallback((l: PickedLine) => {
    setLines((ls) => {
      const same = ls.find((x) => x.itemId === l.itemId && x.variantId === l.variantId && x.options.join() === l.options.join() && x.note === l.note);
      if (same) return ls.map((x) => (x === same ? { ...x, quantity: x.quantity + l.quantity } : x));
      return [...ls, { ...l, key: `${Date.now()}-${Math.random()}` }];
    });
  }, []);
  function tap(i: MenuItem) {
    if (!i.isAvailable) return toast(`${i.name} is sold out`, "bad");
    const groups = itemGroups(i, floor.groups).length > 0;
    if (i.variants.length > 0 || groups) return setPicking(i);
    addLine({ itemId: i.id, variantId: "", options: [], quantity: 1, note: "", name: i.name, detail: "", unit: i.price });
  }
  const count = lines.reduce((s, l) => s + l.quantity, 0);
  const newTotal = lines.reduce((s, l) => s + l.unit * l.quantity, 0);

  async function send() {
    if (!lines.length) return;
    setBusy(true);
    const body = lines.map((l) => ({ itemId: l.itemId, variantId: l.variantId, options: l.options, quantity: l.quantity, note: l.note }));
    try {
      if (orderId) {
        await api(`/orders/${orderId}/items`, { method: "POST", body: { items: body } });
      } else {
        await api("/captain/orders", { method: "POST", body: { branchId: floor.branchId, type: "dine_in", tableId: table.id, items: body, covers: shownCovers } });
      }
      sentSound();
      toast(floor.kitchen ? "Sent to the kitchen" : "Order saved");
      setLines([]);
      setShowTicket(false);
      onBack();
    } catch (e) {
      toast((e as ApiError).status === 0 ? "No connection. The dishes are still here: send again when you're back on Wi-Fi." : (e as Error).message, "bad");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen flex-col bg-bg">
      {/* After a move or merge the party is somewhere else: back to the floor, which shows where. */}
      {moving && order && <MoveDialog order={order} tables={floor.tables} areas={floor.areas} open={floor.open} currency={floor.currency} onClose={() => setMoving(false)} onDone={(_, msg) => { setMoving(false); toast(msg); onBack(); }} />}
      <header className="sticky top-0 z-10 border-b border-line bg-bg">
       <div className="mx-auto max-w-[720px]">
        <div className="flex items-center gap-2 px-3 py-2.5">
          <button type="button" onClick={onBack} aria-label="Back to tables" className="grid size-9 place-items-center rounded-md text-muted hover:bg-subtle"><IconArrowLeft /></button>
          <div className="min-w-0 flex-1">
            <p className="text-[15px] font-semibold text-heading">Table {table.name}</p>
            <p className="text-[12px] text-muted">{order ? `Order #${order.number} · ${money(order.total, cur)} so far` : "New order"}</p>
          </div>
          <div className="flex items-center rounded-md ring-1 ring-line-strong" role="group" aria-label="Guests at the table">
            <button type="button" className="grid size-9 place-items-center text-lg text-muted" aria-label="One guest fewer" onClick={() => void changeCovers((shownCovers ?? 2) - 1)}>−</button>
            <span className="min-w-12 text-center text-[13px] text-heading tabular-nums">{shownCovers ?? "–"} <span className="text-muted">guest{shownCovers === 1 ? "" : "s"}</span></span>
            <button type="button" className="grid size-9 place-items-center text-lg text-muted" aria-label="One guest more" onClick={() => void changeCovers((shownCovers ?? 0) + 1)}>+</button>
          </div>
          {order && order.status !== "placed" && <Button size="sm" onClick={() => setMoving(true)} title="Move to another table, or merge with one">Move</Button>}
          {order && <Button size="sm" onClick={() => void printBill(order.id).then((m) => toast(m))}><IconPrint />Bill</Button>}
        </div>
        <label className="mx-3 mb-2.5 flex h-10 items-center gap-2 rounded-md bg-subtle px-3 text-muted focus-within:ring-2 focus-within:ring-brand">
          <IconSearch />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search dishes or a code" className="h-full flex-1 bg-transparent text-[15px] text-heading outline-none placeholder:text-faint" />
        </label>
        {!q && (
          <div className="flex gap-2 overflow-x-auto px-3 pb-2.5">
            {floor.categories.filter((c) => c.items.some((i) => i.isActive)).map((c) => (
              <button key={c.id} type="button" onClick={() => setCat(c.id)} className={`h-8 shrink-0 rounded-full px-3.5 text-[13px] font-medium ring-1 ring-inset ${cat === c.id ? "bg-heading text-bg ring-heading" : "text-body ring-line-strong"}`}>{c.name}</button>
            ))}
          </div>
        )}
       </div>
      </header>

      <ul className="mx-auto w-full max-w-[720px] flex-1 divide-y divide-line bg-bg pb-28">
        {items.map((i) => {
          const inTicket = lines.filter((l) => l.itemId === i.id).reduce((s, l) => s + l.quantity, 0);
          return (
            <li key={i.id}>
              <button type="button" onClick={() => tap(i)} disabled={!i.isAvailable} className="flex w-full items-center gap-3 px-4 py-3 text-left active:bg-subtle disabled:opacity-50">
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] font-medium text-heading">{i.name}{i.code && <span className="ml-2 font-mono text-[11px] text-faint">{i.code}</span>}</span>
                  <span className="block text-[13px] text-muted tabular-nums">{i.variants.length > 0 ? <VariantPrices variants={i.variants} currency={cur} /> : money(i.price, cur)}{!i.isAvailable ? " · Sold out" : ""}</span>
                </span>
                {inTicket > 0 ? <span className="grid size-8 place-items-center rounded-full bg-brand text-[13px] font-semibold text-white tabular-nums">{inTicket}</span> : <span className="grid size-8 place-items-center rounded-full text-xl text-brand ring-1 ring-brand/40">+</span>}
              </button>
            </li>
          );
        })}
        {items.length === 0 && <li className="p-8 text-center text-sm text-muted">Nothing matches.</li>}
      </ul>

      {(lines.length > 0 || (order && order.items.length > 0)) && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-bg shadow-[0_-4px_16px_rgba(0,0,0,.06)]">
         <div className="mx-auto max-w-[720px] p-3">
          <button type="button" onClick={() => setShowTicket(true)} className="mb-2 w-full text-left text-[13px] text-muted">
            {lines.length > 0 ? `${count} new item${count === 1 ? "" : "s"} · ${money(newTotal, cur)}` : "Nothing new yet"}{order ? ` · ${order.items.filter((x) => !x.voided).length} already ordered` : ""} <span className="text-brand">· View</span>
          </button>
          <Button variant="primary" size="lg" className="w-full" disabled={!lines.length} busy={busy} onClick={() => void send()}>{floor.kitchen ? "Send to kitchen" : "Save order"}</Button>
         </div>
        </div>
      )}

      {showTicket && (
        <div className="fixed inset-0 z-30 flex flex-col bg-bg" role="dialog" aria-label="Ticket">
          <div className="flex items-center gap-2 border-b border-line px-3 py-2.5">
            <button type="button" onClick={() => setShowTicket(false)} aria-label="Back" className="grid size-9 place-items-center rounded-md text-muted hover:bg-subtle"><IconArrowLeft /></button>
            <p className="text-[15px] font-semibold text-heading">Table {table.name}</p>
          </div>
          <div className="flex-1 overflow-y-auto px-4 py-3">
            {lines.length > 0 && <h2 className="mb-2 text-[12px] font-semibold tracking-wide text-muted uppercase">To send</h2>}
            <ul className="space-y-2">
              {lines.map((l) => (
                <li key={l.key} className="flex items-center gap-3">
                  <span className="min-w-0 flex-1"><span className="block text-[15px] text-heading">{l.name}</span>{(l.detail || l.note) && <span className="block text-[12px] text-muted">{[l.detail, l.note].filter(Boolean).join(" · ")}</span>}</span>
                  <span className="flex items-center rounded-md ring-1 ring-line-strong">
                    <button type="button" className="h-9 w-9 text-lg text-muted" aria-label={`One less ${l.name}`} onClick={() => setLines((ls) => ls.flatMap((x) => (x.key !== l.key ? [x] : x.quantity > 1 ? [{ ...x, quantity: x.quantity - 1 }] : [])))}>−</button>
                    <span className="w-6 text-center text-sm font-semibold tabular-nums">{l.quantity}</span>
                    <button type="button" className="h-9 w-9 text-lg text-muted" aria-label={`One more ${l.name}`} onClick={() => setLines((ls) => ls.map((x) => (x.key === l.key ? { ...x, quantity: Math.min(99, x.quantity + 1) } : x)))}>+</button>
                  </span>
                </li>
              ))}
            </ul>
            {order && order.items.length > 0 && (
              <>
                <h2 className="mt-6 mb-2 text-[12px] font-semibold tracking-wide text-muted uppercase">Already ordered</h2>
                <ul className="space-y-1.5 text-sm">
                  {order.items.map((x) => (
                    <li key={x.id} className={`flex gap-2 ${x.voided ? "text-faint line-through" : "text-body"}`}><span className="w-7 tabular-nums">{x.quantity}×</span><span className="flex-1">{x.name}{x.variant ? ` (${x.variant})` : ""}</span><span className="tabular-nums">{money(x.lineTotal, cur)}</span></li>
                  ))}
                </ul>
                <Button className="mt-3" size="sm" onClick={() => void reload()}>Refresh</Button>
              </>
            )}
          </div>
          <div className="border-t border-line p-3"><Button variant="primary" size="lg" className="w-full" disabled={!lines.length} busy={busy} onClick={() => void send()}>{floor.kitchen ? "Send to kitchen" : "Save order"}</Button></div>
        </div>
      )}

      {picking && <OptionsDialog item={picking} groups={floor.groups} currency={cur} onClose={() => setPicking(null)} onAdd={(l) => { addLine(l); setPicking(null); }} />}
    </div>
  );
}
