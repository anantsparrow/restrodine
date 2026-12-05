"use client";
import { useState } from "react";
import { useMe } from "@/components/app-shell";
import { IconPlus } from "@/components/icons";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Dialog, Empty, Field, Input, Menu, PageHeader, Segmented, SkeletonRows, Switch } from "@/components/ui";
import { api, ApiError, useApi, useFormError } from "@/lib/client";
import { date, fromMinor, money, toMinor } from "@/lib/format";

interface Coupon {
  id: string; code: string; kind: "percent" | "amount"; value: number; maxDiscount: number | null; minOrder: number;
  startsOn: string | null; endsOn: string | null; maxUses: number | null; guests: boolean; active: boolean; used: number; createdAt: string;
}

const pctText = (bp: number) => `${(bp / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}%`;

/** Coupon codes guests type when ordering from their phone, and staff apply at the POS. */
export default function CouponsPage() {
  const { me } = useMe();
  const cur = me?.restaurant?.currency ?? "INR";
  const { data, loading, reload } = useApi<{ coupons: Coupon[] }>("/coupons");
  const [editing, setEditing] = useState<Coupon | "new" | null>(null);
  const toast = useToast();
  const today = new Date().toLocaleDateString("en-CA");

  function describe(c: Coupon) {
    const off = c.kind === "percent" ? `${pctText(c.value)} off${c.maxDiscount ? `, up to ${money(c.maxDiscount, cur)}` : ""}` : `${money(c.value, cur)} off`;
    return c.minOrder > 0 ? `${off} on ${money(c.minOrder, cur)} or more` : off;
  }
  function state(c: Coupon): { label: string; tone: "ok" | "neutral" | "warn" } {
    if (!c.active) return { label: "Off", tone: "neutral" };
    if (c.endsOn && c.endsOn < today) return { label: "Expired", tone: "neutral" };
    if (c.startsOn && c.startsOn > today) return { label: "Scheduled", tone: "warn" };
    if (c.maxUses != null && c.used >= c.maxUses) return { label: "Used up", tone: "neutral" };
    return { label: "Live", tone: "ok" };
  }
  async function remove(c: Coupon) {
    try {
      const r = await api<{ archived: boolean }>(`/coupons/${c.id}`, { method: "DELETE" });
      toast(r.archived ? `${c.code} switched off. It stays because bills used it.` : `${c.code} deleted`);
      void reload();
    } catch (e) {
      toast((e as Error).message, "bad");
    }
  }

  const list = data?.coupons ?? [];
  return (
    <div>
      <PageHeader title="Coupons" description="Codes guests type when they order from their phone, and staff apply at the POS. The saving is worked out on the food, before tax."
        actions={<Button variant="primary" onClick={() => setEditing("new")}><IconPlus />New coupon</Button>} />
      {!loading && list.length === 0 ? (
        <Empty title="No coupons yet" action={<Button onClick={() => setEditing("new")}><IconPlus />New coupon</Button>}>Make a code like WELCOME10 for 10% off a first order, or FLAT50 for {money(5000, cur)} off.</Empty>
      ) : (
        <Card flush>
          <div className="overflow-x-auto">
            <table className="data-table in-card">
              <thead><tr><th>Code</th><th>Saving</th><th>Dates</th><th className="r">Used</th><th>Where</th><th>Status</th><th className="w-10" /></tr></thead>
              <tbody>
                {loading && !data ? <SkeletonRows cols={7} rows={3} /> : list.map((c) => {
                  const st = state(c);
                  return (
                    <tr key={c.id}>
                      <td><button type="button" className="font-mono font-medium text-heading hover:underline" onClick={() => setEditing(c)}>{c.code}</button></td>
                      <td className="text-muted">{describe(c)}</td>
                      <td className="text-muted">{c.startsOn || c.endsOn ? `${c.startsOn ? date(c.startsOn) : "Now"} to ${c.endsOn ? date(c.endsOn) : "no end"}` : "Any day"}</td>
                      <td className="r tabular-nums">{c.used}{c.maxUses != null ? ` of ${c.maxUses}` : ""}</td>
                      <td className="text-muted">{c.guests ? "Phones and POS" : "POS only"}</td>
                      <td><Badge tone={st.tone}>{st.label}</Badge></td>
                      <td className="r"><Menu items={[{ label: "Edit", onSelect: () => setEditing(c) }, { label: c.used > 0 ? "Switch off" : "Delete", danger: true, onSelect: () => void remove(c) }]} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      {editing && <CouponEditor coupon={editing === "new" ? null : editing} currency={cur} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void reload(); toast("Coupon saved"); }} />}
    </div>
  );
}

function CouponEditor({ coupon, currency, onClose, onSaved }: { coupon: Coupon | null; currency: string; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    code: coupon?.code ?? "", kind: coupon?.kind ?? ("percent" as "percent" | "amount"),
    value: coupon ? (coupon.kind === "percent" ? String(coupon.value / 100) : fromMinor(coupon.value, currency)) : "",
    maxDiscount: coupon?.maxDiscount ? fromMinor(coupon.maxDiscount, currency) : "", minOrder: coupon?.minOrder ? fromMinor(coupon.minOrder, currency) : "",
    startsOn: coupon?.startsOn ?? "", endsOn: coupon?.endsOn ?? "", maxUses: coupon?.maxUses ? String(coupon.maxUses) : "",
    guests: coupon?.guests ?? true, active: coupon?.active ?? true,
  });
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF({ ...f, [k]: v });

  async function save(e: React.FormEvent) {
    e.preventDefault();
    err.clear();
    const money = (v: string, field: string, label: string) => {
      if (v.trim() === "") return null;
      const n = toMinor(v, currency);
      if (n === null || Number.isNaN(n)) throw new ApiError(400, "invalid_input", label, field);
      return n;
    };
    let body;
    try {
      const pct = Math.round(Number(f.value) * 100);
      const value = f.kind === "percent" ? (Number.isFinite(pct) && pct > 0 ? pct : NaN) : money(f.value, "value", "Enter the amount off.");
      if (value === null || Number.isNaN(value)) throw new ApiError(400, "invalid_input", f.kind === "percent" ? "Enter a percentage, like 10." : "Enter the amount off.", "value");
      body = {
        code: f.code, kind: f.kind, value, maxDiscount: f.kind === "percent" ? money(f.maxDiscount, "maxDiscount", "Enter the most it can save, or leave it empty.") : null,
        minOrder: money(f.minOrder, "minOrder", "Enter a minimum order, or leave it empty.") ?? 0, startsOn: f.startsOn || null, endsOn: f.endsOn || null,
        maxUses: f.maxUses.trim() ? Number(f.maxUses) : null, guests: f.guests, active: f.active,
      };
    } catch (x) {
      return err.set(x);
    }
    setBusy(true);
    try {
      await api(coupon ? `/coupons/${coupon.id}` : "/coupons", { method: coupon ? "PUT" : "POST", body });
      onSaved();
    } catch (x) {
      err.set(x);
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={onClose} width={520} title={coupon ? `Edit ${coupon.code}` : "New coupon"} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="coupon-form" busy={busy}>Save</Button></>}>
      <form id="coupon-form" onSubmit={save} className="space-y-4">
        {err.general && <Banner tone="bad">{err.general}</Banner>}
        <Field id="c-code" label="Code" hint="What guests type. Letters and numbers, 3 to 20." error={err.field("code")}>
          <Input id="c-code" autoFocus value={f.code} onChange={(e) => set("code", e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ""))} maxLength={20} className="font-mono uppercase" placeholder="WELCOME10" invalid={!!err.field("code")} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="c-kind" label="Saving">
            <Segmented label="Saving" value={f.kind} onChange={(v) => set("kind", v)} options={[{ value: "percent", label: "Percentage" }, { value: "amount", label: "Amount" }]} />
          </Field>
          <Field id="c-value" label={f.kind === "percent" ? "Percent off" : "Amount off"} error={err.field("value")}>
            <Input id="c-value" inputMode="decimal" value={f.value} onChange={(e) => set("value", e.target.value)} placeholder={f.kind === "percent" ? "10" : "50"} invalid={!!err.field("value")} />
          </Field>
          {f.kind === "percent" && (
            <Field id="c-max" label="Most it saves (optional)" error={err.field("maxDiscount")}>
              <Input id="c-max" inputMode="decimal" value={f.maxDiscount} onChange={(e) => set("maxDiscount", e.target.value)} placeholder="No limit" invalid={!!err.field("maxDiscount")} />
            </Field>
          )}
          <Field id="c-min" label="Minimum order (optional)" error={err.field("minOrder")}>
            <Input id="c-min" inputMode="decimal" value={f.minOrder} onChange={(e) => set("minOrder", e.target.value)} placeholder="None" invalid={!!err.field("minOrder")} />
          </Field>
          <Field id="c-start" label="Starts (optional)" error={err.field("startsOn")}><Input id="c-start" type="date" value={f.startsOn} onChange={(e) => set("startsOn", e.target.value)} /></Field>
          <Field id="c-end" label="Ends (optional)" error={err.field("endsOn")}><Input id="c-end" type="date" value={f.endsOn} onChange={(e) => set("endsOn", e.target.value)} invalid={!!err.field("endsOn")} /></Field>
          <Field id="c-uses" label="Times it can be used (optional)" error={err.field("maxUses")}>
            <Input id="c-uses" inputMode="numeric" value={f.maxUses} onChange={(e) => set("maxUses", e.target.value.replace(/\D/g, ""))} placeholder="No limit" invalid={!!err.field("maxUses")} />
          </Field>
        </div>
        <label className="flex items-center justify-between gap-4 rounded-md bg-subtle px-3 py-2.5">
          <span><span className="block text-sm font-medium text-heading">Guests can use it on their phone</span><span className="text-[13px] text-muted">Off: only staff can apply it at the POS.</span></span>
          <Switch checked={f.guests} onChange={(v) => set("guests", v)} label="Guests can use it on their phone" />
        </label>
        <label className="flex items-center justify-between gap-4 rounded-md bg-subtle px-3 py-2.5">
          <span className="text-sm font-medium text-heading">Active</span>
          <Switch checked={f.active} onChange={(v) => set("active", v)} label="Active" />
        </label>
      </form>
    </Dialog>
  );
}
