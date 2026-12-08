"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { pct } from "@/components/billing";
import { IconPlus } from "@/components/icons";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Dialog, Field, Input, PageHeader, Select, Skeleton, Switch, Textarea } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";

interface Settings {
  pricesIncludeTax: boolean; serviceChargeBp: number; serviceChargeTypes: string[]; serviceChargeTaxable: boolean; roundTotal: boolean;
  billPrefix: string; fyStartMonth: number; billHeader: string; billFooter: string; requireRegister: boolean; upiId: string; payAtTable: boolean; autoClose: boolean; printLogo: boolean;
}
interface Group { id: string; name: string; isDefault: boolean; components: { name: string; rateBp: number }[]; items: number }
interface Data { settings: Settings; taxGroups: Group[]; taxId: string | null; country: string }
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function Row({ title, hint, children }: { title: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return <div className="flex items-center justify-between gap-6 py-3.5 first:pt-0 last:pb-0"><div className="min-w-0"><p className="text-sm font-medium text-heading">{title}</p>{hint && <p className="text-[13px] text-muted">{hint}</p>}</div>{children}</div>;
}

export default function TaxesPage() {
  const { data, reload } = useApi<Data>("/billing-settings");
  const [s, setS] = useState<Settings | null>(null);
  const [taxId, setTaxId] = useState("");
  const [sc, setSc] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Group | "new" | null>(null);
  const err = useFormError();
  const toast = useToast();
  useEffect(() => { if (data) { setS(data.settings); setTaxId(data.taxId ?? ""); setSc(String(data.settings.serviceChargeBp / 100)); } }, [data]);
  if (!data || !s) return <div className="space-y-4"><Skeleton className="h-10 w-48" /><Skeleton className="h-64" /></div>;
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setS({ ...s, [k]: v });
  const india = data.country === "IN";

  async function save() {
    if (!s) return;
    err.clear();
    const n = Number(sc || "0");
    if (Number.isNaN(n) || n < 0 || n > 30) return err.set({ field: "serviceChargeBp", message: "From 0 to 30%." });
    setBusy(true);
    try {
      await api("/billing-settings", { method: "PUT", body: { ...s, serviceChargeBp: Math.round(n * 100), taxId } });
      toast("Saved. New bills use these settings.");
      void reload();
    } catch (e) { err.set(e); } finally { setBusy(false); }
  }
  async function makeDefault(g: Group) {
    try { await api(`/tax-groups/${g.id}/default`, { method: "POST" }); void reload(); } catch (e) { toast((e as Error).message, "bad"); }
  }

  return (
    <div className="pb-24">
      <PageHeader title="Taxes and bills" description="How bills are worked out and what they show. Changes apply to orders from now on; past bills keep their taxes." />
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <Card className="xl:col-span-2" title="Tax groups" description="Each menu item is taxed at one group. Items without a group use the default." actions={<Button size="sm" onClick={() => setEditing("new")}><IconPlus />Add group</Button>} flush>
          <ul className="divide-y divide-line">
            {data.taxGroups.map((g) => (
              <li key={g.id} className="flex items-center gap-4 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm font-medium text-heading">{g.name}{g.isDefault && <Badge tone="brand">Default</Badge>}</p>
                  <p className="text-[13px] text-muted">{g.components.length ? g.components.map((c) => `${c.name} ${pct(c.rateBp)}`).join(" + ") : "No tax"} · {g.items} {g.items === 1 ? "item" : "items"}</p>
                </div>
                {!g.isDefault && <Button size="sm" variant="ghost" onClick={() => void makeDefault(g)}>Make default</Button>}
                <Button size="sm" onClick={() => setEditing(g)}>Edit</Button>
              </li>
            ))}
          </ul>
        </Card>

        <Card title="Working out the bill">
          <div className="divide-y divide-line">
            <Row title="Menu prices include tax" hint={s.pricesIncludeTax ? "On. Tax is taken out of each price, so the guest pays the menu price." : "Off. Tax is added on top of menu prices."}>
              <Switch checked={s.pricesIncludeTax} onChange={(v) => set("pricesIncludeTax", v)} label="Menu prices include tax" />
            </Row>
            <Row title="Round the total" hint="To a whole amount, shown as a round-off line.">
              <Switch checked={s.roundTotal} onChange={(v) => set("roundTotal", v)} label="Round the total" />
            </Row>
            <div className="py-3.5">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field id="sc" label="Service charge" error={err.field("serviceChargeBp")} hint="0 for none.">
                  <div className="relative"><Input id="sc" inputMode="decimal" value={sc} onChange={(e) => setSc(e.target.value)} className="pr-8 tabular-nums" /><span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-muted">%</span></div>
                </Field>
                <fieldset>
                  <legend className="mb-1.5 text-[13px] font-semibold text-heading">Charged on</legend>
                  <div className="flex flex-wrap gap-3 pt-1.5 text-sm">
                    {[["dine_in", "Dine-in"], ["takeaway", "Takeaway"], ["delivery", "Delivery"]].map(([k, l]) => (
                      <label key={k} className="flex items-center gap-1.5"><input type="checkbox" className="accent-[var(--color-brand)]" checked={s.serviceChargeTypes.includes(k)} onChange={(e) => set("serviceChargeTypes", e.target.checked ? [...s.serviceChargeTypes, k] : s.serviceChargeTypes.filter((x) => x !== k))} />{l}</label>
                    ))}
                  </div>
                </fieldset>
              </div>
            </div>
            <Row title="Tax the service charge" hint="At the default group's rates.">
              <Switch checked={s.serviceChargeTaxable} onChange={(v) => set("serviceChargeTaxable", v)} label="Tax the service charge" />
            </Row>
            <Row title="Cash needs an open register" hint="Staff can't take cash until the register is opened with a float.">
              <Switch checked={s.requireRegister} onChange={(v) => set("requireRegister", v)} label="Cash needs an open register" />
            </Row>
            <Row title="Pay at the table" hint={`Bills print a QR code. Guests scan it to see the bill on their phone, pay it${india ? " by UPI or" : ""} online, and rate their visit.`}>
              <Switch checked={s.payAtTable} onChange={(v) => set("payAtTable", v)} label="Pay at the table" />
            </Row>
            <Row title="Close tables paid online" hint="When a guest pays the whole bill online after the food is out, the order closes and the table frees up.">
              <Switch checked={s.autoClose} onChange={(v) => set("autoClose", v)} label="Close tables paid online" />
            </Row>
          </div>
        </Card>

        <Card title="On the printed bill">
          <div className="mb-4 border-b border-line pb-4">
            <Row title="Print logo on bills" hint={<>Your logo from <Link href="/app/settings" className="text-brand hover:underline">Settings</Link>, above the restaurant name. Thermal printers print it in black and white.</>}>
              <Switch checked={s.printLogo} onChange={(v) => set("printLogo", v)} label="Print logo on bills" />
            </Row>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="taxid" label={india ? "GSTIN" : "Tax registration number"} error={err.field("taxId")} hint={india ? "With a GSTIN, bills print as Tax Invoice." : "VAT or sales tax number, if you have one."}>
              <Input id="taxid" value={taxId} onChange={(e) => setTaxId(e.target.value.toUpperCase())} maxLength={30} className="font-mono" />
            </Field>
            <Field id="fy" label="Financial year starts in" hint="Bill numbers restart each year.">
              <Select id="fy" value={s.fyStartMonth} onChange={(e) => set("fyStartMonth", Number(e.target.value))}>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</Select>
            </Field>
            <Field id="prefix" label="Bill number prefix" error={err.field("billPrefix")} hint={`Bills look like ${s.billPrefix}${s.fyStartMonth === 1 ? "2026" : "26-27"}/00042.`}>
              <Input id="prefix" value={s.billPrefix} onChange={(e) => set("billPrefix", e.target.value.replace(/[\s/]/g, ""))} maxLength={12} placeholder="SR-" />
            </Field>
            {india ? (
              <Field id="upi" label="UPI ID" error={err.field("upiId")} hint="Shown as a QR with the amount on the customer display.">
                <Input id="upi" value={s.upiId} onChange={(e) => set("upiId", e.target.value.trim())} maxLength={100} placeholder="spiceroute@okaxis" className="font-mono" />
              </Field>
            ) : <div />}
            <Field id="hdr" label="Header" hint="Under your address, like FSSAI licence number."><Textarea id="hdr" rows={2} value={s.billHeader} onChange={(e) => set("billHeader", e.target.value)} maxLength={300} /></Field>
            <Field id="ftr" label="Footer"><Textarea id="ftr" rows={2} value={s.billFooter} onChange={(e) => set("billFooter", e.target.value)} maxLength={300} /></Field>
          </div>
        </Card>
        {err.general && <div className="xl:col-span-2"><Banner tone="bad">{err.general}</Banner></div>}
      </div>

      <div className="no-print fixed inset-x-0 bottom-0 z-10 border-t border-line bg-bg/95 backdrop-blur lg:left-[var(--sidebar,0px)]">
        <div className="flex justify-end gap-2 px-6 py-3 lg:px-8">
          <Button onClick={() => void reload()}>Discard changes</Button>
          <Button variant="primary" busy={busy} onClick={() => void save()}>Save</Button>
        </div>
      </div>
      {editing && <GroupDialog group={editing === "new" ? null : editing} india={india} onClose={() => setEditing(null)} onDone={() => { setEditing(null); void reload(); }} />}
    </div>
  );
}

function GroupDialog({ group, india, onClose, onDone }: { group: Group | null; india: boolean; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(group?.name ?? "");
  const [rows, setRows] = useState<{ name: string; rate: string }[]>(group?.components.map((c) => ({ name: c.name, rate: String(c.rateBp / 100) })) ?? (india ? [{ name: "CGST", rate: "" }, { name: "SGST", rate: "" }] : [{ name: "VAT", rate: "" }]));
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const err = useFormError();
  const total = rows.reduce((s, r) => s + (Number(r.rate) || 0), 0);
  async function go() {
    err.clear();
    const components = rows.filter((r) => r.name.trim() || r.rate).map((r) => ({ name: r.name.trim(), rateBp: Math.round(Number(r.rate) * 100) }));
    if (components.some((c) => Number.isNaN(c.rateBp))) return err.set({ field: "components", message: "Rates must be numbers." });
    setBusy(true);
    try {
      await api(group ? `/tax-groups/${group.id}` : "/tax-groups", { method: group ? "PATCH" : "POST", body: { name, components } });
      onDone();
    } catch (e) { err.set(e); setBusy(false); }
  }
  async function remove() {
    try { await api(`/tax-groups/${group!.id}`, { method: "DELETE" }); onDone(); } catch (e) { err.set(e); }
  }
  return (
    <Dialog open onClose={onClose} title={group ? `Edit ${group.name}` : "New tax group"} width={480} footer={<>
      {group && !group.isDefault && <Button variant="ghost" className="mr-auto text-bad" onClick={() => (confirmDelete ? void remove() : setConfirmDelete(true))}>{confirmDelete ? `Delete, move ${group.items} items to default` : "Delete group"}</Button>}
      <Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={() => void go()}>Save</Button>
    </>}>
      <div className="space-y-4">
        <Field id="tg-name" label="Name" error={err.field("name")}><Input id="tg-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={india ? "GST 5%" : "VAT 20%"} autoFocus maxLength={40} /></Field>
        <fieldset>
          <legend className="mb-1.5 text-[13px] font-semibold text-heading">Taxes in this group</legend>
          <div className="space-y-2">
            {rows.map((r, i) => (
              <div key={i} className="flex gap-2">
                <Input aria-label="Tax name" value={r.name} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} placeholder="CGST" maxLength={20} />
                <div className="relative w-32 shrink-0"><Input aria-label="Rate" inputMode="decimal" value={r.rate} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, rate: e.target.value } : x)))} className="pr-7 tabular-nums" /><span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-muted">%</span></div>
                <Button variant="ghost" aria-label="Remove tax" onClick={() => setRows(rows.filter((_, j) => j !== i))}>Remove</Button>
              </div>
            ))}
          </div>
          {rows.length < 5 && <Button size="sm" variant="ghost" className="mt-2" onClick={() => setRows([...rows, { name: "", rate: "" }])}><IconPlus />Add a tax</Button>}
          <p className="mt-2 text-[13px] text-muted">{rows.length ? `Adds up to ${total.toLocaleString("en-IN", { maximumFractionDigits: 2 })}%.` : "No taxes: items in this group are not taxed."} Changes apply to new orders only.</p>
          {err.field("components") && <p className="mt-1 text-[13px] text-bad">{err.field("components")}</p>}
        </fieldset>
        {err.general && <Banner tone="bad">{err.general}</Banner>}
      </div>
    </Dialog>
  );
}
