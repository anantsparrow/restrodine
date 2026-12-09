"use client";
import Link from "next/link";
import { useState } from "react";
import { useToast } from "@/components/toast";
import { Banner, Button, Dialog, Field, Input, Select, Switch } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import type { Plan } from "@/lib/types";

interface Created { id: string; slug: string; setPasswordLink: string; existingUser: boolean; emailed: boolean }

const inAYear = () => {
  const d = new Date();
  d.setFullYear(d.getFullYear() + 1);
  return d.toISOString().slice(0, 10);
};

/** Make a restaurant and its owner by hand, for accounts sold directly (like the hidden Digital menu plan). */
export function CreateRestaurant({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const { data } = useApi<{ plans: (Plan & { archivedAt: string | null })[] }>("/admin/plans");
  const plans = (data?.plans ?? []).filter((p) => !p.archivedAt);
  const [f, setF] = useState({ restaurantName: "", ownerName: "", email: "", phone: "", planId: "", paidUntil: inAYear(), sendEmail: true });
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Created | null>(null);
  const err = useFormError();
  const toast = useToast();
  const planId = f.planId || plans.find((p) => p.slug === "digital-menu")?.id || plans[0]?.id || "";
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF({ ...f, [k]: v });

  async function save() {
    err.clear();
    setBusy(true);
    try {
      setDone(await api<Created>("/admin/restaurants", { method: "POST", body: { ...f, planId } }));
      onCreated();
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast("Copied");
    } catch {
      toast("Couldn't copy. Select the text and copy it.");
    }
  }

  if (done) {
    const menu = `${window.location.origin}/r/${done.slug}`;
    const message = done.setPasswordLink
      ? `Your Restrodine account for ${f.restaurantName} is ready.\nChoose your password here (works for 7 days): ${done.setPasswordLink}\nThen sign in with ${f.email}.\nYour menu: ${menu}`
      : `${f.restaurantName} is added to your Restrodine account (${f.email}). Sign in as usual.\nYour menu: ${menu}`;
    return (
      <Dialog open onClose={onClose} title="Restaurant created" width={560}
        footer={<><Button onClick={onClose}>Close</Button><Link href={`/admin/restaurants/${done.id}`}><Button variant="primary">Set up its menu</Button></Link></>}>
        <div className="space-y-4">
          <Banner tone="ok">{done.existingUser ? "This email already had a login, so the restaurant was added to it." : done.emailed ? "The owner was emailed a link to choose their password." : "No email was sent. Send the owner the message below."}</Banner>
          <Field id="cr-msg" label="Message for the owner (WhatsApp or SMS)">
            <textarea id="cr-msg" readOnly rows={5} value={message} className="w-full rounded-md bg-subtle p-3 font-mono text-[12px] text-ink ring-1 ring-line" onFocus={(e) => e.currentTarget.select()} />
          </Field>
          <Button onClick={() => void copy(message)}>Copy message</Button>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog open onClose={onClose} title="Create restaurant" width={560}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} disabled={!planId} onClick={() => void save()}>Create</Button></>}>
      <div className="space-y-4">
        {err.general && <Banner tone="bad">{err.general}</Banner>}
        <Field id="cr-name" label="Restaurant name" error={err.field("restaurantName")}><Input id="cr-name" autoFocus value={f.restaurantName} onChange={(e) => set("restaurantName", e.target.value)} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="cr-owner" label="Owner's name" error={err.field("ownerName")}><Input id="cr-owner" value={f.ownerName} onChange={(e) => set("ownerName", e.target.value)} /></Field>
          <Field id="cr-phone" label="Phone" hint="Optional" error={err.field("phone")}><Input id="cr-phone" type="tel" value={f.phone} onChange={(e) => set("phone", e.target.value)} /></Field>
        </div>
        <Field id="cr-email" label="Owner's email" hint="They sign in with this." error={err.field("email")}><Input id="cr-email" type="email" value={f.email} onChange={(e) => set("email", e.target.value)} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="cr-plan" label="Plan" error={err.field("planId")}>
            <Select id="cr-plan" value={planId} onChange={(e) => set("planId", e.target.value)}>
              {plans.map((p) => <option key={p.id} value={p.id}>{p.name}{p.isPublic ? "" : " (hidden)"}</option>)}
            </Select>
          </Field>
          <Field id="cr-until" label="Paid until" error={err.field("paidUntil")}><Input id="cr-until" type="date" value={f.paidUntil} onChange={(e) => set("paidUntil", e.target.value)} /></Field>
        </div>
        <label className="flex items-center justify-between gap-3 text-sm text-ink">
          Email the owner a link to choose their password
          <Switch checked={f.sendEmail} onChange={(v) => set("sendEmail", v)} label="Email the owner" />
        </label>
      </div>
    </Dialog>
  );
}
