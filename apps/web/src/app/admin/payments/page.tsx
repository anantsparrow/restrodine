"use client";
import Link from "next/link";
import { useState } from "react";
import { Badge, Card, Empty, PageHeader, Segmented, SkeletonRows } from "@/components/ui";
import { useApi } from "@/lib/client";
import { CYCLE_LABEL, dateTime, money, STATUS } from "@/lib/format";
import type { Payment } from "@/lib/types";

export default function PaymentsPage() {
  const [status, setStatus] = useState<"" | "paid" | "pending" | "failed">("paid");
  const { data, loading } = useApi<{ payments: Payment[] }>(`/admin/payments?status=${status}`);
  return (
    <div className="max-w-[1200px]">
      <PageHeader title="Payments" description="The latest 200." actions={<Segmented label="Status" value={status} onChange={setStatus} options={[{ value: "paid", label: "Paid" }, { value: "pending", label: "Pending" }, { value: "failed", label: "Failed" }, { value: "", label: "All" }]} />} />
      <Card flush>
        <div className="overflow-x-auto">
          <table className="data-table in-card">
            <thead><tr><th>Date</th><th>Restaurant</th><th>Plan</th><th>Via</th><th>Invoice</th><th className="r">Amount</th><th>Status</th></tr></thead>
            <tbody>
              {loading && !data ? <SkeletonRows cols={7} /> : data?.payments.map((p) => (
                <tr key={p.id}>
                  <td className="whitespace-nowrap text-muted">{dateTime(p.paidAt ?? p.createdAt)}</td>
                  <td><Link href={`/admin/restaurants/${p.restaurantId}`} className="font-medium text-heading hover:underline">{p.restaurantName}</Link></td>
                  <td>{p.plan} <span className="text-muted">· {CYCLE_LABEL[p.cycle]}</span></td>
                  <td className="text-muted">{p.gateway}</td>
                  <td className="num text-muted">{p.invoiceNo ?? "—"}</td>
                  <td className="r num">{money(p.amount, p.currency, { exact: true })}</td>
                  <td><Badge tone={STATUS[p.status]?.tone}>{STATUS[p.status]?.label}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data && data.payments.length === 0 && <div className="px-5"><Empty title="No payments here yet" /></div>}
      </Card>
    </div>
  );
}
