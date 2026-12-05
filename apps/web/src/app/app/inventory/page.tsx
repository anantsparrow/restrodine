"use client";
import { useState } from "react";
import { can, useMe } from "@/components/app-shell";
import { IconPlus } from "@/components/icons";
import { useToast } from "@/components/toast";
import { Badge, Button, Drawer, Empty, Input, Menu, PageHeader, Segmented, Select, Skeleton, StatRow } from "@/components/ui";
import { useApi } from "@/lib/client";
import { dateTime, money } from "@/lib/format";
import { ItemDialog, RecipeDialog, RecordDialog, type RecordKind } from "./dialogs";
import { KIND, type Movement, qty, type StockItem, type StockList, unitCost } from "./shared";

type Tab = "stock" | "history" | "recipes" | "usage";

export default function InventoryPage() {
  const { me } = useMe();
  const cur = me?.restaurant?.currency ?? "INR";
  const manage = can(me, "inventory.manage");
  const [tab, setTab] = useState<Tab>("stock");
  const [branchId, setBranchId] = useState("");
  const { data, error, reload } = useApi<StockList>(`/inventory${branchId ? `?branchId=${branchId}` : ""}`);
  const [record, setRecord] = useState<RecordKind | null>(null);
  const [editing, setEditing] = useState<StockItem | "new" | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const toast = useToast();

  return (
    <div>
      <PageHeader title="Inventory" description="Stock on hand, what each dish uses, and where it went."
        actions={manage && data && (
          <>
            <Button onClick={() => setEditing("new")}><IconPlus />New item</Button>
            <RecordMenu multiBranch={data.branches.length > 1} onPick={setRecord} disabled={data.items.length === 0} />
          </>
        )} />
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <Segmented label="View" value={tab} onChange={setTab} options={[{ value: "stock", label: "Stock" }, { value: "history", label: "History" }, { value: "recipes", label: "Recipes and food cost" }, { value: "usage", label: "Usage" }]} />
        {data && data.branches.length > 1 && tab !== "recipes" && (
          <Select aria-label="Branch" value={data.branchId} onChange={(e) => setBranchId(e.target.value)} className="w-auto min-w-[160px]">
            {data.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        )}
      </div>
      {error && <p className="text-sm text-bad">{error.message}</p>}
      {!data ? <Skeleton className="h-72" /> : (
        <>
          {tab === "stock" && <StockTab data={data} cur={cur} manage={manage} onNew={() => setEditing("new")} onOpen={setViewing} />}
          {tab === "history" && <HistoryTab branchId={data.branchId} cur={cur} />}
          {tab === "recipes" && <RecipesTab stock={data.items} cur={cur} canEdit={can(me, "menu.manage")} />}
          {tab === "usage" && <UsageTab branchId={data.branches.length > 1 ? data.branchId : ""} cur={cur} />}
        </>
      )}
      {record && data && <RecordDialog kind={record} data={data} currency={cur} onClose={() => setRecord(null)} onDone={() => { setRecord(null); void reload(); }} />}
      {editing && data && <ItemDialog item={editing === "new" ? null : editing} categories={data.categories} currency={cur} onClose={() => setEditing(null)} onDone={() => { toast("Stock item saved"); setEditing(null); void reload(); }} />}
      {viewing && <ItemDrawer id={viewing} cur={cur} manage={manage} onClose={() => setViewing(null)} onEdit={(it) => { setViewing(null); setEditing(it); }} />}
    </div>
  );
}

function RecordMenu({ multiBranch, onPick, disabled }: { multiBranch: boolean; onPick: (k: RecordKind) => void; disabled: boolean }) {
  return (
    <>
      <Button variant="primary" disabled={disabled} onClick={() => onPick("purchase")}>Record purchase</Button>
      {!disabled && (
        <Menu label="More ways to record stock" items={[
          { label: "Record waste", onSelect: () => onPick("waste") },
          { label: "Stock count", onSelect: () => onPick("count") },
          ...(multiBranch ? [{ label: "Transfer to a branch", onSelect: () => onPick("transfer") }] : []),
        ]} />
      )}
    </>
  );
}

const STATUS_BADGE = { low: <Badge tone="warn">Low</Badge>, out: <Badge tone="bad">Out</Badge>, ok: null };

function StockTab({ data, cur, manage, onNew, onOpen }: { data: StockList; cur: string; manage: boolean; onNew: () => void; onOpen: (id: string) => void }) {
  const [q, setQ] = useState("");
  const [show, setShow] = useState<"all" | "attention" | "inactive">("all");
  const list = data.items.filter((i) => (show === "inactive" ? !i.isActive : i.isActive) && (show !== "attention" || i.status !== "ok") && (!q || i.name.toLowerCase().includes(q.toLowerCase()) || i.category.toLowerCase().includes(q.toLowerCase())));
  if (data.items.length === 0) {
    return <Empty title="No stock items yet" action={manage && <Button variant="primary" onClick={onNew}><IconPlus />Add your first item</Button>}>Add what you buy, like rice, milk and chicken, then give dishes a recipe so stock goes down as you sell.</Empty>;
  }
  return (
    <div className="space-y-5">
      <StatRow items={[
        { label: "Stock value", value: money(data.summary.value, cur), sub: <span className="text-muted">at average cost</span> },
        { label: "Running low", value: data.summary.low, sub: data.summary.low ? <span className="text-warn">at or below reorder level</span> : <span className="text-muted">Nothing low</span> },
        { label: "Out of stock", value: data.summary.out, sub: data.summary.out ? <span className="text-bad">zero or less on hand</span> : <span className="text-muted">Nothing out</span> },
        { label: "Items", value: data.items.filter((i) => i.isActive).length },
      ]} />
      <div className="flex flex-wrap items-center gap-3">
        <div className="w-72"><Input aria-label="Search stock" placeholder="Search items or groups" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <Segmented label="Show" value={show} onChange={setShow} options={[{ value: "all", label: "All" }, { value: "attention", label: `Low or out ${data.summary.low + data.summary.out}` }, { value: "inactive", label: "Not in use" }]} />
      </div>
      <div className="overflow-x-auto rounded-[10px] bg-bg shadow-card ring-1 ring-line">
        <table className="w-full min-w-[760px] text-sm">
          <thead className="bg-subtle text-left text-[12px] text-muted">
            <tr><th className="px-5 py-2.5 font-medium">Item</th><th className="py-2.5 font-medium">Group</th><th className="py-2.5 text-right font-medium">On hand</th><th className="py-2.5 text-right font-medium">Reorder at</th><th className="py-2.5 text-right font-medium">Avg cost</th><th className="py-2.5 text-right font-medium">Value</th><th className="px-5 py-2.5 text-right font-medium">Used in</th></tr>
          </thead>
          <tbody className="divide-y divide-line">
            {list.map((i) => (
              <tr key={i.id} onClick={() => onOpen(i.id)} className="cursor-pointer hover:bg-subtle">
                <td className="px-5 py-2.5"><span className="flex items-center gap-2"><button type="button" className="font-medium text-heading hover:underline" onClick={(e) => { e.stopPropagation(); onOpen(i.id); }}>{i.name}</button>{STATUS_BADGE[i.status]}</span></td>
                <td className="py-2.5 text-muted">{i.category || "—"}</td>
                <td className={`py-2.5 text-right font-medium tabular-nums ${i.status === "out" ? "text-bad" : i.status === "low" ? "text-warn" : "text-heading"}`}>{qty(i.qty, i.unit)}</td>
                <td className="py-2.5 text-right text-muted tabular-nums">{i.reorderLevel ? qty(i.reorderLevel, i.unit) : "—"}</td>
                <td className="py-2.5 text-right text-muted tabular-nums">{unitCost(i.cost, cur)}<span className="text-faint"> / {i.unit}</span></td>
                <td className="py-2.5 text-right tabular-nums">{money(i.value, cur)}</td>
                <td className="px-5 py-2.5 text-right text-muted tabular-nums">{i.usedIn ? `${i.usedIn} dish${i.usedIn === 1 ? "" : "es"}` : "—"}</td>
              </tr>
            ))}
            {list.length === 0 && <tr><td colSpan={7} className="px-5 py-10 text-center text-muted">Nothing matches.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ItemDrawer({ id, cur, manage, onClose, onEdit }: { id: string; cur: string; manage: boolean; onClose: () => void; onEdit: (it: StockItem) => void }) {
  const { data, error } = useApi<{ item: StockItem & { levels: { branchId: string; branch: string; qty: number }[]; recipes: { itemId: string; item: string; variant: string | null; qty: number }[] }; movements: Movement[] }>(`/inventory/items/${id}`);
  const it = data?.item;
  return (
    <Drawer open onClose={onClose} title={it?.name ?? "Stock item"} width={480}>
      {error && <p className="text-sm text-bad">{error.message}</p>}
      {!data || !it ? <Skeleton className="h-64" /> : (
        <div className="space-y-6">
          <div className="flex items-start justify-between gap-3">
            <p className="text-sm text-muted">{[it.category, `${unitCost(it.cost, cur)} per ${it.unit}`, it.reorderLevel ? `reorder at ${qty(it.reorderLevel, it.unit)}` : null].filter(Boolean).join(" · ")}</p>
            {manage && <Button size="sm" onClick={() => onEdit(it)}>Edit</Button>}
          </div>
          <section>
            <h3 className="mb-2 text-[13px] font-semibold text-heading">On hand</h3>
            <ul className="divide-y divide-line rounded-md ring-1 ring-line">
              {it.levels.map((l) => <li key={l.branchId} className="flex justify-between px-3 py-2 text-sm"><span>{l.branch}</span><span className={`font-medium tabular-nums ${l.qty <= 0 ? "text-bad" : l.qty <= it.reorderLevel ? "text-warn" : "text-heading"}`}>{qty(l.qty, it.unit)}</span></li>)}
            </ul>
          </section>
          <section>
            <h3 className="mb-2 text-[13px] font-semibold text-heading">Used in</h3>
            {it.recipes.length === 0 ? <p className="text-sm text-muted">No recipe uses this yet.</p> : (
              <ul className="space-y-1 text-sm">{it.recipes.map((x) => <li key={x.itemId + (x.variant ?? "")} className="flex justify-between"><span>{x.item}{x.variant && <span className="text-muted"> · {x.variant}</span>}</span><span className="text-muted tabular-nums">{qty(x.qty, it.unit)} each</span></li>)}</ul>
            )}
          </section>
          <section>
            <h3 className="mb-2 text-[13px] font-semibold text-heading">Recent changes</h3>
            <MovementList moves={data.movements} cur={cur} compact />
          </section>
        </div>
      )}
    </Drawer>
  );
}

function MovementList({ moves, cur, compact = false }: { moves: Movement[]; cur: string; compact?: boolean }) {
  if (moves.length === 0) return <p className="text-sm text-muted">Nothing recorded yet.</p>;
  return (
    <ul className="divide-y divide-line text-sm">
      {moves.map((m) => (
        <li key={m.id} className="flex items-start justify-between gap-4 py-2">
          <div className="min-w-0">
            <p className="text-heading">{compact ? KIND[m.kind] : <><span className="font-medium">{m.item}</span><span className="text-muted"> · {KIND[m.kind]}</span></>}{m.orderNumber != null && <span className="text-muted"> · order #{m.orderNumber}</span>}</p>
            <p className="truncate text-[12px] text-muted">{[dateTime(m.at), m.by, m.supplier, m.reference, m.note, compact ? null : m.branch].filter(Boolean).join(" · ")}</p>
          </div>
          <div className="shrink-0 text-right">
            <p className={`font-medium tabular-nums ${m.qty < 0 ? "text-ink" : "text-ok"}`}>{m.qty > 0 ? "+" : ""}{qty(m.qty, m.unit)}</p>
            {m.kind === "purchase" && <p className="text-[12px] text-muted tabular-nums">{money(Math.round(m.qty * m.unitCost), cur, { exact: true })}</p>}
          </div>
        </li>
      ))}
    </ul>
  );
}

function HistoryTab({ branchId, cur }: { branchId: string; cur: string }) {
  const [kind, setKind] = useState("");
  const { data, error } = useApi<{ movements: Movement[] }>(`/inventory/movements?branchId=${branchId}&kind=${kind}`);
  return (
    <div className="space-y-4">
      <Segmented label="Kind" value={kind} onChange={setKind} options={[{ value: "", label: "Everything" }, { value: "purchase", label: "Purchases" }, { value: "sale", label: "Used in orders" }, { value: "waste", label: "Waste" }, { value: "count", label: "Counts" }, { value: "transfer", label: "Transfers" }]} />
      <div className="rounded-[10px] bg-bg px-5 py-1 shadow-card ring-1 ring-line">
        {error ? <p className="py-4 text-sm text-bad">{error.message}</p> : !data ? <Skeleton className="my-4 h-40" /> : <MovementList moves={data.movements} cur={cur} />}
      </div>
      {data && data.movements.length === 200 && <p className="text-[13px] text-muted">Showing the latest 200. Use Usage for totals over a period.</p>}
    </div>
  );
}

interface CostRow { id: string; name: string; category: string; variant: string | null; price: number; cost: number; lines: number }

function RecipesTab({ stock, cur, canEdit }: { stock: StockItem[]; cur: string; canEdit: boolean }) {
  const { data, error, reload } = useApi<{ items: CostRow[] }>("/inventory/recipes");
  const [open, setOpen] = useState<string | null>(null);
  const [only, setOnly] = useState<"all" | "missing" | "high">("all");
  const toast = useToast();
  if (error) return <p className="text-sm text-bad">{error.message}</p>;
  if (!data) return <Skeleton className="h-72" />;
  const share = (r: CostRow) => (r.price ? (r.cost / r.price) * 100 : 0);
  const rows = data.items.filter((r) => only === "all" || (only === "missing" ? r.lines === 0 : r.lines > 0 && share(r) > 35));
  const missing = new Set(data.items.filter((r) => r.lines === 0).map((r) => r.id)).size;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Segmented label="Show" value={only} onChange={setOnly} options={[{ value: "all", label: "All dishes" }, { value: "missing", label: `No recipe ${missing}` }, { value: "high", label: "Food cost over 35%" }]} />
        <p className="text-[13px] text-muted">Food cost is ingredient cost as a share of the price before tax.</p>
      </div>
      <div className="overflow-x-auto rounded-[10px] bg-bg shadow-card ring-1 ring-line">
        <table className="w-full min-w-[680px] text-sm">
          <thead className="bg-subtle text-left text-[12px] text-muted">
            <tr><th className="px-5 py-2.5 font-medium">Dish</th><th className="py-2.5 font-medium">Category</th><th className="py-2.5 text-right font-medium">Price</th><th className="py-2.5 text-right font-medium">Ingredients</th><th className="py-2.5 text-right font-medium">Food cost</th><th className="px-5 py-2.5 text-right font-medium">Margin</th></tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => {
              const s = share(r);
              return (
                <tr key={r.id + (r.variant ?? "")} onClick={() => setOpen(r.id)} className="cursor-pointer hover:bg-subtle">
                  <td className="px-5 py-2.5"><button type="button" className="text-heading hover:underline" onClick={(e) => { e.stopPropagation(); setOpen(r.id); }}>{r.name}</button>{r.variant && <span className="text-muted"> · {r.variant}</span>}</td>
                  <td className="py-2.5 text-muted">{r.category}</td>
                  <td className="py-2.5 text-right tabular-nums">{money(r.price, cur)}</td>
                  <td className="py-2.5 text-right tabular-nums">{r.lines ? money(r.cost, cur, { exact: true }) : <span className="text-faint">No recipe</span>}</td>
                  <td className={`py-2.5 text-right font-medium tabular-nums ${!r.lines ? "text-faint" : s > 40 ? "text-bad" : s > 32 ? "text-warn" : "text-heading"}`}>{r.lines ? `${s.toFixed(1)}%` : "—"}</td>
                  <td className="px-5 py-2.5 text-right tabular-nums">{r.lines ? money(r.price - r.cost, cur) : "—"}</td>
                </tr>
              );
            })}
            {rows.length === 0 && <tr><td colSpan={6} className="px-5 py-10 text-center text-muted">Nothing here.</td></tr>}
          </tbody>
        </table>
      </div>
      {open && <RecipeDialog itemId={open} stock={stock} currency={cur} canEdit={canEdit} onClose={() => setOpen(null)} onDone={() => { setOpen(null); toast("Recipe saved"); void reload(); }} />}
    </div>
  );
}

interface Usage {
  from: string; to: string;
  items: { id: string; name: string; unit: string; used: number; usedCost: number; wasted: number; wasteCost: number; bought: number; boughtCost: number; variance: number; varianceCost: number }[];
  totals: { used: number; waste: number; bought: number; variance: number; sales: number };
}
const iso = (d: Date) => d.toLocaleDateString("en-CA");
function range(k: string) {
  const t = new Date();
  const back = (n: number) => { const x = new Date(t); x.setDate(x.getDate() - n); return iso(x); };
  if (k === "month") return { from: iso(new Date(t.getFullYear(), t.getMonth(), 1)), to: iso(t) };
  return { from: back(k === "30" ? 29 : 6), to: iso(t) };
}

function UsageTab({ branchId, cur }: { branchId: string; cur: string }) {
  const [k, setK] = useState("7");
  const r = range(k);
  const { data, error } = useApi<Usage>(`/inventory/usage?from=${r.from}&to=${r.to}${branchId ? `&branchId=${branchId}` : ""}`);
  if (error) return <p className="text-sm text-bad">{error.message}</p>;
  const t = data?.totals;
  return (
    <div className="space-y-5">
      <Segmented label="Period" value={k} onChange={setK} options={[{ value: "7", label: "7 days" }, { value: "30", label: "30 days" }, { value: "month", label: "This month" }]} />
      {!data || !t ? <Skeleton className="h-72" /> : (
        <>
          <StatRow items={[
            { label: "Ingredients used", value: money(t.used, cur), sub: <span className="text-muted">by dishes sold</span> },
            { label: "Food cost", value: t.sales ? `${((t.used / t.sales) * 100).toFixed(1)}%` : "—", sub: <span className="text-muted">of {money(t.sales, cur)} sales before tax</span> },
            { label: "Waste", value: money(t.waste, cur), sub: <span className={t.waste ? "text-warn" : "text-muted"}>{t.used ? `${((t.waste / (t.used + t.waste)) * 100).toFixed(1)}% of food used` : "Nothing wasted"}</span> },
            { label: "Count differences", value: money(t.variance, cur, { exact: true }), sub: <span className="text-muted">{t.variance < 0 ? "less on the shelf than expected" : t.variance > 0 ? "more on the shelf than expected" : "Counts matched"}</span> },
            { label: "Purchases", value: money(t.bought, cur) },
          ]} />
          <div className="overflow-x-auto rounded-[10px] bg-bg shadow-card ring-1 ring-line">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="bg-subtle text-left text-[12px] text-muted">
                <tr><th className="px-5 py-2.5 font-medium">Item</th><th className="py-2.5 text-right font-medium">Used</th><th className="py-2.5 text-right font-medium">Cost used</th><th className="py-2.5 text-right font-medium">Wasted</th><th className="py-2.5 text-right font-medium">Count difference</th><th className="px-5 py-2.5 text-right font-medium">Bought</th></tr>
              </thead>
              <tbody className="divide-y divide-line">
                {data.items.map((i) => (
                  <tr key={i.id}>
                    <td className="px-5 py-2.5 text-heading">{i.name}</td>
                    <td className="py-2.5 text-right tabular-nums">{i.used ? qty(i.used, i.unit) : "—"}</td>
                    <td className="py-2.5 text-right font-medium tabular-nums">{i.usedCost ? money(i.usedCost, cur, { exact: true }) : "—"}</td>
                    <td className="py-2.5 text-right tabular-nums">{i.wasted ? <span className="text-warn">{qty(i.wasted, i.unit)} · {money(i.wasteCost, cur)}</span> : "—"}</td>
                    <td className="py-2.5 text-right tabular-nums">{i.variance ? <span className={i.variance < 0 ? "text-bad" : "text-ok"}>{i.variance > 0 ? "+" : ""}{qty(i.variance, i.unit)}</span> : "—"}</td>
                    <td className="px-5 py-2.5 text-right tabular-nums">{i.bought ? `${qty(i.bought, i.unit)} · ${money(i.boughtCost, cur)}` : "—"}</td>
                  </tr>
                ))}
                {data.items.length === 0 && <tr><td colSpan={6} className="px-5 py-10 text-center text-muted">No stock moved in these dates.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
