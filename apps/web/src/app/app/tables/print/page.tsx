"use client";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useMe } from "@/components/app-shell";
import { IconPrint } from "@/components/icons";
import { QR } from "@/components/qr";
import { Button, Segmented, Skeleton } from "@/components/ui";
import { useApi } from "@/lib/client";
import { tableLink } from "@/lib/qr";
import { useQrLinks } from "@/lib/qr-links";
import type { TablesData } from "@/lib/tables";

/** A sheet of table cards to print, cut and stand on tables. */
function Sheet() {
  const sp = useSearchParams();
  const branch = sp.get("branchId") ?? "";
  const area = sp.get("area");
  const { me } = useMe();
  const { data } = useApi<TablesData>(`/tables${branch ? `?branchId=${branch}` : ""}`);
  const { links: qrLinks, error: qrError } = useQrLinks((data?.tables ?? []).map((t) => t.id + t.qrToken).join(","), !!data);
  // Offline the permanent links can't be fetched: fall back to the direct table links.
  const links = qrLinks ?? (qrError && data ? { tables: Object.fromEntries(data.tables.map((t) => [t.id, tableLink(data.slug, t.qrToken, me?.restaurant?.domain)])) as Record<string, string> } : null);
  const [size, setSize] = useState<"4" | "6">("4");
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);
  const tables = (data?.tables ?? []).filter((t) => t.isActive && (!area || (area === "none" ? !t.areaId : t.areaId === area)));
  const name = me?.restaurant?.name ?? "";

  return (
    <div className="max-w-[900px]">
      <div className="no-print mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link href="/app/tables" className="text-[13px] text-muted hover:text-heading">Tables</Link>
          <h1 className="text-xl font-semibold text-heading">Print QR codes</h1>
          <p className="text-[13px] text-muted">{tables.length} table card{tables.length === 1 ? "" : "s"}, {size === "4" ? "4" : "9"} to an A4 page. Cut along the lines. Paused tables are left out.</p>
        </div>
        <div className="flex items-center gap-2">
          <Segmented label="Card size" value={size} onChange={setSize} options={[{ value: "4", label: "Large cards" }, { value: "6", label: "Small cards" }]} />
          <Button variant="primary" disabled={!tables.length || !links} onClick={() => window.print()}><IconPrint />Print</Button>
        </div>
      </div>
      {!data || !origin ? (
        <Skeleton className="h-96" />
      ) : (
        <div className={`grid gap-0 bg-bg ring-1 ring-line print:ring-0 ${size === "4" ? "grid-cols-2" : "grid-cols-3"}`}>
          {tables.map((t) => (
            <div key={t.id} className={`flex break-inside-avoid flex-col items-center justify-center border border-dashed border-line-strong px-4 text-center ${size === "4" ? "py-10" : "py-7"}`}>
              <p className="text-[13px] font-medium tracking-wide text-muted">{name}</p>
              <p className={`mt-1 font-semibold text-heading ${size === "4" ? "text-3xl" : "text-2xl"}`}>{t.name}</p>
              {links?.tables[t.id] && <QR text={links.tables[t.id]} size={size === "4" ? 200 : 150} className="my-4" />}
              <p className="text-sm font-medium text-heading">Scan to see the menu and order</p>
              <p className="mt-0.5 text-[12px] text-muted">Your order comes straight to the kitchen</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function PrintTablesPage() {
  return <Suspense fallback={<Skeleton className="h-96" />}><Sheet /></Suspense>;
}
