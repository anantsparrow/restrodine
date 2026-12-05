"use client";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { Banner, Button, Card, Skeleton } from "@/components/ui";
import { api, useApi } from "@/lib/client";
import { CYCLE_LABEL, money } from "@/lib/format";

interface Sim { amount: number; currency: string; status: string; cycle: string; plan: string; restaurant: string }

/** Stands in for Stripe or Razorpay when no keys are set, so the whole flow can be tried locally. Never served in production. */
export default function SimulatorPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { data, error } = useApi<Sim>(`/billing/simulator/${id}`);
  const [busy, setBusy] = useState<string | null>(null);

  async function finish(outcome: "paid" | "failed") {
    setBusy(outcome);
    await api(`/billing/simulator/${id}`, { method: "POST", body: { outcome } }).catch(() => null);
    router.replace(outcome === "paid" ? `/app/billing?payment=${id}` : "/app/billing?canceled=1");
  }

  return (
    <div className="mx-auto max-w-[440px] pt-6">
      <Banner tone="warn">Test payment. No money moves. This page only exists outside production.</Banner>
      <Card className="mt-4">
        {error ? <p className="text-sm text-bad">{error.message}</p> : !data ? <Skeleton className="h-24 w-full" /> : (
          <>
            <p className="text-[13px] text-muted">{data.restaurant}</p>
            <p className="mt-1 text-base font-semibold text-heading">{data.plan} · {CYCLE_LABEL[data.cycle]}</p>
            <p className="num mt-4 text-[30px] font-bold tracking-[-0.02em] text-heading">{money(data.amount, data.currency, { exact: true })}</p>
            {data.status !== "pending" ? (
              <p className="mt-4 text-sm text-muted">This payment is already {data.status}.</p>
            ) : (
              <div className="mt-6 flex gap-2">
                <Button variant="primary" className="flex-1" busy={busy === "paid"} disabled={!!busy} onClick={() => finish("paid")}>Pay</Button>
                <Button className="flex-1" busy={busy === "failed"} disabled={!!busy} onClick={() => finish("failed")}>Decline</Button>
              </div>
            )}
          </>
        )}
      </Card>
    </div>
  );
}
