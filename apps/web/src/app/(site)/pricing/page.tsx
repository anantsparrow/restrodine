import type { Metadata } from "next";
import { getPublicPlans } from "@/lib/server";
import { PricingClient } from "./pricing-client";

export const metadata: Metadata = { title: "Pricing" };

export default async function PricingPage() {
  const data = await getPublicPlans();
  return (
    <div className="mx-auto max-w-[1120px] px-6 py-16">
      <h1 className="text-[36px] font-bold leading-tight tracking-[-0.02em]">Pricing</h1>
      <p className="mt-2 max-w-[560px] text-[15px] text-muted">One price per restaurant, whatever the size of your team. Change or cancel your plan whenever you like.</p>
      {data.plans.length === 0 ? (
        <p className="mt-10 rounded-md bg-subtle px-4 py-3 text-sm text-muted ring-1 ring-inset ring-line">Plans couldn&apos;t be loaded right now. Refresh the page in a moment.</p>
      ) : (
        <PricingClient {...data} />
      )}
    </div>
  );
}
