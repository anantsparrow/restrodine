"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { METHOD } from "@/components/billing";
import { useMe } from "@/components/app-shell";
import { IconPrint } from "@/components/icons";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Dialog, Field, Input, PageHeader, Segmented, Select, Skeleton, Textarea } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { dateTime, fromMinor, minorDigits, money, toMinor } from "@/lib/format";
import { useLive } from "@/lib/orders";
import { DENOMINATIONS, type Z } from "@/lib/register";
import { type Terminal, savedTill, saveTill } from "@/lib/till";

interface RegisterData {
  branchId: string; branches: { id: string; name: string }[]; session: Z | null; suggestedFloat: number | null;
  terminals: Terminal[];
  history: { id: string; number: number; openedAt: string; closedAt: string; closedBy: string | null; expectedCash: number; countedCash: number }[];
}

export default function RegisterPage() {
  const { me } = useMe();
  const cur = me?.restaurant?.currency ?? "INR";
  const [branchId, setBranchId] = useState("");
  const [till, setTill] = useState<string | null>(null);
  useEffect(() => setTill(savedTill()), []);
  const qs = new URLSearchParams({ ...(branchId ? { branchId } : {}), ...(till ? { terminalId: till } : {}) }).toString();
  const { data, error, reload } = useApi<RegisterData>(till === null ? null : `/register${qs ? `?${qs}` : ""}`);
  const toast = useToast();
  useEffect(() => {
    if (till && error && (error.code === "terminal_gone" || error.code === "terminal_off" || error.code === "feature")) {
      toast(`${error.message} Showing the main register.`, "bad");
      saveTill("");
      setTill("");
    }
  }, [error, till, toast]);
  const pickTill = (id: string) => { saveTill(id); setTill(id); };
  const [dialog, setDialog] = useState<null | "open" | "in" | "out" | "close">(null);
  useLive(() => void reload());
  if (!data) return <div className="space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-72" /></div>;
  const z = data.session;
  const tills = data.terminals.filter((x) => x.isActive && x.branchId === data.branchId);
  const tillName = till ? tills.find((x) => x.id === till)?.name : null;
  const m = (v: number) => money(v, cur, { exact: true });

  return (
    <div>
      <PageHeader
        title="Cash register"
        description={z ? <>{tillName ? `${tillName}, shift` : "Shift"} Z{z.number} open since {dateTime(z.openedAt)}{z.openedBy ? ` by ${z.openedBy}` : ""}.</> : (tillName ? `${tillName} is closed. Open it with the cash in its drawer to start taking cash.` : "Open the register with the cash in the drawer to start taking cash.")}
        actions={<>
          {tills.length > 0 && (
            <label htmlFor="till-pick" className="flex items-center gap-2 text-sm text-muted">
              Till
              <Select id="till-pick" title="The till on this device" value={till ?? ""} onChange={(e) => pickTill(e.target.value)} className="w-auto">
                <option value="">Main register</option>
                {tills.map((x) => <option key={x.id} value={x.id}>{x.name}{x.registerOpen ? "" : " (closed)"}</option>)}
              </Select>
            </label>
          )}
          {data.branches.length > 1 && <Select aria-label="Branch" value={data.branchId} onChange={(e) => { setBranchId(e.target.value); pickTill(""); }} className="w-auto">{data.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>}
          {z ? (
            <>
              <Button onClick={() => setDialog("in")}>Cash in</Button>
              <Button onClick={() => setDialog("out")}>Cash out</Button>
              <Link href={`/app/register/${z.id}`} target="_blank"><Button><IconPrint />X report</Button></Link>
              <Button variant="primary" onClick={() => setDialog("close")}>Close register</Button>
            </>
          ) : <Button variant="primary" onClick={() => setDialog("open")}>Open register</Button>}
        </>}
      />

      {z ? (
        <div className="grid gap-5 xl:grid-cols-[1.2fr_1fr]">
          <Card title="Cash in the drawer" description="What should be in the drawer right now.">
            <dl className="space-y-2 text-sm">
              <Line k="Opening float" v={m(z.openingFloat)} />
              <Line k="Cash sales" v={m(z.cashSales)} />
              {z.cashRefunds !== 0 && <Line k="Cash refunds" v={m(z.cashRefunds)} />}
              {z.cashIn > 0 && <Line k="Cash in" v={m(z.cashIn)} />}
              {z.cashOut > 0 && <Line k="Cash out" v={`−${m(z.cashOut)}`} />}
              <div className="flex items-baseline justify-between border-t border-line pt-3"><dt className="font-medium text-heading">Expected in drawer</dt><dd className="text-2xl font-semibold text-heading tabular-nums">{m(z.expectedCash)}</dd></div>
            </dl>
          </Card>
          <Card title="Takings this shift">
            <dl className="space-y-2 text-sm">
              {z.methods.length === 0 && <p className="text-muted">No payments yet.</p>}
              {z.methods.map((x) => <Line key={x.method} k={`${METHOD[x.method] ?? x.method} · ${x.count}`} v={m(x.payments + x.refunds)} />)}
              <div className="flex items-baseline justify-between border-t border-line pt-3"><dt className="font-medium text-heading">Bills issued</dt><dd className="font-semibold text-heading tabular-nums">{z.sales.orders} · {m(z.sales.total)}</dd></div>
              {z.sales.unpaidOrders > 0 && <p className="text-[13px] text-warn">{z.sales.unpaidOrders} billed {z.sales.unpaidOrders === 1 ? "order is" : "orders are"} not fully paid ({m(z.sales.unpaidValue)}).</p>}
            </dl>
          </Card>
          {z.movements.length > 0 && (
            <Card title="Cash in and out" className="xl:col-span-2" flush>
              <table className="w-full text-sm">
                <tbody className="divide-y divide-line">
                  {z.movements.map((mv) => (
                    <tr key={mv.id}><td className="px-5 py-2.5 text-muted">{dateTime(mv.createdAt)}</td><td className="py-2.5">{mv.reason}</td><td className="py-2.5 text-muted">{mv.by}</td>
                      <td className={`px-5 py-2.5 text-right tabular-nums ${mv.kind === "in" ? "text-ok" : "text-heading"}`}>{mv.kind === "in" ? "+" : "−"}{m(mv.amount)}</td></tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
        </div>
      ) : (
        <div className="rounded-[10px] bg-bg p-10 text-center shadow-card ring-1 ring-line">
          <p className="text-base font-medium text-heading">The register is closed</p>
          <p className="mt-1 text-sm text-muted">Count the cash in the drawer and open the register before service.</p>
          <Button variant="primary" className="mt-5" onClick={() => setDialog("open")}>Open register</Button>
        </div>
      )}

      <section className="mt-8">
        <h2 className="mb-3 text-sm font-semibold text-heading">Closed shifts</h2>
        {data.history.length === 0 ? <p className="text-sm text-muted">No closed shifts yet.</p> : (
          <div className="overflow-hidden rounded-[10px] bg-bg shadow-card ring-1 ring-line">
            <table className="w-full text-sm">
              <thead className="bg-subtle text-left text-[12px] text-muted"><tr><th className="px-5 py-2 font-medium">Shift</th><th className="py-2 font-medium">Closed</th><th className="py-2 font-medium">By</th><th className="py-2 text-right font-medium">Expected</th><th className="py-2 text-right font-medium">Counted</th><th className="px-5 py-2 text-right font-medium">Difference</th></tr></thead>
              <tbody className="divide-y divide-line">
                {data.history.map((h) => {
                  const diff = h.countedCash - h.expectedCash;
                  return (
                    <tr key={h.id} className="hover:bg-subtle">
                      <td className="px-5 py-2.5"><Link href={`/app/register/${h.id}`} className="font-medium text-heading hover:underline">Z{h.number}</Link></td>
                      <td className="py-2.5 text-muted">{dateTime(h.closedAt)}</td><td className="py-2.5 text-muted">{h.closedBy ?? "—"}</td>
                      <td className="py-2.5 text-right tabular-nums">{m(h.expectedCash)}</td><td className="py-2.5 text-right tabular-nums">{m(h.countedCash)}</td>
                      <td className="px-5 py-2.5 text-right">{diff === 0 ? <Badge tone="ok">Matches</Badge> : <Badge tone={diff < 0 ? "bad" : "warn"}>{diff > 0 ? "+" : "−"}{m(Math.abs(diff))}</Badge>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {dialog === "open" && <OpenDialog branchId={data.branchId} terminalId={till ?? ""} suggested={data.suggestedFloat} cur={cur} onClose={() => setDialog(null)} onDone={() => { setDialog(null); void reload(); }} />}
      {(dialog === "in" || dialog === "out") && z && <MoveDialog kind={dialog} sessionId={z.id} cur={cur} onClose={() => setDialog(null)} onDone={() => { setDialog(null); void reload(); }} />}
      {dialog === "close" && z && <CloseDialog z={z} cur={cur} onClose={() => setDialog(null)} onDone={(id) => { setDialog(null); void reload(); window.open(`/app/register/${id}`, "_blank"); }} />}
    </div>
  );
}

const Line = ({ k, v }: { k: string; v: string }) => <div className="flex justify-between gap-3"><dt className="text-muted">{k}</dt><dd className="tabular-nums text-heading">{v}</dd></div>;

function OpenDialog({ branchId, terminalId, suggested, cur, onClose, onDone }: { branchId: string; terminalId: string; suggested: number | null; cur: string; onClose: () => void; onDone: () => void }) {
  const [float, setFloat] = useState(suggested != null ? fromMinor(suggested, cur) : "");
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const toast = useToast();
  async function go() {
    const v = toMinor(float || "0", cur);
    if (v == null || Number.isNaN(v) || v < 0) return err.set({ field: "openingFloat", message: "Enter the cash in the drawer, or 0." });
    setBusy(true);
    try {
      await api("/register/open", { method: "POST", body: { branchId, terminalId, openingFloat: v } });
      toast("Register open");
      onDone();
    } catch (e) { err.set(e); setBusy(false); }
  }
  return (
    <Dialog open onClose={onClose} title="Open register" width={420} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={() => void go()}>Open register</Button></>}>
      <Field id="float" label="Opening float" hint={suggested != null ? "Filled in from what was left in the drawer at the last close." : "The change in the drawer before the first sale."} error={err.field("openingFloat")}>
        <Input id="float" inputMode="decimal" value={float} onChange={(e) => setFloat(e.target.value)} autoFocus className="tabular-nums" />
      </Field>
      {err.general && <div className="mt-3"><Banner tone="bad">{err.general}</Banner></div>}
    </Dialog>
  );
}

function MoveDialog({ kind, sessionId, cur, onClose, onDone }: { kind: "in" | "out"; sessionId: string; cur: string; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  async function go() {
    const v = toMinor(amount, cur);
    if (v == null || Number.isNaN(v) || v <= 0) return err.set({ field: "amount", message: "Enter an amount." });
    setBusy(true);
    try {
      await api(`/register/${sessionId}/movements`, { method: "POST", body: { kind, amount: v, reason } });
      onDone();
    } catch (e) { err.set(e); setBusy(false); }
  }
  return (
    <Dialog open onClose={onClose} title={kind === "in" ? "Cash in" : "Cash out"} width={420} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={() => void go()}>Record</Button></>}>
      <div className="space-y-4">
        <p className="text-sm text-muted">{kind === "in" ? "Cash put into the drawer that isn't a sale, like extra change." : "Cash taken out that isn't a refund, like a supplier paid at the door. For expenses, use Expenses so it's categorised."}</p>
        <Field id="mv-amt" label="Amount" error={err.field("amount")}><Input id="mv-amt" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus className="tabular-nums" /></Field>
        <Field id="mv-reason" label="Reason" error={err.field("reason")}><Input id="mv-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder={kind === "in" ? "Change from the bank" : "Paid the milk supplier"} /></Field>
        {err.general && <Banner tone="bad">{err.general}</Banner>}
      </div>
    </Dialog>
  );
}

function CloseDialog({ z, cur, onClose, onDone }: { z: Z; cur: string; onClose: () => void; onDone: (id: string) => void }) {
  const denoms = DENOMINATIONS[cur];
  const [mode, setMode] = useState<"notes" | "total">(denoms ? "notes" : "total");
  const [counts, setCounts] = useState<Record<number, string>>({});
  const [total, setTotal] = useState("");
  const [banked, setBanked] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const unit = 10 ** minorDigits(cur);
  const counted = mode === "notes" && denoms ? denoms.reduce((s, d) => s + d * (parseInt(counts[d] || "0", 10) || 0), 0) : toMinor(total, cur);
  const diff = counted != null && !Number.isNaN(counted) ? counted - z.expectedCash : null;
  async function go() {
    if (counted == null || Number.isNaN(counted)) return err.set({ field: "countedCash", message: "Count the cash and enter it." });
    const b = banked ? toMinor(banked, cur) : 0;
    if (b == null || Number.isNaN(b) || b < 0 || b > counted) return err.set({ field: "banked", message: "Up to what's in the drawer." });
    setBusy(true);
    try {
      await api(`/register/${z.id}/close`, { method: "POST", body: { countedCash: counted, banked: b, note } });
      onDone(z.id);
    } catch (e) { err.set(e); setBusy(false); }
  }
  return (
    <Dialog open onClose={onClose} title={`Close shift Z${z.number}`} width={560} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={() => void go()}>Close and print Z report</Button></>}>
      <div className="space-y-4">
        {denoms && <Segmented label="Count by" value={mode} onChange={setMode} options={[{ value: "notes", label: "Notes and coins" }, { value: "total", label: "Total" }]} />}
        {mode === "notes" && denoms ? (
          <div className="grid grid-cols-3 gap-2">
            {denoms.map((d) => (
              <label key={d} className="flex items-center gap-2 rounded-md px-2.5 py-1.5 ring-1 ring-line">
                <span className="w-14 text-[13px] text-muted tabular-nums">{money(d, cur, { exact: d % unit !== 0 })}</span>
                <span className="text-faint">×</span>
                <input inputMode="numeric" value={counts[d] ?? ""} onChange={(e) => setCounts({ ...counts, [d]: e.target.value.replace(/\D/g, "") })} className="h-7 w-full min-w-0 bg-transparent text-right text-sm tabular-nums outline-none" aria-label={`Count of ${money(d, cur)}`} />
              </label>
            ))}
          </div>
        ) : (
          <Field id="count-total" label="Cash counted" error={err.field("countedCash")}><Input id="count-total" inputMode="decimal" value={total} onChange={(e) => setTotal(e.target.value)} autoFocus className="tabular-nums" /></Field>
        )}
        <dl className="space-y-1.5 rounded-md bg-subtle px-4 py-3 text-sm">
          <Line k="Expected" v={money(z.expectedCash, cur, { exact: true })} />
          <Line k="Counted" v={counted != null && !Number.isNaN(counted) ? money(counted, cur, { exact: true }) : "—"} />
          {diff != null && <div className="flex justify-between font-medium"><dt>Difference</dt><dd className={`tabular-nums ${diff === 0 ? "text-ok" : diff < 0 ? "text-bad" : "text-warn"}`}>{diff === 0 ? "Matches" : `${diff > 0 ? "Over " : "Short "}${money(Math.abs(diff), cur, { exact: true })}`}</dd></div>}
        </dl>
        <Field id="banked" label="Taking out to bank or safe" hint="Optional. The rest stays as the next shift's float." error={err.field("banked")}><Input id="banked" inputMode="decimal" value={banked} onChange={(e) => setBanked(e.target.value)} className="tabular-nums" /></Field>
        <Field id="close-note" label={diff ? "Why doesn't it match?" : "Note"} error={err.field("note")}><Textarea id="close-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>
        {err.general && <Banner tone="bad">{err.general}</Banner>}
      </div>
    </Dialog>
  );
}
