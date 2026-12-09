"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Dialog, Empty, Field, Input, Menu, PageHeader, Select, SkeletonRows, Switch } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { ago, date } from "@/lib/format";
import { cleanCode, type StandeeCode } from "@/lib/standees";

interface Batch { id: string; name: string; size: number; note: string; assignedTo: string | null; assignedName: string | null; createdAt: string; linked: number; disabled: number; scans: number }
interface Person { id: string; name: string; email: string; disabled: boolean; lastLoginAt: string | null; linked: number; linkedThisMonth: number; restaurantsCreated: number }
interface Data { batches: Batch[]; team: Person[]; linkBase: string }

export default function StandeesAdmin() {
  const { data, loading, reload } = useApi<Data>("/admin/standees");
  const [dialog, setDialog] = useState<{ kind: "batch"; batch?: Batch } | { kind: "person" } | { kind: "code"; code: string } | null>(null);
  const [find, setFind] = useState("");
  const toast = useToast();
  const team = (data?.team ?? []).filter((p) => !p.disabled);

  async function removePerson(p: Person) {
    if (!window.confirm(`Take sales access away from ${p.name}? Standees they linked stay linked; their batches go back to the shared pool.`)) return;
    try {
      await api(`/admin/sales-team/${p.id}`, { method: "DELETE" });
      toast(`${p.name} removed from sales`);
      void reload();
    } catch (e) {
      toast((e as Error).message);
    }
  }

  return (
    <div className="max-w-[1200px]">
      <PageHeader title="Standees" description="QR codes printed in bulk. Sales link each one to a restaurant at its table; scanning it opens that restaurant's menu."
        actions={<Button variant="primary" onClick={() => setDialog({ kind: "batch" })}>New batch</Button>} />

      <form className="mb-6 flex gap-2" onSubmit={(e) => { e.preventDefault(); const c = cleanCode(find); if (c.length === 7) setDialog({ kind: "code", code: c }); }}>
        <Input aria-label="Find a code" placeholder="Find a code, like K7M2QXP" value={find} onChange={(e) => setFind(cleanCode(e.target.value).slice(0, 7))} className="w-60 font-mono tracking-widest" />
        <Button type="submit" disabled={cleanCode(find).length !== 7}>Find</Button>
      </form>

      <Card title="Batches" flush>
        <div className="overflow-x-auto">
          <table className="data-table in-card">
            <thead><tr><th>Batch</th><th className="r">Codes</th><th className="r">Linked</th><th className="r">Scans</th><th>Carried by</th><th>Made</th><th className="w-10" /></tr></thead>
            <tbody>
              {loading && !data ? <SkeletonRows cols={7} /> : data?.batches.map((b) => (
                <tr key={b.id}>
                  <td><div className="font-medium text-heading">{b.name}</div>{b.note && <div className="text-[13px] text-muted">{b.note}</div>}</td>
                  <td className="r num">{b.size}{b.disabled > 0 && <div className="text-[12px] text-muted">{b.disabled} off</div>}</td>
                  <td className="r num">{b.linked}</td>
                  <td className="r num">{b.scans}</td>
                  <td>{b.assignedName ?? <span className="text-muted">Anyone in sales</span>}</td>
                  <td className="text-muted">{date(b.createdAt)}</td>
                  <td>
                    <Menu label={`${b.name} actions`} items={[
                      { label: "Print sheet", onSelect: () => window.open(`/admin/standees/${b.id}/print`, "_blank") },
                      { label: "Download CSV for the printer", onSelect: () => { window.location.href = `/api/admin/standees/batches/${b.id}/codes?format=csv`; } },
                      { label: "Edit or hand over", onSelect: () => setDialog({ kind: "batch", batch: b }) },
                    ]} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data && data.batches.length === 0 && <div className="px-5"><Empty title="No batches yet" action={<Button variant="primary" onClick={() => setDialog({ kind: "batch" })}>New batch</Button>}>Make a batch of codes, print them on stickers or standees, and hand them to your sales team.</Empty></div>}
      </Card>

      <Card title="Sales team" description="They sign in on their phone at /sales to sign up restaurants and link standees. Nothing else." className="mt-6" flush
        actions={<Button size="sm" onClick={() => setDialog({ kind: "person" })}>Add person</Button>}>
        {data && data.team.length === 0 ? <p className="px-5 py-8 text-center text-sm text-muted">No one on the sales team yet.</p> : (
          <div className="overflow-x-auto">
            <table className="data-table in-card">
              <thead><tr><th>Name</th><th className="r">Linked this month</th><th className="r">Linked in all</th><th className="r">Restaurants signed up</th><th>Last signed in</th><th className="w-10" /></tr></thead>
              <tbody>
                {data?.team.map((p) => (
                  <tr key={p.id}>
                    <td><div className="font-medium text-heading">{p.name}{p.disabled && <span className="ml-2"><Badge>Disabled</Badge></span>}</div><div className="text-[13px] text-muted">{p.email}</div></td>
                    <td className="r num">{p.linkedThisMonth}</td>
                    <td className="r num">{p.linked}</td>
                    <td className="r num">{p.restaurantsCreated}</td>
                    <td className="text-muted">{p.lastLoginAt ? ago(p.lastLoginAt) : "Never"}</td>
                    <td><Menu label={`${p.name} actions`} items={[{ label: "Remove from sales", danger: true, onSelect: () => void removePerson(p) }]} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {dialog?.kind === "batch" && <BatchDialog batch={dialog.batch} team={team} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); void reload(); }} />}
      {dialog?.kind === "person" && <PersonDialog onClose={() => setDialog(null)} onSaved={() => void reload()} />}
      {dialog?.kind === "code" && <CodeDialog code={dialog.code} onClose={() => setDialog(null)} onChanged={() => void reload()} />}
    </div>
  );
}

function BatchDialog({ batch, team, onClose, onSaved }: { batch?: Batch; team: Person[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: batch?.name ?? `Batch ${new Date().toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}`, size: "100", note: batch?.note ?? "", assignedTo: batch?.assignedTo ?? "" });
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  async function save() {
    err.clear();
    setBusy(true);
    try {
      const body = { name: f.name, note: f.note, assignedTo: f.assignedTo || null, size: Number(f.size) };
      if (batch) await api(`/admin/standees/batches/${batch.id}`, { method: "PUT", body });
      else await api("/admin/standees/batches", { method: "POST", body });
      onSaved();
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title={batch ? "Edit batch" : "New batch"}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={() => void save()}>{batch ? "Save" : "Make codes"}</Button></>}>
      <div className="space-y-4">
        {err.general && <Banner tone="bad">{err.general}</Banner>}
        <Field id="b-name" label="Name" hint="Something you'll recognise, like the print order." error={err.field("name")}><Input id="b-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        {!batch && <Field id="b-size" label="How many codes" hint="Up to 5,000. Each is unique and never reused." error={err.field("size")}><Input id="b-size" type="number" min={1} max={5000} value={f.size} onChange={(e) => setF({ ...f, size: e.target.value })} className="w-32" /></Field>}
        <Field id="b-who" label="Carried by" hint="Only this person (and admins) can link its codes. Leave open for anyone in sales." error={err.field("assignedTo")}>
          <Select id="b-who" value={f.assignedTo} onChange={(e) => setF({ ...f, assignedTo: e.target.value })}>
            <option value="">Anyone in sales</option>
            {team.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <Field id="b-note" label="Note" hint="Optional, like the printer and sticker size."><Input id="b-note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      </div>
    </Dialog>
  );
}

function PersonDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: "", email: "", sendEmail: true });
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ setPasswordLink: string; emailed: boolean } | null>(null);
  const err = useFormError();
  const toast = useToast();
  async function save() {
    err.clear();
    setBusy(true);
    try {
      setDone(await api<{ setPasswordLink: string; emailed: boolean }>("/admin/sales-team", { method: "POST", body: f }));
      onSaved();
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }
  if (done) {
    const msg = done.setPasswordLink
      ? `You're on the Restrodine sales team.\nChoose your password (works for 7 days): ${done.setPasswordLink}\nThen open ${window.location.origin}/sales on your phone.`
      : `You now have sales access on Restrodine. Open ${window.location.origin}/sales on your phone.`;
    return (
      <Dialog open onClose={onClose} title={`${f.name} added`} footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
        <div className="space-y-3">
          <Banner tone="ok">{done.emailed ? "They were emailed their login link." : "Send them the message below."}</Banner>
          <textarea readOnly rows={4} value={msg} aria-label="Message" className="w-full rounded-md bg-subtle p-3 font-mono text-[12px] text-ink ring-1 ring-line" />
          <Button onClick={() => void navigator.clipboard.writeText(msg).then(() => toast("Copied"), () => toast("Couldn't copy"))}>Copy message</Button>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog open onClose={onClose} title="Add to the sales team"
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={() => void save()}>Add</Button></>}>
      <div className="space-y-4">
        {err.general && <Banner tone="bad">{err.general}</Banner>}
        <Field id="p-name" label="Name" error={err.field("name")}><Input id="p-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field id="p-email" label="Email" hint="They sign in with this." error={err.field("email")}><Input id="p-email" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <label className="flex items-center justify-between gap-3 text-sm text-ink">Email them their login link<Switch checked={f.sendEmail} onChange={(v) => setF({ ...f, sendEmail: v })} label="Email them" /></label>
      </div>
    </Dialog>
  );
}

function CodeDialog({ code, onClose, onChanged }: { code: string; onClose: () => void; onChanged: () => void }) {
  const { data, error, setData } = useApi<{ code: StandeeCode; days: { day: string; n: number }[] | null }>(`/admin/standees/codes/${code}`);
  const [moving, setMoving] = useState(false);
  const toast = useToast();
  const c = data?.code;
  const month = (data?.days ?? []).reduce((n, d) => n + d.n, 0);

  async function act(path: string, body?: unknown, msg?: string) {
    try {
      const next = await api<StandeeCode>(`/admin/standees/codes/${code}/${path}`, { method: "POST", body });
      setData({ code: next, days: data?.days ?? null });
      if (msg) toast(msg);
      setMoving(false);
      onChanged();
    } catch (e) {
      toast((e as Error).message);
    }
  }

  return (
    <Dialog open onClose={onClose} title={`Code ${code}`} width={520} footer={<Button onClick={onClose}>Close</Button>}>
      {error ? <Banner tone="bad">{error.message}</Banner> : !c ? <SkeletonRows cols={1} /> : (
        <div className="space-y-4 text-sm">
          <dl className="space-y-2">
            {[
              ["From", c.own ? "The restaurant's own QR (Print studio)" : `${c.batchName}${c.assignedName ? ` · ${c.assignedName}` : ""}`],
              ["Linked to", c.restaurantName ? <Link key="r" href={`/admin/restaurants/${c.restaurantId}`} className="font-medium text-brand hover:underline">{c.restaurantName}{c.tableName ? ` · Table ${c.tableName}` : ""}</Link> : "Nothing yet"],
              ["Linked by", c.linkedByName ? `${c.linkedByName}, ${ago(c.linkedAt)}` : "—"],
              ["Scans", `${c.scans} in all, ${month} in the last 30 days`],
              ["Status", c.disabledAt ? `Switched off ${date(c.disabledAt)}` : "In use"],
              ["Link", <span key="l" className="font-mono text-[12px]">{c.link}</span>],
            ].map(([k, v], i) => <div key={i} className="flex justify-between gap-4"><dt className="text-muted">{k}</dt><dd className="text-right text-heading">{v}</dd></div>)}
          </dl>
          {moving ? <MoveCode onPick={(id, tableId) => void act("link", { restaurantId: id, tableId }, "Linked")} onCancel={() => setMoving(false)} /> : (
            <div className="flex flex-wrap gap-2 border-t border-line pt-4">
              {!c.own && <Button onClick={() => setMoving(true)}>{c.restaurantId ? "Move to another restaurant" : "Link to a restaurant"}</Button>}
              {c.restaurantId && !c.own && <Button onClick={() => void act("unlink", undefined, "Unlinked")}>Unlink</Button>}
              <Button variant={c.disabledAt ? "secondary" : "danger"} onClick={() => void act("disable", { disabled: !c.disabledAt }, c.disabledAt ? "Switched back on" : "Switched off")}>{c.disabledAt ? "Switch back on" : "Switch off (lost or damaged)"}</Button>
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}

function MoveCode({ onPick, onCancel }: { onPick: (restaurantId: string, tableId: string) => void; onCancel: () => void }) {
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const { data } = useApi<{ restaurants: { id: string; name: string; plan: string }[] }>(query.length >= 2 ? `/sales/restaurants?q=${encodeURIComponent(query)}` : null);
  return (
    <div className="space-y-2 border-t border-line pt-4">
      <Input autoFocus aria-label="Search restaurants" placeholder="Restaurant name or owner email" value={q} onChange={(e) => setQ(e.target.value)} />
      <ul className="max-h-48 divide-y divide-line overflow-y-auto rounded-md ring-1 ring-line">
        {(data?.restaurants ?? []).map((r) => (
          <li key={r.id}><button type="button" onClick={() => onPick(r.id, "")} className="flex w-full justify-between px-3 py-2 text-left hover:bg-subtle"><span className="text-heading">{r.name}</span><span className="text-muted">{r.plan}</span></button></li>
        ))}
      </ul>
      <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
    </div>
  );
}
