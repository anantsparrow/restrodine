"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { IconPrint } from "@/components/icons";
import { Logo } from "@/components/logo";
import { Button, Skeleton } from "@/components/ui";
import { useApi } from "@/lib/client";
import { CYCLE_LABEL, date, money } from "@/lib/format";
import type { Payment } from "@/lib/types";

interface Invoice {
  payment: Payment;
  placeOfSupply: string;
  billTo: { name: string; legalName: string | null; email: string | null; address: string | null; taxId: string | null };
  seller: { name: string; email: string; legalName: string; gstin: string; address: string; state: string; stateCode: string; sac: string };
}

export default function InvoicePage() {
  const { id } = useParams<{ id: string }>();
  const { data, error } = useApi<Invoice>(`/billing/invoices/${id}`);
  if (error) return <p className="text-sm text-bad">{error.message}</p>;
  if (!data) return <Skeleton className="h-96 w-full max-w-[760px]" />;
  const p = data.payment;
  const s = data.seller;
  const gst = p.tax > 0;
  const rate = p.taxRateBp / 100;
  const m = (n: number) => money(n, p.currency, { exact: true });
  return (
    <div className="max-w-[760px]">
      <div className="no-print mb-4 flex items-center justify-between">
        <Link href="/app/billing" className="text-sm text-muted hover:text-heading">← Billing</Link>
        <Button onClick={() => window.print()}><IconPrint />Print or save as PDF</Button>
      </div>
      <article className="rounded-[10px] bg-bg p-10 shadow-card ring-1 ring-line print:p-0 print:shadow-none print:ring-0">
        <div className="flex items-start justify-between">
          <Logo size={28} />
          <div className="text-right">
            <p className="text-xl font-semibold text-heading">{gst ? "Tax invoice" : "Invoice"}</p>
            <p className="num mt-1 text-sm text-muted">{p.invoiceNo}</p>
          </div>
        </div>
        <div className="mt-10 grid grid-cols-2 gap-8 text-sm">
          <div>
            <p className="text-[13px] text-muted">Billed to</p>
            <p className="mt-1 font-medium text-heading">{data.billTo.legalName || data.billTo.name}</p>
            {data.billTo.legalName && data.billTo.legalName !== data.billTo.name && <p className="text-ink">{data.billTo.name}</p>}
            {data.billTo.address && <p className="whitespace-pre-line text-ink">{data.billTo.address}</p>}
            {data.billTo.email && <p className="text-ink">{data.billTo.email}</p>}
            {data.billTo.taxId && <p className="num text-ink">{gst ? "GSTIN" : "Tax number"}: {data.billTo.taxId}</p>}
          </div>
          <div className="text-right">
            <p className="text-[13px] text-muted">From</p>
            <p className="mt-1 font-medium text-heading">{s.legalName || s.name}</p>
            {s.address && <p className="ml-auto max-w-[280px] text-ink">{s.address}</p>}
            {s.gstin && <p className="num text-ink">GSTIN: {s.gstin}</p>}
            {s.email && <p className="text-ink">{s.email}</p>}
            <p className="mt-3 text-[13px] text-muted">Paid on</p>
            <p className="text-ink">{date(p.paidAt)}</p>
            {gst && data.placeOfSupply && <><p className="mt-3 text-[13px] text-muted">Place of supply</p><p className="text-ink">{data.placeOfSupply}</p></>}
          </div>
        </div>
        <table className="data-table mt-10">
          <thead><tr><th>Description</th>{gst && <th>SAC</th>}<th>Period</th><th className="r">Amount</th></tr></thead>
          <tbody>
            <tr>
              <td>Restrodine {p.plan} plan · {CYCLE_LABEL[p.cycle]}</td>
              {gst && <td className="num text-muted">{s.sac}</td>}
              <td className="text-muted">{date(p.periodStart)} – {date(p.periodEnd)}</td>
              <td className="r num">{m(p.subtotal)}</td>
            </tr>
          </tbody>
        </table>
        <div className="mt-4 flex justify-end">
          <div className="w-64 space-y-1.5 text-sm">
            {gst && (
              <>
                <div className="flex justify-between text-ink"><span className="text-muted">Taxable value</span><span className="num">{m(p.subtotal)}</span></div>
                {p.igst > 0 ? (
                  <div className="flex justify-between text-ink"><span className="text-muted">IGST {rate}%</span><span className="num">{m(p.igst)}</span></div>
                ) : (
                  <>
                    <div className="flex justify-between text-ink"><span className="text-muted">CGST {rate / 2}%</span><span className="num">{m(p.cgst)}</span></div>
                    <div className="flex justify-between text-ink"><span className="text-muted">SGST {rate / 2}%</span><span className="num">{m(p.sgst)}</span></div>
                  </>
                )}
              </>
            )}
            <div className="flex justify-between border-t border-line pt-3 font-semibold text-heading"><span>Total paid</span><span className="num">{money(p.amount, p.currency, { exact: true })}</span></div>
            <p className="text-right text-[13px] text-muted">Paid by {({ manual: "bank transfer", payu: "PayU", razorpay: "Razorpay", stripe: "Stripe", simulator: "test payment" } as Record<string, string>)[p.gateway] ?? p.gateway}</p>
          </div>
        </div>
      </article>
    </div>
  );
}
