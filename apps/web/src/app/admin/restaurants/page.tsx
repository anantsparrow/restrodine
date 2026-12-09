"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Badge, Button, Card, Empty, Input, PageHeader, Select, SkeletonRows } from "@/components/ui";
import { useApi } from "@/lib/client";
import { date, STATUS } from "@/lib/format";
import { countryName } from "@/lib/regions";
import { CreateRestaurant } from "./create";

interface Row { id: string; name: string; ownerName: string; ownerEmail: string; plan: string; status: string; trialEndsAt: string | null; currentPeriodEnd: string | null; billingCycle: string | null; country: string; createdAt: string }

export default function RestaurantsPage() {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  useEffect(() => {
    const t = setTimeout(() => { setQuery(q); setPage(1); }, 250);
    return () => clearTimeout(t);
  }, [q]);
  const [creating, setCreating] = useState(false);
  const { data, loading, reload } = useApi<{ restaurants: Row[]; hasMore: boolean }>(`/admin/restaurants?q=${encodeURIComponent(query)}&status=${status}&page=${page}`);

  return (
    <div className="max-w-[1200px]">
      <PageHeader title="Restaurants" actions={<Button variant="primary" onClick={() => setCreating(true)}>Create restaurant</Button>} />
      {creating && <CreateRestaurant onClose={() => setCreating(false)} onCreated={() => void reload()} />}
      <div className="mb-4 flex flex-wrap gap-2">
        <Input placeholder="Search by name or owner email" value={q} onChange={(e) => setQ(e.target.value)} className="max-w-[320px]" aria-label="Search" />
        <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="w-44" aria-label="Status">
          <option value="">Every status</option>
          {["trialing", "active", "past_due", "expired", "suspended"].map((s) => <option key={s} value={s}>{STATUS[s].label}</option>)}
        </Select>
      </div>
      <Card flush>
        <div className="overflow-x-auto">
          <table className="data-table in-card">
            <thead><tr><th>Restaurant</th><th>Owner</th><th>Plan</th><th>Status</th><th>Renews or ends</th><th>Country</th><th>Joined</th></tr></thead>
            <tbody>
              {loading && !data ? <SkeletonRows cols={7} /> : data?.restaurants.map((r) => (
                <tr key={r.id} className="is-link" onClick={() => router.push(`/admin/restaurants/${r.id}`)}>
                  <td className="font-medium text-heading">{r.name}</td>
                  <td><div>{r.ownerName}</div><div className="text-[13px] text-muted">{r.ownerEmail}</div></td>
                  <td>{r.plan}</td>
                  <td><Badge tone={STATUS[r.status]?.tone}>{STATUS[r.status]?.label}</Badge></td>
                  <td className="text-muted">{r.status === "trialing" ? date(r.trialEndsAt) : date(r.currentPeriodEnd)}</td>
                  <td className="text-muted">{countryName(r.country)}</td>
                  <td className="text-muted">{date(r.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data && data.restaurants.length === 0 && <div className="px-5"><Empty title="No restaurants match">Try another search or status.</Empty></div>}
      </Card>
      {data && (page > 1 || data.hasMore) && (
        <div className="mt-4 flex justify-end gap-2">
          <Button size="sm" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</Button>
          <Button size="sm" disabled={!data.hasMore} onClick={() => setPage(page + 1)}>Next</Button>
        </div>
      )}
    </div>
  );
}
