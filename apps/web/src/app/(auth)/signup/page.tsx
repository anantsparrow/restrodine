"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { AuthCard } from "@/components/auth-card";
import { Banner, Button, Field, Input, Select } from "@/components/ui";
import { api, useFormError } from "@/lib/client";
import { canonicalZone, COUNTRIES, CURRENCIES, timeZones } from "@/lib/regions";

export default function SignupPage() {
  const router = useRouter();
  const [f, setF] = useState({ name: "", email: "", password: "", restaurantName: "", country: "IN", currency: "INR", timezone: "Asia/Kolkata" });
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const zones = useMemo(() => timeZones(), []);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((v) => ({ ...v, [k]: e.target.value }));

  // Start from the visitor's own time zone and the country it belongs to.
  useEffect(() => {
    const tz = canonicalZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
    const c = COUNTRIES.find((x) => x.tz === tz);
    setF((v) => ({ ...v, timezone: tz || v.timezone, ...(c ? { country: c.code, currency: c.currency } : {}) }));
  }, []);

  function pickCountry(code: string) {
    const c = COUNTRIES.find((x) => x.code === code);
    setF((v) => ({ ...v, country: code, ...(c ? { currency: c.currency, timezone: c.tz } : {}) }));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    err.clear();
    try {
      await api("/auth/signup", { method: "POST", body: f });
      router.replace("/app/onboarding");
    } catch (e) {
      err.set(e);
      setBusy(false);
    }
  }

  return (
    <AuthCard width={480} title="Create your restaurant" description="Start a free trial. No card needed." footer={<>Already have an account? <Link href="/login" className="font-medium text-brand hover:underline">Sign in</Link></>}>
      <form onSubmit={submit} className="space-y-4">
        {err.general && <Banner tone="bad">{err.general}</Banner>}
        <Field id="restaurantName" label="Restaurant or cafe name" error={err.field("restaurantName")}>
          <Input id="restaurantName" required autoFocus value={f.restaurantName} onChange={set("restaurantName")} invalid={!!err.field("restaurantName")} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="country" label="Country" error={err.field("country")}>
            <Select id="country" value={f.country} onChange={(e) => pickCountry(e.target.value)}>
              {COUNTRIES.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
            </Select>
          </Field>
          <Field id="currency" label="Currency" error={err.field("currency")}>
            <Select id="currency" value={f.currency} onChange={set("currency")}>
              {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
            </Select>
          </Field>
        </div>
        <Field id="timezone" label="Time zone" error={err.field("timezone")}>
          <Select id="timezone" value={f.timezone} onChange={set("timezone")}>
            {zones.map((z) => <option key={z}>{z}</option>)}
          </Select>
        </Field>
        <div className="border-t border-line pt-4" />
        <Field id="name" label="Your name" error={err.field("name")}>
          <Input id="name" autoComplete="name" required value={f.name} onChange={set("name")} invalid={!!err.field("name")} />
        </Field>
        <Field id="email" label="Work email" error={err.field("email")}>
          <Input id="email" type="email" autoComplete="email" required value={f.email} onChange={set("email")} invalid={!!err.field("email")} />
        </Field>
        <Field id="password" label="Password" hint="At least 8 characters." error={err.field("password")}>
          <Input id="password" type="password" autoComplete="new-password" required minLength={8} value={f.password} onChange={set("password")} invalid={!!err.field("password")} />
        </Field>
        <Button type="submit" variant="primary" size="lg" busy={busy} className="w-full">Create restaurant</Button>
      </form>
    </AuthCard>
  );
}
