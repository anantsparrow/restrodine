"use client";
import { useParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { IconPrint } from "@/components/icons";
import { BillPaper, type BillDoc } from "@/components/bill-paper";
import { Banner, Button, Segmented, Skeleton } from "@/components/ui";
import { api } from "@/lib/client";

/** The guest's bill. Printing gives the order its bill number if it has none yet. */
export default function BillPrint() {
  const { id } = useParams<{ id: string }>();
  const [doc, setDoc] = useState<BillDoc | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [paper, setPaper] = useState<"80" | "a4">("80");
  // Opening this page is one print of the bill (the second onwards says DUPLICATE), so ask once even when React re-runs effects.
  const asked = useRef("");
  useEffect(() => {
    if (asked.current === id) return;
    asked.current = id;
    api<BillDoc>(`/orders/${id}/bill`, { method: "POST" }).then(setDoc, (e) => setErr((e as Error).message));
    setPaper((localStorage.getItem("rd_bill_paper") as "80" | "a4") ?? "80");
  }, [id]);
  useEffect(() => {
    if (!doc) return;
    document.title = `Bill ${doc.bill.billNo ?? ""}`;
    const t = setTimeout(() => window.print(), 400);
    return () => clearTimeout(t);
  }, [doc]);
  if (err) return <Banner tone="bad">{err}</Banner>;
  if (!doc) return <Skeleton className="h-[480px] w-[302px]" />;
  const narrow = paper === "80";
  return (
    <div>
      <style>{narrow ? `@page { size: 80mm auto; margin: 3mm; }` : `@page { size: A4; margin: 14mm; }`}</style>
      <div className="no-print mb-4 flex flex-wrap items-center gap-3">
        <Button variant="primary" onClick={() => window.print()}><IconPrint />Print bill</Button>
        <Segmented label="Paper" value={paper} onChange={(v) => { setPaper(v); localStorage.setItem("rd_bill_paper", v); }} options={[{ value: "80", label: "80 mm receipt" }, { value: "a4", label: "A4" }]} />
      </div>
      <BillPaper doc={doc} narrow={narrow} />
    </div>
  );
}

