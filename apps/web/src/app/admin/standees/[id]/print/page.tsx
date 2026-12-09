"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { IconPrint } from "@/components/icons";
import { QR } from "@/components/qr";
import { Button, Segmented, Skeleton } from "@/components/ui";
import { useApi } from "@/lib/client";
import type { StandeeCode } from "@/lib/standees";

/** Label shapes on A4. Sizes are the finished piece; a light dashed edge marks where to cut. */
const SHAPES = {
  s38: { label: "38 mm stickers", w: 38, h: 38, cols: 5, qr: 26, code: 2.6, head: null as string | null },
  s50: { label: "50 mm stickers", w: 50, h: 50, cols: 4, qr: 34, code: 3, head: "Scan for menu" },
  card: { label: "Standee cards 90 × 130 mm", w: 90, h: 130, cols: 2, qr: 62, code: 3.6, head: "Scan for our menu" },
};
type Shape = keyof typeof SHAPES;

export default function PrintBatch() {
  const { id } = useParams<{ id: string }>();
  const { data } = useApi<{ name: string; codes: StandeeCode[] }>(`/admin/standees/batches/${id}/codes`);
  const [shape, setShape] = useState<Shape>("s50");
  const [onlyFree, setOnlyFree] = useState(true);
  const sh = SHAPES[shape];
  const codes = (data?.codes ?? []).filter((c) => !c.disabledAt && (!onlyFree || !c.restaurantId));

  return (
    <div className="mx-auto max-w-[900px] p-6 print:max-w-none print:p-0">
      <style>{`@page { size: A4; margin: 8mm; } @media print { body { background: white; } }`}</style>
      <div className="no-print mb-6 space-y-4">
        <Link href="/admin/standees" className="text-sm text-muted hover:text-heading">← Standees</Link>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold text-heading">{data?.name ?? "…"}</h1>
            <p className="text-sm text-muted">{codes.length} code{codes.length === 1 ? "" : "s"} to print. Print at 100% (no &ldquo;fit to page&rdquo;), or save as PDF for the print shop.</p>
          </div>
          <Button variant="primary" disabled={!codes.length} onClick={() => window.print()}><IconPrint />Print or save PDF</Button>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <Segmented label="Shape" value={shape} onChange={setShape} options={(Object.keys(SHAPES) as Shape[]).map((k) => ({ value: k, label: SHAPES[k].label }))} />
          <label className="flex items-center gap-2 text-sm text-ink"><input type="checkbox" checked={onlyFree} onChange={(e) => setOnlyFree(e.target.checked)} />Only codes not linked yet</label>
        </div>
      </div>

      {!data ? <Skeleton className="h-96" /> : (
        <div className="grid justify-center bg-white" style={{ gridTemplateColumns: `repeat(${sh.cols}, ${sh.w}mm)` }}>
          {codes.map((c) => (
            <div key={c.code} className="flex flex-col items-center justify-center text-center text-black" style={{ width: `${sh.w}mm`, height: `${sh.h}mm`, outline: "0.2mm dashed #c8c8c8", breakInside: "avoid" }}>
              {sh.head && <p className="font-semibold" style={{ fontSize: shape === "card" ? "6mm" : "3.2mm", marginBottom: shape === "card" ? "5mm" : "1.2mm" }}>{sh.head}</p>}
              <QR text={c.link} size={`${sh.qr}mm`} margin={0} />
              <p className="font-mono font-semibold" style={{ fontSize: `${sh.code}mm`, letterSpacing: "0.25em", marginTop: "1.2mm" }}>{c.code}</p>
              {shape === "card" && <p style={{ fontSize: "3mm", marginTop: "6mm", color: "#555" }}>Menu by Restrodine</p>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
