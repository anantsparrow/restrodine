import { QR } from "@/components/qr";
import { fmtPhone } from "@/components/guests";
import { type Bill, METHOD, pct } from "@/components/billing";
import { money } from "@/lib/format";
import type { Line } from "@/lib/orders";

/** The optional part of the bill's look, from the Bill design page. Mirrors billStyle in server/internal/api/print_styles.go. */
export interface BillStyle {
  token: "off" | "takeaway" | "all";
  nameSize: "large" | "normal";
  phone: boolean;
  addOns: boolean;
  rate: boolean;
  itemCount: boolean;
  savings: boolean;
  payments: boolean;
}
export const DEFAULT_BILL_STYLE: BillStyle = { token: "off", nameSize: "large", phone: true, addOns: true, rate: false, itemCount: false, savings: false, payments: true };

export interface BillDoc {
  restaurant: { name: string; branch: string; address: string | null; phone: string | null; taxId: string | null; country: string; timezone: string; logoUrl?: string | null };
  order: { number: number; type: string; status: string; table: string | null; customerName: string | null; customerPhone: string | null; cashier: string | null; createdAt: string;
    deliveryAddress?: string | null; deliveryLandmark?: string | null; driver?: string | null };
  items: Line[]; bill: Bill; currency: string; header: string; footer: string; payUrl?: string; qrLabel?: string; taxBase?: boolean;
  docType: string; duplicate: boolean; token?: number; style?: Partial<BillStyle>;
  gst: { gstin: string | null; legalName: string | null; fssai: string | null; scheme: string; sac: string | null; stateCode: string; state: string; customerGstin: string | null; customerCompany: string | null };
}

/**
 * The guest's bill as printed from the browser, on 80 mm receipt paper or A4 (the thermal printer and the PDF
 * draw the same lines on the server). Also the live preview on the Bill design page.
 */
