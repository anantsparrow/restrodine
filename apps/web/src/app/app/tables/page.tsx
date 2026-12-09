"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { can, useMe } from "@/components/app-shell";
import { IconDownload, IconExternal, IconPlus, IconPrint } from "@/components/icons";
import { QR } from "@/components/qr";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Dialog, Empty, Field, Input, Menu, PageHeader, Segmented, Select, Skeleton } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import type { Table, TablesData } from "@/lib/tables";
import { downloadQrPng, menuLink, tableLink } from "@/lib/qr";
import { useQrLinks } from "@/lib/qr-links";


export default function TablesPage() {
  const { me } = useMe();
  const [branchId, setBranchId] = useState("");
  const { data, loading, reload } = useApi<TablesData>(`/tables${branchId ? `?branchId=${branchId}` : ""}`);
  // Printed QR codes use permanent /q/ links; fetched again when a table is added or its QR replaced.
  const { links: qrLinks, error: qrError } = useQrLinks((data?.tables ?? []).map((t) => t.id + t.qrToken).join(","), !!data);
  // Offline (Windows app without internet) the permanent links can't be fetched: fall back to the direct ones.
  const qr = qrLinks ?? (qrError && data ? { menu: menuLink(data.slug, me?.restaurant?.domain), tables: Object.fromEntries(data.tables.map((t) => [t.id, tableLink(data.slug, t.qrToken, me?.restaurant?.domain)])) as Record<string, string> } : null);
  const toast = useToast();
  const [areaFilter, setAreaFilter] = useState("all");
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Table | null>(null);
  const [areaDialog, setAreaDialog] = useState<{ id?: string; name: string } | null>(null);
  const manage = can(me, "tables.manage");
  const full = data?.limit != null && data.total >= data.limit;

  const areas = data?.areas ?? [];
  const tables = (data?.tables ?? []).filter((t) => areaFilter === "all" || (areaFilter === "none" ? !t.areaId : t.areaId === areaFilter));
  const areaName = (id: string | null) => areas.find((a) => a.id === id)?.name;

  async function newQR(t: Table) {
    if (!window.confirm(`Make a new QR code for ${t.name}? The printed code on the table stops working, so print and replace it.`)) return;
    try {
      await api(`/tables/${t.id}/qr`, { method: "POST", body: {} });
      toast(`${t.name} has a new QR code`);
      void reload();
    } catch (e) {
      toast((e as Error).message, "bad");
    }
  }
  async function remove(t: Table) {
    if (!window.confirm(`Delete ${t.name}? Its QR code stops working. Past orders keep the table name.`)) return;
    try {
      await api(`/tables/${t.id}`, { method: "DELETE" });
      toast(`${t.name} was deleted`);
      void reload();
    } catch (e) {
      toast((e as Error).message, "bad");
    }
  }
  async function removeArea(a: { id: string; name: string }) {
    if (!window.confirm(`Delete the ${a.name} area? Its tables stay, without an area.`)) return;
    try {
      await api(`/areas/${a.id}`, { method: "DELETE" });
      setAreaFilter("all");
      void reload();
    } catch (e) {
      toast((e as Error).message, "bad");
    }
  }

  const printHref = `/app/tables/print?branchId=${data?.branchId ?? ""}${areaFilter !== "all" ? `&area=${areaFilter}` : ""}`;

  return (
    <div>
      <PageHeader
        title="Tables"
        description={data ? `${data.total}${data.limit != null ? ` of ${data.limit}` : ""} tables. Each one has its own QR code, so orders arrive with the table number.` : "Each table gets its own QR code."}
        actions={
          <>
            {data && data.tables.length > 0 && <Link href={printHref}><Button><IconPrint />Print QR codes</Button></Link>}
            {data && data.tables.length > 0 && <Link href="/app/print-studio"><Button>Design table tents</Button></Link>}
            {manage && <Button variant="primary" disabled={full} title={full ? "Your plan's table limit is reached" : undefined} onClick={() => setAdding(true)}><IconPlus />Add tables</Button>}
          </>
        }
      />
      {full && <div className="mb-5"><Banner tone="warn">You&apos;ve reached your plan&apos;s limit of {data?.limit} tables. Upgrade to add more.</Banner></div>}

      <div className="mb-5 flex flex-wrap items-center gap-3">
        {data && data.branches.length > 1 && (
          <Select aria-label="Branch" value={data.branchId} onChange={(e) => { setBranchId(e.target.value); setAreaFilter("all"); }} className="w-auto min-w-[180px]">
            {data.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        )}
        {areas.length > 0 && (
          <Segmented label="Area" value={areaFilter} onChange={setAreaFilter} options={[{ value: "all", label: "All" }, ...areas.map((a) => ({ value: a.id, label: a.name })), ...(data?.tables.some((t) => !t.areaId) ? [{ value: "none", label: "No area" }] : [])]} />
        )}
        {manage && (
          <div className="ml-auto flex items-center gap-1">
            {areaFilter !== "all" && areaFilter !== "none" && (
              <Menu label="Area actions" items={[
                { label: "Rename area", onSelect: () => setAreaDialog(areas.find((a) => a.id === areaFilter) ?? null) },
                { label: "Delete area", danger: true, onSelect: () => { const a = areas.find((x) => x.id === areaFilter); if (a) void removeArea(a); } },
              ]} />
            )}
            <Button size="sm" variant="ghost" onClick={() => setAreaDialog({ name: "" })}><IconPlus />Area</Button>
          </div>
        )}
      </div>

      {data && qr && <TakeawayCard link={qr.menu} />}

      {loading && !data ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-44" />)}</div>
      ) : tables.length === 0 ? (
        <Card><Empty title={data?.tables.length ? "No tables in this area" : "No tables yet"} action={manage && !data?.tables.length && <Button variant="primary" onClick={() => setAdding(true)}><IconPlus />Add tables</Button>}>
          {data?.tables.length ? "Move tables here from their menu." : "Add your tables, print their QR codes and stick one on each table. Guests scan, order, and the order arrives with the table number."}
        </Empty></Card>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {tables.map((t) => (
            <li key={t.id} className={`flex flex-col rounded-[10px] bg-bg shadow-card ring-1 ring-line ${t.isActive ? "" : "opacity-60"}`}>
              <div className="flex items-start justify-between gap-2 px-4 pt-3.5">
                <div className="min-w-0">
                  <p className="truncate text-base font-semibold text-heading">{t.name}</p>
                  <p className="text-[13px] text-muted">{t.seats} seat{t.seats === 1 ? "" : "s"}{areaName(t.areaId) ? ` · ${areaName(t.areaId)}` : ""}</p>
                </div>
                {manage && (
                  <Menu label={`${t.name} actions`} items={[
                    { label: "Edit", onSelect: () => setEditing(t) },
                    ...(qr?.tables[t.id] ? [{ label: "Download QR code", onSelect: () => void downloadQrPng(qr.tables[t.id], `${t.name}-qr.png`) }] : []),
                    { label: "Replace QR code", onSelect: () => void newQR(t) },
                    { label: "Delete", danger: true, onSelect: () => void remove(t) },
                  ]} />
                )}
              </div>
              <div className="flex items-end justify-between gap-3 px-4 pt-2 pb-3.5">
                {t.isActive ? <Badge tone="ok">Taking orders</Badge> : <Badge>Paused</Badge>}
                {qr?.tables[t.id] ? <QR text={qr.tables[t.id]} size={76} className="rounded ring-1 ring-line" /> : <Skeleton className="size-[76px]" />}
              </div>
              <div className="flex border-t border-line text-[13px]">
                <a href={tableLink(data!.slug, t.qrToken, me?.restaurant?.domain)} target="_blank" rel="noreferrer" className="flex flex-1 items-center justify-center gap-1.5 py-2 text-muted hover:bg-subtle hover:text-heading"><IconExternal />Open menu</a>
                <button type="button" disabled={!qr?.tables[t.id]} onClick={() => qr?.tables[t.id] && void downloadQrPng(qr.tables[t.id], `${t.name}-qr.png`)} className="flex flex-1 items-center justify-center gap-1.5 border-l border-line py-2 text-muted hover:bg-subtle hover:text-heading"><IconDownload />PNG</button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {adding && data && <AddTables data={data} defaultArea={areaFilter !== "all" && areaFilter !== "none" ? areaFilter : ""} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); void reload(); }} />}
      {editing && data && <EditTable table={editing} areas={areas} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void reload(); }} />}
      {areaDialog && data && <AreaDialog area={areaDialog} branchId={data.branchId} onClose={() => setAreaDialog(null)} onSaved={() => { setAreaDialog(null); void reload(); }} />}
    </div>
  );
}

