"use client";
import { useMemo, useState } from "react";
import { IconPlus, IconTrash } from "@/components/icons";
import { useToast } from "@/components/toast";
import { Button, Dialog, Field, Input, Select, Skeleton } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { fromMinor, money } from "@/lib/format";
import { costToMinor, qty as fmtQty, type StockItem, type StockList, type Unit, UNITS } from "./shared";

// ---------------------------------------------------------------- stock item

export function ItemDialog({ item, categories, currency, onClose, onDone }: { item: StockItem | null; categories: string[]; currency: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({
    name: item?.name ?? "", unit: (item?.unit ?? "kg") as Unit, category: item?.category ?? "",
    reorderLevel: item ? String(item.reorderLevel) : "", cost: item ? fromMinor(Math.round(item.cost * 10000) / 10000, currency) : "", isActive: item?.isActive ?? true,
  });
  const err = useFormError();
  const [busy, setBusy] = useState(false);
  async function save() {
    err.clear();
    const cost = costToMinor(f.cost, currency);
    if (cost === null) return err.set({ field: "cost", message: "Enter a cost like 52.50." });
    const reorder = f.reorderLevel.trim() === "" ? 0 : Number(f.reorderLevel);
    if (!Number.isFinite(reorder) || reorder < 0) return err.set({ field: "reorderLevel", message: "Enter zero or more." });
    setBusy(true);
    try {
      const body = { name: f.name, unit: f.unit, category: f.category, reorderLevel: reorder, cost, isActive: f.isActive };
      await api(item ? `/inventory/items/${item.id}` : "/inventory/items", { method: item ? "PATCH" : "POST", body });
      onDone();
    } catch (e) {
      err.set(e);
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title={item ? `Edit ${item.name}` : "New stock item"} width={520}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy || !f.name.trim()} onClick={() => void save()}>{busy ? "Saving…" : "Save"}</Button></>}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Field id="si-name" label="Name" error={err.field("name")}><Input id="si-name" autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={80} placeholder="Basmati rice" /></Field>
        <div className="grid grid-cols-2 gap-4">
          <Field id="si-unit" label="Counted in" error={err.field("unit")} hint={item ? "Can't change once stock has moved." : undefined}>
            <Select id="si-unit" value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value as Unit })}>{UNITS.map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}</Select>
          </Field>
          <Field id="si-cat" label="Group" error={err.field("category")} hint="Dairy, Vegetables, Dry store">
            <Input id="si-cat" list="si-cats" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} maxLength={40} />
            <datalist id="si-cats">{categories.map((c) => <option key={c} value={c} />)}</datalist>
          </Field>
          <Field id="si-reorder" label={`Reorder at (${f.unit})`} error={err.field("reorderLevel")} hint="Shown as low at or below this.">
            <Input id="si-reorder" inputMode="decimal" value={f.reorderLevel} onChange={(e) => setF({ ...f, reorderLevel: e.target.value })} placeholder="0" />
          </Field>
          <Field id="si-cost" label={`Cost per ${f.unit}`} error={err.field("cost")} hint={item ? "Purchases keep this up to date." : "Purchases keep this up to date after this."}>
            <Input id="si-cost" inputMode="decimal" value={f.cost} onChange={(e) => setF({ ...f, cost: e.target.value })} placeholder="0.00" />
          </Field>
        </div>
        {item && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={!f.isActive} onChange={(e) => setF({ ...f, isActive: !e.target.checked })} className="size-4 accent-[var(--color-brand)]" />
            Stopped using this item (hidden from lists, history kept)
          </label>
        )}
        {err.general && <p className="text-sm text-bad">{err.general}</p>}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------- record purchases, waste, counts, transfers

export type RecordKind = "purchase" | "waste" | "count" | "transfer";
const TITLE: Record<RecordKind, string> = { purchase: "Record a purchase", waste: "Record waste", count: "Stock count", transfer: "Transfer stock" };

interface Line { key: number; stockItemId: string; qty: string; cost: string }