export function BillPaper({ doc, narrow }: { doc: BillDoc; narrow: boolean }) {
  const { restaurant: re, order: o, bill: b, currency: cur } = doc;
  const st = { ...DEFAULT_BILL_STYLE, ...doc.style };
  const m = (v: number) => `${v < 0 ? "-" : ""}${money(Math.abs(v), cur, { exact: true }).replace(/^[^\d]+/, "")}`;
  const taxLabel = re.country === "IN" ? "GSTIN" : "Tax no.";
  const when = new Date(b.billedAt ?? o.createdAt).toLocaleString("en-IN", { timeZone: re.timezone, day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const dash = "my-1.5 border-t border-dashed border-black";
  const rate = !narrow || st.rate;
  const paid = b.payments.filter((p) => !p.voided);
  const count = doc.items.filter((it) => !it.voided).reduce((n, it) => n + it.quantity, 0);
  return (
    <article className={`bg-white font-mono leading-snug text-black ring-1 ring-line print:ring-0 ${narrow ? "w-[302px] p-3 text-[12px] print:w-full print:p-0" : "w-[720px] p-10 text-[13px] print:w-full print:p-0"}`}>
        <header className="text-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {re.logoUrl && <img src={re.logoUrl} alt="" className="mx-auto mb-1.5 max-h-16 max-w-[60%] object-contain grayscale" />}
          <p className={`font-bold ${st.nameSize === "normal" ? "" : narrow ? "text-[15px]" : "text-xl"}`}>{re.name}</p>
          {re.address && <p>{re.address}</p>}
          {re.phone && <p>Tel {re.phone}</p>}
          {doc.gst.legalName && doc.gst.legalName !== re.name && <p>{doc.gst.legalName}</p>}
          {re.taxId && <p>{taxLabel} {re.taxId}</p>}
          {doc.gst.fssai && <p>FSSAI Lic. No. {doc.gst.fssai}</p>}
          {doc.header && <p className="mt-1 whitespace-pre-line">{doc.header}</p>}
          <p className="mt-1.5 font-bold">{doc.docType}</p>
          {doc.duplicate && <p className="font-bold">DUPLICATE COPY</p>}
          {!!doc.token && <div className="font-bold"><p>TOKEN</p><p className="text-[44px] leading-none">{doc.token}</p></div>}
          {doc.gst.scheme === "composition" && re.country === "IN" && <p className="text-[11px]">Composition taxable person, not eligible to collect tax on supplies</p>}
        </header>
        <div className={dash} />
        <div className="grid grid-cols-2 gap-x-2">
          <span>Bill {b.billNo}</span><span className="text-right">{when}</span>
          <span>{o.table ? `Table ${o.table}` : o.type === "delivery" ? "Delivery" : "Takeaway"}</span><span className="text-right">Order #{o.number}</span>
          {o.cashier && <span className="col-span-2">Served by {o.cashier}</span>}
          {o.customerName && <span className="col-span-2">{o.deliveryAddress ? "Deliver to" : "Guest"} {o.customerName}{o.customerPhone ? ` · ${fmtPhone(o.customerPhone)}` : ""}</span>}
          {o.deliveryAddress && <span className="col-span-2">{o.deliveryAddress}{o.deliveryLandmark ? `, ${o.deliveryLandmark}` : ""}</span>}
          {o.driver && <span className="col-span-2">Driver {o.driver}</span>}
          {doc.gst.customerGstin && (
            <span className="col-span-2 mt-1">Billed to {doc.gst.customerCompany}<br />GSTIN {doc.gst.customerGstin}<br />Place of supply {doc.gst.state} ({doc.gst.stateCode})</span>
          )}
        </div>
        <div className={dash} />
        <table className="w-full">
          <thead><tr className="text-left"><th className="font-bold">Item</th><th className="w-8 text-right font-bold">Qty</th>{rate && <th className="w-16 text-right font-bold">Rate</th>}<th className="w-20 text-right font-bold">Amount</th></tr></thead>
          <tbody>
            {doc.items.map((it) => (
              <tr key={it.id} className="align-top">
                <td className="pr-1">{it.name}{it.variant ? ` (${it.variant})` : ""}{st.addOns && it.modifiers.length > 0 && <span className="block pl-2">+ {it.modifiers.map((x) => x.name).join(", ")}</span>}</td>
                <td className="text-right">{it.quantity}</td>
                {rate && <td className="text-right">{m(it.unitPrice)}</td>}
                <td className="text-right">{m(it.lineTotal)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {st.itemCount && <p className="mt-1">Total items: {count}</p>}
        {doc.gst.sac && <p className="mt-1">SAC {doc.gst.sac} (restaurant service)</p>}
        <div className={dash} />
        <dl className="space-y-0.5">
          <Row k="Subtotal" v={m(b.subtotal)} />
          {b.discountAmount > 0 && <Row k={b.complimentary ? `Complimentary${b.compReason ? ` (${b.compReason})` : ""}` : b.coupon ? `Coupon ${b.coupon}` : `Discount${b.discountKind === "percent" ? ` ${pct(b.discountValue)}` : ""}`} v={`-${m(b.discountAmount)}`} />}
          {b.serviceCharge > 0 && <Row k={`Service charge ${pct(b.serviceBp)}`} v={m(b.serviceCharge)} />}
          {(b.deliveryFee ?? 0) > 0 && <Row k="Delivery" v={m(b.deliveryFee!)} />}
          {(b.packaging ?? 0) > 0 && <Row k="Packaging" v={m(b.packaging!)} />}
          {b.taxes.map((t) => <Row key={t.name + t.rateBp} k={`${t.name} ${pct(t.rateBp)}${b.taxInclusive ? " incl." : ""}${doc.taxBase === false ? "" : ` on ${m(t.base)}`}`} v={m(t.amount)} />)}
          {b.rounding !== 0 && <Row k="Round off" v={m(b.rounding)} />}
        </dl>
        <div className={dash} />
        <p className={`flex justify-between font-bold ${narrow ? "text-[15px]" : "text-lg"}`}><span>TOTAL {cur}</span><span>{m(b.total)}</span></p>
        {st.savings && b.discountAmount > 0 && !b.complimentary && <p className="mt-1 text-center font-bold">You saved {cur} {m(b.discountAmount)}</p>}
        {paid.length > 0 && (st.payments || b.balance > 0) && (
          <>
            <div className={dash} />
            {st.payments && paid.map((p) => (
              <p key={p.id} className="flex justify-between"><span>{p.kind === "refund" ? "Refund " : "Paid "}{METHOD[p.method] ?? p.method}</span><span>{m(p.amount)}</span></p>
            ))}
            {st.payments && paid.filter((p) => p.method === "cash" && p.tendered && p.tendered > p.amount).map((p) => (
              <div key={`c${p.id}`}>
                <p className="flex justify-between"><span>Cash given</span><span>{m(p.tendered!)}</span></p>
                <p className="flex justify-between"><span>Change</span><span>{m(p.tendered! - p.amount)}</span></p>
              </div>
            ))}
            {b.balance > 0 && <p className="flex justify-between font-bold"><span>Balance due</span><span>{m(b.balance)}</span></p>}
          </>
        )}
        {doc.payUrl && (
          <div className="mt-3 flex flex-col items-center gap-1 border-t border-dashed border-black/40 pt-3">
            {doc.qrLabel && <p className="font-bold">{doc.qrLabel}</p>}
            <QR text={doc.payUrl} size={112} />
          </div>
        )}
        {doc.footer && <p className="mt-3 text-center whitespace-pre-line">{doc.footer}</p>}
      </article>
  );
}

const Row = ({ k, v }: { k: string; v: string }) => <div className="flex justify-between gap-2"><dt>{k}</dt><dd className="shrink-0">{v}</dd></div>;
