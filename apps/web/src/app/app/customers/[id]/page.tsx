"use client";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { can, has, useMe } from "@/components/app-shell";
import { fmtPhone } from "@/components/guests";
import { IconArrowLeft } from "@/components/icons";
import { useToast } from "@/components/toast";
import { Badge, Button, Card, Dialog, Menu, Skeleton, StatRow } from "@/components/ui";
import { api, useApi } from "@/lib/client";
import type { Customer } from "@/lib/customers";
import { date, dateTime, money } from "@/lib/format";
import { ORDER_STATUS } from "@/lib/orders";
import { CustomerDialog } from "../customer-dialog";
import { PointsCard } from "../points";

interface Data {
  customer: Customer;
  orders: { id: string; number: number; type: string; status: string; total: number; paymentStatus: string; billNo: string | null; createdAt: string; branch: string; items: string | null }[];
  reservations: { id: string; startsAt: string; partySize: number; status: string }[];
  addresses: { id: string; label: string; address: string; landmark: string | null }[];
  favourites: { name: string; count: number }[];
}
const TYPE: Record<string, string> = { dine_in: "Dine-in", takeaway: "Takeaway", delivery: "Delivery" };
const RES: Record<string, string> = { requested: "Requested", confirmed: "Confirmed", seated: "Seated", completed: "Completed", cancelled: "Cancelled", no_show: "No-show" };