export function RecordDialog({ kind, data, currency, onClose, onDone }: { kind: RecordKind; data: StockList; currency: string; onClose: () => void; onDone: () => void }) {
  const items = data.items.filter((i) => i.isActive);
  const byId = useMemo(() => Object.fromEntries(data.items.map((i) => [i.id, i])), [data.items]);
  // A count starts with every item listed, so nothing is missed.
  const [lines, setLines] = useState<Line[]>(() => kind === "count" ? items.map((i, k) => ({ key: k, stockItemId: i.id, qty: "", cost: "" })) : [{ key: 0, stockItemId: "", qty: "", cost: "" }]);
  const [f, setF] = useState({ supplier: "", reference: "", note: "", toBranchId: data.branches.find((b) => b.id !== data.branchId)?.id ?? "" });
  const err = useFormError();
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const set = (k: number, patch: Partial<Line>) => setLines(lines.map((l) => (l.key === k ? { ...l, ...patch } : l)));
  const used = new Set(lines.map((l) => l.stockItemId));
  const filled = lines.filter((l) => l.stockItemId && l.qty.trim() !== "");
  const total = kind === "purchase" ? filled.reduce((s, l) => s + Number(l.qty) * (costToMinor(l.cost, currency) ?? 0), 0) : 0;

  async function save() {
    err.clear();
    const out = [];
    for (const l of filled) {
      const q = Number(l.qty);
      if (!Number.isFinite(q) || q < 0 || (kind !== "count" && q === 0)) return err.set({ field: "lines", message: `Check the quantity for ${byId[l.stockItemId]?.name}.` });
      const c = kind === "purchase" ? costToMinor(l.cost, currency) : 0;
      if (c === null) return err.set({ field: "lines", message: `Check the cost for ${byId[l.stockItemId]?.name}.` });
      out.push({ stockItemId: l.stockItemId, qty: q, unitCost: c });
    }
    if (out.length === 0) return err.set({ field: "lines", message: kind === "count" ? "Enter at least one counted quantity." : "Add at least one item." });
    setBusy(true);
    try {
      await api("/inventory/movements", { method: "POST", body: { branchId: data.branchId, kind, lines: out, ...f } });
      toast(kind === "count" ? "Count saved. Differences are recorded." : "Saved");
      onDone();
    } catch (e) {
      err.set(e);
      setBusy(false);
    }
  }

  const branchName = data.branches.find((b) => b.id === data.branchId)?.name;
  return (
    <Dialog open onClose={onClose} title={TITLE[kind]} width={kind === "purchase" ? 760 : 640}
      footer={<>
        {kind === "purchase" && total > 0 && <span className="mr-auto text-sm text-muted">Total <span className="font-medium text-heading tabular-nums">{money(Math.round(total), currency, { exact: true })}</span></span>}
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy} onClick={() => void save()}>{busy ? "Saving…" : "Save"}</Button>
      </>}>
      <div className="space-y-4">
        <p className="text-sm text-muted">
          {kind === "purchase" && <>Stock arriving at <b className="font-medium text-heading">{branchName}</b>. The cost of each item becomes the average of what is on hand and what you paid.</>}
          {kind === "waste" && <>Food thrown away at <b className="font-medium text-heading">{branchName}</b>: spoiled, dropped or past its date.</>}
          {kind === "count" && <>Enter what is on the shelf at <b className="font-medium text-heading">{branchName}</b>. Leave a line empty to skip it. The difference from what was expected is recorded.</>}
          {kind === "transfer" && <>Stock sent from <b className="font-medium text-heading">{branchName}</b> to another branch.</>}
        </p>
        {kind === "purchase" && (
          <div className="grid grid-cols-2 gap-4">
            <Field id="rc-sup" label="Supplier"><Input id="rc-sup" value={f.supplier} onChange={(e) => setF({ ...f, supplier: e.target.value })} maxLength={80} /></Field>
            <Field id="rc-ref" label="Invoice number"><Input id="rc-ref" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} maxLength={80} /></Field>
          </div>
        )}
        {kind === "transfer" && (
          <Field id="rc-to" label="Send to" error={err.field("toBranchId")}>
            <Select id="rc-to" value={f.toBranchId} onChange={(e) => setF({ ...f, toBranchId: e.target.value })}>
              {data.branches.filter((b) => b.id !== data.branchId).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
        )}
        <div className="overflow-hidden rounded-md ring-1 ring-line">
          <table className="w-full text-sm">
            <thead className="bg-subtle text-left text-[12px] text-muted">
              <tr>
                <th className="px-3 py-2 font-medium">Item</th>
                {(kind === "count" || kind === "transfer" || kind === "waste") && <th className="w-28 py-2 text-right font-medium">On hand</th>}
                <th className="w-36 px-3 py-2 font-medium">{kind === "count" ? "Counted" : "Quantity"}</th>
                {kind === "purchase" && <th className="w-40 py-2 pr-3 font-medium">Cost per unit</th>}
                {kind !== "count" && <th className="w-10"><span className="sr-only">Remove</span></th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {lines.map((l) => {
                const it = byId[l.stockItemId];
                return (
                  <tr key={l.key}>
                    <td className="px-3 py-1.5">
                      {kind === "count" ? <span className="text-heading">{it?.name}</span> : (
                        <Select aria-label="Item" value={l.stockItemId} onChange={(e) => set(l.key, { stockItemId: e.target.value, cost: kind === "purchase" && byId[e.target.value] ? fromMinor(Math.round(byId[e.target.value].cost * 100) / 100, currency) : l.cost })} className="h-8">
                          <option value="">Choose an item</option>
                          {items.map((i) => <option key={i.id} value={i.id} disabled={used.has(i.id) && i.id !== l.stockItemId}>{i.name}</option>)}
                        </Select>
                      )}
                    </td>
                    {(kind === "count" || kind === "transfer" || kind === "waste") && <td className="py-1.5 text-right text-muted tabular-nums">{it ? fmtQty(it.qty, it.unit) : ""}</td>}
                    <td className="px-3 py-1.5">
                      <div className="flex items-center gap-1.5">
                        <Input aria-label="Quantity" inputMode="decimal" value={l.qty} onChange={(e) => set(l.key, { qty: e.target.value })} className="h-8 text-right" />
                        <span className="w-6 text-[13px] text-muted">{it?.unit}</span>
                      </div>
                    </td>
                    {kind === "purchase" && (
                      <td className="py-1.5 pr-3">
                        <Input aria-label="Cost per unit" inputMode="decimal" value={l.cost} onChange={(e) => set(l.key, { cost: e.target.value })} placeholder="0.00" className="h-8 text-right" />
                      </td>
                    )}
                    {kind !== "count" && (
                      <td className="pr-2 text-right">
                        {lines.length > 1 && <button type="button" aria-label="Remove line" onClick={() => setLines(lines.filter((x) => x.key !== l.key))} className="flex size-7 items-center justify-center rounded-md text-muted hover:bg-subtle hover:text-bad"><IconTrash /></button>}
                      </td>
                    )}
                  </tr>
                );
              })}
              {kind === "count" && lines.length === 0 && <tr><td className="px-3 py-6 text-center text-muted">Add stock items first.</td></tr>}
            </tbody>
          </table>
        </div>
        {kind !== "count" && lines.length < items.length && (
          <Button size="sm" variant="ghost" onClick={() => setLines([...lines, { key: Math.max(0, ...lines.map((l) => l.key)) + 1, stockItemId: "", qty: "", cost: "" }])}><IconPlus />Add a line</Button>
        )}
        {(kind === "waste" || kind === "count" || kind === "transfer") && (
          <Field id="rc-note" label={kind === "waste" ? "What happened" : "Note (optional)"} error={err.field("note")}>
            <Input id="rc-note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={300} placeholder={kind === "waste" ? "Milk turned sour in the cold room" : ""} />
          </Field>
        )}
        {(err.field("lines") || err.general) && <p className="text-sm text-bad">{err.field("lines") ?? err.general}</p>}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- recipe

interface RecipeData {
  item: { id: string; name: string; price: number };
  variants: { name: string; price: number }[];
  lines: { variant: string | null; stockItemId: string; qty: number; item: string; unit: Unit; cost: number }[];
}
interface RLine { key: number; variant: string; stockItemId: string; qty: string }

export function RecipeDialog({ itemId, stock, currency, canEdit, onClose, onDone }: { itemId: string; stock: StockItem[]; currency: string; canEdit: boolean; onClose: () => void; onDone: () => void }) {
  const { data, error } = useApi<RecipeData>(`/menu/items/${itemId}/recipe`);
  const [lines, setLines] = useState<RLine[] | null>(null);
  const err = useFormError();
  const [busy, setBusy] = useState(false);
  const byId = useMemo(() => Object.fromEntries(stock.map((s) => [s.id, s])), [stock]);
  if (data && lines === null) setLines(data.lines.length ? data.lines.map((l, i) => ({ key: i, variant: l.variant ?? "", stockItemId: l.stockItemId, qty: String(l.qty) })) : [{ key: 0, variant: "", stockItemId: "", qty: "" }]);

  const sizes = data?.variants.length ? data.variants : data ? [{ name: "", price: data.item.price }] : [];
  const costFor = (size: string) => (lines ?? []).filter((l) => l.stockItemId && (l.variant === "" || l.variant === size)).reduce((s, l) => s + (Number(l.qty) || 0) * (byId[l.stockItemId]?.cost ?? 0), 0);

  async function save() {
    err.clear();
    const out = (lines ?? []).filter((l) => l.stockItemId);
    for (const l of out) if (!(Number(l.qty) > 0)) return err.set({ message: `Enter how much ${byId[l.stockItemId]?.name} one portion uses.` });
    setBusy(true);
    try {
      await api(`/menu/items/${itemId}/recipe`, { method: "PUT", body: { lines: out.map((l) => ({ variant: l.variant || null, stockItemId: l.stockItemId, qty: Number(l.qty) })) } });
      onDone();
    } catch (e) {
      err.set(e);
      setBusy(false);
    }
  }
  const set = (k: number, patch: Partial<RLine>) => setLines((ls) => ls!.map((l) => (l.key === k ? { ...l, ...patch } : l)));

  return (
    <Dialog open onClose={onClose} title={data ? `Recipe: ${data.item.name}` : "Recipe"} width={680}
      footer={canEdit ? <><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy || !lines} onClick={() => void save()}>{busy ? "Saving…" : "Save recipe"}</Button></> : <Button onClick={onClose}>Close</Button>}>
      {error && <p className="text-sm text-bad">{error.message}</p>}
      {!data || !lines ? <Skeleton className="h-40" /> : (
        <div className="space-y-4">
          <p className="text-sm text-muted">What one portion uses. Stock is taken when the order goes to the kitchen{data.variants.length ? ". Lines for every size apply to all sizes; add size lines for what differs" : ""}.</p>
          {stock.length === 0 ? <p className="rounded-md bg-subtle px-3 py-4 text-center text-sm text-muted">Add stock items first, on the Stock tab.</p> : (
            <div className="overflow-hidden rounded-md ring-1 ring-line">
              <table className="w-full text-sm">
                <thead className="bg-subtle text-left text-[12px] text-muted">
                  <tr>{data.variants.length > 0 && <th className="w-36 px-3 py-2 font-medium">Size</th>}<th className="px-3 py-2 font-medium">Ingredient</th><th className="w-36 px-3 py-2 font-medium">Per portion</th><th className="w-24 py-2 pr-3 text-right font-medium">Cost</th>{canEdit && <th className="w-10" />}</tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {lines.map((l) => {
                    const s = byId[l.stockItemId];
                    return (
                      <tr key={l.key}>
                        {data.variants.length > 0 && (
                          <td className="px-3 py-1.5">
                            <Select aria-label="Size" disabled={!canEdit} value={l.variant} onChange={(e) => set(l.key, { variant: e.target.value })} className="h-8">
                              <option value="">Every size</option>
                              {data.variants.map((v) => <option key={v.name} value={v.name}>{v.name}</option>)}
                            </Select>
                          </td>
                        )}
                        <td className="px-3 py-1.5">
                          <Select aria-label="Ingredient" disabled={!canEdit} value={l.stockItemId} onChange={(e) => set(l.key, { stockItemId: e.target.value })} className="h-8">
                            <option value="">Choose</option>
                            {stock.filter((x) => x.isActive || x.id === l.stockItemId).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                          </Select>
                        </td>
                        <td className="px-3 py-1.5">
                          <div className="flex items-center gap-1.5">
                            <Input aria-label="Quantity" disabled={!canEdit} inputMode="decimal" value={l.qty} onChange={(e) => set(l.key, { qty: e.target.value })} className="h-8 text-right" />
                            <span className="w-6 text-[13px] text-muted">{s?.unit}</span>
                          </div>
                        </td>
                        <td className="py-1.5 pr-3 text-right text-muted tabular-nums">{s && Number(l.qty) > 0 ? money(Math.round(Number(l.qty) * s.cost), currency, { exact: true }) : ""}</td>
                        {canEdit && <td className="pr-2"><button type="button" aria-label="Remove line" onClick={() => setLines(lines.filter((x) => x.key !== l.key))} className="flex size-7 items-center justify-center rounded-md text-muted hover:bg-subtle hover:text-bad"><IconTrash /></button></td>}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {canEdit && stock.length > 0 && <Button size="sm" variant="ghost" onClick={() => setLines([...lines, { key: Math.max(0, ...lines.map((l) => l.key)) + 1, variant: "", stockItemId: "", qty: "" }])}><IconPlus />Add an ingredient</Button>}
          <dl className="divide-y divide-line rounded-md bg-subtle px-3 text-sm">
            {sizes.map((v) => {
              const c = costFor(v.name);
              const share = v.price ? (c / v.price) * 100 : 0;
              return (
                <div key={v.name || "one"} className="flex items-center justify-between py-2">
                  <dt className="text-muted">{v.name ? `${v.name} · ` : ""}sells at {money(v.price, currency)}</dt>
                  <dd className="tabular-nums">
                    <span className="text-heading">{money(Math.round(c), currency, { exact: true })}</span>
                    <span className={`ml-3 ${share > 40 ? "text-bad" : share > 32 ? "text-warn" : "text-muted"}`}>{c ? `${share.toFixed(1)}% food cost` : "no ingredients"}</span>
                  </dd>
                </div>
              );
            })}
          </dl>
          {err.general && <p className="text-sm text-bad">{err.general}</p>}
          {err.field("lines") && <p className="text-sm text-bad">{err.field("lines")}</p>}
        </div>
      )}
    </Dialog>
  );
}
