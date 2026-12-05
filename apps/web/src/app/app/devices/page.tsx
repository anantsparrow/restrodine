"use client";
import { useState } from "react";
import { has, useMe } from "@/components/app-shell";
import { IconPlus } from "@/components/icons";
import { QR } from "@/components/qr";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Dialog, Field, Input, Menu, PageHeader, Select, SkeletonRows } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { dateTime } from "@/lib/format";
import type { Terminal } from "@/lib/till";

interface Branch { id: string; name: string }
interface Kiosk { id: string; branchId: string; branch: string; name: string; token: string; dineIn: boolean; payOnline: boolean; isActive: boolean; lastSeenAt: string | null; orders7: number }

/** A kiosk reloads its menu every five minutes, so one not heard from in fifteen is probably off. */
function seen(at: string | null) {
  if (!at) return { label: "Never opened", tone: "neutral" as const };
  const mins = (Date.now() - new Date(at).getTime()) / 60_000;
  if (mins < 15) return { label: "On now", tone: "ok" as const };
  return { label: `Last on ${dateTime(at)}`, tone: "neutral" as const };
}

export default function DevicesPage() {
  const { me } = useMe();
  const multiPos = has(me, "multi_pos");
  const kiosk = has(me, "kiosk");
  return (
    <div>
      <PageHeader title="Devices" description="The tills that take payments and the screens guests order from." />
      <div className="space-y-6">
        {multiPos && <Tills />}
        {kiosk && <Kiosks />}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- tills */

function Tills() {
  const { data, loading, reload } = useApi<{ terminals: Terminal[]; branches: Branch[] }>("/terminals");
  const [editing, setEditing] = useState<Terminal | "new" | null>(null);
  const toast = useToast();
  const many = (data?.branches.length ?? 0) > 1;
  const branchName = (id: string) => data?.branches.find((b) => b.id === id)?.name ?? "";

  async function setActive(t: Terminal, on: boolean) {
    try {
      await api(`/terminals/${t.id}`, { method: "PATCH", body: { name: t.name, isActive: on } });
      toast(on ? `${t.name} switched on` : `${t.name} switched off`);
      void reload();
    } catch (e) { toast((e as Error).message, "bad"); }
  }

  return (
    <Card flush title="Tills" description="Each till keeps its own cash drawer and shift close. A device picks its till on the POS or Register page; without one it uses the main register."
      actions={<Button onClick={() => setEditing("new")}><IconPlus />Add till</Button>}>
      <div className="overflow-x-auto">
        <table className="data-table in-card">
          <thead><tr><th>Till</th>{many && <th>Branch</th>}<th>Drawer</th><th>Status</th><th className="w-10" /></tr></thead>
          <tbody>
            {loading && !data ? <SkeletonRows cols={many ? 5 : 4} rows={2} /> : data?.terminals.length === 0 ? (
              <tr><td colSpan={5} className="py-8 text-center text-muted">No tills yet. Every branch already has its main register; add a till for each extra counter.</td></tr>
            ) : data?.terminals.map((t) => (
              <tr key={t.id}>
                <td className="font-medium text-heading">{t.name}</td>
                {many && <td className="text-muted">{branchName(t.branchId)}</td>}
                <td className="text-muted">{t.registerOpen ? "Open" : "Closed"}</td>
                <td>{t.isActive ? <Badge tone="ok">On</Badge> : <Badge>Off</Badge>}</td>
                <td className="r">
                  <Menu items={[{ label: "Rename", onSelect: () => setEditing(t) }, t.isActive ? { label: "Switch off", onSelect: () => void setActive(t, false) } : { label: "Switch on", onSelect: () => void setActive(t, true) }]} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editing && data && <TillDialog till={editing === "new" ? null : editing} branches={data.branches} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void reload(); toast("Till saved"); }} />}
    </Card>
  );
}

function TillDialog({ till, branches, onClose, onSaved }: { till: Terminal | null; branches: Branch[]; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(till?.name ?? "");
  const [branchId, setBranchId] = useState(till?.branchId ?? branches[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  async function save(e: React.FormEvent) {
    e.preventDefault();
    err.clear();
    setBusy(true);
    try {
      await api(till ? `/terminals/${till.id}` : "/terminals", { method: till ? "PATCH" : "POST", body: { name, branchId, isActive: till?.isActive ?? true } });
      onSaved();
    } catch (x) { err.set(x); setBusy(false); }
  }
  return (
    <Dialog open onClose={onClose} title={till ? "Rename till" : "Add a till"} width={420}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="till-form" busy={busy}>{till ? "Save" : "Add till"}</Button></>}>
      <form id="till-form" onSubmit={save} className="space-y-4">
        <Field id="till-name" label="Name" hint="As staff call it, such as Counter 2 or Bar." error={err.field("name")}>
          <Input id="till-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoFocus invalid={!!err.field("name")} />
        </Field>
        {!till && branches.length > 1 && (
          <Field id="till-branch" label="Branch" error={err.field("branchId")}>
            <Select id="till-branch" value={branchId} onChange={(e) => setBranchId(e.target.value)}>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>
          </Field>
        )}
        {err.general && <Banner tone="bad">{err.general}</Banner>}
      </form>
    </Dialog>
  );
}

/* ---------------------------------------------------------------- kiosks */

function Kiosks() {
  const { data, loading, reload } = useApi<{ kiosks: Kiosk[]; branches: Branch[]; onlinePayments: boolean }>("/kiosks");
  const [editing, setEditing] = useState<Kiosk | "new" | null>(null);
  const [showing, setShowing] = useState<Kiosk | null>(null);
  const toast = useToast();
  const many = (data?.branches.length ?? 0) > 1;

  async function patch(k: Kiosk, change: Partial<Kiosk>, done: string) {
    try {
      await api(`/kiosks/${k.id}`, { method: "PATCH", body: { name: k.name, dineIn: k.dineIn, payOnline: k.payOnline, isActive: k.isActive, ...change } });
      toast(done);
      void reload();
    } catch (e) { toast((e as Error).message, "bad"); }
  }
  async function resetLink(k: Kiosk) {
    if (!window.confirm(`Give ${k.name} a new link? The screen using the old one stops taking orders until you open the new link on it.`)) return;
    try {
      const r = await api<{ token: string }>(`/kiosks/${k.id}/reset`, { method: "POST" });
      toast("New link made");
      await reload();
      setShowing({ ...k, token: r.token, lastSeenAt: null });
    } catch (e) { toast((e as Error).message, "bad"); }
  }
  async function remove(k: Kiosk) {
    if (!window.confirm(`Delete ${k.name}? Its link stops working. Orders already placed on it are kept.`)) return;
    try {
      await api(`/kiosks/${k.id}`, { method: "DELETE" });
      toast("Kiosk deleted");
      void reload();
    } catch (e) { toast((e as Error).message, "bad"); }
  }

  return (
    <Card flush title="Self-order kiosks" description="A tablet or touch screen where walk-in guests order and get a number. Open its link once on the device and leave it there."
      actions={<Button onClick={() => setEditing("new")}><IconPlus />Add kiosk</Button>}>
      <div className="overflow-x-auto">
        <table className="data-table in-card">
          <thead><tr><th>Kiosk</th>{many && <th>Branch</th>}<th>Takes</th><th>Payment</th><th className="r">Orders, 7 days</th><th>Screen</th><th className="w-10" /></tr></thead>
          <tbody>
            {loading && !data ? <SkeletonRows cols={many ? 7 : 6} rows={2} /> : data?.kiosks.length === 0 ? (
              <tr><td colSpan={7} className="py-8 text-center text-muted">No kiosks yet. Add one, then open its link on the tablet by the door.</td></tr>
            ) : data?.kiosks.map((k) => {
              const s = seen(k.lastSeenAt);
              return (
                <tr key={k.id}>
                  <td><span className="flex items-center gap-2 font-medium text-heading">{k.name}{!k.isActive && <Badge>Off</Badge>}</span></td>
                  {many && <td className="text-muted">{k.branch}</td>}
                  <td className="text-muted">{k.dineIn ? "Eat here and take away" : "Take away"}</td>
                  <td className="text-muted">{k.payOnline && data.onlinePayments ? "On screen or at the counter" : "At the counter"}</td>
                  <td className="r tabular-nums">{k.orders7}</td>
                  <td>{k.isActive ? <Badge tone={s.tone}>{s.label}</Badge> : <span className="text-muted">Switched off</span>}</td>
                  <td className="r">
                    <Menu items={[
                      { label: "Open on a device", onSelect: () => setShowing(k) },
                      { label: "Edit", onSelect: () => setEditing(k) },
                      k.isActive ? { label: "Switch off", onSelect: () => void patch(k, { isActive: false }, `${k.name} switched off`) } : { label: "Switch on", onSelect: () => void patch(k, { isActive: true }, `${k.name} switched on`) },
                      { label: "Make a new link", onSelect: () => void resetLink(k) },
                      { label: "Delete", danger: true, onSelect: () => void remove(k) },
                    ]} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {editing && data && <KioskDialog kiosk={editing === "new" ? null : editing} branches={data.branches} onlinePayments={data.onlinePayments} onClose={() => setEditing(null)}
        onSaved={async (id) => { setEditing(null); toast("Kiosk saved"); await reload(); if (editing === "new") { const r = await api<{ kiosks: Kiosk[] }>("/kiosks"); const k = r.kiosks.find((x) => x.id === id); if (k) setShowing(k); } }} />}
      {showing && <LinkDialog kiosk={showing} onClose={() => setShowing(null)} />}
    </Card>
  );
}

function KioskDialog({ kiosk, branches, onlinePayments, onClose, onSaved }: { kiosk: Kiosk | null; branches: Branch[]; onlinePayments: boolean; onClose: () => void; onSaved: (id: string) => void }) {
  const [f, setF] = useState({ name: kiosk?.name ?? "", branchId: kiosk?.branchId ?? branches[0]?.id ?? "", dineIn: kiosk?.dineIn ?? true, payOnline: kiosk?.payOnline ?? false });
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  async function save(e: React.FormEvent) {
    e.preventDefault();
    err.clear();
    setBusy(true);
    try {
      const r = await api<{ id: string }>(kiosk ? `/kiosks/${kiosk.id}` : "/kiosks", { method: kiosk ? "PATCH" : "POST", body: { ...f, isActive: kiosk?.isActive ?? true } });
      onSaved(r.id);
    } catch (x) { err.set(x); setBusy(false); }
  }
  return (
    <Dialog open onClose={onClose} title={kiosk ? `Edit ${kiosk.name}` : "Add a kiosk"} width={460}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="kiosk-form" busy={busy}>{kiosk ? "Save" : "Add kiosk"}</Button></>}>
      <form id="kiosk-form" onSubmit={save} className="space-y-4">
        <Field id="k-name" label="Name" hint="Where it stands, such as Front door." error={err.field("name")}>
          <Input id="k-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={40} autoFocus invalid={!!err.field("name")} />
        </Field>
        {!kiosk && branches.length > 1 && (
          <Field id="k-branch" label="Branch" hint="Orders from it go to this branch's kitchen.">
            <Select id="k-branch" value={f.branchId} onChange={(e) => setF({ ...f, branchId: e.target.value })}>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>
          </Field>
        )}
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" className="mt-0.5 size-4 accent-[var(--color-brand)]" checked={f.dineIn} onChange={(e) => setF({ ...f, dineIn: e.target.checked })} />
          <span><span className="font-medium text-heading">Offer eat here</span><span className="block text-muted">Guests choose eat here or take away. Off: every order is take away.</span></span>
        </label>
        <label className={`flex items-start gap-3 text-sm ${onlinePayments ? "" : "opacity-60"}`}>
          <input type="checkbox" className="mt-0.5 size-4 accent-[var(--color-brand)]" disabled={!onlinePayments} checked={f.payOnline && onlinePayments} onChange={(e) => setF({ ...f, payOnline: e.target.checked })} />
          <span><span className="font-medium text-heading">Let guests pay on the screen</span>
            <span className="block text-muted">{onlinePayments ? "Through your Razorpay or Stripe account. Guests can still choose to pay at the counter." : "Connect Razorpay or Stripe under Ordering first. Until then guests pay at the counter."}</span></span>
        </label>
        {err.general && <Banner tone="bad">{err.general}</Banner>}
      </form>
    </Dialog>
  );
}

function LinkDialog({ kiosk, onClose }: { kiosk: Kiosk; onClose: () => void }) {
  const url = `${window.location.origin}/kiosk/${kiosk.token}`;
  const toast = useToast();
  return (
    <Dialog open onClose={onClose} title={`Open ${kiosk.name} on its device`} width={520} footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
      <div className="flex gap-5">
        <QR text={url} size={140} />
        <div className="min-w-0 flex-1 text-sm">
          <p className="text-ink">Scan this with the tablet's camera, or type the link into its browser. Then add it to the home screen so it opens full screen.</p>
          <div className="mt-3 flex gap-2">
            <Input readOnly value={url} onFocus={(e) => e.currentTarget.select()} className="font-mono text-[12px]" aria-label="Kiosk link" />
            <Button onClick={() => void navigator.clipboard.writeText(url).then(() => toast("Link copied"), () => toast("Couldn't copy. Select the link and copy it.", "bad"))}>Copy</Button>
          </div>
          <p className="mt-3 text-muted">Anyone with this link can place orders as this kiosk. If a tablet goes missing, make a new link from the kiosk's menu.</p>
        </div>
      </div>
    </Dialog>
  );
}