/** The counter or window QR: orders without a table come in as takeaway. */
function TakeawayCard({ link }: { link: string }) {
  return (
    <div className="mb-5 flex items-center gap-4 rounded-[10px] bg-bg px-4 py-3 shadow-card ring-1 ring-line">
      <QR text={link} size={52} className="rounded ring-1 ring-line" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-heading">Menu link without a table</p>
        <p className="truncate text-[13px] text-muted">{link} · for your counter, door or social profiles. Orders from it come in as takeaway when takeaway is on.</p>
      </div>
      <Button size="sm" onClick={() => void downloadQrPng(link, "menu-qr.png")}><IconDownload />PNG</Button>
      <Button size="sm" variant="ghost" onClick={() => void navigator.clipboard.writeText(link)}>Copy link</Button>
    </div>
  );
}

function AddTables({ data, defaultArea, onClose, onSaved }: { data: TablesData; defaultArea: string; onClose: () => void; onSaved: () => void }) {
  const [mode, setMode] = useState<"many" | "one">(data.tables.length ? "one" : "many");
  const [name, setName] = useState("");
  const [prefix, setPrefix] = useState("T");
  const [from, setFrom] = useState(String(data.tables.length + 1));
  const [to, setTo] = useState(String(data.tables.length + 10));
  const [seats, setSeats] = useState("4");
  const [areaId, setAreaId] = useState(defaultArea);
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const toast = useToast();
  const count = Math.max(0, (Number(to) || 0) - (Number(from) || 0) + 1);
  async function save() {
    setBusy(true);
    err.clear();
    try {
      const body = { branchId: data.branchId, areaId: areaId || null, seats: Number(seats) || 4, ...(mode === "one" ? { name } : { prefix, from: Number(from), to: Number(to) }) };
      const r = await api<{ created: number; skipped: number }>("/tables", { method: "POST", body });
      toast(`${r.created} table${r.created === 1 ? "" : "s"} added${r.skipped ? `, ${r.skipped} already existed` : ""}`);
      onSaved();
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title="Add tables" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={() => void save()}>{mode === "one" ? "Add table" : `Add ${count} tables`}</Button></>}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Segmented label="How many" value={mode} onChange={setMode} options={[{ value: "many", label: "A numbered run" }, { value: "one", label: "One table" }]} />
        {mode === "one" ? (
          <Field id="t-name" label="Table name" error={err.field("name")}><Input id="t-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Window 2" invalid={!!err.field("name")} /></Field>
        ) : (
          <div className="grid grid-cols-3 gap-3">
            <Field id="t-prefix" label="Prefix" error={err.field("prefix")}><Input id="t-prefix" value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder="T" /></Field>
            <Field id="t-from" label="From"><Input id="t-from" type="number" min={0} value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field id="t-to" label="To" error={err.field("to")}><Input id="t-to" type="number" min={0} value={to} onChange={(e) => setTo(e.target.value)} /></Field>
            <p className="col-span-3 -mt-1 text-[13px] text-muted">Makes {prefix}{from || 0} to {prefix}{to || 0}. Names that already exist are skipped.</p>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field id="t-seats" label="Seats" error={err.field("seats")}><Input id="t-seats" type="number" min={1} max={100} value={seats} onChange={(e) => setSeats(e.target.value)} /></Field>
          <Field id="t-area" label="Area" error={err.field("areaId")}>
            <Select id="t-area" value={areaId} onChange={(e) => setAreaId(e.target.value)}><option value="">No area</option>{data.areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select>
          </Field>
        </div>
        {err.general && <p role="alert" className="text-sm text-bad">{err.general}</p>}
      </form>
    </Dialog>
  );
}

function EditTable({ table, areas, onClose, onSaved }: { table: Table; areas: { id: string; name: string }[]; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(table.name);
  const [seats, setSeats] = useState(String(table.seats));
  const [areaId, setAreaId] = useState(table.areaId ?? "");
  const [active, setActive] = useState(table.isActive);
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const toast = useToast();
  async function save() {
    setBusy(true);
    err.clear();
    try {
      await api(`/tables/${table.id}`, { method: "PATCH", body: { name, seats: Number(seats), areaId: areaId || null, isActive: active } });
      toast("Table saved");
      onSaved();
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title={`Edit ${table.name}`} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={() => void save()}>Save</Button></>}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Field id="e-name" label="Table name" error={err.field("name")}><Input id="e-name" value={name} onChange={(e) => setName(e.target.value)} invalid={!!err.field("name")} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field id="e-seats" label="Seats" error={err.field("seats")}><Input id="e-seats" type="number" min={1} max={100} value={seats} onChange={(e) => setSeats(e.target.value)} /></Field>
          <Field id="e-area" label="Area"><Select id="e-area" value={areaId} onChange={(e) => setAreaId(e.target.value)}><option value="">No area</option>{areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
        </div>
        <Field id="e-active" label="Orders from this table">
          <Select id="e-active" value={active ? "on" : "off"} onChange={(e) => setActive(e.target.value === "on")}><option value="on">Taking orders</option><option value="off">Paused (the QR shows the menu only)</option></Select>
        </Field>
        {err.general && <p role="alert" className="text-sm text-bad">{err.general}</p>}
      </form>
    </Dialog>
  );
}

function AreaDialog({ area, branchId, onClose, onSaved }: { area: { id?: string; name: string }; branchId: string; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(area.name);
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  async function save() {
    setBusy(true);
    err.clear();
    try {
      await api(area.id ? `/areas/${area.id}` : "/areas", { method: area.id ? "PATCH" : "POST", body: { name, branchId } });
      onSaved();
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title={area.id ? "Rename area" : "New area"} width={400} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={() => void save()}>{area.id ? "Save" : "Add area"}</Button></>}>
      <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Field id="a-name" label="Name" hint="Like Ground floor, Terrace or Bar." error={err.field("name") ?? err.general}><Input id="a-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} invalid={!!err.field("name")} /></Field>
      </form>
    </Dialog>
  );
}
