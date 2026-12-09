"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useMe } from "@/components/app-shell";
import { Button, Card, Empty, Input, PageHeader, Skeleton, StatRow } from "@/components/ui";
import { useApi } from "@/lib/client";
import { ago } from "@/lib/format";
import { cleanCode, type StandeeCode } from "@/lib/standees";

interface SalesMe { assigned: number; unused: number; linked: number; linkedThisMonth: number; recent: StandeeCode[] }

export default function SalesHome() {
  const { me } = useMe();
  const { data } = useApi<SalesMe>("/sales/me");
  const [code, setCode] = useState("");
  const router = useRouter();
  const first = me?.user.name.split(" ")[0] ?? "";

  return (
    <div className="max-w-3xl">
      <PageHeader title={`Hi ${first}`} description="Scan a standee with your phone camera, or type the code printed under its QR." />
      <Card>
        <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (cleanCode(code).length === 7) router.push(`/sales/link/${cleanCode(code)}`); }}>
          <Input aria-label="Standee code" placeholder="Code, like K7M2QXP" value={code} onChange={(e) => setCode(cleanCode(e.target.value).slice(0, 7))}
            className="w-48 font-mono tracking-widest" autoCapitalize="characters" autoComplete="off" inputMode="text" />
          <Button type="submit" variant="primary" disabled={cleanCode(code).length !== 7}>Set up</Button>
        </form>
      </Card>

      <div className="mt-6">
        {!data ? <Skeleton className="h-20" /> : (
          <StatRow items={[
            { label: "Unused in your batches", value: data.unused, sub: <span className="text-muted">of {data.assigned}</span> },
            { label: "Linked this month", value: data.linkedThisMonth },
            { label: "Linked in all", value: data.linked },
          ]} />
        )}
      </div>

      <Card title="Your recent standees" flush className="mt-6">
        {!data ? <div className="p-5"><Skeleton className="h-16" /></div> : data.recent.length === 0 ? (
          <div className="px-5"><Empty title="None yet">Standees you link show up here.</Empty></div>
        ) : (
          <ul className="divide-y divide-line">
            {data.recent.map((c) => (
              <li key={c.code}>
                <Link href={`/sales/link/${c.code}`} className="flex items-center justify-between gap-3 px-5 py-3 hover:bg-subtle">
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-heading">{c.restaurantName ?? "Not linked"}{c.tableName ? ` · Table ${c.tableName}` : ""}</span>
                    <span className="block font-mono text-[12px] tracking-widest text-muted">{c.code}</span>
                  </span>
                  <span className="shrink-0 text-right text-[12px] text-muted">{c.linkedAt ? ago(c.linkedAt) : ""}<br />{c.scans} scan{c.scans === 1 ? "" : "s"}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
