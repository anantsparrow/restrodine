"use client";
import { useMemo, useState } from "react";
import { can, useMe } from "@/components/app-shell";
import { bookLink } from "@/lib/qr";
import { CustomerFields, fmtPhone } from "@/components/guests";
import { IconArrowLeft, IconArrowRight, IconExternal, IconGear, IconPlus } from "@/components/icons";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Dialog, Field, Input, Menu, PageHeader, Segmented, Select, Skeleton, Switch, Textarea } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { useLive } from "@/lib/orders";

type Status = "requested" | "confirmed" | "seated" | "completed" | "cancelled" | "no_show";
interface Booking {
  id: string; branchId: string; customerId: string | null; name: string; phone: string; email: string | null; partySize: number; startsAt: string; endsAt: string;
  tableId: string | null; table: string | null; status: Status; source: string; occasion: string | null; notes: string | null; visits: number; createdAt: string;
}
interface Settings {
  online: boolean; autoConfirm: boolean; slotMinutes: number; durationMinutes: number; minParty: number; maxParty: number; leadMinutes: number; daysAhead: number;
  maxCoversSlot: number | null; hours: Record<string, [string, string][]>; note: string;
}
interface Data { branchId: string; branches: { id: string; name: string }[]; date: string; reservations: Booking[]; tables: { id: string; name: string; seats: number; area: string | null }[]; settings: Settings; slug: string }

const STATUS: Record<Status, { label: string; tone: "neutral" | "ok" | "warn" | "bad" }> = {
  requested: { label: "Requested", tone: "warn" }, confirmed: { label: "Confirmed", tone: "neutral" }, seated: { label: "Seated", tone: "ok" },
  completed: { label: "Completed", tone: "neutral" }, cancelled: { label: "Cancelled", tone: "bad" }, no_show: { label: "No-show", tone: "bad" },
};
const SOURCE: Record<string, string> = { staff: "Staff", online: "Online", phone: "Phone", walk_in: "Walk-in" };
const LIVE: Status[] = ["requested", "confirmed", "seated"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const shift = (d: string, n: number) => { const x = new Date(`${d}T12:00:00`); x.setDate(x.getDate() + n); return x.toLocaleDateString("en-CA"); };
const hm = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false });
const mins = (iso: string, day: string) => (new Date(iso).getTime() - new Date(`${day}T00:00:00`).getTime()) / 60000;

