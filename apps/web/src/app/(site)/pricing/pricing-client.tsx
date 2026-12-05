"use client";
import Link from "next/link";
import { useState } from "react";
import { CycleSwitch, PlanCards, cyclesOf } from "@/components/plan-cards";
import type { Cycle, Feature, LimitDef, Plan } from "@/lib/types";

export function PricingClient({ plans, features, limits }: { plans: Plan[]; features: Feature[]; limits: LimitDef[] }) {
  const [cycle, setCycle] = useState<Cycle>(cyclesOf(plans)[0] ?? "monthly");
  return (
    <>
      <div className="mb-6 mt-8"><CycleSwitch plans={plans} value={cycle} onChange={setCycle} /></div>
      <PlanCards
        plans={plans}
        features={features}
        limits={limits}
        cycle={cycle}
        action={(p) => (
          <Link href="/signup" className={`inline-flex h-9 w-full items-center justify-center rounded-md text-sm font-medium shadow-control ${p.isDefault ? "bg-brand text-brand-ink hover:bg-brand-hover" : "text-ink ring-1 ring-inset ring-line-strong hover:bg-subtle"}`}>
            {p.isDefault && p.trialDays > 0 ? "Start free trial" : "Get started"}
          </Link>
        )}
      />
      <p className="mt-6 text-[13px] text-muted">New restaurants start on a free trial of the {plans.find((p) => p.isDefault)?.name ?? "starting"} plan and can switch plans at any time.</p>
    </>
  );
}
