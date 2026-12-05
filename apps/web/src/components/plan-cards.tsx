"use client";
import type { ReactNode } from "react";
import { money } from "@/lib/format";
import { priceOf, type Cycle, type Feature, type LimitDef, type Plan } from "@/lib/types";
import { IconCheck } from "./icons";
import { Segmented } from "./ui";

/** Cycles offered by at least one plan, in a fixed order. */
export function cyclesOf(plans: Plan[]): Cycle[] {
  return (["monthly", "yearly"] as Cycle[]).filter((c) => plans.some((p) => priceOf(p, c) != null));
}

export function CycleSwitch({ plans, value, onChange }: { plans: Plan[]; value: Cycle; onChange: (c: Cycle) => void }) {
  const cycles = cyclesOf(plans);
  if (cycles.length < 2) return null;
  const labels: Record<Cycle, string> = { monthly: "Monthly", yearly: "Yearly" };
  return <Segmented label="Billing period" value={value} onChange={onChange} options={cycles.map((c) => ({ value: c, label: labels[c] }))} />;
}

const per: Record<Cycle, string> = { monthly: "a month", yearly: "a year" };

/**
 * Plan columns. Each plan after the first lists only what it adds ("Everything in Growth, plus"),
 * so the difference between plans is what the eye lands on.
 */
export function PlanCards({ plans, features, limits, cycle, action, currentPlanId, showTrial = true, taxRateBp }: {
  /** GST in basis points for this restaurant; unknown (public pricing) shows the India note for INR. */
  taxRateBp?: number;
  plans: Plan[];
  features: Feature[];
  limits: LimitDef[];
  cycle: Cycle;
  action: (p: Plan) => ReactNode;
  currentPlanId?: string;
  showTrial?: boolean;
}) {
  const label = Object.fromEntries(features.map((f) => [f.key, f.label]));
  const soon = new Set(features.filter((f) => f.soon).map((f) => f.key));
  const order = Object.fromEntries(features.map((f, i) => [f.key, i]));
  return (
    <div className={`grid gap-4 ${plans.length >= 3 ? "lg:grid-cols-3" : plans.length === 2 ? "md:grid-cols-2" : ""}`}>
      {plans.map((p, i) => {
        const prev = plans[i - 1];
        const added = p.features.filter((f) => !prev || !prev.features.includes(f)).sort((a, b) => order[a] - order[b]);
        const price = priceOf(p, cycle);
        const monthlyEquivalent = cycle === "yearly" && p.priceYearly != null && p.priceMonthly ? p.priceYearly / 12 : null;
        const current = p.id === currentPlanId;
        return (
          <div key={p.id} className={`flex flex-col rounded-[10px] bg-bg p-6 shadow-card ring-1 ${current ? "ring-2 ring-brand" : "ring-line"}`}>
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-semibold">{p.name}</h3>
              {current ? <span className="text-xs font-medium text-brand">Current plan</span> : showTrial && p.isDefault && p.trialDays > 0 ? <span className="text-xs text-muted">{p.trialDays}-day free trial</span> : null}
            </div>
            <p className="mt-1 min-h-10 text-[13px] text-muted">{p.description}</p>
            <div className="mt-5 min-h-[52px]">
              {price == null ? (
                <p className="text-sm text-muted">Not sold {cycle}</p>
              ) : (
                <>
                  <p className="flex items-baseline gap-1.5">
                    <span className="num text-[30px] font-bold leading-none tracking-[-0.02em] text-heading">{price === 0 ? "Free" : money(price, p.currency)}</span>
                    {price > 0 && <span className="text-[13px] text-muted">{per[cycle]}</span>}
                  </p>
                  {monthlyEquivalent != null && <p className="num mt-1.5 text-[13px] text-muted">{money(Math.round(monthlyEquivalent), p.currency)} a month, billed yearly</p>}
                  {price > 0 && (taxRateBp == null ? p.currency === "INR" : taxRateBp > 0) && <p className="mt-1.5 text-[13px] text-faint">Plus {taxRateBp ? `${taxRateBp / 100}% ` : ""}GST</p>}
                </>
              )}
            </div>
            <div className="mt-5">{action(p)}</div>
            <div className="mt-6 border-t border-line pt-5">
              <ul className="space-y-1.5 text-[13px]">
                {limits.map((l) => (
                  <li key={l.key} className="flex justify-between gap-3">
                    <span className="text-muted">{l.label}</span>
                    <span className="num font-medium text-heading">{p.limits[l.key] != null ? p.limits[l.key].toLocaleString("en-IN") : "Unlimited"}</span>
                  </li>
                ))}
              </ul>
              <p className="mb-2 mt-5 text-[13px] font-medium text-heading">{prev ? `Everything in ${prev.name}, plus` : "Includes"}</p>
              <ul className="space-y-1.5 text-[13px] text-ink">
                {added.map((f) => (
                  <li key={f} className={`flex gap-2 ${soon.has(f) ? "text-muted" : ""}`}><IconCheck className={`mt-0.5 shrink-0 ${soon.has(f) ? "text-faint" : "text-brand"}`} /><span>{label[f] ?? f}{soon.has(f) && <span className="ml-1.5 text-[12px] text-faint">coming soon</span>}</span></li>
                ))}
              </ul>
            </div>
          </div>
        );
      })}
    </div>
  );
}
