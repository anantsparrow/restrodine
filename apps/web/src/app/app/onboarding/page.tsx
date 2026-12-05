"use client";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { useMe } from "@/components/app-shell";
import { Banner, Button, Card, Field, Input, Select, Skeleton, Textarea } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { CURRENCIES, timeZones } from "@/lib/regions";

interface Detail { restaurant: { name: string; phone: string | null; address: string | null; taxId: string | null; currency: string; timezone: string; country: string } }

/** Two short steps after sign-up: the restaurant's details, then (optionally) the first teammate. */
export default function Onboarding() {
  const router = useRouter();
  const { refreshMe } = useMe();
  const { data } = useApi<Detail>("/restaurant");
  const [step, setStep] = useState(1);
  const [f, setF] = useState({ name: "", phone: "", address: "", taxId: "", currency: "INR", timezone: "Asia/Kolkata" });
  const [invite, setInvite] = useState({ name: "", email: "" });
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const zones = useMemo(() => timeZones(), []);

  useEffect(() => {
    if (data) {
      const r = data.restaurant;
      setF({ name: r.name, phone: r.phone ?? "", address: r.address ?? "", taxId: r.taxId ?? "", currency: r.currency, timezone: r.timezone });
    }
  }, [data]);

  async function saveDetails(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    err.clear();
    try {
      await api("/restaurant", { method: "PATCH", body: f });
      setStep(2);
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }

  async function sendInvite(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    err.clear();
    try {
      const roles = await api<{ roles: { id: string; name: string }[] }>("/roles");
      const manager = roles.roles.find((r) => r.name === "Manager") ?? roles.roles.find((r) => r.name !== "Owner");
      const res = await api<{ link: string }>("/staff/invites", { method: "POST", body: { ...invite, roleId: manager?.id } });
      setLink(res.link);
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    setBusy(true);
    await api("/restaurant/onboarding", { method: "POST", body: {} }).catch(() => null);
    await refreshMe();
    router.replace("/app");
  }

  return (
    <div className="mx-auto max-w-[560px] pt-4">
      <p className="text-[13px] font-medium text-muted">Step {step} of 2</p>
      <h1 className="mt-1 text-[28px] font-bold leading-9 tracking-[-0.01em]">{step === 1 ? "Tell us about your restaurant" : "Bring in your manager"}</h1>
      <p className="mb-6 mt-1 text-sm text-muted">{step === 1 ? "These appear on bills and your ordering site. You can change them later in Settings." : "Optional. They'll get a link to set up their own login. You can invite everyone else from Staff."}</p>

      {step === 1 && (
        <Card>
          {!data ? (
            <div className="space-y-4"><Skeleton className="h-8 w-full" /><Skeleton className="h-8 w-full" /><Skeleton className="h-16 w-full" /></div>
          ) : (
            <form onSubmit={saveDetails} className="space-y-4">
              {err.general && <Banner tone="bad">{err.general}</Banner>}
              <Field id="name" label="Name" error={err.field("name")}><Input id="name" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field id="phone" label="Phone" error={err.field("phone")}><Input id="phone" type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
                <Field id="taxId" label="Tax number" hint="GSTIN, VAT or TRN, if you have one." error={err.field("taxId")}><Input id="taxId" value={f.taxId} onChange={(e) => setF({ ...f, taxId: e.target.value })} /></Field>
              </div>
              <Field id="address" label="Address" error={err.field("address")}><Textarea id="address" rows={3} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field id="currency" label="Currency"><Select id="currency" value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</Select></Field>
                <Field id="timezone" label="Time zone"><Select id="timezone" value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })}>{zones.map((z) => <option key={z}>{z}</option>)}</Select></Field>
              </div>
              <div className="flex justify-end pt-2"><Button type="submit" variant="primary" busy={busy}>Continue</Button></div>
            </form>
          )}
        </Card>
      )}

      {step === 2 && (
        <Card>
          {link ? (
            <div className="space-y-4">
              <Banner tone="ok">Invite created for {invite.email}.</Banner>
              <Field id="link" label="Invite link" hint="Share it on WhatsApp or by email. It works for 7 days.">
                <Input id="link" readOnly value={link} onFocus={(e) => e.currentTarget.select()} />
              </Field>
              <div className="flex justify-end"><Button variant="primary" busy={busy} onClick={finish}>Go to your restaurant</Button></div>
            </div>
          ) : (
            <form onSubmit={sendInvite} className="space-y-4">
              {err.general && <Banner tone="bad">{err.general}</Banner>}
              <Field id="iname" label="Their name" error={err.field("name")}><Input id="iname" required value={invite.name} onChange={(e) => setInvite({ ...invite, name: e.target.value })} /></Field>
              <Field id="iemail" label="Their email" error={err.field("email")}><Input id="iemail" type="email" required value={invite.email} onChange={(e) => setInvite({ ...invite, email: e.target.value })} /></Field>
              <div className="flex justify-between pt-2">
                <Button type="button" variant="ghost" onClick={finish} disabled={busy}>Skip for now</Button>
                <Button type="submit" variant="primary" busy={busy}>Create invite</Button>
              </div>
            </form>
          )}
        </Card>
      )}
    </div>
  );
}
