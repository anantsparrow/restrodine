"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useMe } from "@/components/app-shell";
import { useToast } from "@/components/toast";
import { Banner, Button, Card, Field, Input, PageHeader, Segmented, Select, Skeleton } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { money } from "@/lib/format";

interface RateRow { rateBp: number; taxable: number; cgst: number; sgst: number; igst: number; cess: number }
interface Gstr1 {
  period: string; gstin: string | null; gstins: { gstin: string; label: string | null; state: string }[]; scheme: string; bills: number;
  b2b: { billNo: string; date: string; gstin: string; company: string; value: number; taxable: number; tax: number }[];
  b2cs: RateRow[]; hsnB2b: RateRow[]; hsnB2c: RateRow[]; nil: number; docs: { from: string; to: string; total: number; cancelled: number }[];
  warnings: string[] | null; sac: string; totals: Omit<RateRow, "rateBp">;
}
interface Acct { settings: { company: string; ledgers: Record<string, string> }; defaults: Record<string, string>; gstins: { gstin: string; label: string | null; state: string }[]; country: string }

const LEDGERS: [string, string][] = [
  ["sales", "Sales"], ["cash", "Cash"], ["upi", "UPI"], ["card", "Card"], ["online", "Online payments"], ["points", "Loyalty points"],
  ["other", "Other payments"], ["unpaid", "Unpaid bills"], ["roundoff", "Round off"],
];

const thisMonth = () => new Date().toLocaleDateString("en-CA").slice(0, 7);
const lastMonth = () => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return d.toLocaleDateString("en-CA").slice(0, 7); };
const pctLabel = (bp: number) => `${bp / 100}%`;

