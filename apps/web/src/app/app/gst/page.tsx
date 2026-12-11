"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useToast } from "@/components/toast";
import { Banner, Button, Card, Field, Input, PageHeader, Skeleton } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";

interface Branch { id: string; name: string; isDefault: boolean; gstin: string | null; legalName: string | null; fssai: string | null; billPrefix: string | null }
interface GstData {
  restaurant: { name: string; legalName: string | null; gstin: string | null; fssai: string | null; scheme: "regular" | "composition"; country: string };
  branches: Branch[]; billPrefix: string; chargesTax: boolean; sac: string;
}
type Form = { legalName: string; gstin: string; fssai: string; scheme: "regular" | "composition"; branches: { id: string; name: string; isDefault: boolean; gstin: string; legalName: string; fssai: string; billPrefix: string }[] };

const toForm = (d: GstData): Form => ({
  legalName: d.restaurant.legalName ?? "", gstin: d.restaurant.gstin ?? "", fssai: d.restaurant.fssai ?? "", scheme: d.restaurant.scheme,
  branches: d.branches.map((b) => ({ id: b.id, name: b.name, isDefault: b.isDefault, gstin: b.gstin ?? "", legalName: b.legalName ?? "", fssai: b.fssai ?? "", billPrefix: b.billPrefix ?? "" })),
});

