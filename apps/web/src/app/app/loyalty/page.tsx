"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { can, useMe } from "@/components/app-shell";
import { MoneyInput } from "@/components/billing";
import { fmtPhone } from "@/components/guests";
import { useToast } from "@/components/toast";
import { Banner, Button, Card, Field, Input, PageHeader, Skeleton, StatRow } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { fromMinor, money, toMinor } from "@/lib/format";

interface Settings { enabled: boolean; earnSpend: number; earnPoints: number; pointValue: number; minRedeem: number; maxRedeemBp: number }
interface LoyaltyData {
  settings: Settings;
  stats: { members: number; outstanding: number; liability: number; earned30: number; redeemed30: number };
  top: { id: string; name: string | null; phone: string | null; points: number }[];
}

const n = (v: number) => v.toLocaleString("en-IN");

export default function LoyaltyPage() {
  const { me } = useMe();
  const cur = me?.restaurant?.currency ?? "INR";
  const { data, reload } = useApi<LoyaltyData>("/loyalty");
  const manage = can(me, "settings.manage");
  if (!data) return <div className="space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-24" /><Skeleton className="h-80" /></div>;
  const s = data.stats;
  return (
    <div>
      <PageHeader title="Loyalty points" description={data.settings.enabled ? "Guests earn points on completed orders and spend them on a later bill." : "Points are switched off. Guests don't earn or spend any."} />
      <div className="mb-6">
        <StatRow items={[
          { label: "Guests with points", value: n(s.members) },
          { label: "Points not yet used", value: n(s.outstanding), sub: <>worth {money(s.liability, cur)}</> },
          { label: "Earned, last 30 days", value: n(s.earned30) },
          { label: "Used, last 30 days", value: n(s.redeemed30) },
        ]} />
      </div>
      <div className="grid gap-5 xl:grid-cols-[1.25fr_1fr]">
        <Rules settings={data.settings} cur={cur} manage={manage} onSaved={() => void reload()} />
        <Card flush title="Most points" description="Open a guest to see their history or add points by hand.">
          {data.top.length === 0 ? (
            <p className="px-5 py-10 text-center text-sm text-muted">No guest has points yet. They appear here after their first completed order with points on.</p>
          ) : (
            <table className="data-table in-card">
              <thead><tr><th>Guest</th><th className="r">Points</th><th className="r">Worth</th></tr></thead>
              <tbody>
                {data.top.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <Link href={`/app/customers/${c.id}`} className="font-medium text-heading hover:underline">{c.name || "Guest"}</Link>
                      {c.phone && <span className="block text-[12px] text-muted tabular-nums">{fmtPhone(c.phone)}</span>}
                    </td>
                    <td className="r tabular-nums">{n(c.points)}</td>
                    <td className="r text-muted tabular-nums">{money(c.points * data.settings.pointValue, cur, { exact: true })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>
    </div>
  );
}

function Rules({ settings, cur, manage, onSaved }: { settings: Settings; cur: string; manage: boolean; onSaved: () => void }) {
  const init = () => ({
    enabled: settings.enabled, earnSpend: fromMinor(settings.earnSpend, cur), earnPoints: String(settings.earnPoints), pointValue: fromMinor(settings.pointValue, cur),
    minRedeem: String(settings.minRedeem), maxPct: String(settings.maxRedeemBp / 100),
  });
  const [f, setF] = useState(init);
  useEffect(() => setF(init()), [settings]); // eslint-disable-line react-hooks/exhaustive-deps
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const toast = useToast();
  const set = (k: keyof typeof f, v: string | boolean) => setF({ ...f, [k]: v });

  const spend = toMinor(f.earnSpend, cur), value = toMinor(f.pointValue, cur), pts = Number(f.earnPoints);
  const back = spend && value && pts > 0 && !Number.isNaN(spend) && !Number.isNaN(value) ? (pts * value * 100) / spend : null;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    err.clear();
    const body = { enabled: f.enabled, earnSpend: spend, earnPoints: pts, pointValue: value, minRedeem: Number(f.minRedeem), maxRedeemBp: Math.round(Number(f.maxPct) * 100) };
    if (body.earnSpend == null || Number.isNaN(body.earnSpend) || body.earnSpend <= 0) return err.set({ field: "earnSpend", message: "Enter how much a guest spends to earn points." });
    if (!Number.isInteger(body.earnPoints) || body.earnPoints < 1) return err.set({ field: "earnPoints", message: "Enter a whole number of points." });
    if (body.pointValue == null || Number.isNaN(body.pointValue) || body.pointValue <= 0) return err.set({ field: "pointValue", message: "Enter what one point is worth." });
    if (!Number.isInteger(body.minRedeem) || body.minRedeem < 1) return err.set({ field: "minRedeem", message: "Enter 1 or more." });
    if (Number.isNaN(body.maxRedeemBp)) return err.set({ field: "maxRedeemBp", message: "Enter between 1% and 100%." });
    setBusy(true);
    try {
      await api("/loyalty", { method: "PUT", body });
      toast(f.enabled ? "Loyalty rules saved" : "Loyalty points switched off");
      onSaved();
    } catch (x) { err.set(x); }
    setBusy(false);
  }

  const num = (k: "earnPoints" | "minRedeem" | "maxPct", v: string) => set(k, v.replace(k === "maxPct" ? /[^\d.]/g : /\D/g, ""));
  return (
    <Card title="Rules" description="Points are added when an order is completed, and taken back if the order is refunded.">
      <form onSubmit={save} className="space-y-5">
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" className="mt-0.5 size-4 accent-[var(--color-brand)]" checked={f.enabled} disabled={!manage} onChange={(e) => set("enabled", e.target.checked)} />
          <span><span className="font-medium text-heading">Guests earn and spend points</span><span className="block text-muted">Only guests saved on the order, with a phone number, collect points.</span></span>
        </label>
        <fieldset disabled={!manage} className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="earn-spend" label="For every" hint="Spent on the bill, after discounts." error={err.field("earnSpend")}>
              <MoneyInput id="earn-spend" value={f.earnSpend} onChange={(v) => set("earnSpend", v)} currency={cur} invalid={!!err.field("earnSpend")} />
            </Field>
            <Field id="earn-points" label="Guests earn" hint="Points." error={err.field("earnPoints")}>
              <Input id="earn-points" inputMode="numeric" value={f.earnPoints} onChange={(e) => num("earnPoints", e.target.value)} invalid={!!err.field("earnPoints")} className="tabular-nums" />
            </Field>
            <Field id="point-value" label="Each point is worth" error={err.field("pointValue")}>
              <MoneyInput id="point-value" value={f.pointValue} onChange={(v) => set("pointValue", v)} currency={cur} invalid={!!err.field("pointValue")} />
            </Field>
            <Field id="min-redeem" label="Fewest points used at once" error={err.field("minRedeem")}>
              <Input id="min-redeem" inputMode="numeric" value={f.minRedeem} onChange={(e) => num("minRedeem", e.target.value)} invalid={!!err.field("minRedeem")} className="tabular-nums" />
            </Field>
            <Field id="max-pct" label="Points can pay up to" hint="Percent of a bill. The rest is paid another way." error={err.field("maxRedeemBp")}>
              <div className="relative">
                <Input id="max-pct" inputMode="decimal" value={f.maxPct} onChange={(e) => num("maxPct", e.target.value)} invalid={!!err.field("maxRedeemBp")} className="pr-8 tabular-nums" />
                <span className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-sm text-muted">%</span>
              </div>
            </Field>
          </div>
          {back != null && (
            <p className="rounded-md bg-subtle px-3.5 py-2.5 text-sm text-ink">
              A guest who spends {money(spend!, cur)} gets {n(pts)} point{pts === 1 ? "" : "s"} worth {money(pts * value!, cur, { exact: true })}: {back.toLocaleString("en-IN", { maximumFractionDigits: 2 })}% back.
            </p>
          )}
          {err.general && <Banner tone="bad">{err.general}</Banner>}
          {manage && <div className="flex justify-end"><Button variant="primary" type="submit" busy={busy}>Save rules</Button></div>}
        </fieldset>
        {!manage && <p className="text-sm text-muted">Only staff who can change settings can edit these rules.</p>}
      </form>
    </Card>
  );
}
