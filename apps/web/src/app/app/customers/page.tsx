"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { can, has, useMe } from "@/components/app-shell";
import { fmtPhone } from "@/components/guests";
import { IconDownload, IconPlus, IconSearch } from "@/components/icons";
import { useToast } from "@/components/toast";
import { Badge, Button, Empty, PageHeader, Select, SkeletonRows } from "@/components/ui";
import { useApi } from "@/lib/client";
import { ago, money } from "@/lib/format";
import type { Customer } from "@/lib/customers";
import { CustomerDialog } from "./customer-dialog";

interface Data { customers: Customer[]; total: number; page: number; more: boolean; tags: string[] }

const SORTS = [{ value: "recent", label: "Last visit" }, { value: "spent", label: "Most spent" }, { value: "visits", label: "Most visits" }, { value: "name", label: "Name" }, { value: "new", label: "Newest" }];

export default function CustomersPage() {
  const { me } = useMe();
  const pointsOn = has(me, "loyalty");
  const cur = me?.restaurant?.currency ?? "INR";
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [sort, setSort] = useState("recent");
  const [tag, setTag] = useState("");
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const toast = useToast();
  useEffect(() => { const t = setTimeout(() => { setDebounced(q); setPage(1); }, 250); return () => clearTimeout(t); }, [q]);
  const { data, reload } = useApi<Data>(`/customers?q=${encodeURIComponent(debounced)}&sort=${sort}&tag=${encodeURIComponent(tag)}&page=${page}`);
  const manage = can(me, "customers.manage");

  return (
    <div>
      <PageHeader title="Customers" description="Everyone who has ordered or booked with a phone number. Orders link to them automatically."
        actions={manage && <>
          <a href="/api/customers/export" download><Button><IconDownload />Export CSV</Button></a>
          <Button variant="primary" onClick={() => setAdding(true)}><IconPlus />Add customer</Button>
        </>} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <label className="flex h-9 w-full max-w-[340px] items-center gap-2 rounded-md bg-bg px-3 shadow-control ring-1 ring-line-strong focus-within:ring-2 focus-within:ring-brand">
          <IconSearch className="text-muted" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, phone or email" aria-label="Search customers" className="h-full w-full bg-transparent text-sm outline-none placeholder:text-faint" />
        </label>
        {data && data.tags.length > 0 && (
          <Select aria-label="Tag" value={tag} onChange={(e) => { setTag(e.target.value); setPage(1); }} className="w-auto min-w-[140px]">
            <option value="">All tags</option>
            {data.tags.map((t) => <option key={t}>{t}</option>)}
          </Select>
        )}
        <Select aria-label="Sort by" value={sort} onChange={(e) => { setSort(e.target.value); setPage(1); }} className="w-auto min-w-[150px]">
          {SORTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </Select>
        {data && <span className="ml-auto text-[13px] text-muted tabular-nums">{data.total.toLocaleString("en-IN")} customer{data.total === 1 ? "" : "s"}</span>}
      </div>

      <div className="overflow-hidden rounded-[10px] bg-bg shadow-card ring-1 ring-line">
        {!data ? <table className="w-full [&_td]:px-5 [&_td]:py-3"><tbody><SkeletonRows cols={6} /></tbody></table> : data.customers.length === 0 ? (
          debounced || tag ? <p className="px-5 py-12 text-center text-sm text-muted">No customers match.</p> : (
            <Empty title="No customers yet">Customers appear here when a guest gives a phone number with an order or booking.</Empty>
          )
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-subtle text-left text-[12px] text-muted">
              <tr><th className="px-5 py-2 font-medium">Name</th><th className="py-2 font-medium">Phone</th><th className="py-2 font-medium">Tags</th><th className="py-2 text-right font-medium">Orders</th><th className="py-2 text-right font-medium">Spent</th>{pointsOn && <th className="py-2 text-right font-medium">Points</th>}<th className="px-5 py-2 text-right font-medium">Last visit</th></tr>
            </thead>
            <tbody className="divide-y divide-line">
              {data.customers.map((c) => (
                <tr key={c.id} className="relative hover:bg-subtle">
                  <td className="px-5 py-2.5"><Link href={`/app/customers/${c.id}`} className="font-medium text-heading after:absolute after:inset-0">{c.name ?? "No name"}</Link>{c.email && <span className="block text-[12px] text-muted">{c.email}</span>}</td>
                  <td className="py-2.5 text-muted tabular-nums">{fmtPhone(c.phone)}</td>
                  <td className="py-2.5"><span className="flex flex-wrap gap-1">{c.tags.map((t) => <Badge key={t}>{t}</Badge>)}</span></td>
                  <td className="py-2.5 text-right tabular-nums">{c.visits}</td>
                  <td className="py-2.5 text-right font-medium text-heading tabular-nums">{money(c.spent, cur)}</td>
                  {pointsOn && <td className="py-2.5 text-right tabular-nums text-muted">{c.points ? c.points.toLocaleString("en-IN") : "—"}</td>}
                  <td className="px-5 py-2.5 text-right text-muted">{c.lastVisit ? ago(c.lastVisit) : "Never"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {data && (data.page > 1 || data.more) && (
        <div className="mt-4 flex items-center justify-end gap-2">
          <Button disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
          <span className="text-[13px] text-muted">Page {page}</span>
          <Button disabled={!data.more} onClick={() => setPage(page + 1)}>Next</Button>
        </div>
      )}
      {adding && <CustomerDialog onClose={() => setAdding(false)} onDone={() => { setAdding(false); toast("Customer added"); void reload(); }} />}
    </div>
  );
}
