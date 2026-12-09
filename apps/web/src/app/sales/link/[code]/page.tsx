"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useMe } from "@/components/app-shell";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Field, Input, PageHeader, Segmented, Select, Skeleton, Switch } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { ago, date, money, STATUS } from "@/lib/format";
import { cleanCode, ownerMessage, whatsappLink, type Created, type StandeeCode } from "@/lib/standees";

interface Found { id: string; name: string; slug: string; plan: string; status: string; phone: string | null; standees: number }
type Picked = { id: string; name: string; created?: Created; email?: string; phone?: string };

export default function LinkStandee() {
  const code = cleanCode(useParams<{ code: string }>().code);
  const { me } = useMe();
  const { data, error, reload, setData } = useApi<StandeeCode>(`/sales/codes/${code}`);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [done, setDone] = useState<Picked | null>(null);
  const toast = useToast();

  if (error) return <div className="max-w-xl"><PageHeader title={code} /><Banner tone="bad">{error.message}</Banner><Link href="/sales/link" className="mt-4 inline-block text-sm font-medium text-brand">Try another code</Link></div>;
  if (!data || !me) return <div className="max-w-xl space-y-4"><Skeleton className="h-10 w-48" /><Skeleton className="h-40" /></div>;

  const mineToUndo = !!data.linkedBy && data.linkedBy === me.user.id && !!data.linkedAt && Date.now() - new Date(data.linkedAt).getTime() < 24 * 3600 * 1000;
  async function undo() {
    try {
      setData(await api<StandeeCode>(`/sales/codes/${code}/unlink`, { method: "POST" }));
      setDone(null);
      toast("Unlinked. You can link it again.");
    } catch (e) {
      toast((e as Error).message);
    }
  }

  return (
    <div className="max-w-xl">
      <Link href="/sales" className="text-sm text-muted hover:text-heading">← Sales</Link>
      <div className="mt-3" />
      <PageHeader title={data.code} description={data.own ? "A restaurant's own QR code, printed from Print studio" : `From batch ${data.batchName}${data.assignedName ? ` · ${data.assignedName}'s` : ""}`} />

      {done && done.created && <OwnerHandover picked={done} />}

      {data.disabledAt ? (
        <Banner tone="bad">This standee was switched off as lost or damaged on {date(data.disabledAt)}. Use another one.</Banner>
      ) : data.restaurantId ? (
        <Card>
          <p className="text-[13px] text-muted">Linked to</p>
          <p className="mt-1 text-lg font-semibold text-heading">{data.restaurantName}{data.tableName ? <span className="font-normal text-muted"> · Table {data.tableName}</span> : null}</p>
          <p className="mt-1 text-[13px] text-muted">By {data.linkedByName ?? "someone"} {data.linkedAt ? ago(data.linkedAt) : ""} · {data.scans} scan{data.scans === 1 ? "" : "s"}</p>
          <div className="mt-4 flex flex-wrap gap-2">
            <a href={`/r/${data.restaurantSlug}`} target="_blank" rel="noreferrer"><Button>Open the menu</Button></a>
            {(mineToUndo || me.user.isSuperadmin) && <Button onClick={() => void undo()}>Undo link</Button>}
          </div>
          {!mineToUndo && !me.user.isSuperadmin && <p className="mt-3 text-[13px] text-muted">Linked to the wrong place? Ask an admin to move it.</p>}
        </Card>
      ) : data.assignedTo && data.assignedTo !== me.user.id && !me.user.isSuperadmin ? (
        <Banner tone="warn">This standee is from {data.assignedName}&apos;s batch. Ask an admin to move the batch to you before using it.</Banner>
      ) : !picked ? (
        <PickRestaurant onPick={setPicked} />
      ) : (
        <ChooseTable picked={picked} code={code} onBack={() => setPicked(null)} onLinked={(c) => { setData(c); setDone(picked); setPicked(null); void reload(); }} />
      )}
    </div>
  );
}

/** Step 1: an existing restaurant, or a new one signed up on the spot. */
function PickRestaurant({ onPick }: { onPick: (p: Picked) => void }) {
  const [mode, setMode] = useState<"find" | "new">("find");
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const { data, loading } = useApi<{ restaurants: Found[] }>(query.length >= 2 ? `/sales/restaurants?q=${encodeURIComponent(query)}` : null);

  return (
    <Card title="Which restaurant is this standee for?">
      <Segmented label="Restaurant" value={mode} onChange={setMode} options={[{ value: "find", label: "Already on Restrodine" }, { value: "new", label: "New restaurant" }]} />
      <div className="mt-4">
        {mode === "find" ? (
          <div>
            <Input aria-label="Search restaurants" placeholder="Restaurant name or owner email" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
            {query.length >= 2 && (
              <ul className="mt-3 divide-y divide-line rounded-md ring-1 ring-line">
                {loading && !data ? <li className="p-3"><Skeleton className="h-5" /></li> : (data?.restaurants ?? []).length === 0 ? (
                  <li className="p-3 text-sm text-muted">No restaurant matches. <button type="button" className="font-medium text-brand" onClick={() => setMode("new")}>Add it as new</button></li>
                ) : data!.restaurants.map((r) => (
                  <li key={r.id}>
                    <button type="button" onClick={() => onPick({ id: r.id, name: r.name })} className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left hover:bg-subtle">
                      <span className="min-w-0"><span className="block truncate text-sm font-medium text-heading">{r.name}</span><span className="block text-[12px] text-muted">{r.plan} · {r.standees} standee{r.standees === 1 ? "" : "s"}{r.phone ? ` · ${r.phone}` : ""}</span></span>
                      <Badge tone={STATUS[r.status]?.tone}>{STATUS[r.status]?.label}</Badge>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : <NewRestaurant onCreated={onPick} />}
      </div>
    </Card>
  );
}

function NewRestaurant({ onCreated }: { onCreated: (p: Picked) => void }) {
  const { data: me } = useApi<{ collect: { price: number; tax: number; total: number; currency: string; taxRateBp: number } | null }>("/sales/me");
  const c = me?.collect;
  const [f, setF] = useState({ restaurantName: "", ownerName: "", email: "", phone: "", collected: "", reference: "", sendEmail: true });
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF({ ...f, [k]: v });

  async function save() {
    err.clear();
    setBusy(true);
    try {
      const created = await api<Created>("/sales/restaurants", { method: "POST", body: f });
      onCreated({ id: created.id, name: f.restaurantName, created, email: f.email, phone: f.phone });
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      {err.general && <Banner tone="bad">{err.general}</Banner>}
      <p className="text-[13px] text-muted">
        Signs them up on the Digital menu plan{c ? <> for <span className="font-medium text-heading">{money(c.total, c.currency, { exact: true })}</span> a year{c.tax ? ` (${money(c.price, c.currency)} + ${c.taxRateBp / 100}% GST)` : ""}</> : null}. They get their own login to edit the menu.
      </p>
      <Field id="n-name" label="Restaurant name" error={err.field("restaurantName")}><Input id="n-name" value={f.restaurantName} onChange={(e) => set("restaurantName", e.target.value)} /></Field>
      <Field id="n-owner" label="Owner's name" error={err.field("ownerName")}><Input id="n-owner" value={f.ownerName} onChange={(e) => set("ownerName", e.target.value)} /></Field>
      <Field id="n-phone" label="Owner's phone" hint="For WhatsApp." error={err.field("phone")}><Input id="n-phone" type="tel" inputMode="tel" value={f.phone} onChange={(e) => set("phone", e.target.value)} /></Field>
      <Field id="n-email" label="Owner's email" hint="They sign in with this." error={err.field("email")}><Input id="n-email" type="email" inputMode="email" autoCapitalize="none" value={f.email} onChange={(e) => set("email", e.target.value)} /></Field>
      <Field id="n-paid" label="Payment" error={err.field("collected")}>
        <Select id="n-paid" value={f.collected} onChange={(e) => set("collected", e.target.value)}>
          <option value="">Not collected yet: they have 14 days to pay</option>
          <option value="cash">Collected in cash</option>
          <option value="upi">Collected by UPI</option>
        </Select>
      </Field>
      {f.collected === "upi" && <Field id="n-ref" label="UPI reference number" error={err.field("reference")}><Input id="n-ref" value={f.reference} onChange={(e) => set("reference", e.target.value)} /></Field>}
      {f.collected === "cash" && <Field id="n-ref" label="Receipt number" hint="Optional."><Input id="n-ref" value={f.reference} onChange={(e) => set("reference", e.target.value)} /></Field>}
      <label className="flex items-center justify-between gap-3 text-sm text-ink">Email the owner their login link<Switch checked={f.sendEmail} onChange={(v) => set("sendEmail", v)} label="Email the owner" /></label>
      <Button type="submit" variant="primary" busy={busy} className="w-full">Create restaurant</Button>
    </form>
  );
}

/** Step 2: optionally the table this standee stands on, then link. */
function ChooseTable({ picked, code, onBack, onLinked }: { picked: Picked; code: string; onBack: () => void; onLinked: (c: StandeeCode) => void }) {
  const { data } = useApi<{ tables: { id: string; name: string; area: string }[] }>(`/sales/restaurants/${picked.id}/tables`);
  const [table, setTable] = useState("");
  const [busy, setBusy] = useState(false);
  const err = useFormError();

  async function link() {
    err.clear();
    setBusy(true);
    try {
      onLinked(await api<StandeeCode>(`/sales/codes/${code}/link`, { method: "POST", body: { restaurantId: picked.id, tableId: table } }));
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={`Link to ${picked.name}`}>
      <div className="space-y-4">
        {err.general && <Banner tone="bad">{err.general}</Banner>}
        {data && data.tables.length > 0 && (
          <Field id="tbl" label="Table" hint="Optional. Pick one if this standee stays on a single table: guests can then order to that table once the restaurant has table ordering.">
            <Select id="tbl" value={table} onChange={(e) => setTable(e.target.value)}>
              <option value="">Any table (menu only)</option>
              {data.tables.map((t) => <option key={t.id} value={t.id}>{t.area ? `${t.area} · ` : ""}{t.name}</option>)}
            </Select>
          </Field>
        )}
        <div className="flex gap-2">
          {!picked.created && <Button onClick={onBack}>Back</Button>}
          <Button variant="primary" busy={busy} className="flex-1" onClick={() => void link()}>Link this standee</Button>
        </div>
        {picked.created && <p className="text-[13px] text-muted">{picked.name} is created. Link the standee to finish.</p>}
      </div>
    </Card>
  );
}

/** After signing up a new restaurant: hand the owner their login. */
function OwnerHandover({ picked }: { picked: Picked }) {
  const toast = useToast();
  const msg = ownerMessage(picked.name, picked.email ?? "", picked.created!, typeof window === "undefined" ? "" : window.location.origin);
  async function copy() {
    try {
      await navigator.clipboard.writeText(msg);
      toast("Copied");
    } catch {
      toast("Couldn't copy. Select the text and copy it.");
    }
  }
  return (
    <div className="mb-6">
      <Banner tone="ok">Done. Scan the standee again to check it opens {picked.name}&apos;s menu.{picked.created?.emailed ? " The owner was emailed their login link." : ""}</Banner>
      <Card title="Send the owner their login" className="mt-4">
        <textarea readOnly rows={5} value={msg} aria-label="Message for the owner" className="w-full rounded-md bg-subtle p-3 font-mono text-[12px] text-ink ring-1 ring-line" />
        <div className="mt-3 flex flex-wrap gap-2">
          {picked.phone && <a href={whatsappLink(picked.phone, msg)} target="_blank" rel="noreferrer"><Button variant="primary">Send on WhatsApp</Button></a>}
          <Button onClick={() => void copy()}>Copy message</Button>
        </div>
      </Card>
    </div>
  );
}