export default function CustomerPage() {
  const { id } = useParams<{ id: string }>();
  const { me } = useMe();
  const router = useRouter();
  const cur = me?.restaurant?.currency ?? "INR";
  const { data, error, reload } = useApi<Data>(`/customers/${id}`);
  const [editing, setEditing] = useState(false);
  const [erasing, setErasing] = useState(false);
  const toast = useToast();
  if (error) return <p className="text-sm text-bad">{error.message}</p>;
  if (!data) return <div className="space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-24" /><Skeleton className="h-72" /></div>;
  const c = data.customer;
  const manage = can(me, "customers.manage") && !c.erased;
  const paidOrders = data.orders.filter((o) => o.paymentStatus === "paid" || o.paymentStatus === "partial" || o.paymentStatus === "refunded").length;
  const avg = paidOrders ? Math.round(c.spent / paidOrders) : 0;

  return (
    <div>
      <Link href="/app/customers" className="mb-3 inline-flex items-center gap-1.5 text-[13px] text-muted hover:text-heading"><IconArrowLeft />Customers</Link>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-[28px] leading-tight font-semibold tracking-tight text-heading">{c.erased ? "Erased customer" : c.name ?? "No name"}</h1>
          <p className="mt-1 text-sm text-muted">
            {[fmtPhone(c.phone), c.email, `Customer since ${date(c.createdAt)}`].filter(Boolean).join(" · ")}
          </p>
          {c.tags.length > 0 && <div className="mt-2 flex flex-wrap gap-1">{c.tags.map((t) => <Badge key={t}>{t}</Badge>)}</div>}
        </div>
        {manage && (
          <div className="flex gap-2">
            <Button onClick={() => setEditing(true)}>Edit</Button>
            <Menu items={[{ label: "Erase personal data", danger: true, onSelect: () => setErasing(true) }]} />
          </div>
        )}
      </div>

      <StatRow items={[
        { label: "Orders", value: c.visits },
        { label: "Spent", value: money(c.spent, cur) },
        { label: "Average order", value: paidOrders ? money(avg, cur) : "—" },
        { label: "Last visit", value: c.lastVisit ? date(c.lastVisit) : "Never" },
      ]} />

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_340px]">
        <Card title="Orders" flush>
          {data.orders.length === 0 ? <p className="px-5 py-10 text-center text-sm text-muted">No orders yet.</p> : (
            <table className="w-full text-sm">
              <thead className="bg-subtle text-left text-[12px] text-muted"><tr><th className="px-5 py-2 font-medium">When</th><th className="py-2 font-medium">Order</th><th className="py-2 font-medium">Items</th><th className="py-2 font-medium">Status</th><th className="px-5 py-2 text-right font-medium">Total</th></tr></thead>
              <tbody className="divide-y divide-line">
                {data.orders.map((o) => (
                  <tr key={o.id} className="hover:bg-subtle">
                    <td className="px-5 py-2.5 whitespace-nowrap text-muted">{dateTime(o.createdAt)}</td>
                    <td className="py-2.5 whitespace-nowrap"><span className="text-heading">#{o.number}</span> <span className="text-muted">· {TYPE[o.type]}{o.billNo ? ` · ${o.billNo}` : ""}</span></td>
                    <td className="max-w-[280px] truncate py-2.5 text-muted" title={o.items ?? ""}>{o.items}</td>
                    <td className="py-2.5"><Badge tone={ORDER_STATUS[o.status]?.tone}>{ORDER_STATUS[o.status]?.label}</Badge></td>
                    <td className="px-5 py-2.5 text-right font-medium text-heading tabular-nums">{money(o.total, cur)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>

        <div className="space-y-6">
          {has(me, "loyalty") && !c.erased && <PointsCard customerId={c.id} cur={cur} manage={manage} />}
          {(c.notes || c.birthday || c.anniversary) && (
            <Card title="About">
              <dl className="space-y-2 text-sm">
                {c.birthday && <div className="flex justify-between"><dt className="text-muted">Birthday</dt><dd>{date(c.birthday)}</dd></div>}
                {c.anniversary && <div className="flex justify-between"><dt className="text-muted">Anniversary</dt><dd>{date(c.anniversary)}</dd></div>}
                <div className="flex justify-between"><dt className="text-muted">Offers</dt><dd>{c.marketingOk ? "Agreed" : "Not agreed"}</dd></div>
              </dl>
              {c.notes && <p className="mt-3 rounded-md bg-warn-soft px-3 py-2 text-[13px] text-ink">{c.notes}</p>}
            </Card>
          )}
          {data.favourites.length > 0 && (
            <Card title="Usually orders">
              <ul className="space-y-1.5 text-sm">{data.favourites.map((f) => <li key={f.name} className="flex justify-between"><span>{f.name}</span><span className="text-muted tabular-nums">{f.count}×</span></li>)}</ul>
            </Card>
          )}
          {data.addresses.length > 0 && (
            <Card title="Delivery addresses">
              <ul className="space-y-2.5 text-sm">{data.addresses.map((a) => <li key={a.id}><p>{a.address}</p>{a.landmark && <p className="text-[13px] text-muted">{a.landmark}</p>}</li>)}</ul>
            </Card>
          )}
          {data.reservations.length > 0 && (
            <Card title="Bookings">
              <ul className="space-y-1.5 text-sm">{data.reservations.map((r) => <li key={r.id} className="flex justify-between gap-3"><span>{dateTime(r.startsAt)} · {r.partySize} guests</span><span className="text-muted">{RES[r.status]}</span></li>)}</ul>
            </Card>
          )}
        </div>
      </div>

      {editing && <CustomerDialog customer={c} onClose={() => setEditing(false)} onDone={() => { setEditing(false); toast("Customer saved"); void reload(); }} />}
      {erasing && (
        <Dialog open onClose={() => setErasing(false)} title="Erase this customer's personal data?" width={460}
          footer={<><Button onClick={() => setErasing(false)}>Cancel</Button><Button variant="danger" onClick={async () => {
            try { await api(`/customers/${c.id}/erase`, { method: "POST" }); toast("Personal data erased"); router.push("/app/customers"); } catch (e) { toast((e as Error).message, "bad"); setErasing(false); }
          }}>Erase</Button></>}>
          <p className="text-sm text-muted">Their name, phone, email, dates, notes and addresses are removed, including from past orders and bookings. Order totals stay for your accounts. This can&apos;t be undone.</p>
        </Dialog>
      )}
    </div>
  );
}
