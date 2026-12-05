"use client";
import { useMemo, useState } from "react";
import { useMe } from "@/components/app-shell";
import { pct } from "@/components/billing";
import { IconDownload } from "@/components/icons";
import { Card, Delta, Input, PageHeader, Segmented, Select, Skeleton, StatRow } from "@/components/ui";
import { useApi } from "@/lib/client";
import { money } from "@/lib/format";

interface Totals { bills: number; gross: number; discounts: number; service: number; delivery: number; tax: number; rounding: number; net: number; refunds: number; average: number; packaging?: number; covers?: number; perCover?: number; comps?: number; compsAmount?: number }
interface Named { key: string; label: string; count: number; amount: number }
interface Report {
  from: string; to: string; branchId: string; branches: { id: string; name: string }[]; totals: Totals; previous: Totals; previousFrom: string;
  days: { date: string; bills: number; sales: number }[]; hours: { hour: number; bills: number; sales: number }[];
  types: Named[]; sources: Named[]; staff: Named[]; categories: Named[]; discounts: Named[]; payments: Named[]; branchSales?: Named[]; taxes: { name: string; rateBp: number; base: number; amount: number; bills: number }[];
  items: { name: string; variant: string; qty: number; amount: number; bills: number }[];
  voids: { count: number; amount: number }; cancelled: { count: number; amount: number }; expenses: number; customers: { new: number; returning: number };
}
type R = Report;

const iso = (d: Date) => d.toLocaleDateString("en-CA");
function preset(k: string): { from: string; to: string } {
  const t = new Date();
  const d = (n: number) => { const x = new Date(t); x.setDate(x.getDate() - n); return iso(x); };
  switch (k) {
    case "today": return { from: iso(t), to: iso(t) };
    case "yesterday": return { from: d(1), to: d(1) };
    case "30": return { from: d(29), to: iso(t) };
    case "month": return { from: iso(new Date(t.getFullYear(), t.getMonth(), 1)), to: iso(t) };
    case "lastmonth": return { from: iso(new Date(t.getFullYear(), t.getMonth() - 1, 1)), to: iso(new Date(t.getFullYear(), t.getMonth(), 0)) };
    default: return { from: d(6), to: iso(t) };
  }
}
const PRESETS = [{ value: "today", label: "Today" }, { value: "yesterday", label: "Yesterday" }, { value: "7", label: "7 days" }, { value: "30", label: "30 days" }, { value: "month", label: "This month" }, { value: "lastmonth", label: "Last month" }];
const EXPORTS = [{ k: "bills", l: "Bills" }, { k: "daily", l: "Daily sales" }, { k: "items", l: "Item sales" }, { k: "taxes", l: "Tax summary" }, { k: "payments", l: "Payments" }];

