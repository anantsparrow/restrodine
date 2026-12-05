"use client";
import { useEffect, useMemo, useState } from "react";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Field, Input, PageHeader, Select, Skeleton, Switch } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { COUNTRIES, timeZones } from "@/lib/regions";

interface Settings { platformName: string; supportEmail: string; defaultCountry: string; defaultCurrency: string; defaultTimezone: string; signupsOpen: boolean; graceDays: number }
interface Data { settings: Settings; gateways: { id: string; label: string }[]; mailLive: boolean; currencies: string[] }

export default function PlatformSettings() {
  const { data } = useApi<Data>("/admin/settings");
  const [f, setF] = useState<Settings | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const err = useFormError();
  const zones = useMemo(() => timeZones(), []);
  useEffect(() => { if (data) setF(data.settings); }, [data]);
  if (!data || !f) return <div className="max-w-[720px]"><Skeleton className="h-9 w-48" /><Skeleton className="mt-8 h-64 w-full" /></div>;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    err.clear();
    try {
      await api("/admin/settings", { method: "PUT", body: f });
      toast("Settings saved");
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }
  const real = data.gateways.filter((g) => g.id !== "simulator");

  return (
    <div className="max-w-[720px]">
      <PageHeader title="Settings" description="Platform-wide settings." />
      <form onSubmit={save} className="space-y-6">
        {err.general && <Banner tone="bad">{err.general}</Banner>}
        <Card title="Platform">
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="pn" label="Platform name" hint="Shown on invoices." error={err.field("platformName")}><Input id="pn" value={f.platformName} onChange={(e) => setF({ ...f, platformName: e.target.value })} /></Field>
              <Field id="se" label="Support email" error={err.field("supportEmail")}><Input id="se" type="email" value={f.supportEmail} onChange={(e) => setF({ ...f, supportEmail: e.target.value })} /></Field>
            </div>
            <label className="flex items-center justify-between gap-4 rounded-md p-3 text-sm ring-1 ring-inset ring-line">
              <span><span className="font-medium text-heading">Open for sign-ups</span><span className="block text-[13px] text-muted">Turn off to stop new restaurants from signing up.</span></span>
              <Switch label="Open for sign-ups" checked={f.signupsOpen} onChange={(v) => setF({ ...f, signupsOpen: v })} />
            </label>
          </div>
        </Card>
        <Card title="New restaurants" description="Defaults on the sign-up form.">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field id="dc" label="Country" error={err.field("defaultCountry")}><Select id="dc" value={f.defaultCountry} onChange={(e) => setF({ ...f, defaultCountry: e.target.value })}>{COUNTRIES.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</Select></Field>
            <Field id="dcur" label="Currency"><Select id="dcur" value={f.defaultCurrency} onChange={(e) => setF({ ...f, defaultCurrency: e.target.value })}>{data.currencies.map((c) => <option key={c}>{c}</option>)}</Select></Field>
            <Field id="dtz" label="Time zone"><Select id="dtz" value={f.defaultTimezone} onChange={(e) => setF({ ...f, defaultTimezone: e.target.value })}>{zones.map((z) => <option key={z}>{z}</option>)}</Select></Field>
          </div>
        </Card>
        <Card title="Subscriptions">
          <Field id="grace" label="Grace days after a plan runs out" hint="The restaurant keeps working, with a warning, for this many days before it is locked to billing." error={err.field("graceDays")}>
            <Input id="grace" inputMode="numeric" className="max-w-[120px]" value={String(f.graceDays)} onChange={(e) => setF({ ...f, graceDays: Number(e.target.value.replace(/\D/g, "")) || 0 })} />
          </Field>
        </Card>
        <div className="flex justify-end"><Button type="submit" variant="primary" busy={busy}>Save settings</Button></div>
      </form>

      <Card title="Connections" description="Set in the server's .env file, so keys never pass through the browser." className="mt-6">
        <dl className="space-y-3 text-sm">
          <div className="flex items-center justify-between"><dt>Payments</dt><dd>{real.length ? <span className="flex gap-1.5">{real.map((g) => <Badge key={g.id} tone="ok">{g.id === "stripe" ? "Stripe" : "Razorpay"}</Badge>)}</span> : <Badge tone="warn">Not set up, simulator only</Badge>}</dd></div>
          <div className="flex items-center justify-between"><dt>Email</dt><dd>{data.mailLive ? <Badge tone="ok">SMTP connected</Badge> : <Badge tone="warn">Not set up, links go to the server log</Badge>}</dd></div>
        </dl>
      </Card>
    </div>
  );
}
