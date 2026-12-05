"use client";
import { useMemo, useState } from "react";
import { Banner, Button, Dialog } from "@/components/ui";
import { api, type ApiError } from "@/lib/client";
import { money } from "@/lib/format";
import type { Line } from "@/lib/orders";

interface Table { id: string; name: string; seats: number; areaId: string | null }
interface Open { id: string; tableId: string | null; number: number; total: number; status: string }
interface Area { id: string; name: string }

/**
 * Move a party to another table, or put them on the bill of a table that's already seated.
 * A free table: the order moves there. A seated table: this order joins that table's bill.
 */
export function MoveDialog({ order, tables, areas, open, currency, onClose, onDone }: {
  order: { id: string; number: number; tableId: string | null; table: string | null };
  tables: Table[]; areas: Area[]; open: Open[]; currency: string;
  onClose: () => void; onDone: (orderId: string, message: string) => void;
}) {
  const [joining, setJoining] = useState<{ table: Table; order: Open } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seated = useMemo(() => {
    const m = new Map<string, Open[]>();
    for (const o of open) if (o.tableId && o.id !== order.id && o.status !== "placed") m.set(o.tableId, [...(m.get(o.tableId) ?? []), o]);
    return m;
  }, [open, order.id]);

  async function move(t: Table) {
    setBusy(true);
    setError(null);
    try {
      await api(`/orders/${order.id}/move`, { method: "POST", body: { tableId: t.id } });
      onDone(order.id, `Moved to ${t.name}`);
    } catch (e) {
      setError((e as ApiError).message);
      setBusy(false);
    }
  }
  async function join() {
    if (!joining) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/orders/${joining.order.id}/merge`, { method: "POST", body: { fromOrderId: order.id } });
      onDone(joining.order.id, `${order.table ?? `#${order.number}`} is now on ${joining.table.name}'s bill`);
    } catch (e) {
      setError((e as ApiError).message);
      setBusy(false);
    }
  }

  if (joining) {
    return (
      <Dialog open onClose={onClose} title={`Put both on one bill?`} footer={<><Button onClick={() => { setJoining(null); setError(null); }}>Back</Button><Button variant="primary" busy={busy} onClick={() => void join()}>Merge into {joining.table.name}</Button></>}>
        <div className="space-y-3 text-sm">
          {error && <Banner tone="bad">{error}</Banner>}
          <p className="text-body">
            Everything on <span className="font-medium text-heading">{order.table ?? `#${order.number}`}</span> joins <span className="font-medium text-heading">{joining.table.name}</span>&rsquo;s bill (#{joining.order.number}): dishes, kitchen tickets and anything already paid.
          </p>
          <p className="text-muted">{order.table ?? "The old table"} becomes free. The kitchen keeps cooking as before, under {joining.table.name}.</p>
        </div>
      </Dialog>
    );
  }

  // Grouped by area when the floor has more than one; otherwise one plain grid.
  const byArea = [...areas.map((a) => ({ name: a.name, tables: tables.filter((t) => t.areaId === a.id) })), { name: "No area", tables: tables.filter((t) => !t.areaId || !areas.some((a) => a.id === t.areaId)) }].filter((g) => g.tables.length);
  const groups = byArea.length > 1 ? byArea : [{ name: "", tables }];
  return (
    <Dialog open onClose={onClose} width={620} title={`Move ${order.table ?? `#${order.number}`}`}>
      <div className="space-y-4">
        {error && <Banner tone="bad">{error}</Banner>}
        <p className="text-[13px] text-muted">Tap a free table to move the party there. Tap a seated table to put this order on its bill.</p>
        {groups.filter((g) => g.tables.length).map((g) => (
          <section key={g.name || "all"}>
            {g.name && <h3 className="mb-2 text-[12px] font-medium text-muted">{g.name}</h3>}
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-2">
              {g.tables.map((t) => {
                const here = t.id === order.tableId;
                const there = seated.get(t.id);
                return (
                  <li key={t.id}>
                    <button type="button" disabled={here || busy}
                      onClick={() => (there ? setJoining({ table: t, order: there[0] }) : void move(t))}
                      className={`flex h-[72px] w-full flex-col justify-between rounded-lg p-2.5 text-left ring-1 transition-colors disabled:cursor-default ${here ? "bg-subtle ring-line" : there ? "bg-brand-soft ring-brand/40 hover:ring-brand" : "bg-bg ring-line hover:ring-brand"}`}>
                      <span className="text-[15px] font-semibold text-heading">{t.name}</span>
                      <span className="text-[12px] text-muted tabular-nums">
                        {here ? "Here now" : there ? `Merge · ${money(there.reduce((s, o) => s + o.total, 0), currency)}` : `Free · ${t.seats} seats`}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </Dialog>
  );
}

/** Pick dishes (or some of a dish) to pay on a separate bill at the same table. */
export function SplitDialog({ order, currency, onClose, onDone }: {
  order: { id: string; number: number; items: Line[] };
  currency: string; onClose: () => void; onDone: (orderId: string, number: number) => void;
}) {
  const lines = order.items.filter((i) => !i.voided);
  const [take, setTake] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (id: string, n: number, max: number) => setTake((t) => ({ ...t, [id]: Math.max(0, Math.min(max, n)) }));
  const moving = lines.reduce((s, l) => s + (take[l.id] ?? 0) * l.unitPrice, 0);
  const all = lines.reduce((s, l) => s + l.lineTotal, 0);
  const count = Object.values(take).reduce((s, n) => s + n, 0);
  const everything = lines.every((l) => (take[l.id] ?? 0) === l.quantity);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ id: string; number: number }>(`/orders/${order.id}/split`, { method: "POST", body: { lines: lines.filter((l) => take[l.id]).map((l) => ({ id: l.id, quantity: take[l.id] })) } });
      onDone(r.id, r.number);
    } catch (e) {
      setError((e as ApiError).message);
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={onClose} width={560} title={`Split #${order.number}`}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} disabled={count === 0 || everything} onClick={() => void save()}>Move {count || ""} to a new bill</Button></>}>
      <div className="space-y-3">
        {error && <Banner tone="bad">{error}</Banner>}
        <p className="text-[13px] text-muted">Choose what goes on the new bill. Each bill is then paid on its own. The kitchen isn&rsquo;t told anything: the dishes are already ordered.</p>
        <ul className="divide-y divide-line rounded-lg ring-1 ring-line">
          {lines.map((l) => {
            const n = take[l.id] ?? 0;
            return (
              <li key={l.id} className="flex items-center gap-3 px-3 py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-heading">{l.quantity}× {l.name}{l.variant ? ` · ${l.variant}` : ""}</span>
                  {l.modifiers.length > 0 && <span className="block truncate text-[12px] text-muted">{l.modifiers.map((m) => m.name).join(", ")}</span>}
                </span>
                <span className="w-20 text-right text-[13px] text-muted tabular-nums">{money(l.unitPrice, currency)}</span>
                <span className="flex items-center rounded-md ring-1 ring-line-strong" role="group" aria-label={`How many ${l.name} move to the new bill`}>
                  <button type="button" className="grid size-8 place-items-center text-muted disabled:opacity-30" disabled={n === 0} onClick={() => set(l.id, n - 1, l.quantity)} aria-label="One fewer">−</button>
                  <span className={`w-8 text-center text-sm tabular-nums ${n ? "font-semibold text-heading" : "text-faint"}`}>{n}</span>
                  <button type="button" className="grid size-8 place-items-center text-muted disabled:opacity-30" disabled={n === l.quantity} onClick={() => set(l.id, n + 1, l.quantity)} aria-label="One more">+</button>
                </span>
                <button type="button" className="w-10 text-[12px] text-muted hover:text-heading" onClick={() => set(l.id, n === l.quantity ? 0 : l.quantity, l.quantity)}>{n === l.quantity ? "None" : "All"}</button>
              </li>
            );
          })}
        </ul>
        <dl className="grid grid-cols-2 gap-3 text-sm">
          <div className="rounded-lg bg-subtle p-3"><dt className="text-[12px] text-muted">Stays on #{order.number}</dt><dd className="mt-0.5 font-semibold text-heading tabular-nums">{money(all - moving, currency)}</dd></div>
          <div className="rounded-lg bg-brand-soft p-3"><dt className="text-[12px] text-muted">New bill</dt><dd className="mt-0.5 font-semibold text-heading tabular-nums">{money(moving, currency)}</dd></div>
        </dl>
        <p className="text-[12px] text-faint">{everything ? "That's the whole bill. Leave at least one dish on this one." : "Before tax and charges. Each bill works those out on its own."}</p>
      </div>
    </Dialog>
  );
}