/** Monthly GSTR-1 figures and files for the GST portal, and vouchers for Tally. */
export default function AccountingPage() {
  const { me } = useMe();
  const cur = me?.restaurant?.currency ?? "INR";
  const { data: acct, reload: reloadAcct } = useApi<Acct>("/accounting");
  const [month, setMonth] = useState(lastMonth());
  const [gstin, setGstin] = useState("");
  useEffect(() => { if (acct && !gstin && acct.gstins[0]) setGstin(acct.gstins[0].gstin); }, [acct, gstin]);
  const qs = `month=${month}&gstin=${encodeURIComponent(gstin || "none")}`;
  const { data: g, loading } = useApi<Gstr1>(acct ? `/accounting/gstr1?${qs}` : null);
  const m = (v: number) => money(v, cur, { exact: true });

  if (!acct) return <div className="space-y-4"><Skeleton className="h-10 w-72" /><Skeleton className="h-96 w-full" /></div>;
  const noGstin = acct.gstins.length === 0;

  return (
    <div className="space-y-5">
      <PageHeader title="GST returns and Tally" description="Your monthly GSTR-1 from your bills, ready for the GST portal, and the same bills as Tally vouchers for your accountant." />
      {acct.country !== "IN" && <Banner tone="warn">GST returns are for restaurants in India. Tally vouchers still work for any country.</Banner>}
      {noGstin && <Banner tone="warn">Add your GSTIN in <Link href="/app/gst" className="font-medium underline">GST and invoices</Link> first. Bills printed without one can't go into a return.</Banner>}

      <Card title="GSTR-1" description="Outward supplies for one GST registration and month. File it on the GST portal by the 11th of the next month."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {acct.gstins.length > 1 && (
              <Select aria-label="GSTIN" value={gstin} onChange={(e) => setGstin(e.target.value)} className="w-auto">
                {acct.gstins.map((x) => <option key={x.gstin} value={x.gstin}>{x.gstin}{x.state ? ` · ${x.state}` : ""}</option>)}
              </Select>
            )}
            <Input type="month" aria-label="Month" value={month} max={thisMonth()} onChange={(e) => e.target.value && setMonth(e.target.value)} className="w-auto" />
          </div>
        }>
        {loading || !g ? <Skeleton className="h-64 w-full" /> : g.scheme === "composition" ? (
          <div className="space-y-3 text-sm">
            <Banner tone="neutral">You're on the composition scheme, so you file CMP-08 every quarter instead of GSTR-1. Your turnover for {g.period}: <b>{m(g.totals.taxable + g.nil)}</b>.</Banner>
          </div>
        ) : (
          <div className="space-y-6">
            <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg bg-line ring-1 ring-line sm:grid-cols-4">
              {[["Bills", String(g.bills)], ["Taxable value", m(g.totals.taxable + g.nil)], ["CGST", m(g.totals.cgst)], ["SGST", m(g.totals.sgst)]].map(([k, v]) => (
                <div key={k} className="bg-bg px-4 py-3"><dt className="text-[13px] text-muted">{k}</dt><dd className="mt-0.5 text-lg font-semibold text-heading tabular-nums">{v}</dd></div>
              ))}
            </dl>
            {(g.warnings ?? []).map((w) => <Banner key={w} tone="warn">{w}</Banner>)}

            <Section title="B2C small (table 7)" hint="Bills to guests without a GSTIN, by rate, after refunds in the month." empty={g.b2cs.length === 0}>
              <RateTable rows={g.b2cs} m={m} />
            </Section>
            <Section title="B2B invoices (table 4A)" hint="Bills with a business guest's GSTIN." empty={g.b2b.length === 0}>
              <table className="w-full text-sm">
                <thead className="text-left text-[12px] text-muted"><tr><th className="py-1.5 font-medium">Bill</th><th className="font-medium">Date</th><th className="font-medium">Business</th><th className="text-right font-medium">Taxable</th><th className="text-right font-medium">Tax</th><th className="text-right font-medium">Bill value</th></tr></thead>
                <tbody className="divide-y divide-line">
                  {g.b2b.map((b) => (
                    <tr key={b.billNo}><td className="py-1.5 font-mono text-[13px]">{b.billNo}</td><td>{b.date}</td><td><span className="text-heading">{b.company}</span> <span className="font-mono text-[12px] text-muted">{b.gstin}</span></td>
                      <td className="text-right tabular-nums">{m(b.taxable)}</td><td className="text-right tabular-nums">{m(b.tax)}</td><td className="text-right tabular-nums">{m(b.value)}</td></tr>
                  ))}
                </tbody>
              </table>
            </Section>
            <Section title={`SAC summary (table 12), SAC ${g.sac}`} hint="Restaurant service, split into B2B and B2C as the portal asks." empty={g.hsnB2b.length + g.hsnB2c.length === 0}>
              {g.hsnB2b.length > 0 && <><p className="mb-1 text-[12px] font-medium text-muted">B2B</p><RateTable rows={g.hsnB2b} m={m} /></>}
              {g.hsnB2c.length > 0 && <><p className="mt-3 mb-1 text-[12px] font-medium text-muted">B2C</p><RateTable rows={g.hsnB2c} m={m} /></>}
            </Section>
            <Section title="Nil rated (table 8)" hint="Value on bills that carried no tax." empty={g.nil === 0}>
              <p className="text-sm tabular-nums">{m(g.nil)}</p>
            </Section>
            <Section title="Documents issued (table 13)" hint="Bill numbers used this month, including cancelled bills." empty={g.docs.length === 0}>
              <table className="w-full text-sm">
                <thead className="text-left text-[12px] text-muted"><tr><th className="py-1.5 font-medium">From</th><th className="font-medium">To</th><th className="text-right font-medium">Total</th><th className="text-right font-medium">Cancelled</th><th className="text-right font-medium">Net issued</th></tr></thead>
                <tbody>{g.docs.map((d) => <tr key={d.from}><td className="py-1.5 font-mono text-[13px]">{d.from}</td><td className="font-mono text-[13px]">{d.to}</td><td className="text-right tabular-nums">{d.total}</td><td className="text-right tabular-nums">{d.cancelled}</td><td className="text-right tabular-nums">{d.total - d.cancelled}</td></tr>)}</tbody>
              </table>
            </Section>

            {gstin && (
              <div className="border-t border-line pt-4">
                <p className="text-sm font-medium text-heading">Download</p>
                <p className="mt-0.5 text-[13px] text-muted">The JSON file uploads into the GST portal's offline tool. The CSV files match the tool's sheets, for your accountant. Check the totals above against the portal's summary before you file.</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <a className="inline-flex h-9 items-center rounded-md bg-brand px-3.5 text-sm font-medium text-white" href={`/api/accounting/gstr1/export?${qs}&format=json`} download>GSTR-1 JSON</a>
                  {[["b2b", "B2B"], ["b2cs", "B2C small"], ["hsn", "SAC summary"], ["nil", "Nil rated"], ["docs", "Documents"]].map(([f, l]) => (
                    <a key={f} className="inline-flex h-9 items-center rounded-md px-3.5 text-sm font-medium text-heading ring-1 ring-line hover:bg-subtle" href={`/api/accounting/gstr1/export?${qs}&format=${f}`} download>{l} CSV</a>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </Card>

      <Tally acct={acct} gstin={gstin} onSaved={reloadAcct} />
    </div>
  );
}

function Section({ title, hint, empty, children }: { title: string; hint: string; empty: boolean; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="text-sm font-medium text-heading">{title}</h3>
      <p className="mb-2 text-[13px] text-muted">{hint}</p>
      {empty ? <p className="text-[13px] text-faint">Nothing this month.</p> : children}
    </section>
  );
}

function RateTable({ rows, m }: { rows: RateRow[]; m: (v: number) => string }) {
  const igst = rows.some((r) => r.igst !== 0), cess = rows.some((r) => r.cess !== 0);
  return (
    <table className="w-full text-sm">
      <thead className="text-left text-[12px] text-muted"><tr><th className="py-1.5 font-medium">Rate</th><th className="text-right font-medium">Taxable value</th><th className="text-right font-medium">CGST</th><th className="text-right font-medium">SGST</th>{igst && <th className="text-right font-medium">IGST</th>}{cess && <th className="text-right font-medium">Cess</th>}</tr></thead>
      <tbody className="divide-y divide-line">
        {rows.map((r) => (
          <tr key={r.rateBp}><td className="py-1.5">{pctLabel(r.rateBp)}</td><td className="text-right tabular-nums">{m(r.taxable)}</td><td className="text-right tabular-nums">{m(r.cgst)}</td><td className="text-right tabular-nums">{m(r.sgst)}</td>{igst && <td className="text-right tabular-nums">{m(r.igst)}</td>}{cess && <td className="text-right tabular-nums">{m(r.cess)}</td>}</tr>
        ))}
      </tbody>
    </table>
  );
}

function Tally({ acct, gstin, onSaved }: { acct: Acct; gstin: string; onSaved: () => void }) {
  const today = new Date().toLocaleDateString("en-CA");
  const first = today.slice(0, 8) + "01";
  const [from, setFrom] = useState(first);
  const [to, setTo] = useState(today);
  const [mode, setMode] = useState<"bill" | "day">("bill");
  const [company, setCompany] = useState(acct.settings.company);
  const [ledgers, setLedgers] = useState<Record<string, string>>(acct.settings.ledgers);
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const toast = useToast();
  const dirty = useMemo(() => company !== acct.settings.company || JSON.stringify(ledgers) !== JSON.stringify(acct.settings.ledgers), [company, ledgers, acct]);
  const qs = `from=${from}&to=${to}&gstin=${encodeURIComponent(gstin || "none")}&mode=${mode}`;

  async function save() {
    err.clear();
    setBusy(true);
    try {
      await api("/accounting", { method: "PUT", body: { company, ledgers } });
      toast("Tally settings saved");
      onSaved();
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Tally" description="Bills as Tally sales vouchers and refunds as credit notes. In Tally: Gateway of Tally, Import, Vouchers (or Masters for the ledgers file).">
      <div className="grid gap-8 xl:grid-cols-[1fr_1.1fr]">
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="t-from" label="From"><Input id="t-from" type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} /></Field>
            <Field id="t-to" label="To"><Input id="t-to" type="date" value={to} min={from} max={today} onChange={(e) => e.target.value && setTo(e.target.value)} /></Field>
          </div>
          <Segmented label="Vouchers" value={mode} onChange={setMode} options={[{ value: "bill", label: "One per bill" }, { value: "day", label: "One per day" }]} />
          <ol className="space-y-3 text-sm">
            <li className="flex items-start gap-3">
              <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-subtle text-[12px] font-semibold text-heading">1</span>
              <div><p className="text-heading">Create the ledgers once</p><p className="text-[13px] text-muted">Makes every ledger below under the usual groups. Ledgers you already have are left alone.</p>
                <a className="mt-2 inline-flex h-9 items-center rounded-md px-3.5 text-sm font-medium text-heading ring-1 ring-line hover:bg-subtle" href={`/api/accounting/tally?${qs}&kind=ledgers`} download>Ledgers file</a></div>
            </li>
            <li className="flex items-start gap-3">
              <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-subtle text-[12px] font-semibold text-heading">2</span>
              <div><p className="text-heading">Import the vouchers</p><p className="text-[13px] text-muted">Cancelled bills are left out. Import each period once, or Tally will post it twice.</p>
                <a className="mt-2 inline-flex h-9 items-center rounded-md bg-brand px-3.5 text-sm font-medium text-white" href={`/api/accounting/tally?${qs}&kind=vouchers`} download>Vouchers file</a></div>
            </li>
          </ol>
        </div>
        <div>
          <p className="text-sm font-medium text-heading">Ledger names</p>
          <p className="mb-3 text-[13px] text-muted">Match these to the ledgers in your Tally company. Tax ledgers are named like "Output CGST 2.5%".</p>
          <div className="space-y-3">
            <Field id="t-company" label="Tally company name" hint="Exactly as it appears in Tally." error={err.field("company")}>
              <Input id="t-company" value={company} onChange={(e) => setCompany(e.target.value)} maxLength={120} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              {LEDGERS.map(([k, label]) => (
                <Field key={k} id={`l-${k}`} label={label} error={err.field(`ledgers.${k}`)}>
                  <Input id={`l-${k}`} value={ledgers[k] ?? ""} placeholder={acct.defaults[k]} onChange={(e) => setLedgers({ ...ledgers, [k]: e.target.value })} maxLength={80} />
                </Field>
              ))}
            </div>
            {err.general && <Banner tone="bad">{err.general}</Banner>}
            <div className="flex justify-end gap-2">
              {dirty && <Button onClick={() => { setCompany(acct.settings.company); setLedgers(acct.settings.ledgers); }}>Discard</Button>}
              <Button variant="primary" busy={busy} disabled={!dirty} onClick={() => void save()}>Save ledger names</Button>
            </div>
          </div>
        </div>
      </div>
    </Card>
  );
}
