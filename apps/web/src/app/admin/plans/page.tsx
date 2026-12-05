"use client";
import { useState } from "react";
import { IconPlus } from "@/components/icons";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Drawer, Field, Input, Menu, PageHeader, Select, SkeletonRows, Switch, Textarea } from "@/components/ui";
import { api, ApiError, useApi, useFormError } from "@/lib/client";
import { fromMinor, money, toMinor } from "@/lib/format";
import type { Feature, LimitDef, Plan } from "@/lib/types";

interface Data { plans: Plan[]; features: Feature[]; limits: LimitDef[]; currencies: string[] }

export default function PlansPage() {
  const { data, loading, reload } = useApi<Data>("/admin/plans");
  const [editing, setEditing] = useState<Plan | "new" | null>(null);
  const toast = useToast();

  async function archive(p: Plan, action: "archive" | "restore") {
    try {
      await api(`/admin/plans/${p.id}/${action}`, { method: "POST", body: {} });
      toast(action === "archive" ? `${p.name} archived` : `${p.name} restored`);
      void reload();
    } catch (e) {
      toast((e as Error).message, "bad");
    }
  }

  const price = (p: Plan) => [p.priceMonthly != null && `${money(p.priceMonthly, p.currency)} a month`, p.priceYearly != null && `${money(p.priceYearly, p.currency)} a year`].filter(Boolean).join(" · ");

  return (
    <div className="max-w-[1200px]">
      <PageHeader title="Plans" description="What restaurants can buy. Features and limits are checked on every request, so a change applies right away." actions={<Button variant="primary" onClick={() => setEditing("new")}><IconPlus />New plan</Button>} />
      <Card flush>
        <div className="overflow-x-auto">
          <table className="data-table in-card">
            <thead><tr><th>Plan</th><th>Prices</th><th>Trial</th><th className="r">Features</th><th className="r">Restaurants</th><th className="w-10" /></tr></thead>
            <tbody>
              {loading && !data ? <SkeletonRows cols={6} rows={3} /> : data?.plans.map((p) => (
                <tr key={p.id} className={p.archivedAt ? "opacity-60" : "is-link"} onClick={() => !p.archivedAt && setEditing(p)}>
                  <td>
                    <span className="flex items-center gap-2 font-medium text-heading">
                      {p.name}
                      {p.isDefault && <Badge tone="brand">Starting plan</Badge>}
                      {!p.isPublic && !p.archivedAt && <Badge>Hidden</Badge>}
                      {p.archivedAt && <Badge>Archived</Badge>}
                    </span>
                    <span className="text-[13px] text-muted">{p.slug}</span>
                  </td>
                  <td className="num text-muted">{price(p)}</td>
                  <td className="text-muted">{p.trialDays > 0 ? `${p.trialDays} days` : "—"}</td>
                  <td className="r num">{p.features.length}</td>
                  <td className="r num">{p.restaurants ?? 0}</td>
                  <td className="r" onClick={(e) => e.stopPropagation()}>
                    <Menu items={p.archivedAt ? [{ label: "Restore", onSelect: () => void archive(p, "restore") }] : [{ label: "Edit", onSelect: () => setEditing(p) }, { label: "Archive", danger: true, onSelect: () => void archive(p, "archive") }]} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      {editing && data && <PlanEditor plan={editing === "new" ? null : editing} data={data} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void reload(); toast("Plan saved"); }} />}
    </div>
  );
}

function PlanEditor({ plan, data, onClose, onSaved }: { plan: Plan | null; data: Data; onClose: () => void; onSaved: () => void }) {
  const cur0 = plan?.currency ?? "INR";
  const [f, setF] = useState({
    name: plan?.name ?? "",
    slug: plan?.slug ?? "",
    description: plan?.description ?? "",
    currency: cur0,
    monthly: fromMinor(plan?.priceMonthly, cur0),
    yearly: fromMinor(plan?.priceYearly, cur0),
    trialDays: String(plan?.trialDays ?? 0),
    sort: String(plan?.sort ?? 0),
    isPublic: plan?.isPublic ?? true,
    isDefault: plan?.isDefault ?? false,
  });
  const [features, setFeatures] = useState<string[]>(plan?.features ?? []);
  const [limits, setLimits] = useState<Record<string, string>>(Object.fromEntries(data.limits.map((l) => [l.key, plan?.limits[l.key] != null ? String(plan.limits[l.key]) : ""])));
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const groups = [...new Set(data.features.map((x) => x.group))];

  async function save() {
    setBusy(true);
    err.clear();
    const lim: Record<string, number> = {};
    for (const [k, v] of Object.entries(limits)) if (v.trim() !== "") lim[k] = Number(v);
    const body = {
      name: f.name, slug: f.slug || f.name, description: f.description, currency: f.currency,
      priceMonthly: toMinor(f.monthly, f.currency), priceYearly: toMinor(f.yearly, f.currency),
      trialDays: Number(f.trialDays) || 0, sort: Number(f.sort) || 0, isPublic: f.isPublic, isDefault: f.isDefault, features, limits: lim,
    };
    for (const k of ["priceMonthly", "priceYearly"] as const) {
      if (Number.isNaN(body[k])) {
        err.set(new ApiError(400, "invalid_input", "Enter a number, or leave it empty.", k));
        setBusy(false);
        return;
      }
    }
    try {
      await api(plan ? `/admin/plans/${plan.id}` : "/admin/plans", { method: plan ? "PUT" : "POST", body });
      onSaved();
    } catch (e) {
      err.set(e);
      setBusy(false);
    }
  }

  return (
    <Drawer open onClose={onClose} title={plan ? `Edit ${plan.name}` : "New plan"} width={560}>
      <div className="space-y-6">
        {err.general && <Banner tone="bad">{err.general}</Banner>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="name" label="Name" error={err.field("name")}><Input id="name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field id="slug" label="Slug" hint="Used in links. Lowercase." error={err.field("slug")}><Input id="slug" value={f.slug} onChange={(e) => setF({ ...f, slug: e.target.value })} placeholder={f.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")} /></Field>
        </div>
        <Field id="desc" label="Description" hint="One line on the pricing page." error={err.field("description")}><Textarea id="desc" rows={2} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>

        <fieldset>
          <legend className="mb-2 text-[13px] font-semibold text-heading">Prices</legend>
          <p className="mb-3 text-[13px] text-muted">Leave a price empty to not sell that period. Use 0 for a free plan.</p>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field id="currency" label="Currency" error={err.field("currency")}><Select id="currency" value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })}>{data.currencies.map((c) => <option key={c}>{c}</option>)}</Select></Field>
            <Field id="monthly" label="Monthly" error={err.field("priceMonthly")}><Input id="monthly" inputMode="decimal" value={f.monthly} onChange={(e) => setF({ ...f, monthly: e.target.value })} /></Field>
            <Field id="yearly" label="Yearly" error={err.field("priceYearly")}><Input id="yearly" inputMode="decimal" value={f.yearly} onChange={(e) => setF({ ...f, yearly: e.target.value })} /></Field>
          </div>
        </fieldset>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="trial" label="Free trial days" error={err.field("trialDays")}><Input id="trial" inputMode="numeric" value={f.trialDays} onChange={(e) => setF({ ...f, trialDays: e.target.value })} /></Field>
          <Field id="sort" label="Order on pricing page" hint="Lower comes first."><Input id="sort" inputMode="numeric" value={f.sort} onChange={(e) => setF({ ...f, sort: e.target.value })} /></Field>
        </div>
        <div className="space-y-3 rounded-md p-3 ring-1 ring-inset ring-line">
          <label className="flex items-center justify-between gap-4 text-sm"><span><span className="font-medium text-heading">Show on pricing page</span><span className="block text-[13px] text-muted">Hidden plans can still be given to a restaurant by an admin.</span></span><Switch label="Show on pricing page" checked={f.isPublic} onChange={(v) => setF({ ...f, isPublic: v })} /></label>
          <label className="flex items-center justify-between gap-4 text-sm"><span><span className="font-medium text-heading">Starting plan</span><span className="block text-[13px] text-muted">New restaurants start their trial on this plan.</span></span><Switch label="Starting plan" checked={f.isDefault} onChange={(v) => setF({ ...f, isDefault: v })} /></label>
          {err.field("isDefault") && <p className="text-[13px] text-bad">{err.field("isDefault")}</p>}
        </div>

        <fieldset>
          <legend className="mb-2 text-[13px] font-semibold text-heading">Limits</legend>
          <p className="mb-3 text-[13px] text-muted">Leave empty for unlimited.</p>
          {err.field("limits") && <p className="mb-2 text-[13px] text-bad">{err.field("limits")}</p>}
          <div className="grid gap-4 sm:grid-cols-3">
            {data.limits.map((l) => (
              <Field key={l.key} id={`lim-${l.key}`} label={l.label}><Input id={`lim-${l.key}`} inputMode="numeric" placeholder="Unlimited" value={limits[l.key]} onChange={(e) => setLimits({ ...limits, [l.key]: e.target.value.replace(/\D/g, "") })} /></Field>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className="mb-2 text-[13px] font-semibold text-heading">Features <span className="font-normal text-muted">· {features.length} on</span></legend>
          {err.field("features") && <p className="mb-2 text-[13px] text-bad">{err.field("features")}</p>}
          <div className="space-y-4">
            {groups.map((g) => (
              <div key={g}>
                <p className="mb-1.5 text-xs font-medium text-faint">{g}</p>
                <div className="grid gap-1.5 sm:grid-cols-2">
                  {data.features.filter((x) => x.group === g).map((x) => (
                    <label key={x.key} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" className="size-4 accent-[var(--brand)]" checked={features.includes(x.key)} onChange={(e) => setFeatures(e.target.checked ? [...features, x.key] : features.filter((k) => k !== x.key))} />
                      {x.label}
                    </label>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </fieldset>

        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" busy={busy} onClick={save}>{plan ? "Save plan" : "Create plan"}</Button>
        </div>
      </div>
    </Drawer>
  );
}
