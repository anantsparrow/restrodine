"use client";
import { useParams } from "next/navigation";
import { useEffect } from "react";
import { IconPrint } from "@/components/icons";
import { Button, Skeleton } from "@/components/ui";
import { useApi } from "@/lib/client";
import type { Kot } from "@/lib/orders";

/** A kitchen ticket sized for an 80 mm receipt printer. Phase 3 adds direct printing; this prints from the browser. */
export default function KotPrint() {
  const { id } = useParams<{ id: string }>();
  const { data, error } = useApi<{ kot: Kot; restaurant: string }>(`/kots/${id}`);
  useEffect(() => {
    if (data) {
      document.title = `KOT ${data.kot.number}`;
      const t = setTimeout(() => window.print(), 300);
      return () => clearTimeout(t);
    }
  }, [data]);
  if (error) return <p className="text-sm text-bad">{error.message}</p>;
  if (!data) return <Skeleton className="h-96 w-[302px]" />;
  const k = data.kot;
  return (
    <div>
      <style>{`@page { size: 80mm auto; margin: 4mm; }`}</style>
      <div className="no-print mb-4 flex items-center gap-3">
        <Button variant="primary" onClick={() => window.print()}><IconPrint />Print ticket</Button>
        <p className="text-[13px] text-muted">Sized for 80 mm receipt paper.</p>
      </div>
      <article className="w-[302px] bg-white p-3 font-mono text-[13px] leading-snug text-black ring-1 ring-line print:w-full print:p-0 print:ring-0">
        <p className="text-center text-[11px]">{data.restaurant}</p>
        <p className="text-center text-xl font-bold">{k.table ? `TABLE ${k.table}` : "TAKEAWAY"}</p>
        {k.station && <p className="text-center text-[13px] font-bold uppercase">{k.station}</p>}
        <p className="mt-1 flex justify-between border-b border-dashed border-black pb-1.5 text-[12px]">
          <span>KOT {k.number} · #{k.orderNumber}</span>
          <span>{new Date(k.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
        </p>
        {k.customerName && <p className="mt-1 text-[12px]">Guest: {k.customerName}</p>}
        <ul className="mt-2 space-y-1.5">
          {k.items.map((it) => (
            <li key={it.id} className={it.voided ? "line-through" : ""}>
              <p className="flex gap-2 font-bold"><span className="w-6 shrink-0">{it.quantity}x</span><span>{it.name}{it.variant ? ` (${it.variant})` : ""}{it.voided ? "  VOID" : ""}</span></p>
              {it.modifiers.map((m, i) => <p key={i} className="pl-8">+ {m.name}</p>)}
              {it.note && <p className="pl-8">** {it.note}</p>}
            </li>
          ))}
        </ul>
        {k.orderNote && <p className="mt-2 border-t border-dashed border-black pt-1.5">NOTE: {k.orderNote}</p>}
      </article>
    </div>
  );
}
