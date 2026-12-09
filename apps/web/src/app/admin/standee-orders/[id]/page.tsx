"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { IconPrint } from "@/components/icons";
import { FINISHES, PRODUCTS, StandeeArt, StandeeMockup } from "@/components/standee-mockups";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Field, Input, PageHeader, Select, Skeleton, Textarea } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { ORDER_STATUS, statusTone, type OrderStatus, type StandeeOrder } from "@/lib/standee-orders";

/** One standee order: what to print (at real size), where to send it, and its status. */
export default function StandeeOrderPage() {
  const { id } = useParams<{ id: string }>();
  const { data, reload } = useApi<{ order: StandeeOrder; logoUrl: string | null }>(`/admin/standee-orders/${id}`);
  const [f, setF] = useState({ status: "received" as OrderStatus, tracking: "", adminNote: "" });
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const toast = useToast();
  useEffect(() => { if (data) setF({ status: data.order.status, tracking: data.order.tracking, adminNote: data.order.adminNote ?? "" }); }, [data]);
  if (!data) return <div className="space-y-4"><Skeleton className="h-10 w-72" /><Skeleton className="h-96" /></div>;
  const o = data.order;
  const product = PRODUCTS.find((p) => p.id === o.product)!;
  const text = (label: string) => ({ headline: o.headline, subline: o.subline, label, restaurant: o.restaurant, logoUrl: data.logoUrl });
  // One printed piece per standee: a table's piece carries its name, menu pieces repeat.
  const pieces = o.items.flatMap((it) => Array.from({ length: it.qty }, (_, i) => ({ key: `${it.code}-${i}`, label: it.kind === "table" ? it.label : "", link: it.link })));

  async function save() {
    err.clear();
    setBusy(true);
    try {
      await api(`/admin/standee-orders/${o.id}`, { method: "PATCH", body: f });
      toast("Order updated");
      reload();
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="space-y-6 print:hidden">
        <PageHeader title={`SO-${o.number} · ${o.restaurant}`} description={`${o.pieces} × ${product.name}, ${FINISHES.find((x) => x.id === o.finish)?.name.toLowerCase()}. Placed ${new Date(o.createdAt).toLocaleString()}.`}
          actions={<><Link href="/admin/standee-orders"><Button>All orders</Button></Link><Button variant="primary" onClick={() => window.print()}><IconPrint />Print artwork</Button></>} />
        <div className="grid gap-6 xl:grid-cols-[1fr_380px]">
          <div className="space-y-6">
            <Card title="What to make" description={`${product.size}. Print the artwork at 100% scale on A4; each piece is drawn at real size with cut lines.`}>
              <div className="grid gap-4 sm:grid-cols-[220px_1fr]">
                <div className="overflow-hidden rounded-md border border-line"><StandeeMockup product={o.product} finish={o.finish} accent={o.accent} text={text("")} qr={o.items[0]?.link ?? ""} className="block w-full" /></div>
                <table className="data-table">
                  <thead><tr><th>Piece</th><th>Code</th><th className="r">Qty</th></tr></thead>
                  <tbody>
                    {o.items.map((it) => <tr key={it.code}><td>{it.kind === "table" ? `Table ${it.label}` : "Menu (no table)"}</td><td className="font-mono">{it.code}</td><td className="r num">{it.qty}</td></tr>)}
                  </tbody>
                </table>
              </div>
            </Card>
            <Card title="Send to">
              <address className="space-y-0.5 text-sm not-italic text-body">
                <div className="font-medium text-heading">{o.contactName}</div>
                <div>{o.restaurant}</div>
                <div className="whitespace-pre-line">{o.address}</div>
                <div>{o.city}{o.state ? `, ${o.state}` : ""} {o.pincode}</div>
                <div>Phone {o.phone}</div>
                {o.notes && <div className="pt-2 text-muted">Note: {o.notes}</div>}
              </address>
            </Card>
          </div>
          <Card title="Status" actions={<Badge tone={statusTone(o.status)}>{ORDER_STATUS[o.status]}</Badge>}>
            <div className="space-y-4">
              {err.general && <Banner tone="bad">{err.general}</Banner>}
              <Field id="o-status" label="Status" hint="The restaurant gets an email when this changes.">
                <Select id="o-status" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as OrderStatus })}>
                  {(Object.keys(ORDER_STATUS) as OrderStatus[]).map((s) => <option key={s} value={s}>{ORDER_STATUS[s]}</option>)}
                </Select>
              </Field>
              <Field id="o-track" label="Courier and tracking number" hint="Needed for On the way." error={err.field("tracking")}>
                <Input id="o-track" value={f.tracking} placeholder="Delhivery 1234567890" onChange={(e) => setF({ ...f, tracking: e.target.value })} />
              </Field>
              <Field id="o-note" label="Our note" hint="Only admins see this."><Textarea id="o-note" rows={3} value={f.adminNote} onChange={(e) => setF({ ...f, adminNote: e.target.value })} /></Field>
              <Button variant="primary" onClick={save} disabled={busy}>{busy ? "Saving..." : "Save"}</Button>
            </div>
          </Card>
        </div>
      </div>

      {/* What prints: every piece at real size, packed on A4. */}
      <div className="hidden print:block">
        <style>{"@page { size: A4; margin: 8mm } @media print { html, body { background: #fff !important } }"}</style>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "4mm", alignContent: "flex-start" }}>
          {pieces.map((p) => <div key={p.key} style={{ breakInside: "avoid" }}><StandeeArt product={o.product} finish={o.finish} accent={o.accent} text={text(p.label)} qr={p.link} /></div>)}
        </div>
      </div>
    </>
  );
}
