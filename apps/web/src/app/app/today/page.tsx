"use client";
import { useState } from "react";
import { Card, Delta, Input, PageHeader, Skeleton } from "@/components/ui";
import { useApi } from "@/lib/client";
import { money } from "@/lib/format";
import { useLive } from "@/lib/orders";

interface Totals { bills: number; gross: number; discounts: number; net: number; refunds: number; average: number }
interface Named { key: string; label: string; count: number; amount: number }
interface Who { name: string; count: number; amount: number }
interface Owner {
  date: string; isToday: boolean; currency: string; today: Totals; lastWeek: Totals;
  hours: { hour: number; today: number; lastWeek: number }[]; branches: Named[]; payments: Named[]; topItems: Named[];
  watch: { discounts: Who[]; voids: Who[]; cancelled: Who[]; refunds: Who[]; lowStock?: { name: string; branch: string; qty: number; level: number; unit: string }[] };
  open: { count: number; value: number };
}
const METHOD: Record<string, string> = { cash: "Cash", card: "Card", upi: "UPI", online: "Online", other: "Other", points: "Points" };
const hourLabel = (h: number) => `${h % 12 === 0 ? 12 : h % 12}${h < 12 ? "am" : "pm"}`;

/** The owner's view of the day, made to read on a phone: how it's going, against last week, and what to check. */
export default function TodayPage() {
  const [date, setDate] = useState("");
  const { data, reload } = useApi<Owner>(`/owner${date ? `?date=${date}` : ""}`);
  useLive(() => { if (!date) void reload(); });
  if (!data) return <div className="space-y-4"><Skeleton className="h-10 w-48" /><Skeleton className="h-40" /><Skeleton className="h-64" /></div>;
  const cur = data.currency;
  const m = (v: number) => money(v, cur);
  const t = data.today;
  const lw = data.lastWeek;
  const span = data.hours.filter((h) => h.today || h.lastWeek);
  // A usual service day at least (9am to 10pm), wider when bills came earlier or later.
  const from = span.length ? Math.max(0, Math.min(span[0].hour - 1, 9)) : 9;
  const to = span.length ? Math.min(23, Math.max(span[span.length - 1].hour + 1, 22)) : 22;
  const hours = data.hours.slice(from, to + 1);
  const peak = Math.max(1, ...hours.map((h) => Math.max(h.today, h.lastWeek)));
  const w = data.watch;
  const flags = [
    { title: "Discounts", list: w.discounts, tone: "warn" },
    { title: "Dishes voided", list: w.voids, tone: "bad" },
    { title: "Orders cancelled", list: w.cancelled, tone: "bad" },
    { title: "Refunds", list: w.refunds, tone: "bad" },
  ].filter((f) => f.list.length > 0);
  const payTotal = data.payments.reduce((s, p) => s + p.amount, 0);

  return (
    <div>
      <PageHeader title={data.isToday ? "Today" : new Date(`${data.date}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}
        description={data.isToday ? "Live, against the same weekday last week up to this time." : "Against the same weekday the week before."}
        actions={<Input type="date" aria-label="Day" value={date || data.date} max={new Date().toLocaleDateString("en-CA")} onChange={(e) => setDate(e.target.value)} className="w-auto" />} />

      <div className="grid gap-5 xl:grid-cols-2">
      <section className="rounded-[10px] bg-bg p-5 shadow-card ring-1 ring-line">
        <p className="text-[13px] text-muted">Sales</p>
        <p className="mt-1 text-[34px] leading-none font-semibold tracking-tight text-heading tabular-nums">{m(t.net)}</p>
        <p className="mt-2 flex items-center gap-2 text-[13px] text-muted"><Delta current={t.net} previous={lw.net} /> <span>vs {m(lw.net)} last week</span></p>
        <dl className="mt-5 grid grid-cols-3 gap-3 border-t border-line pt-4">
          <div><dt className="text-[12px] text-muted">Bills</dt><dd className="text-lg font-semibold text-heading tabular-nums">{t.bills}</dd><dd><Delta current={t.bills} previous={lw.bills} /></dd></div>
          <div><dt className="text-[12px] text-muted">Average bill</dt><dd className="text-lg font-semibold text-heading tabular-nums">{m(t.average)}</dd><dd><Delta current={t.average} previous={lw.average} /></dd></div>
          <div><dt className="text-[12px] text-muted">{data.isToday ? "Open now" : "Refunds"}</dt><dd className="text-lg font-semibold text-heading tabular-nums">{data.isToday ? data.open.count : m(t.refunds)}</dd>{data.isToday && <dd className="text-[13px] text-muted tabular-nums">{m(data.open.value)}</dd>}</div>
        </dl>
      </section>

      <Card title="By hour" description="Bars are this day; the line is the same weekday last week.">
        {span.length === 0 ? <p className="py-6 text-center text-sm text-muted">No bills yet.</p> : (
          <div className="flex h-40 items-end gap-1" role="img" aria-label="Sales by hour">
            {hours.map((h) => (
              <div key={h.hour} className="group relative flex h-full flex-1 flex-col justify-end" title={`${hourLabel(h.hour)}: ${m(h.today)} (last week ${m(h.lastWeek)})`}>
                {h.lastWeek > 0 && <span className="absolute inset-x-0 h-0.5 bg-heading/40" style={{ bottom: `${(h.lastWeek / peak) * 100}%` }} />}
                <span className="rounded-t-sm bg-brand" style={{ height: `${(h.today / peak) * 100}%`, minHeight: h.today ? 2 : 0 }} />
                <span className="mt-1 text-center text-[10px] text-faint">{h.hour % 2 === 0 ? hourLabel(h.hour) : ""}</span>
              </div>
            ))}
          </div>
        )}
      </Card>
      </div>

      {flags.length > 0 || (w.lowStock?.length ?? 0) > 0 ? (
        <Card className="mt-5" title="Worth a look">
          <div className="space-y-4">
            {flags.map((f) => (
              <div key={f.title}>
                <p className="mb-1 text-[13px] font-semibold text-heading">{f.title} <span className="font-normal text-muted">· {f.list.reduce((s, x) => s + x.count, 0)} · {m(f.list.reduce((s, x) => s + x.amount, 0))}</span></p>
                <ul className="space-y-0.5 text-sm">
                  {f.list.map((x) => <li key={x.name} className="flex justify-between gap-3"><span className="truncate text-body">{x.name}</span><span className="shrink-0 text-muted tabular-nums">{x.count} · {m(x.amount)}</span></li>)}
                </ul>
              </div>
            ))}
            {(w.lowStock?.length ?? 0) > 0 && (
              <div>
                <p className="mb-1 text-[13px] font-semibold text-heading">Running low</p>
                <ul className="space-y-0.5 text-sm">
                  {w.lowStock!.map((x) => <li key={`${x.name}${x.branch}`} className="flex justify-between gap-3"><span className="truncate text-body">{x.name}{data.branches.length > 1 ? <span className="text-muted"> · {x.branch}</span> : null}</span><span className={`shrink-0 tabular-nums ${x.qty <= 0 ? "text-bad" : "text-warn"}`}>{+x.qty.toFixed(2)} {x.unit} left</span></li>)}
                </ul>
              </div>
            )}
          </div>
        </Card>
      ) : (
        <p className="mt-5 rounded-[10px] bg-bg px-5 py-4 text-sm text-muted shadow-card ring-1 ring-line">No discounts, voids, cancellations or refunds {data.isToday ? "so far today" : "that day"}.</p>
      )}

      <div className="mt-5 grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
        <Card title="How guests paid">
          {data.payments.length === 0 ? <p className="text-sm text-muted">No payments.</p> : (
            <ul className="space-y-2.5 text-sm">
              {data.payments.map((p) => (
                <li key={p.key}>
                  <div className="flex justify-between"><span className="text-body">{METHOD[p.key] ?? p.key}</span><span className="text-heading tabular-nums">{m(p.amount)}</span></div>
                  <div className="mt-1 h-1.5 rounded-full bg-subtle"><div className="h-full rounded-full bg-brand" style={{ width: `${payTotal ? (p.amount / payTotal) * 100 : 0}%` }} /></div>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Best sellers">
          {data.topItems.length === 0 ? <p className="text-sm text-muted">Nothing sold yet.</p> : (
            <ol className="space-y-1.5 text-sm">
              {data.topItems.map((x) => <li key={x.key} className="flex justify-between gap-3"><span className="truncate text-body">{x.label}</span><span className="shrink-0 text-muted tabular-nums">{x.count} · {m(x.amount)}</span></li>)}
            </ol>
          )}
        </Card>
      </div>

    </div>
  );
}
