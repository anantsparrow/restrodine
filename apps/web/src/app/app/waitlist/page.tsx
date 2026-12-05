"use client";
import { useState } from "react";
import { can, useMe } from "@/components/app-shell";
import { IconPlus } from "@/components/icons";
import { QR } from "@/components/qr";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Dialog, Empty, Field, Input, PageHeader, Select, Skeleton, Switch } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { useLive, useNow } from "@/lib/orders";

interface Party {
  id: string; branchId: string; token: string; name: string; phone: string | null; partySize: number; note: string | null; quotedMins: number | null;
  status: "waiting" | "called" | "seated" | "left" | "cancelled"; source: "staff" | "guest"; table: string | null; calledAt: string | null; doneAt: string | null; createdAt: string;
}
interface Data { branchId: string; list: Party[]; typical: Record<string, number>; selfJoin: boolean; tables: { id: string; name: string; seats: number; busy: boolean }[]; joinUrl: string; sms: boolean }

const bucket = (n: number) => (n <= 2 ? "small" : n <= 4 ? "medium" : "large");
const mins = (now: number, iso: string) => Math.max(0, Math.round((now - new Date(iso).getTime()) / 60000));

export default function WaitlistPage() {
  const { me } = useMe();
  const { data, reload } = useApi<Data>("/waitlist");
  useLive(() => void reload());
  const now = useNow(15_000);
  const [adding, setAdding] = useState(false);
  const [seating, setSeating] = useState<Party | null>(null);
  const [door, setDoor] = useState(false);
  const toast = useToast();
  if (!data) return <div className="space-y-4"><Skeleton className="h-10 w-56" /><Skeleton className="h-64" /></div>;
  const open = data.list.filter((p) => p.status === "waiting" || p.status === "called");
  const done = data.list.filter((p) => p.status !== "waiting" && p.status !== "called").reverse();
  const seatedToday = done.filter((p) => p.status === "seated");
  const avgWait = seatedToday.length ? Math.round(seatedToday.reduce((s, p) => s + (new Date(p.doneAt!).getTime() - new Date(p.createdAt).getTime()) / 60000, 0) / seatedToday.length) : null;

  async function status(p: Party, s: Party["status"], tableId = "") {
    try {
      await api(`/waitlist/${p.id}/status`, { method: "POST", body: { status: s, tableId } });
      toast(s === "called" ? (p.phone && data!.sms ? `${p.name} called, and texted` : `${p.name} called`) : s === "seated" ? `${p.name} seated` : `${p.name} removed`);
      void reload();
    } catch (e) { toast((e as Error).message, "bad"); }
  }

  return (
    <div>
      <PageHeader title="Waitlist" description={`${open.length} waiting · ${open.reduce((s, p) => s + p.partySize, 0)} guests${avgWait != null ? ` · seated today after ${avgWait} min on average` : ""}`}
        actions={<><Button onClick={() => setDoor(true)}>Door QR code</Button><Button variant="primary" onClick={() => setAdding(true)}><IconPlus />Add party</Button></>} />
      <div className="grid gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card flush title="Waiting">
          {open.length === 0 ? <div className="p-6"><Empty title="Nobody waiting">Add a party when tables are full. Their wait is timed and you can text them when a table frees up.</Empty></div> : (
            <ol className="divide-y divide-line">
              {open.map((p, i) => {
                const waited = mins(now, p.createdAt);
                const over = p.quotedMins != null && waited > p.quotedMins;
                const fit = data.tables.filter((t) => !t.busy && t.seats >= p.partySize).sort((a, b) => a.seats - b.seats)[0];
                return (
                  <li key={p.id} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
                    <span className="grid size-8 place-items-center rounded-full bg-subtle text-sm font-semibold text-heading tabular-nums">{i + 1}</span>
                    <div className="min-w-0 flex-1">
                      <p className="text-[15px] font-medium text-heading">{p.name} <span className="font-normal text-muted">· {p.partySize} {p.partySize === 1 ? "guest" : "guests"}</span>
                        {p.source === "guest" && <span className="ml-2"><Badge tone="neutral">Joined by QR</Badge></span>}
                        {p.status === "called" && <span className="ml-2"><Badge tone="ok">Called {p.calledAt ? `${mins(now, p.calledAt)} min ago` : ""}</Badge></span>}</p>
                      <p className="text-[13px] text-muted">
                        <span className={over ? "font-medium text-bad" : ""}>Waiting {waited} min{p.quotedMins != null ? ` of ${p.quotedMins} quoted` : ""}</span>
                        {p.phone ? ` · ${p.phone}` : ""}{p.note ? ` · ${p.note}` : ""}{fit ? ` · ${fit.name} is free` : ""}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <Button size="sm" onClick={() => void status(p, "called")}>{p.status === "called" ? "Call again" : "Table ready"}</Button>
                      <Button size="sm" variant="primary" onClick={() => setSeating(p)}>Seat</Button>
                      <Button size="sm" variant="ghost" onClick={() => void status(p, "left")}>Left</Button>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </Card>
        <div className="space-y-5">
          <Card title="Usual wait" description="How long parties waited to be seated over the last four weeks.">
            <dl className="grid grid-cols-3 gap-3 text-sm">
              {[["small", "1–2"], ["medium", "3–4"], ["large", "5+"]].map(([k, l]) => (
                <div key={k}><dt className="text-muted">{l} guests</dt><dd className="text-lg font-semibold text-heading tabular-nums">{data.typical[k] != null ? `${data.typical[k]} min` : "–"}</dd></div>
              ))}
            </dl>
          </Card>
          <Card flush title="Earlier today">
            {done.length === 0 ? <p className="px-5 py-4 text-sm text-muted">Nobody yet.</p> : (
              <ul className="divide-y divide-line text-sm">
                {done.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-3 px-5 py-2.5">
                    <span className="truncate text-body">{p.name} · {p.partySize}</span>
                    <span className="shrink-0 text-muted">{p.status === "seated" ? `Seated${p.table ? ` at ${p.table}` : ""} after ${Math.round((new Date(p.doneAt!).getTime() - new Date(p.createdAt).getTime()) / 60000)} min` : p.status === "left" ? "Left" : "Cancelled"}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
      {adding && <AddDialog data={data} onClose={() => setAdding(false)} onDone={() => { setAdding(false); void reload(); }} />}
      {seating && (
        <Dialog open onClose={() => setSeating(null)} title={`Seat ${seating.name}`} footer={<Button onClick={() => setSeating(null)}>Cancel</Button>}>
          <p className="mb-3 text-sm text-muted">{seating.partySize} guests. Free tables first.</p>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            {[...data.tables].sort((a, b) => Number(a.busy) - Number(b.busy) || Number(a.seats < seating.partySize) - Number(b.seats < seating.partySize) || a.seats - b.seats).map((t) => (
              <button key={t.id} type="button" onClick={() => { const p = seating; setSeating(null); void status(p, "seated", t.id); }}
                className={`rounded-md px-3 py-2.5 text-left ring-1 ring-inset ${t.busy ? "text-faint ring-line" : t.seats < seating.partySize ? "text-muted ring-line-strong" : "bg-brand-soft text-heading ring-brand/50"}`}>
                <span className="block font-semibold">{t.name}</span><span className="text-[12px]">{t.busy ? "In use" : `${t.seats} seats`}</span>
              </button>
            ))}
          </div>
          <Button className="mt-4" size="sm" variant="ghost" onClick={() => { const p = seating; setSeating(null); void status(p, "seated"); }}>Seat without choosing a table</Button>
        </Dialog>
      )}
      {door && <DoorDialog data={data} canEdit={can(me, "settings.manage")} onClose={() => setDoor(false)} onSaved={() => void reload()} />}
    </div>
  );
}

function AddDialog({ data, onClose, onDone }: { data: Data; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ name: "", phone: "", partySize: 2, note: "", quotedMins: "" });
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const typical = data.typical[bucket(f.partySize)];
  async function save(e: React.FormEvent) {
    e.preventDefault();
    err.clear();
    setBusy(true);
    try {
      await api("/waitlist", { method: "POST", body: { branchId: data.branchId, name: f.name, phone: f.phone, partySize: f.partySize, note: f.note, quotedMins: f.quotedMins === "" ? null : Number(f.quotedMins) } });
      onDone();
    } catch (x) { err.set(x); setBusy(false); }
  }
  return (
    <Dialog open onClose={onClose} title="Add a party" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="wait-form" busy={busy}>Add</Button></>}>
      <form id="wait-form" onSubmit={save} className="grid gap-4 sm:grid-cols-2">
        <Field id="w-name" label="Name" error={err.field("name")}><Input id="w-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={60} autoFocus /></Field>
        <Field id="w-size" label="Guests" error={err.field("partySize")}><Select id="w-size" value={f.partySize} onChange={(e) => setF({ ...f, partySize: Number(e.target.value) })}>{Array.from({ length: 20 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}</Select></Field>
        <Field id="w-phone" label="Phone (optional)" error={err.field("phone")} hint={data.sms ? "We text them when you press Table ready." : "To call them when a table frees up."}><Input id="w-phone" type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        <Field id="w-quote" label="Quoted wait (minutes)" error={err.field("quotedMins")} hint={typical ? `Usually about ${typical} min for this size.` : undefined}>
          <Input id="w-quote" inputMode="numeric" value={f.quotedMins} onChange={(e) => setF({ ...f, quotedMins: e.target.value.replace(/\D/g, "").slice(0, 3) })} placeholder={typical ? String(typical) : "20"} />
        </Field>
        <div className="sm:col-span-2"><Field id="w-note" label="Note (optional)"><Input id="w-note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={200} placeholder="High chair, outdoor seating" /></Field></div>
        {err.general && <div className="sm:col-span-2"><Banner tone="bad">{err.general}</Banner></div>}
      </form>
    </Dialog>
  );
}

function DoorDialog({ data, canEdit, onClose, onSaved }: { data: Data; canEdit: boolean; onClose: () => void; onSaved: () => void }) {
  const [on, setOn] = useState(data.selfJoin);
  const toast = useToast();
  async function toggle(v: boolean) {
    setOn(v);
    try { await api("/waitlist-settings", { method: "PUT", body: { selfJoin: v } }); onSaved(); } catch (e) { setOn(!v); toast((e as Error).message, "bad"); }
  }
  return (
    <Dialog open onClose={onClose} title="Join the queue by QR code" width={480} footer={<><Button onClick={onClose}>Close</Button>{on && <Button variant="primary" onClick={() => window.open(`/app/print-studio#waitlist`, "_blank")}>Print poster</Button>}</>}>
      <div className="flex items-start justify-between gap-4">
        <p className="text-sm text-muted">Put the code at the door. Guests scan it, add themselves, and watch their place in the queue on their phone.</p>
        <Switch checked={on} disabled={!canEdit} onChange={(v) => void toggle(v)} label="Guests can join by QR code" />
      </div>
      {on && <div className="mt-5 flex flex-col items-center gap-2"><QR text={data.joinUrl} size={180} /><p className="font-mono text-[12px] text-muted">{data.joinUrl}</p></div>}
    </Dialog>
  );
}
