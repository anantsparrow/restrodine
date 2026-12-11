"use client";
import { useParams } from "next/navigation";
import { useEffect } from "react";
import { IconPrint } from "@/components/icons";
import { Button, Skeleton } from "@/components/ui";
import { useApi } from "@/lib/client";
import type { Kot } from "@/lib/orders";
import { DEFAULT_KOT_STYLE, KotTicket, type KotStyle } from "@/components/kot-ticket";

/** A kitchen ticket sized for an 80 mm receipt printer, in the restaurant's KOT style, printed from the browser. */
export default function KotPrint() {
  const { id } = useParams<{ id: string }>();
  const { data, error } = useApi<{ kot: Kot; restaurant: string; style?: Partial<KotStyle>; sentBy?: string | null; covers?: number | null }>(`/kots/${id}`);
  useEffect(() => {
    if (data) {
      document.title = `KOT ${data.kot.number}`;
      const t = setTimeout(() => window.print(), 300);
      return () => clearTimeout(t);
    }
  }, [data]);
  if (error) return <p className="text-sm text-bad">{error.message}</p>;
  if (!data) return <Skeleton className="h-96 w-[302px]" />;
  return (
    <div>
      <style>{`@page { size: 80mm auto; margin: 4mm; }`}</style>
      <div className="no-print mb-4 flex items-center gap-3">
        <Button variant="primary" onClick={() => window.print()}><IconPrint />Print ticket</Button>
        <p className="text-[13px] text-muted">Sized for 80 mm receipt paper.</p>
      </div>
      <KotTicket kot={data.kot} style={{ ...DEFAULT_KOT_STYLE, ...data.style }} restaurant={data.restaurant} sentBy={data.sentBy} covers={data.covers} />
    </div>
  );
}
