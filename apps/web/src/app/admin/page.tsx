"use client";
import Link from "next/link";
import { Badge, Card, PageHeader, Skeleton, StatRow } from "@/components/ui";
import { useApi } from "@/lib/client";
import { ago, money, STATUS } from "@/lib/format";
import type { Payment } from "@/lib/types";

interface AdminRestaurant { id: string; name: string; ownerEmail: string; plan: string; status: string; createdAt: string }
interface Overview {
  total: number;
  byStatus: Record<string, number>;
  mrr: Record<string, number>;
  revenue30d: Record<string, number>;
  signups: { date: string; count: number }[];
  recentRestaurants: AdminRestaurant[];
  recentPayments: Payment[];
}

const sumMoney = (m: Record<string, number>) => {
  const e = Object.entries(m).filter(([, v]) => v > 0);
  return e.length === 0 ? "—" : e.map(([c, v]) => money(v, c)).join(" + ");
};

export default function Overview() {
  const { data } = useApi<Overview>("/admin/overview");
  if (!data) return <div><Skeleton className="h-9 w-48" /><Skeleton className="mt-8 h-20 w-full" /></div>;
  const max = Math.max(1, ...data.signups.map((s) => s.count));
  const signups30 = data.signups.reduce((a, s) => a + s.count, 0);
  return (
    <div>
      <PageHeader title="Overview" description="Every restaurant on the platform." />
      <StatRow items={[
        { label: "Restaurants", value: data.total },
        { label: "Paying", value: data.byStatus.active + data.byStatus.past_due, sub: data.byStatus.past_due > 0 ? <span className="text-warn">{data.byStatus.past_due} past due</span> : undefined },
        { label: "On trial", value: data.byStatus.trialing },
        { label: "Monthly recurring", value: sumMoney(data.mrr), sub: <span className="text-muted">Yearly plans at 1/12</span> },
        { label: "Collected, 30 days", value: sumMoney(data.revenue30d) },
      ]} />

      <Card title="Sign-ups" description={`${signups30} new restaurants in the last 30 days`} className="mt-8">
        <div className="flex h-28 items-end gap-1" role="img" aria-label={`Daily sign-ups for the last 30 days, ${signups30} in total`}>
          {data.signups.map((s) => (
            <div key={s.date} title={`${s.date}: ${s.count}`} className="flex-1 rounded-sm bg-brand/80 hover:bg-brand" style={{ height: `${Math.max(2, (s.count / max) * 100)}%`, opacity: s.count === 0 ? 0.25 : 1 }} />
          ))}
        </div>
        <div className="mt-2 flex justify-between text-xs text-faint"><span>{data.signups[0]?.date}</span><span>Today</span></div>
      </Card>

      <div className="mt-8 grid gap-6 lg:grid-cols-2">
        <Card title="Newest restaurants" actions={<Link href="/admin/restaurants" className="text-[13px] font-medium text-brand hover:underline">All</Link>} flush>
          <table className="data-table in-card">
            <tbody>
              {data.recentRestaurants.map((r) => (
                <tr key={r.id} className="is-link" onClick={() => (window.location.href = `/admin/restaurants/${r.id}`)}>
                  <td><div className="font-medium text-heading">{r.name}</div><div className="text-[13px] text-muted">{r.ownerEmail}</div></td>
                  <td><Badge tone={STATUS[r.status]?.tone}>{STATUS[r.status]?.label}</Badge></td>
                  <td className="r text-muted">{ago(r.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card title="Latest payments" actions={<Link href="/admin/payments" className="text-[13px] font-medium text-brand hover:underline">All</Link>} flush>
          {data.recentPayments.length === 0 ? <p className="px-5 py-8 text-center text-sm text-muted">No payments yet.</p> : (
            <table className="data-table in-card">
              <tbody>
                {data.recentPayments.map((p) => (
                  <tr key={p.id}>
                    <td><div className="font-medium text-heading">{p.restaurantName}</div><div className="text-[13px] text-muted">{p.plan} · {p.gateway}</div></td>
                    <td className="r num">{money(p.amount, p.currency, { exact: true })}</td>
                    <td className="r text-muted">{ago(p.paidAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>
    </div>
  );
}
