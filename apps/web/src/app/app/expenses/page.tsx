"use client";
import { useMemo, useState } from "react";
import { useMe } from "@/components/app-shell";
import { IconPlus } from "@/components/icons";
import { useToast } from "@/components/toast";
import { Banner, Button, Dialog, Field, Input, PageHeader, Select, Skeleton } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { date, money, toMinor } from "@/lib/format";

interface Expense { id: string; branchId: string; categoryId: string | null; category: string | null; spentOn: string; amount: number; vendor: string | null; note: string | null; paidWith: string; by: string | null }
interface Data { expenses: Expense[]; categories: { id: string; name: string }[]; branches: { id: string; name: string }[]; from: string; to: string }
const PAID: Record<string, string> = { register: "Cash from register", cash: "Cash (not register)", card: "Card", bank: "Bank transfer", upi: "UPI", other: "Other" };

export default function ExpensesPage() {
  const { me } = useMe();
  const cur = me?.restaurant?.currency ?? "INR";
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  const { data, reload } = useApi<Data>(`/expenses${range ? `?from=${range.from}&to=${range.to}` : ""}`);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Expense | null>(null);
  const toast = useToast();
  const byCat = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of data?.expenses ?? []) m.set(e.category ?? "Uncategorised", (m.get(e.category ?? "Uncategorised") ?? 0) + e.amount);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [data]);
  if (!data) return <div className="space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-72" /></div>;
  const total = data.expenses.reduce((s, e) => s + e.amount, 0);
  const branchName = (id: string) => data.branches.find((b) => b.id === id)?.name;
  return (
    <div>
      <PageHeader title="Expenses" description="Money spent running the restaurant. Cash paid from the register comes off the drawer count."
        actions={<Button variant="primary" onClick={() => setAdding(true)}><IconPlus />Add expense</Button>} />
      <div className="mb-5 flex flex-wrap items-end gap-3">
        <Field id="from" label="From"><Input id="from" type="date" value={data.from} max={data.to} onChange={(e) => setRange({ from: e.target.value, to: data.to })} /></Field>
        <Field id="to" label="To"><Input id="to" type="date" value={data.to} min={data.from} onChange={(e) => setRange({ from: data.from, to: e.target.value })} /></Field>
        <div className="ml-auto text-right"><p className="text-[13px] text-muted">Total</p><p className="text-2xl font-semibold text-heading tabular-nums">{money(total, cur, { exact: true })}</p></div>
      </div>
      {byCat.length > 0 && (
        <div className="mb-5 flex flex-wrap gap-2">
          {byCat.map(([c, v]) => <span key={c} className="rounded-md bg-bg px-3 py-1.5 text-[13px] shadow-card ring-1 ring-line"><span className="text-muted">{c}</span> <span className="font-medium text-heading tabular-nums">{money(v, cur)}</span></span>)}
        </div>
      )}
      <div className="overflow-hidden rounded-[10px] bg-bg shadow-card ring-1 ring-line">
        {data.expenses.length === 0 ? <p className="px-5 py-12 text-center text-sm text-muted">No expenses in these dates.</p> : (
          <table className="w-full text-sm">
            <thead className="bg-subtle text-left text-[12px] text-muted"><tr><th className="px-5 py-2 font-medium">Date</th><th className="py-2 font-medium">Category</th><th className="py-2 font-medium">Vendor and note</th><th className="py-2 font-medium">Paid with</th>{data.branches.length > 1 && <th className="py-2 font-medium">Branch</th>}<th className="py-2 font-medium">By</th><th className="py-2 text-right font-medium">Amount</th><th className="px-5 py-2" /></tr></thead>
            <tbody className="divide-y divide-line">
              {data.expenses.map((e) => (
                <tr key={e.id} className="hover:bg-subtle">
                  <td className="px-5 py-2.5 whitespace-nowrap text-muted">{date(e.spentOn)}</td>
                  <td className="py-2.5">{e.category ?? "—"}</td>
                  <td className="max-w-[320px] py-2.5"><span className="text-heading">{e.vendor ?? ""}</span>{e.note && <span className="block truncate text-[13px] text-muted">{e.note}</span>}</td>
                  <td className="py-2.5 text-muted">{PAID[e.paidWith]}</td>
                  {data.branches.length > 1 && <td className="py-2.5 text-muted">{branchName(e.branchId)}</td>}
                  <td className="py-2.5 text-muted">{e.by ?? "—"}</td>
                  <td className="py-2.5 text-right font-medium text-heading tabular-nums">{money(e.amount, cur, { exact: true })}</td>
                  <td className="px-5 py-2.5 text-right"><button type="button" onClick={() => setRemoving(e)} className="text-[13px] text-muted hover:text-bad">Delete</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {adding && <AddExpense data={data} cur={cur} onClose={() => setAdding(false)} onDone={() => { setAdding(false); toast("Expense added"); void reload(); }} />}
      {removing && (
        <Dialog open onClose={() => setRemoving(null)} title="Delete this expense?" width={420} footer={<><Button onClick={() => setRemoving(null)}>Keep it</Button>
          <Button variant="danger" onClick={async () => { try { await api(`/expenses/${removing.id}`, { method: "DELETE" }); toast("Expense deleted"); } catch (e) { toast((e as Error).message, "bad"); } setRemoving(null); void reload(); }}>Delete</Button></>}>
          <p className="text-sm text-muted">{money(removing.amount, cur, { exact: true })}{removing.vendor ? ` to ${removing.vendor}` : ""} on {date(removing.spentOn)}. {removing.paidWith === "register" ? "The cash goes back into the register's expected count." : ""}</p>
        </Dialog>
      )}
    </div>
  );
}

function AddExpense({ data, cur, onClose, onDone }: { data: Data; cur: string; onClose: () => void; onDone: () => void }) {
  const today = data.to;
  const [f, setF] = useState({ branchId: data.branches[0]?.id ?? "", categoryId: data.categories[0]?.id ?? "", spentOn: today, amount: "", vendor: "", note: "", paidWith: "register" });
  const [newCat, setNewCat] = useState("");
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  async function go() {
    err.clear();
    const amount = toMinor(f.amount, cur);
    if (amount == null || Number.isNaN(amount) || amount <= 0) return err.set({ field: "amount", message: "Enter an amount." });
    setBusy(true);
    try {
      let categoryId = f.categoryId;
      if (categoryId === "__new") {
        if (!newCat.trim()) { setBusy(false); return err.set({ field: "categoryId", message: "Name the new category." }); }
        categoryId = (await api<{ id: string }>("/expense-categories", { method: "POST", body: { name: newCat } })).id;
      }
      await api("/expenses", { method: "POST", body: { ...f, categoryId, amount } });
      onDone();
    } catch (e) { err.set(e); setBusy(false); }
  }
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <Dialog open onClose={onClose} title="Add expense" width={500} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={() => void go()}>Add expense</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="ex-amt" label="Amount" error={err.field("amount")}><Input id="ex-amt" inputMode="decimal" value={f.amount} onChange={set("amount")} autoFocus className="tabular-nums" /></Field>
        <Field id="ex-date" label="Date" error={err.field("spentOn")}><Input id="ex-date" type="date" max={today} value={f.spentOn} onChange={set("spentOn")} /></Field>
        <Field id="ex-cat" label="Category" error={err.field("categoryId")}>
          <Select id="ex-cat" value={f.categoryId} onChange={set("categoryId")}>{data.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}<option value="__new">New category…</option></Select>
          {f.categoryId === "__new" && <Input className="mt-2" value={newCat} onChange={(e) => setNewCat(e.target.value)} placeholder="Category name" aria-label="New category name" maxLength={60} />}
        </Field>
        <Field id="ex-paid" label="Paid with" error={err.field("paidWith")}><Select id="ex-paid" value={f.paidWith} onChange={set("paidWith")}>{Object.entries(PAID).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        <Field id="ex-vendor" label="Vendor"><Input id="ex-vendor" value={f.vendor} onChange={set("vendor")} maxLength={120} placeholder="Fresh Farms" /></Field>
        {data.branches.length > 1 ? <Field id="ex-branch" label="Branch"><Select id="ex-branch" value={f.branchId} onChange={set("branchId")}>{data.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field> : <div />}
        <div className="sm:col-span-2"><Field id="ex-note" label="Note"><Input id="ex-note" value={f.note} onChange={set("note")} maxLength={500} placeholder="Invoice 4471, 20 kg onions" /></Field></div>
      </div>
      {err.general && <div className="mt-4"><Banner tone="bad">{err.general}</Banner></div>}
    </Dialog>
  );
}
