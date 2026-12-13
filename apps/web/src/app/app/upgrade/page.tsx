"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { can, takesOrders, useMe } from "@/components/app-shell";
import { IconCheck } from "@/components/icons";
import { Button, Card, PageHeader } from "@/components/ui";
import { useApi } from "@/lib/client";
import { money } from "@/lib/format";
import type { Plan } from "@/lib/types";

/** What each locked sidebar entry is about, so the page opens on the thing they clicked. */
const TOPICS: Record<string, { title: string; text: string }> = {
  pos: { title: "Billing and POS", text: "Take orders at the counter, print bills and KOTs, take cash, card and UPI, and close the day with a Z report." },
  orders: { title: "Ordering from the table", text: "Guests order and pay from the same QR code they scan today. Orders go straight to the kitchen." },
  kitchen: { title: "Kitchen screen and KOTs", text: "Every order reaches the kitchen as a ticket, on paper or on a screen, and staff mark dishes ready." },
  tables: { title: "Tables and the captain app", text: "A live floor plan, a QR code per table, and waiters taking orders on their phones." },
  reports: { title: "Sales reports", text: "Sales by day, dish, staff and payment method, GST returns and Tally export." },
  inventory: { title: "Stock and recipes", text: "Stock that goes down as dishes sell, purchases, waste and low-stock alerts." },
};

const ADDS = [
  "Billing and POS with bill and KOT printing",
  "Guests order and pay from the table QR",
  "Kitchen screen and captain app for waiters",
  "Windows app that keeps billing when the internet drops",
  "Reports, GST returns and Tally export",
  "Customers, coupons, loyalty and reservations",
];

function UpgradeInner() {
  const { me } = useMe();
  const to = useSearchParams().get("to") ?? "";
  const topic = TOPICS[to];
  const { data } = useApi<{ plans: Plan[] }>("/public/plans");
  const { data: config } = useApi<{ supportEmail: string }>("/public/config");
  // The cheapest public plan with billing, per month (a yearly-only plan counts as a twelfth of the year).
  const full = (data?.plans ?? []).filter((p) => p.features.includes("pos"));
  const monthly = (p: Plan) => p.priceMonthly ?? (p.priceYearly != null ? Math.round(p.priceYearly / 12) : null);
  const cheapest = full.map((p) => ({ p, m: monthly(p) })).filter((x) => x.m != null).sort((a, b) => a.m! - b.m!)[0];
  const payer = can(me, "billing.manage");

  if (me?.restaurant && takesOrders(me)) {
    return <Card flush><div className="p-5 text-sm text-muted">Your plan already includes the full software. <Link href="/app" className="font-medium text-brand underline underline-offset-2">Go to Home</Link></div></Card>;
  }

  return (
    <div className="max-w-3xl">
      <PageHeader title={topic ? topic.title : "Unlock full Restrodine"} description={topic ? topic.text : "Your plan has the digital menu. The full software runs the whole restaurant."} />
      <Card flush>
        <div className="p-5 sm:p-6">
          <p className="text-sm font-medium text-heading">The full plan adds</p>
          <ul className="mt-3 grid gap-2.5 sm:grid-cols-2">
            {ADDS.map((a) => (
              <li key={a} className="flex gap-2 text-sm text-ink"><IconCheck className="mt-0.5 shrink-0 text-brand" />{a}</li>
            ))}
          </ul>
          <p className="mt-5 text-sm text-muted">
            Your menu, QR codes and printed standees stay as they are. Nothing to set up again.
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-line pt-5">
            {cheapest && (cheapest.p.priceMonthly == null && cheapest.p.priceYearly != null
              ? <p className="mr-auto text-sm text-muted">From <span className="text-lg font-semibold text-heading">{money(cheapest.p.priceYearly, cheapest.p.currency)}</span> a year</p>
              : <p className="mr-auto text-sm text-muted">From <span className="text-lg font-semibold text-heading">{money(cheapest.m!, cheapest.p.currency)}</span> a month</p>)}
            {payer
              ? <Link href="/app/billing"><Button variant="primary">See plans and upgrade</Button></Link>
              : <p className="text-sm text-muted">Ask the owner to upgrade from Billing.</p>}
            {config?.supportEmail && <a href={`mailto:${config.supportEmail}?subject=${encodeURIComponent(`Upgrade ${me?.restaurant?.name ?? ""} to the full plan`)}`}><Button>Talk to us</Button></a>}
          </div>
        </div>
      </Card>
    </div>
  );
}

export default function UpgradePage() {
  return <Suspense><UpgradeInner /></Suspense>;
}
