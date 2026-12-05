import type { Metadata } from "next";
import Link from "next/link";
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
      <section aria-label="Included with every plan" className="mt-16 grid gap-8 border-t border-line pt-10 md:grid-cols-3">
        {[
          ["No setup fee", "Pay for the plan and nothing else. No installation charge, no hardware you have to buy from us."],
          ["We move you over for free", "Send us your current menu and customer list, from another POS or a spreadsheet, and we load them for you."],
          ["Help from a person", "Email us and someone who knows the product replies, usually within one working day."],
        ].map(([t, d]) => (
          <div key={t}>
            <h2 className="text-[15px] font-semibold text-heading">{t}</h2>
            <p className="mt-1.5 text-sm leading-6 text-muted">{d}</p>
          </div>
        ))}
      </section>
      <p className="mt-10 text-sm text-muted">Using another system today? <Link href="/switch" className="font-medium text-brand hover:underline">See how switching works</Link>.</p>
    </div>
  );
}
