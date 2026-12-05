"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { can, useMe } from "@/components/app-shell";
import { useToast } from "@/components/toast";
import { Banner, Button, Card, Field, Input, PageHeader, Select, Skeleton, Textarea } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { COUNTRIES, CURRENCIES, timeZones } from "@/lib/regions";

interface Detail { restaurant: { name: string; email: string | null; phone: string | null; address: string | null; taxId: string | null; country: string; currency: string; timezone: string; currencyLocked?: boolean } }

export default function SettingsPage() {
  const { me } = useMe();
  return (
    <div>
      <PageHeader title="Settings" />
      <div className="grid items-start gap-6 xl:grid-cols-[1.4fr_1fr]">
        {me?.restaurant && can(me, "settings.manage") && <RestaurantForm />}
        <div className="space-y-6">
          <ProfileForm />
          <PasswordForm />
          <Card title="Two-step sign-in" description="A code from your phone after your password.">
            <div className="flex items-center justify-between gap-4">
              <span className="text-sm text-body">{me?.user.twoFactor ? "On" : "Off"}</span>
              <Link href="/security"><Button>{me?.user.twoFactor ? "Manage" : "Set up"}</Button></Link>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}

function RestaurantForm() {
  const { data } = useApi<Detail>("/restaurant");
  const { refreshMe } = useMe();
  const toast = useToast();
  const zones = useMemo(() => timeZones(), []);
  const [f, setF] = useState<Detail["restaurant"] | null>(null);
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  useEffect(() => { if (data) setF(data.restaurant); }, [data]);
  if (!f) return <Card title="Restaurant"><Skeleton className="h-40 w-full" /></Card>;
  const set = (k: keyof Detail["restaurant"]) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    err.clear();
    try {
      await api("/restaurant", { method: "PATCH", body: f });
      await refreshMe();
      toast("Restaurant details saved");
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card title="Restaurant" description="Shown on bills, invoices and your ordering site.">
      <form onSubmit={save} className="space-y-4">
        {err.general && <Banner tone="bad">{err.general}</Banner>}
        <Field id="name" label="Name" error={err.field("name")}><Input id="name" required value={f.name} onChange={set("name")} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="email" label="Contact email" error={err.field("email")}><Input id="email" type="email" value={f.email ?? ""} onChange={set("email")} /></Field>
          <Field id="phone" label="Phone" error={err.field("phone")}><Input id="phone" type="tel" value={f.phone ?? ""} onChange={set("phone")} /></Field>
        </div>
        <Field id="address" label="Address" error={err.field("address")}><Textarea id="address" rows={3} value={f.address ?? ""} onChange={set("address")} /></Field>
        <Field id="taxId" label="Tax number" hint="GSTIN, VAT or TRN. Printed on bills." error={err.field("taxId")}><Input id="taxId" value={f.taxId ?? ""} onChange={set("taxId")} /></Field>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field id="country" label="Country"><Select id="country" value={f.country} onChange={set("country")}>{COUNTRIES.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</Select></Field>
          <Field id="currency" label="Currency" hint={data?.restaurant.currencyLocked ? "Fixed once you've taken orders, since every price and bill is in it." : undefined} error={err.field("currency")}><Select id="currency" value={f.currency} onChange={set("currency")} disabled={data?.restaurant.currencyLocked}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</Select></Field>
          <Field id="timezone" label="Time zone"><Select id="timezone" value={f.timezone} onChange={set("timezone")}>{zones.map((z) => <option key={z}>{z}</option>)}</Select></Field>
        </div>
        <div className="flex justify-end"><Button type="submit" variant="primary" busy={busy}>Save</Button></div>
      </form>
    </Card>
  );
}

function ProfileForm() {
  const { me, refreshMe } = useMe();
  const toast = useToast();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  useEffect(() => { if (me) setName(me.user.name); }, [me]);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    err.clear();
    try {
      await api("/me", { method: "PATCH", body: { name } });
      await refreshMe();
      toast("Profile saved");
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card title="Your profile">
      <form onSubmit={save} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="pname" label="Name" error={err.field("name")}><Input id="pname" required value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field id="pemail" label="Email"><Input id="pemail" value={me?.user.email ?? ""} disabled /></Field>
        </div>
        <div className="flex justify-end"><Button type="submit" busy={busy}>Save</Button></div>
      </form>
    </Card>
  );
}

function PasswordForm() {
  const toast = useToast();
  const [f, setF] = useState({ current: "", new: "" });
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    err.clear();
    try {
      await api("/me/password", { method: "POST", body: f });
      setF({ current: "", new: "" });
      toast("Password changed. Other devices were signed out.");
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card title="Password">
      <form onSubmit={save} className="space-y-4">
        {err.general && <Banner tone="bad">{err.general}</Banner>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="current" label="Current password" error={err.field("current")}><Input id="current" type="password" autoComplete="current-password" required value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></Field>
          <Field id="new" label="New password" hint="At least 8 characters." error={err.field("new")}><Input id="new" type="password" autoComplete="new-password" required minLength={8} value={f.new} onChange={(e) => setF({ ...f, new: e.target.value })} /></Field>
        </div>
        <div className="flex justify-end"><Button type="submit" busy={busy}>Change password</Button></div>
      </form>
    </Card>
  );
}