/** Who issues the bill: legal name, GSTIN, FSSAI and GST scheme, and a separate registration for branches in other states. */
export default function GstPage() {
  const { data, loading } = useApi<GstData>("/gst");
  const [f, setF] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const toast = useToast();
  useEffect(() => { if (data) setF(toForm(data)); }, [data]);
  if (loading || !f || !data) return <div className="space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-80 w-full" /></div>;

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF({ ...f, [k]: v });
  const setBranch = (i: number, k: "gstin" | "legalName" | "fssai" | "billPrefix", v: string) =>
    setF({ ...f, branches: f.branches.map((b, j) => (j === i ? { ...b, [k]: v } : b)) });
  const dirty = JSON.stringify(f) !== JSON.stringify(toForm(data));

  async function save() {
    if (!f) return;
    err.clear();
    setBusy(true);
    try {
      const d = await api<GstData>("/gst", { method: "PUT", body: { legalName: f.legalName, gstin: f.gstin, fssai: f.fssai, scheme: f.scheme, branches: f.branches.map(({ id, gstin, legalName, fssai, billPrefix }) => ({ id, gstin, legalName, fssai, billPrefix })) } });
      setF(toForm(d));
      toast("GST details saved");
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pb-24">
      <PageHeader title="GST and invoices" description="What your bills say about who is selling. These details print on every bill and go into your GST returns." />
      {data.restaurant.country !== "IN" && <div className="mb-5"><Banner tone="warn">These settings are for restaurants in India. Your restaurant is set to another country in Settings.</Banner></div>}
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <Card title="Your registration" description="As on your GST certificate and FSSAI licence.">
          <div className="space-y-4">
            <Field id="legal" label="Legal business name" hint={`Optional. Prints under ${data.restaurant.name} when it's different, like "Spice Route Foods Pvt Ltd".`} error={err.field("legalName")}>
              <Input id="legal" value={f.legalName} onChange={(e) => set("legalName", e.target.value)} maxLength={120} invalid={!!err.field("legalName")} />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="gstin" label="GSTIN" hint="Leave empty if you aren't registered. Bills then print as BILL." error={err.field("gstin")}>
                <Input id="gstin" value={f.gstin} onChange={(e) => set("gstin", e.target.value.toUpperCase())} maxLength={15} className="font-mono uppercase" invalid={!!err.field("gstin")} />
              </Field>
              <Field id="fssai" label="FSSAI licence number" hint="Optional. 14 digits; printed on bills when added." error={err.field("fssai")}>
                <Input id="fssai" value={f.fssai} onChange={(e) => set("fssai", e.target.value.replace(/[^\d]/g, ""))} maxLength={14} inputMode="numeric" className="font-mono" invalid={!!err.field("fssai")} />
              </Field>
            </div>
            <fieldset>
              <legend className="mb-2 text-sm font-medium text-heading">GST scheme</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {([
                  ["regular", "Regular", "Bills are tax invoices with CGST and SGST."],
                  ["composition", "Composition", "Bills are bills of supply. You pay tax yourself and can't charge GST to guests."],
                ] as const).map(([v, label, hint]) => (
                  <label key={v} className={`flex cursor-pointer gap-3 rounded-lg p-3 ring-1 ${f.scheme === v ? "ring-2 ring-brand" : "ring-line hover:ring-line-strong"}`}>
                    <input type="radio" name="scheme" value={v} checked={f.scheme === v} onChange={() => set("scheme", v)} className="mt-1 accent-[var(--color-brand)]" />
                    <span><span className="block text-sm font-medium text-heading">{label}</span><span className="block text-[13px] text-muted">{hint}</span></span>
                  </label>
                ))}
              </div>
              {err.field("scheme") && <p role="alert" className="mt-1.5 text-[13px] text-bad">{err.field("scheme")} <Link href="/app/taxes" className="font-medium underline">Open Taxes and bills</Link></p>}
              {f.scheme === "composition" && data.chargesTax && !err.field("scheme") && (
                <p className="mt-2 text-[13px] text-muted">Your tax groups still charge GST. Set them to 0% in <Link href="/app/taxes" className="font-medium text-brand">Taxes and bills</Link> before switching.</p>
              )}
            </fieldset>
          </div>
        </Card>

        <Card title="What the bill shows" description="What a GST tax invoice from a restaurant in India shows, once you add a GSTIN.">
          <ul className="space-y-2.5 text-sm">
            {[
              ["Bill number", `Unique and in order for each GST registration, restarting every financial year. At most 16 characters.`],
              ["GSTIN, legal name and FSSAI number", "From this page, for the branch that made the sale, when you have added them."],
              [`SAC ${data.sac}`, "The service code for restaurant service, printed on tax invoices."],
              ["CGST and SGST", "Each rate with the value it was charged on. Set rates in Taxes and bills."],
              ["Business guests", "Add their GSTIN on the POS (the GSTIN button on a ticket). The bill shows their name, GSTIN and place of supply."],
              ["Reprints", "Every print after the first says DUPLICATE COPY."],
            ].map(([k, v]) => (
              <li key={k} className="grid gap-0.5 sm:grid-cols-[200px_1fr] sm:gap-4"><span className="font-medium text-heading">{k}</span><span className="text-muted">{v}</span></li>
            ))}
          </ul>
        </Card>

        {f.branches.length > 1 && (
          <div className="xl:col-span-2">
            <Card title="Branches" description="A branch in another state has its own GSTIN and bill series. Branches in the same state as your registration bill under it: leave their GSTIN empty." flush>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[860px] text-sm">
                  <thead className="bg-subtle text-left text-[12px] text-muted">
                    <tr><th className="px-5 py-2 font-medium">Branch</th><th className="py-2 pr-3 font-medium">GSTIN</th><th className="py-2 pr-3 font-medium">Legal name</th><th className="py-2 pr-3 font-medium">FSSAI number</th><th className="py-2 pr-5 font-medium">Bill prefix</th></tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {f.branches.map((b, i) => {
                      const e = (k: string) => err.field(`branches.${i}.${k}`);
                      const own = b.gstin.trim() !== "" && b.gstin.trim() !== f.gstin.trim();
                      return (
                        <tr key={b.id} className="align-top">
                          <td className="px-5 py-3"><span className="font-medium text-heading">{b.name}</span>{b.isDefault && <span className="block text-[12px] text-muted">Main branch</span>}</td>
                          <td className="py-2 pr-3"><Input aria-label={`${b.name} GSTIN`} value={b.gstin} placeholder={f.gstin ? "Same as above" : ""} onChange={(ev) => setBranch(i, "gstin", ev.target.value.toUpperCase())} maxLength={15} className="font-mono uppercase placeholder:font-sans placeholder:normal-case" invalid={!!e("gstin")} />{e("gstin") && <p role="alert" className="mt-1 text-[12px] text-bad">{e("gstin")}</p>}</td>
                          <td className="py-2 pr-3"><Input aria-label={`${b.name} legal name`} value={b.legalName} disabled={!own} placeholder={own ? "" : "Same as above"} onChange={(ev) => setBranch(i, "legalName", ev.target.value)} maxLength={120} />{e("legalName") && <p role="alert" className="mt-1 text-[12px] text-bad">{e("legalName")}</p>}</td>
                          <td className="py-2 pr-3"><Input aria-label={`${b.name} FSSAI number`} value={b.fssai} placeholder={f.fssai ? "Same as above" : ""} onChange={(ev) => setBranch(i, "fssai", ev.target.value.replace(/[^\d]/g, ""))} maxLength={14} inputMode="numeric" className="font-mono placeholder:font-sans" invalid={!!e("fssai")} />{e("fssai") && <p role="alert" className="mt-1 text-[12px] text-bad">{e("fssai")}</p>}</td>
                          <td className="py-2 pr-5"><Input aria-label={`${b.name} bill prefix`} value={b.billPrefix} disabled={!own} placeholder={own ? "e.g. BLR" : "Shared series"} onChange={(ev) => setBranch(i, "billPrefix", ev.target.value.toUpperCase())} maxLength={5} className="w-32 font-mono uppercase placeholder:font-sans placeholder:normal-case" invalid={!!e("billPrefix")} />{e("billPrefix") && <p role="alert" className="mt-1 max-w-56 text-[12px] text-bad">{e("billPrefix")}</p>}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          </div>
        )}
        {err.general && <div className="xl:col-span-2"><Banner tone="bad">{err.general}</Banner></div>}
      </div>

      {dirty && (
        <div className="no-print fixed inset-x-0 bottom-0 z-10 border-t border-line bg-bg/95 backdrop-blur lg:left-[var(--sidebar,0px)]">
          <div className="flex justify-end gap-2 px-6 py-3 lg:px-8">
            <Button onClick={() => setF(toForm(data))}>Discard changes</Button>
            <Button variant="primary" busy={busy} onClick={() => void save()}>Save</Button>
          </div>
        </div>
      )}
    </div>
  );
}
