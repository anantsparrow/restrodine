"use client";
import Link from "next/link";
import { useState } from "react";
import { PRODUCTS } from "@/components/standee-mockups";
import { Badge, Card, Empty, PageHeader, Segmented, Skeleton } from "@/components/ui";
import { useApi } from "@/lib/client";
import { ORDER_STATUS, statusTone, type StandeeOrder } from "@/lib/standee-orders";

/** Free standee orders from restaurants: oldest open first, so nothing waits too long. */
export default function StandeeOrdersPage() {
  const [filter, setFilter] = useState<"open" | "all">("open");
  const { data, loading } = useApi<{ orders: StandeeOrder[] }>(`/admin/standee-orders${filter === "open" ? "?status=open" : ""}`);
  return (
    <div className="space-y-6">
      <PageHeader title="Standee orders" description="Free printed standees restaurants ordered. Print, post, then mark shipped with tracking: the restaurant gets an email at each step." />
      <Segmented label="Show" value={filter} onChange={setFilter} options={[{ value: "open", label: "To do" }, { value: "all", label: "All" }]} />
      <Card flush>
        {loading || !data ? <div className="space-y-2 p-4"><Skeleton className="h-8" /><Skeleton className="h-8" /><Skeleton className="h-8" /></div> : data.orders.length === 0 ? (
          <Empty title={filter === "open" ? "Nothing to send" : "No orders yet"}>Orders show here when a restaurant asks for standees.</Empty>
        ) : (
          <table className="data-table in-card">
            <thead><tr><th>Order</th><th>Restaurant</th><th>Standee</th><th className="r">Pieces</th><th>To</th><th>Status</th><th>Placed</th></tr></thead>
            <tbody>
              {data.orders.map((o) => (
                <tr key={o.id}>
                  <td><Link className="font-medium text-heading hover:underline" href={`/admin/standee-orders/${o.id}`}>SO-{o.number}</Link></td>
                  <td>{o.restaurant}</td>
                  <td>{PRODUCTS.find((p) => p.id === o.product)?.name} <span className="text-muted">· {o.finish === "brand" ? "their colour" : o.finish}</span></td>
                  <td className="r num">{o.pieces}</td>
                  <td>{o.city} {o.pincode}</td>
                  <td><Badge tone={statusTone(o.status)}>{ORDER_STATUS[o.status]}</Badge></td>
                  <td className="text-muted">{new Date(o.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}
