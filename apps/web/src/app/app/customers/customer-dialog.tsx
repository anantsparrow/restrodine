"use client";
import { useState } from "react";
import { Banner, Button, Dialog, Field, Input, Switch, Textarea } from "@/components/ui";
import { api, useFormError } from "@/lib/client";
import type { Customer } from "@/lib/customers";

/** Add a customer, or edit one when given. */
export function CustomerDialog({ customer, onClose, onDone }: { customer?: Customer; onClose: () => void; onDone: (id: string) => void }) {
  const [f, setF] = useState({
    name: customer?.name ?? "", phone: customer?.phone ?? "", email: customer?.email ?? "", birthday: customer?.birthday ?? "", anniversary: customer?.anniversary ?? "",
    notes: customer?.notes ?? "", tags: customer?.tags.join(", ") ?? "", marketingOk: customer?.marketingOk ?? false,
  });
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  async function go() {
    err.clear();
    setBusy(true);
    try {
      const body = { ...f, tags: f.tags.split(",").map((t) => t.trim()).filter(Boolean) };
      const r = customer ? await api<{ id: string }>(`/customers/${customer.id}`, { method: "PATCH", body }) : await api<{ id: string }>("/customers", { method: "POST", body });
      onDone(r.id);
    } catch (e) {
      err.set(e);
      setBusy(false);
    }
  }
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <Dialog open onClose={onClose} title={customer ? "Edit customer" : "Add customer"} width={520}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={() => void go()}>{customer ? "Save" : "Add customer"}</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="c-name" label="Name" error={err.field("name")}><Input id="c-name" value={f.name} onChange={set("name")} maxLength={80} autoFocus /></Field>
        <Field id="c-phone" label="Phone" hint="With country code if outside your country." error={err.field("phone")}><Input id="c-phone" type="tel" value={f.phone} onChange={set("phone")} /></Field>
        <div className="sm:col-span-2"><Field id="c-email" label="Email" error={err.field("email")}><Input id="c-email" type="email" value={f.email} onChange={set("email")} /></Field></div>
        <Field id="c-bday" label="Birthday" error={err.field("birthday")}><Input id="c-bday" type="date" value={f.birthday} onChange={set("birthday")} /></Field>
        <Field id="c-anniv" label="Anniversary" error={err.field("anniversary")}><Input id="c-anniv" type="date" value={f.anniversary} onChange={set("anniversary")} /></Field>
        <div className="sm:col-span-2"><Field id="c-tags" label="Tags" hint="Separate with commas, like Regular, Corporate." error={err.field("tags")}><Input id="c-tags" value={f.tags} onChange={set("tags")} /></Field></div>
        <div className="sm:col-span-2"><Field id="c-notes" label="Notes for staff" error={err.field("notes")}><Textarea id="c-notes" rows={3} value={f.notes} onChange={set("notes")} maxLength={1000} placeholder="Allergic to peanuts. Prefers a window table." /></Field></div>
        <div className="flex items-center justify-between gap-4 sm:col-span-2">
          <div><p className="text-sm font-medium text-heading">Agreed to offers</p><p className="text-[13px] text-muted">Only message customers who said yes.</p></div>
          <Switch checked={f.marketingOk} onChange={(v) => setF({ ...f, marketingOk: v })} label="Agreed to offers" />
        </div>
      </div>
      {err.general && <div className="mt-4"><Banner tone="bad">{err.general}</Banner></div>}
    </Dialog>
  );
}
