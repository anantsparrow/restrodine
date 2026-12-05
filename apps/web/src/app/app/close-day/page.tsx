"use client";
import Link from "next/link";
import { useState } from "react";
import { can, has, useMe } from "@/components/app-shell";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Empty, PageHeader, SkeletonRows } from "@/components/ui";
import { api, useApi } from "@/lib/client";
import { dateTime, money } from "@/lib/format";

interface Left { id: string; number: number; type: string; table: string | null; status: string; paymentStatus: string; total: number; createdAt: string; billNo: string | null; action: "complete" | "cancel" | "review" }
interface DayClose { branchId: string; since: string; orders: Left[]; registers: { id: string; name: string }[] }

const ACTION = {
  complete: { label: "Paid, will be completed", tone: "ok" },
  cancel: { label: "Never sent or billed, will be cancelled", tone: "neutral" },
  review: { label: "Unpaid with food sent: settle it", tone: "warn" },
} as const;

/** Close what yesterday left open: paid orders nobody completed, empty orders, and a cash drawer left open. */
export default function CloseDayPage() {
  const { me } = useMe();
  const { data, loading, reload } = useApi<DayClose>("/day-close");
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const cur = me?.restaurant?.currency ?? "INR";
  const orders = data?.orders ?? [];
  const complete = orders.filter((o) => o.action === "complete");
  const cancel = orders.filter((o) => o.action === "cancel");
  const review = orders.filter((o) => o.action === "review");

  async function close() {
    if (!data) return;
    setBusy(true);
    try {
      const r = await api<{ completed: number; cancelled: number }>("/day-close", { method: "POST", body: { branchId: data.branchId, complete: complete.map((o) => o.id), cancel: cancel.map((o) => o.id) } });
      toast(`${r.completed} completed, ${r.cancelled} cancelled`);
      await reload();
    } catch (e) {
      toast((e as Error).message, "bad");
    } finally {
      setBusy(false);
    }
  }

  const clean = data && orders.length === 0 && data.registers.length === 0;
  return (
    <div>
      <PageHeader title="Close the day" description="Orders and cash drawers left open from before today. Closing them keeps the Orders screen, the tables and today's reports right."
        actions={complete.length + cancel.length > 0 && <Button variant="primary" busy={busy} onClick={() => void close()}>Close {complete.length + cancel.length} order{complete.length + cancel.length === 1 ? "" : "s"}</Button>} />
      {clean ? (
        <Empty title="Nothing left open">Every order and cash drawer from before today is closed.</Empty>
      ) : (
        <div className="space-y-5">
          {data && data.registers.length > 0 && (
            <Banner tone="warn">
              {data.registers.length === 1 ? `Register session Z ${data.registers[0].name} is still open from before today.` : `${data.registers.length} register sessions are still open from before today.`}{" "}
              {me && can(me, "cash.manage") && has(me, "cash_register") ? <Link href="/app/register" className="font-medium underline underline-offset-2">Count the cash and close it</Link> : "Ask a manager to count the cash and close it."}
            </Banner>
          )}
          {review.length > 0 && <Banner>{review.length === 1 ? "One order has" : `${review.length} orders have`} food sent to the kitchen but no full payment. Open each one to take the payment, or ask a manager to cancel it.</Banner>}
          <Card flush>
            <div className="overflow-x-auto">
              <table className="data-table in-card">
                <thead><tr><th>Order</th><th>Opened</th><th>Table or type</th><th>Status</th><th className="r">Total</th><th>On closing</th></tr></thead>
                <tbody>
                  {loading && !data ? <SkeletonRows cols={6} rows={3} /> : orders.map((o) => (
                    <tr key={o.id}>
                      <td><Link href={`/app/orders/${o.id}`} className="font-medium text-heading hover:underline">#{o.number}</Link>{o.billNo && <span className="ml-2 text-[12px] text-muted">{o.billNo}</span>}</td>
                      <td className="text-muted">{dateTime(o.createdAt)}</td>
                      <td className="text-muted">{o.table ?? (o.type === "takeaway" ? "Takeaway" : o.type === "delivery" ? "Delivery" : "Counter")}</td>
                      <td className="text-muted capitalize">{o.status}, {o.paymentStatus}</td>
                      <td className="r tabular-nums">{money(o.total, cur)}</td>
                      <td><Badge tone={ACTION[o.action].tone}>{ACTION[o.action].label}</Badge></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