export default function ReservationsPage() {
  const { me } = useMe();
  const [day, setDay] = useState("");
  const [branchId, setBranchId] = useState("");
  const { data, reload } = useApi<Data>(`/reservations?date=${day}${branchId ? `&branchId=${branchId}` : ""}`);
  const [view, setView] = useState<"list" | "timeline">("list");
  const [editing, setEditing] = useState<Booking | "new" | null>(null);
  const [settings, setSettings] = useState(false);
  const [cancelling, setCancelling] = useState<Booking | null>(null);
  const toast = useToast();
  useLive(() => void reload());

  const counts = useMemo(() => {
    const live = data?.reservations.filter((r) => LIVE.includes(r.status) || r.status === "completed") ?? [];
    return { bookings: live.length, covers: live.reduce((s, r) => s + r.partySize, 0), requested: data?.reservations.filter((r) => r.status === "requested").length ?? 0 };
  }, [data]);

  if (!data) return <div className="space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-96" /></div>;
  const today = new Date().toLocaleDateString("en-CA");
  const label = new Date(`${data.date}T12:00:00`).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" });

  async function move(r: Booking, status: Status, msg: string) {
    try { await api(`/reservations/${r.id}/status`, { method: "POST", body: { status } }); toast(msg); void reload(); }
    catch (e) { toast((e as Error).message, "bad"); }
  }
  function actions(r: Booking) {
    const a: { label: string; onSelect: () => void; danger?: boolean }[] = [];
    if (r.status === "requested") a.push({ label: "Confirm", onSelect: () => void move(r, "confirmed", "Booking confirmed") });
    if (r.status === "confirmed") a.push({ label: "Seat now", onSelect: () => void move(r, "seated", `${r.name} seated`) });
    if (r.status === "seated") a.push({ label: "Mark completed", onSelect: () => void move(r, "completed", "Booking completed") });
    if (r.status === "confirmed") a.push({ label: "Mark no-show", onSelect: () => void move(r, "no_show", "Marked as no-show") });
    if (r.status === "cancelled" || r.status === "no_show") a.push({ label: "Restore booking", onSelect: () => void move(r, "confirmed", "Booking restored") });
    if (LIVE.includes(r.status)) a.push({ label: "Edit", onSelect: () => setEditing(r) });
    if (r.status === "requested" || r.status === "confirmed") a.push({ label: "Cancel booking", danger: true, onSelect: () => setCancelling(r) });
    return a;
  }
  const bookingLink = typeof window !== "undefined" ? bookLink(data.slug, me?.restaurant?.domain) : "";

  return (
    <div>
      <PageHeader title="Reservations" description={data.settings.online ? "Guests can book online from your booking page." : "Online booking is off. Staff can still take bookings here."}
        actions={<>
          {data.settings.online && <a href={bookingLink} target="_blank" rel="noreferrer"><Button><IconExternal />Booking page</Button></a>}
          {can(me, "settings.manage") && <Button onClick={() => setSettings(true)}><IconGear />Settings</Button>}
          <Button variant="primary" onClick={() => setEditing("new")}><IconPlus />New booking</Button>
        </>} />

      <div className="mb-5 flex flex-wrap items-center gap-2">
        <div className="flex items-center rounded-md bg-bg shadow-control ring-1 ring-line-strong">
          <button type="button" className="flex h-8 w-8 items-center justify-center text-muted hover:text-heading" aria-label="Previous day" onClick={() => setDay(shift(data.date, -1))}><IconArrowLeft /></button>
          <input type="date" aria-label="Date" value={data.date} onChange={(e) => e.target.value && setDay(e.target.value)} className="h-8 border-x border-line bg-transparent px-2 text-sm outline-none" />
          <button type="button" className="flex h-8 w-8 items-center justify-center text-muted hover:text-heading" aria-label="Next day" onClick={() => setDay(shift(data.date, 1))}><IconArrowRight /></button>
        </div>
        {data.date !== today && <Button onClick={() => setDay(today)}>Today</Button>}
        <span className="ml-1 text-sm font-medium text-heading">{label}</span>
        {data.branches.length > 1 && (
          <Select aria-label="Branch" value={data.branchId} onChange={(e) => setBranchId(e.target.value)} className="w-auto min-w-[150px]">
            {data.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        )}
        <span className="ml-auto text-[13px] text-muted tabular-nums">{counts.bookings} booking{counts.bookings === 1 ? "" : "s"} · {counts.covers} guests{counts.requested ? ` · ${counts.requested} to confirm` : ""}</span>
        <Segmented label="View" value={view} onChange={setView} options={[{ value: "list", label: "List" }, { value: "timeline", label: "Timeline" }]} />
      </div>

      {view === "list" ? (
        <div className="overflow-hidden rounded-[10px] bg-bg shadow-card ring-1 ring-line">
          {data.reservations.length === 0 ? <p className="px-5 py-14 text-center text-sm text-muted">No bookings on this day.</p> : (
            <table className="w-full text-sm">
              <thead className="bg-subtle text-left text-[12px] text-muted"><tr><th className="px-5 py-2 font-medium">Time</th><th className="py-2 font-medium">Guest</th><th className="py-2 text-right font-medium">Party</th><th className="py-2 pl-6 font-medium">Table</th><th className="py-2 font-medium">Notes</th><th className="py-2 font-medium">Status</th><th className="px-5 py-2" /></tr></thead>
              <tbody className="divide-y divide-line">
                {data.reservations.map((r) => {
                  const a = actions(r);
                  const primary = r.status === "requested" ? a[0] : r.status === "confirmed" ? a[0] : null;
                  return (
                    <tr key={r.id} className={`hover:bg-subtle ${LIVE.includes(r.status) || r.status === "completed" ? "" : "text-faint"}`}>
                      <td className="px-5 py-3 font-semibold whitespace-nowrap text-heading tabular-nums">{hm(r.startsAt)}<span className="block text-[12px] font-normal text-muted">to {hm(r.endsAt)}</span></td>
                      <td className="py-3">
                        <span className="text-heading">{r.name}</span>{r.visits > 1 && <span className="ml-1.5 text-[12px] text-brand">{r.visits} visits</span>}
                        <span className="block text-[12px] text-muted tabular-nums">{fmtPhone(r.phone)} · {SOURCE[r.source]}</span>
                      </td>
                      <td className="py-3 text-right font-medium tabular-nums">{r.partySize}</td>
                      <td className="py-3 pl-6">{r.table ?? <span className="text-warn">Not set</span>}</td>
                      <td className="max-w-[240px] py-3 text-[13px] text-muted">{[r.occasion, r.notes].filter(Boolean).join(" · ")}</td>
                      <td className="py-3"><Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge></td>
                      <td className="px-5 py-3"><div className="flex items-center justify-end gap-1">{primary && <Button size="sm" onClick={primary.onSelect}>{primary.label}</Button>}{a.length > 0 && <Menu items={a} />}</div></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      ) : <Timeline data={data} onPick={(r) => setEditing(r)} />}

      {editing && <BookingDialog data={data} booking={editing === "new" ? null : editing} onClose={() => setEditing(null)} onDone={(m) => { setEditing(null); toast(m); void reload(); }} />}
      {settings && <SettingsDialog initial={data.settings} onClose={() => setSettings(false)} onDone={() => { setSettings(false); toast("Booking settings saved"); void reload(); }} />}
      {cancelling && <CancelDialog booking={cancelling} onClose={() => setCancelling(null)} onDone={() => { setCancelling(null); toast("Booking cancelled"); void reload(); }} />}
    </div>
  );
}

/** Tables down the side, hours across, bookings as blocks. */
function Timeline({ data, onPick }: { data: Data; onPick: (r: Booking) => void }) {
  const shown = data.reservations.filter((r) => LIVE.includes(r.status) || r.status === "completed");
  const starts = shown.map((r) => mins(r.startsAt, data.date));
  const ends = shown.map((r) => mins(r.endsAt, data.date));
  const from = Math.max(0, Math.floor(Math.min(11 * 60, ...starts) / 60) * 60);
  const to = Math.min(26 * 60, Math.ceil(Math.max(23 * 60, ...ends) / 60) * 60);
  const span = to - from;
  const hours = Array.from({ length: span / 60 }, (_, i) => from / 60 + i);
  const rows = [...data.tables.map((t) => ({ id: t.id, name: t.name, seats: t.seats })), { id: "", name: "No table", seats: 0 }];
  const pct = (m: number) => `${((m - from) / span) * 100}%`;
  return (
    <div className="overflow-x-auto rounded-[10px] bg-bg shadow-card ring-1 ring-line">
      <div className="min-w-[900px]">
        <div className="flex border-b border-line bg-subtle text-[12px] text-muted">
          <div className="w-32 shrink-0 px-4 py-2 font-medium">Table</div>
          <div className="relative flex-1">{hours.map((h) => <span key={h} className="absolute top-2 -translate-x-1/2 tabular-nums" style={{ left: pct(h * 60) }}>{String(h % 24).padStart(2, "0")}:00</span>)}</div>
        </div>
        {rows.map((t) => {
          const list = shown.filter((r) => (r.tableId ?? "") === t.id);
          if (!t.id && !list.length) return null;
          return (
            <div key={t.id || "none"} className="flex border-b border-line last:border-0">
              <div className="w-32 shrink-0 px-4 py-2.5 text-sm"><span className="font-medium text-heading">{t.name}</span>{t.seats > 0 && <span className="ml-1.5 text-[12px] text-muted">{t.seats}</span>}</div>
              <div className="relative flex-1">
                {hours.map((h) => <span key={h} className="absolute inset-y-0 border-l border-line" style={{ left: pct(h * 60) }} aria-hidden="true" />)}
                {list.map((r) => (
                  <button key={r.id} type="button" onClick={() => onPick(r)} title={`${r.name}, ${r.partySize} guests, ${hm(r.startsAt)} to ${hm(r.endsAt)}`}
                    className={`absolute inset-y-1.5 flex items-center overflow-hidden rounded-md px-2 text-left text-[12px] whitespace-nowrap ring-1 ${r.status === "seated" ? "bg-ok-soft ring-ok/40" : r.status === "requested" ? "bg-warn-soft ring-warn/40" : r.status === "completed" ? "bg-subtle ring-line" : "bg-brand-soft ring-brand/40"}`}
                    style={{ left: pct(mins(r.startsAt, data.date)), width: `calc(${((mins(r.endsAt, data.date) - mins(r.startsAt, data.date)) / span) * 100}% - 2px)` }}>
                    <span className="truncate"><span className="font-medium text-heading">{r.name}</span> <span className="text-muted">· {r.partySize}</span></span>
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function BookingDialog({ data, booking, onClose, onDone }: { data: Data; booking: Booking | null; onClose: () => void; onDone: (msg: string) => void }) {
  const dur = booking ? Math.round((new Date(booking.endsAt).getTime() - new Date(booking.startsAt).getTime()) / 60000) : data.settings.durationMinutes;
  const [f, setF] = useState({
    name: booking?.name ?? "", phone: booking?.phone ?? "", email: booking?.email ?? "", partySize: String(booking?.partySize ?? 2),
    date: booking ? new Date(booking.startsAt).toLocaleDateString("en-CA") : data.date, time: booking ? hm(booking.startsAt) : "20:00",
    durationMinutes: String(dur), tableId: booking?.tableId ?? "", source: booking?.source ?? "phone", occasion: booking?.occasion ?? "", notes: booking?.notes ?? "",
  });
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const party = Number(f.partySize) || 0;
  async function go() {
    err.clear();
    setBusy(true);
    const body = { ...f, branchId: data.branchId, partySize: party, durationMinutes: Number(f.durationMinutes) };
    try {
      if (booking) await api(`/reservations/${booking.id}`, { method: "PATCH", body });
      else await api("/reservations", { method: "POST", body });
      onDone(booking ? "Booking updated" : f.source === "walk_in" ? `${f.name} seated` : "Booking added");
    } catch (e) { err.set(e); setBusy(false); }
  }
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <Dialog open onClose={onClose} title={booking ? `Booking for ${booking.name}` : "New booking"} width={560}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={() => void go()}>{booking ? "Save" : f.source === "walk_in" ? "Seat walk-in" : "Add booking"}</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <p className="mb-1.5 text-[13px] font-medium text-heading">Guest</p>
          <CustomerFields name={f.name} phone={f.phone} required autoFocus={!booking} onChange={(v) => setF({ ...f, ...v })} />
          {(err.field("name") || err.field("phone")) && <p className="mt-1.5 text-[13px] text-bad">{err.field("name") ?? err.field("phone")}</p>}
        </div>
        <Field id="b-date" label="Date" error={err.field("date")}><Input id="b-date" type="date" value={f.date} onChange={set("date")} /></Field>
        <Field id="b-time" label="Time" error={err.field("time")}><Input id="b-time" type="time" step={900} value={f.time} onChange={set("time")} /></Field>
        <Field id="b-party" label="Guests" error={err.field("partySize")}><Input id="b-party" type="number" min={1} max={200} value={f.partySize} onChange={set("partySize")} /></Field>
        <Field id="b-dur" label="Staying for" error={err.field("durationMinutes")}>
          <Select id="b-dur" value={f.durationMinutes} onChange={set("durationMinutes")}>
            {[...new Set([60, 90, 120, 150, 180, 240, Number(f.durationMinutes)])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`}</option>)}
          </Select>
        </Field>
        <Field id="b-table" label="Table" error={err.field("tableId")} hint={!f.tableId ? "You can choose one later." : undefined}>
          <Select id="b-table" value={f.tableId} onChange={set("tableId")}>
            <option value="">Not set</option>
            {data.tables.map((t) => <option key={t.id} value={t.id} disabled={t.seats < party && t.id !== f.tableId}>{t.name} · {t.seats} seats{t.area ? ` · ${t.area}` : ""}{t.seats < party ? " (too small)" : ""}</option>)}
          </Select>
        </Field>
        {!booking ? (
          <Field id="b-src" label="Booked by"><Select id="b-src" value={f.source} onChange={set("source")}><option value="phone">Phone call</option><option value="staff">In person</option><option value="walk_in">Walk-in, seat now</option></Select></Field>
        ) : <div />}
        <Field id="b-occ" label="Occasion" error={err.field("occasion")}><Input id="b-occ" value={f.occasion} onChange={set("occasion")} maxLength={60} placeholder="Birthday" /></Field>
        <Field id="b-email" label="Email" error={err.field("email")}><Input id="b-email" type="email" value={f.email} onChange={set("email")} /></Field>
        <div className="sm:col-span-2"><Field id="b-notes" label="Notes" error={err.field("notes")}><Textarea id="b-notes" rows={2} value={f.notes} onChange={set("notes")} maxLength={500} placeholder="High chair needed" /></Field></div>
      </div>
      {err.general && <div className="mt-4"><Banner tone="bad">{err.general}</Banner></div>}
    </Dialog>
  );
}

function CancelDialog({ booking, onClose, onDone }: { booking: Booking; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("Guest called to cancel");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Dialog open onClose={onClose} title={`Cancel ${booking.name}'s booking?`} width={440}
      footer={<><Button onClick={onClose}>Keep it</Button><Button variant="danger" busy={busy} onClick={async () => {
        setBusy(true);
        try { await api(`/reservations/${booking.id}/status`, { method: "POST", body: { status: "cancelled", reason } }); onDone(); } catch (e) { setErr((e as Error).message); setBusy(false); }
      }}>Cancel booking</Button></>}>
      <Field id="cx-reason" label="Reason"><Input id="cx-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} /></Field>
      {err && <p role="alert" className="mt-3 text-sm text-bad">{err}</p>}
    </Dialog>
  );
}

function SettingsDialog({ initial, onClose, onDone }: { initial: Settings; onClose: () => void; onDone: () => void }) {
  const [s, setS] = useState(initial);
  const [hours, setHours] = useState<Record<string, string>>(() => Object.fromEntries(DAYS.map((_, i) => [String(i), (initial.hours[String(i)] ?? []).map(([a, b]) => `${a}-${b}`).join(", ")])));
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  async function go() {
    err.clear();
    const parsed: Record<string, [string, string][]> = {};
    for (const [d, v] of Object.entries(hours)) {
      const parts = v.split(",").map((x) => x.trim()).filter(Boolean);
      const ranges = parts.map((p) => p.split("-").map((x) => x.trim()) as [string, string]);
      if (ranges.some((r) => r.length !== 2 || !/^\d{2}:\d{2}$/.test(r[0]) || !/^\d{2}:\d{2}$/.test(r[1]))) return err.set({ field: "hours", message: `Check ${DAYS[Number(d)]}: write times like 12:00-15:00, 19:00-23:00.` });
      parsed[d] = ranges;
    }
    setBusy(true);
    try { await api("/reservation-settings", { method: "PUT", body: { ...s, hours: parsed } }); onDone(); } catch (e) { err.set(e); setBusy(false); }
  }
  const num = (k: keyof Settings) => (e: { target: { value: string } }) => setS({ ...s, [k]: Number(e.target.value) });
  return (
    <Dialog open onClose={onClose} title="Booking settings" width={620} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={() => void go()}>Save</Button></>}>
      <div className="space-y-5">
        <div className="flex items-center justify-between gap-4"><div><p className="text-sm font-medium text-heading">Online booking</p><p className="text-[13px] text-muted">A booking page guests can open from your website or social profiles.</p></div><Switch checked={s.online} onChange={(v) => setS({ ...s, online: v })} label="Online booking" /></div>
        <div className="flex items-center justify-between gap-4"><div><p className="text-sm font-medium text-heading">Confirm online bookings straight away</p><p className="text-[13px] text-muted">Off: they arrive as requests for you to confirm.</p></div><Switch checked={s.autoConfirm} onChange={(v) => setS({ ...s, autoConfirm: v })} label="Confirm automatically" /></div>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field id="s-slot" label="Times every"><Select id="s-slot" value={s.slotMinutes} onChange={num("slotMinutes")}><option value={15}>15 minutes</option><option value={30}>30 minutes</option><option value={60}>Hour</option></Select></Field>
          <Field id="s-dur" label="A table is held for" error={err.field("durationMinutes")}><Select id="s-dur" value={s.durationMinutes} onChange={num("durationMinutes")}>{[60, 75, 90, 105, 120, 150, 180].map((m) => <option key={m} value={m}>{m} minutes</option>)}</Select></Field>
          <Field id="s-lead" label="Notice needed" error={err.field("leadMinutes")}><Select id="s-lead" value={s.leadMinutes} onChange={num("leadMinutes")}>{[[0, "None"], [30, "30 minutes"], [60, "1 hour"], [120, "2 hours"], [240, "4 hours"], [1440, "1 day"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
          <Field id="s-min" label="Smallest party" error={err.field("minParty")}><Input id="s-min" type="number" min={1} value={s.minParty} onChange={num("minParty")} /></Field>
          <Field id="s-max" label="Largest party online" error={err.field("maxParty")}><Input id="s-max" type="number" min={1} value={s.maxParty} onChange={num("maxParty")} /></Field>
          <Field id="s-days" label="Book up to (days)" error={err.field("daysAhead")}><Input id="s-days" type="number" min={1} max={365} value={s.daysAhead} onChange={num("daysAhead")} /></Field>
          <div className="sm:col-span-3"><Field id="s-cap" label="Most guests arriving at one time" hint="Keeps the kitchen from being swamped. Leave empty to let free tables decide." error={err.field("maxCoversSlot")}>
            <Input id="s-cap" type="number" min={1} value={s.maxCoversSlot ?? ""} onChange={(e) => setS({ ...s, maxCoversSlot: e.target.value ? Number(e.target.value) : null })} className="max-w-[160px]" />
          </Field></div>
        </div>
        <fieldset>
          <legend className="mb-1 text-sm font-medium text-heading">Hours guests can book</legend>
          <p className="mb-3 text-[13px] text-muted">Like 12:00-15:00, 19:00-23:00. Leave a day empty when you don&apos;t take bookings.</p>
          <div className="grid gap-2">
            {DAYS.map((d, i) => (
              <label key={d} className="flex items-center gap-3 text-sm"><span className="w-24 text-muted">{d}</span><Input value={hours[String(i)]} onChange={(e) => setHours({ ...hours, [String(i)]: e.target.value })} aria-label={`${d} hours`} placeholder="Closed" /></label>
            ))}
          </div>
          {err.field("hours") && <p className="mt-2 text-[13px] text-bad">{err.field("hours")}</p>}
        </fieldset>
        <Field id="s-note" label="Note on the booking page" error={err.field("note")}><Textarea id="s-note" rows={2} value={s.note} onChange={(e) => setS({ ...s, note: e.target.value })} maxLength={300} placeholder="For groups over 10, please call us." /></Field>
      </div>
      {err.general && <div className="mt-4"><Banner tone="bad">{err.general}</Banner></div>}
    </Dialog>
  );
}
