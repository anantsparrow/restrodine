"use client";
import { useParams } from "next/navigation";
import { useEffect } from "react";
import { METHOD, pct } from "@/components/billing";
import { IconPrint } from "@/components/icons";
import { Banner, Button, Skeleton } from "@/components/ui";
import { useApi } from "@/lib/client";
import { money } from "@/lib/format";
import type { Z } from "@/lib/register";

/** The X report (shift still open) or Z report (closed), for an 80 mm printer. */
export default function ZPrint() {
  const { id } = useParams<{ id: string }>();
  const { data, error } = useApi<{ z: Z; restaurant: string; taxId: string | null; currency: string; timezone: string }>(`/register/${id}`);
  useEffect(() => { if (data) document.title = `${data.z.closedAt ? "Z" : "X"} report ${data.z.number}`; }, [data]);
  if (error) return <Banner tone="bad">{error.message}</Banner>;
  if (!data) return <Skeleton className="h-[600px] w-[302px]" />;
  const { z, currency: cur, timezone } = data;
  const m = (v: number) => `${v < 0 ? "-" : ""}${money(Math.abs(v), cur, { exact: true }).replace(/^[^\d]+/, "")}`;
  const t = (v: string | null) => (v ? new Date(v).toLocaleString("en-IN", { timeZone: timezone, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "open");
  const dash = <div className="my-1.5 border-t border-dashed border-black" />;
  const s = z.sales;
  return (
    <div>
      <style>{`@page { size: 80mm auto; margin: 3mm; }`}</style>
      <div className="no-print mb-4 flex items-center gap-3"><Button variant="primary" onClick={() => window.print()}><IconPrint />Print</Button>{!z.closedAt && <p className="text-[13px] text-muted">The shift is still open: this is an X report, a snapshot so far.</p>}</div>
      <article className="w-[302px] bg-white p-3 font-mono text-[12px] leading-snug text-black ring-1 ring-line print:w-full print:p-0 print:ring-0">
        <p className="text-center font-bold">{data.restaurant}</p>
        {data.taxId && <p className="text-center">{data.taxId}</p>}
        <p className="mt-1 text-center text-[15px] font-bold">{z.closedAt ? "Z" : "X"} REPORT {z.number}</p>
        <p className="text-center">{z.branch}{z.terminal ? `, ${z.terminal}` : ""}</p>
        {dash}
        <R k="Opened" v={`${t(z.openedAt)}${z.openedBy ? ` ${z.openedBy}` : ""}`} />
        <R k="Closed" v={`${t(z.closedAt)}${z.closedBy ? ` ${z.closedBy}` : ""}`} />
        {dash}
        <p className="font-bold">SALES</p>
        <R k={`Bills (${s.dineIn} dine-in, ${s.takeaway} other)`} v={String(s.orders)} />
        <R k="Gross" v={m(s.subtotal)} />
        {s.discounts > 0 && <R k={`Discounts (${s.discountCount})`} v={`-${m(s.discounts)}`} />}
        {s.serviceCharge > 0 && <R k="Service charge" v={m(s.serviceCharge)} />}
        {s.taxes.map((x) => <R key={x.name + x.rateBp} k={`${x.name} ${pct(x.rateBp)}`} v={m(x.amount)} />)}
        {s.rounding !== 0 && <R k="Round off" v={m(s.rounding)} />}
        <R k="NET SALES" v={m(s.total)} bold />
        {s.unpaidOrders > 0 && <R k={`Unpaid bills (${s.unpaidOrders})`} v={m(s.unpaidValue)} />}
        {dash}
        <p className="font-bold">PAYMENTS</p>
        {z.methods.length === 0 && <p>None</p>}
        {z.methods.map((x) => <R key={x.method} k={`${METHOD[x.method] ?? x.method} (${x.count})`} v={m(x.payments)} />)}
        {z.methods.filter((x) => x.refunds).map((x) => <R key={`r${x.method}`} k={`Refunds ${METHOD[x.method] ?? x.method}`} v={m(x.refunds)} />)}
        {dash}
        <p className="font-bold">CASH DRAWER</p>
        <R k="Opening float" v={m(z.openingFloat)} />
        <R k="Cash sales" v={m(z.cashSales)} />
        {z.cashRefunds !== 0 && <R k="Cash refunds" v={m(z.cashRefunds)} />}
        {z.movements.map((mv) => <R key={mv.id} k={`${mv.kind === "in" ? "In" : "Out"}: ${mv.reason}`} v={`${mv.kind === "out" ? "-" : ""}${m(mv.amount)}`} />)}
        <R k="Expected" v={m(z.expectedCash)} bold />
        {z.countedCash != null && <R k="Counted" v={m(z.countedCash)} />}
        {z.variance != null && <R k={z.variance === 0 ? "Difference" : z.variance < 0 ? "SHORT" : "OVER"} v={m(Math.abs(z.variance))} bold />}
        {z.closeNote && <p className="mt-1">Note: {z.closeNote}</p>}
        {dash}
        <R k={`Cancelled orders (${s.cancelled})`} v={m(s.cancelledValue)} />
        <R k={`Removed items (${s.voids})`} v={m(s.voidsValue)} />
        <p className="mt-3 text-center text-[11px]">Printed {new Date().toLocaleString("en-IN", { timeZone: timezone })}</p>
      </article>
    </div>
  );
}

const R = ({ k, v, bold }: { k: string; v: string; bold?: boolean }) => <p className={`flex justify-between gap-2 ${bold ? "font-bold" : ""}`}><span>{k}</span><span className="shrink-0">{v}</span></p>;