export default function ReportsPage() {
  const { me } = useMe();
  const cur = me?.restaurant?.currency ?? "INR";
  const canExport = me?.restaurant?.plan.features.includes("report_export") ?? false;
  const [range, setRange] = useState(preset("7"));
  const [which, setWhich] = useState("7");
  const [branchId, setBranchId] = useState("");
  const qs = `from=${range.from}&to=${range.to}${branchId ? `&branchId=${branchId}` : ""}`;
  const { data, error } = useApi<R>(`/reports/summary?${qs}`);
  const m = (v: number) => money(v, cur);
  const exact = (v: number) => money(v, cur, { exact: true });

  return (
    <div>
      <PageHeader title="Reports" description="Sales are counted by when the bill was issued. Cancelled orders are left out and shown separately." />
      <div className="mb-6 flex flex-wrap items-end gap-3">
        <Segmented label="Period" value={which} onChange={(v) => { setWhich(v); setRange(preset(v)); }} options={PRESETS} />
        <div className="flex items-center gap-1.5">
          <Input type="date" aria-label="From" value={range.from} max={range.to} onChange={(e) => { setWhich(""); setRange({ ...range, from: e.target.value }); }} className="w-auto" />
          <span className="text-muted">to</span>
          <Input type="date" aria-label="To" value={range.to} min={range.from} onChange={(e) => { setWhich(""); setRange({ ...range, to: e.target.value }); }} className="w-auto" />
        </div>
        {data && data.branches.length > 1 && (
          <Select aria-label="Branch" value={branchId} onChange={(e) => setBranchId(e.target.value)} className="w-auto min-w-[160px]">
            <option value="">All branches</option>
            {data.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        )}
        {canExport && <ExportMenu qs={qs} />}
      </div>
      {error && <p className="text-sm text-bad">{error.message}</p>}
      {!data ? <div className="space-y-4"><Skeleton className="h-24" /><Skeleton className="h-72" /></div> : <Body data={data} m={m} exact={exact} />}
    </div>
  );
}

function ExportMenu({ qs }: { qs: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative ml-auto" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOpen(false)}>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="inline-flex h-8 items-center gap-1.5 rounded-md bg-bg px-3 text-sm font-medium shadow-control ring-1 ring-line-strong hover:bg-subtle"><IconDownload />Export CSV</button>
      {open && (
        <ul className="absolute right-0 z-20 mt-1 w-48 overflow-hidden rounded-md bg-bg py-1 shadow-pop ring-1 ring-line">
          {EXPORTS.map((x) => <li key={x.k}><a href={`/api/reports/export?kind=${x.k}&${qs}`} download onClick={() => setOpen(false)} className="block px-3 py-1.5 text-sm hover:bg-subtle">{x.l}</a></li>)}
        </ul>
      )}
    </div>
  );
}

function Body({ data, m, exact }: { data: R; m: (v: number) => string; exact: (v: number) => string }) {
  const t = data.totals, p = data.previous;
  const hasSales = t.bills > 0;
  return (
    <div className="space-y-6">
      <StatRow items={[
        { label: "Net sales", value: m(t.net), sub: <Delta current={t.net} previous={p.net} /> },
        { label: "Bills", value: t.bills.toLocaleString("en-IN"), sub: <Delta current={t.bills} previous={p.bills} /> },
        { label: "Average bill", value: t.bills ? m(t.average) : "—", sub: <Delta current={t.average} previous={p.average} /> },
        ...(t.covers ? [{ label: "Spend per guest", value: m(t.perCover ?? 0), sub: <span className="text-[13px] text-muted">{t.covers.toLocaleString("en-IN")} dine-in guests</span> }] : []),
        { label: "Discounts", value: m(t.discounts), sub: t.comps ? <span className="text-[13px] text-muted">incl. {t.comps} on the house · {m(t.compsAmount ?? 0)}</span> : <Delta current={t.discounts} previous={p.discounts} upIsGood={false} /> },
        { label: "Expenses", value: m(data.expenses) },
      ]} />

      <Card title="Sales by day" description={`${fmtDay(data.from)} to ${fmtDay(data.to)}`}>
        {hasSales ? <Bars data={data.days.map((d) => ({ key: d.date, label: fmtDay(d.date, data.days.length > 14), value: d.sales, detail: `${d.bills} bill${d.bills === 1 ? "" : "s"}` }))} fmt={m} /> : <p className="py-10 text-center text-sm text-muted">No bills in these dates.</p>}
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Busy hours" description="Bills by the hour the order was started">
          {hasSales ? <Bars compact data={data.hours.slice(6).concat(data.hours.slice(0, 6)).map((h) => ({ key: String(h.hour), label: h.hour % 3 === 0 ? `${String(h.hour).padStart(2, "0")}` : "", value: h.bills, detail: `${String(h.hour).padStart(2, "0")}:00 to ${String((h.hour + 1) % 24).padStart(2, "0")}:00 · ${m(h.sales)}` }))} fmt={(v) => `${v} bill${v === 1 ? "" : "s"}`} /> : <p className="py-10 text-center text-sm text-muted">Nothing yet.</p>}
        </Card>
        <Card title="How the money adds up">
          <dl className="space-y-1.5 text-sm">
            {[["Items", t.gross], ["Discounts", -t.discounts], ["Service charge", t.service], ["Delivery fees", t.delivery], ...(t.packaging ? [["Packaging", t.packaging]] : []), ["Tax", t.tax], ["Rounding", t.rounding]].map(([k, v]) => (
              <div key={k as string} className="flex justify-between text-muted"><dt>{k}</dt><dd className="tabular-nums">{exact(v as number)}</dd></div>
            ))}
            <div className="flex justify-between border-t border-line pt-2 font-medium text-heading"><dt>Net sales</dt><dd className="tabular-nums">{exact(t.net)}</dd></div>
            <div className="flex justify-between pt-2 text-muted"><dt>Refunds given</dt><dd className="tabular-nums">{exact(-t.refunds)}</dd></div>
            <div className="flex justify-between text-muted"><dt>Items removed after ordering ({data.voids.count})</dt><dd className="tabular-nums">{exact(data.voids.amount)}</dd></div>
            <div className="flex justify-between text-muted"><dt>Cancelled orders ({data.cancelled.count})</dt><dd className="tabular-nums">{exact(data.cancelled.amount)}</dd></div>
          </dl>
        </Card>
      </div>

      {data.branchSales && <Breakdown title="Branches" rows={data.branchSales} m={m} countLabel="Bills" />}

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Card title="Top items" flush>
          {data.items.length === 0 ? <p className="py-10 text-center text-sm text-muted">No items sold.</p> : (
            <table className="w-full text-sm">
              <thead className="bg-subtle text-left text-[12px] text-muted"><tr><th className="px-5 py-2 font-medium">Item</th><th className="py-2 text-right font-medium">Sold</th><th className="px-5 py-2 text-right font-medium">Sales</th></tr></thead>
              <tbody className="divide-y divide-line">
                {data.items.map((i) => (
                  <tr key={i.name + i.variant}>
                    <td className="px-5 py-2"><span className="text-heading">{i.name}</span>{i.variant && <span className="text-muted"> · {i.variant}</span>}</td>
                    <td className="py-2 text-right tabular-nums">{i.qty}</td>
                    <td className="px-5 py-2 text-right font-medium text-heading tabular-nums">{m(i.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
        <div className="space-y-6">
          <Breakdown title="Categories" rows={data.categories} m={m} countLabel="Sold" />
          <Breakdown title="Order type" rows={data.types} m={m} countLabel="Bills" />
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Breakdown title="Payments received" rows={data.payments} m={m} countLabel="Payments" note="Money taken in these dates, refunds as negatives." />
        <Breakdown title="Staff" rows={data.staff} m={m} countLabel="Bills" />
        <Breakdown title="Where orders came from" rows={data.sources} m={m} countLabel="Bills" />
        <Breakdown title="Discounts by reason" rows={data.discounts} m={m} countLabel="Bills" />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Tax collected" description="Taxable value and tax by rate, for your tax return" flush>
          {data.taxes.length === 0 ? <p className="py-8 text-center text-sm text-muted">No tax on these bills.</p> : (
            <table className="w-full text-sm">
              <thead className="bg-subtle text-left text-[12px] text-muted"><tr><th className="px-5 py-2 font-medium">Tax</th><th className="py-2 text-right font-medium">Taxable value</th><th className="px-5 py-2 text-right font-medium">Tax</th></tr></thead>
              <tbody className="divide-y divide-line">
                {data.taxes.map((x) => <tr key={x.name + x.rateBp}><td className="px-5 py-2 text-heading">{x.name} {pct(x.rateBp)}</td><td className="py-2 text-right tabular-nums">{exact(x.base)}</td><td className="px-5 py-2 text-right font-medium text-heading tabular-nums">{exact(x.amount)}</td></tr>)}
                <tr className="bg-subtle"><td className="px-5 py-2 font-medium">Total</td><td /><td className="px-5 py-2 text-right font-semibold text-heading tabular-nums">{exact(data.taxes.reduce((s, x) => s + x.amount, 0))}</td></tr>
              </tbody>
            </table>
          )}
        </Card>
        <Card title="Customers">
          <dl className="grid grid-cols-2 gap-4">
            <div><dt className="text-[13px] text-muted">New</dt><dd className="mt-1 text-xl font-semibold text-heading tabular-nums">{data.customers.new}</dd></div>
            <div><dt className="text-[13px] text-muted">Returning</dt><dd className="mt-1 text-xl font-semibold text-heading tabular-nums">{data.customers.returning}</dd></div>
          </dl>
          <p className="mt-3 text-[13px] text-muted">Counted from bills with a phone number. Ask for one at the POS to see more of your regulars.</p>
        </Card>
      </div>
    </div>
  );
}

const fmtDay = (d: string, short = false) => new Date(`${d}T12:00:00`).toLocaleDateString("en-IN", short ? { day: "numeric", month: "numeric" } : { day: "numeric", month: "short" });

/** One series of vertical bars on a zero baseline, with a hover readout. */
function Bars({ data, fmt, compact = false }: { data: { key: string; label: string; value: number; detail: string }[]; fmt: (v: number) => string; compact?: boolean }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((d) => d.value));
  const ticks = useMemo(() => [max, max / 2].map((v) => ({ v, y: 1 - v / max })), [max]);
  const h = compact ? 160 : 220;
  const showEvery = Math.ceil(data.length / 16);
  return (
    <div className="relative" onMouseLeave={() => setHover(null)}>
      <div className="flex gap-3">
        <div className="relative w-16 shrink-0 text-right text-[11px] text-faint tabular-nums" style={{ height: h }} aria-hidden="true">
          {ticks.map((t) => <span key={t.v} className="absolute right-0 -translate-y-1/2" style={{ top: `${t.y * 100}%` }}>{fmt(Math.round(t.v))}</span>)}
          <span className="absolute right-0 bottom-0 translate-y-1/2">0</span>
        </div>
        <div className="relative min-w-0 flex-1">
          <div className="relative" style={{ height: h }}>
            {[0, 0.5].map((y) => <span key={y} className="absolute inset-x-0 border-t border-dashed border-line" style={{ top: `${y * 100}%` }} aria-hidden="true" />)}
            <span className="absolute inset-x-0 bottom-0 border-t border-line-strong" aria-hidden="true" />
            <div className="absolute inset-0 flex items-end gap-[2px]" role="list" aria-label="Chart">
              {data.map((d, i) => (
                <div key={d.key} role="listitem" aria-label={`${d.label || d.key}: ${fmt(d.value)}, ${d.detail}`} className="flex h-full min-w-0 flex-1 items-end justify-center" onMouseEnter={() => setHover(i)}>
                  <span className={`w-full max-w-[36px] rounded-t-[4px] transition-colors ${hover === i ? "bg-brand" : "bg-brand/75"}`} style={{ height: d.value ? `max(2px, ${(d.value / max) * 100}%)` : 0 }} />
                </div>
              ))}
            </div>
          </div>
          <div className="mt-1.5 flex gap-[2px] text-[11px] text-muted" aria-hidden="true">
            {data.map((d, i) => <span key={d.key} className="min-w-0 flex-1 overflow-visible text-center whitespace-nowrap">{i % showEvery === 0 ? d.label : ""}</span>)}
          </div>
          {hover !== null && (
            <div className="pointer-events-none absolute top-0 z-10 -translate-x-1/2 rounded-md bg-bg px-2.5 py-1.5 text-[12px] whitespace-nowrap shadow-pop ring-1 ring-line"
              style={{ left: `${((hover + 0.5) / data.length) * 100}%` }}>
              <p className="font-medium text-heading tabular-nums">{fmt(data[hover].value)}</p>
              <p className="text-muted">{data[hover].key.length === 10 ? fmtDay(data[hover].key) + " · " : ""}{data[hover].detail}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** A ranked breakdown: label, count, amount and a thin share bar. */
function Breakdown({ title, rows, m, countLabel, note }: { title: string; rows: Named[]; m: (v: number) => string; countLabel: string; note?: string }) {
  const total = rows.reduce((s, r) => s + Math.max(0, r.amount), 0);
  return (
    <Card title={title} description={note} flush>
      {rows.length === 0 ? <p className="py-8 text-center text-sm text-muted">Nothing in these dates.</p> : (
        <table className="w-full text-sm">
          <thead className="bg-subtle text-left text-[12px] text-muted"><tr><th className="px-5 py-2 font-medium">{title === "Payments received" ? "Method" : "Name"}</th><th className="py-2 text-right font-medium">{countLabel}</th><th className="py-2 pl-6 text-right font-medium">Amount</th><th className="w-[28%] px-5 py-2 font-medium"><span className="sr-only">Share</span></th></tr></thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => {
              const share = total ? Math.max(0, r.amount) / total : 0;
              return (
                <tr key={r.key}>
                  <td className="px-5 py-2 text-heading">{r.label}</td>
                  <td className="py-2 text-right tabular-nums">{r.count}</td>
                  <td className="py-2 pl-6 text-right font-medium text-heading tabular-nums">{m(r.amount)}</td>
                  <td className="px-5 py-2"><span className="flex items-center gap-2"><span className="h-1.5 flex-1 overflow-hidden rounded-full bg-subtle"><span className="block h-full rounded-full bg-brand/75" style={{ width: `${share * 100}%` }} /></span><span className="w-9 text-right text-[12px] text-muted tabular-nums">{Math.round(share * 100)}%</span></span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Card>
  );
}
