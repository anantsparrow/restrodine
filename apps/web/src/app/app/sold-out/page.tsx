"use client";
import { useMemo, useState } from "react";
import { useMe } from "@/components/app-shell";
import { useToast } from "@/components/toast";
import { Card, Empty, Input, PageHeader, Select, SkeletonRows, Switch } from "@/components/ui";
import { api, useApi } from "@/lib/client";
import { useLive } from "@/lib/orders";

interface Board { branchId: string; branches: { id: string; name: string }[]; categories: { id: string; name: string; items: { id: string; name: string; diet: string | null; available: boolean; code: string | null }[] }[] }

/** The quick switch for what's run out: the kitchen, the counter and waiters can all use it mid-service. */
export default function SoldOutPage() {
  const { me } = useMe();
  const [branch, setBranch] = useState("");
  const { data, loading, reload } = useApi<Board>(`/sold-out${branch ? `?branchId=${branch}` : ""}`);
  const branches = data?.branches ?? [];
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const toast = useToast();
  useLive(() => void reload());

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (data?.categories ?? []).map((c) => ({ ...c, items: c.items.filter((i) => !t || i.name.toLowerCase().includes(t) || i.code?.toLowerCase() === t) })).filter((c) => c.items.length);
  }, [data, q]);
  const out = (data?.categories ?? []).flatMap((c) => c.items).filter((i) => !i.available);

  async function toggle(id: string, name: string, soldOut: boolean) {
    setBusy(id);
    try {
      await api(`/menu/items/${id}/sold-out`, { method: "POST", body: { soldOut, branchId: data?.branchId || undefined } });
      toast(soldOut ? `${name} is sold out` : `${name} is back on`);
      await reload();
    } catch (e) {
      toast((e as Error).message, "bad");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <PageHeader title="Sold out" description={out.length ? `${out.length} dish${out.length === 1 ? "" : "es"} off right now. Guests, the POS and waiters can't order them.` : "Switch a dish off the moment it runs out. Guests, the POS and waiters stop seeing it as orderable."}
        actions={branches.length > 1 && (
          <Select aria-label="Branch" value={branch || data?.branchId || ""} onChange={(e) => setBranch(e.target.value)} className="w-48">
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        )} />
      <div className="mb-4 max-w-sm"><Input type="search" placeholder="Find a dish" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a dish" /></div>
      {loading && !data ? <Card flush><table className="data-table in-card"><tbody><SkeletonRows cols={2} rows={6} /></tbody></table></Card>
        : shown.length === 0 ? <Empty title={q ? "No dish matches" : "No dishes on the menu"}>{q ? "Try another name or code." : me && "Add dishes in Menu first."}</Empty>
        : (
          <div className="grid items-start gap-5 lg:grid-cols-2 2xl:grid-cols-3">
            {shown.map((c) => (
              <Card key={c.id} title={c.name} flush>
                <ul className="divide-y divide-line">
                  {c.items.map((i) => (
                    <li key={i.id} className="flex min-h-12 items-center justify-between gap-3 px-5 py-2">
                      <span className={`text-sm ${i.available ? "text-heading" : "text-muted line-through decoration-line-strong"}`}>{i.name}</span>
                      <span className="flex items-center gap-3">
                        {!i.available && <span className="text-[12px] font-medium text-bad">Sold out</span>}
                        <Switch label={`${i.name} available`} checked={i.available} disabled={busy === i.id} onChange={(v) => void toggle(i.id, i.name, !v)} />
                      </span>
                    </li>
                  ))}
                </ul>
              </Card>
            ))}
          </div>
        )}
    </div>
  );
}
