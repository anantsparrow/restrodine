"use client";
import { useState } from "react";
import { useToast } from "@/components/toast";
import { Banner, Button, Card, Dialog, Field, Input, Segmented, Textarea } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { dateTime, money } from "@/lib/format";

interface Ledger { id: number; kind: "earn" | "redeem" | "adjust" | "reverse"; points: number; note: string | null; orderId: string | null; orderNumber: number | null; by: string | null; at: string }

/** A reversal is points coming back after a voided payment, or going away after a refund. */
const label = (l: Ledger) => ({ earn: "Earned", redeem: "Used", adjust: "Changed by hand", reverse: l.points > 0 ? "Given back" : "Taken back" })[l.kind];

/** A guest's points: the balance, what changed it, and a way to add or take away points by hand. */
export function PointsCard({ customerId, cur, manage }: { customerId: string; cur: string; manage: boolean }) {
  const { data, reload } = useApi<{ points: number; value: number; ledger: Ledger[] }>(`/customers/${customerId}/points`);
  const [adjusting, setAdjusting] = useState(false);
  const toast = useToast();
  return (
    <Card title="Loyalty points" actions={manage && data ? <Button onClick={() => setAdjusting(true)}>Change</Button> : undefined}>
      {!data ? <p className="text-sm text-muted">Loading…</p> : (
        <>
          <p className="flex items-baseline justify-between">
            <span className="text-2xl font-semibold text-heading tabular-nums">{data.points.toLocaleString("en-IN")}</span>
            <span className="text-sm text-muted">worth {money(data.value, cur, { exact: true })}</span>
          </p>
          {data.ledger.length === 0 ? <p className="mt-3 text-sm text-muted">No points yet.</p> : (
            <ul className="mt-3 divide-y divide-line border-t border-line text-sm">
              {data.ledger.slice(0, 12).map((l) => (
                <li key={l.id} className="flex items-start justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="text-heading">{label(l)}{l.orderNumber != null ? `, order #${l.orderNumber}` : ""}</p>
                    <p className="truncate text-[12px] text-muted" title={l.note ?? ""}>{[dateTime(l.at), l.by, l.note].filter(Boolean).join(" · ")}</p>
                  </div>
                  <span className={`shrink-0 font-medium tabular-nums ${l.points < 0 ? "text-ink" : "text-ok"}`}>{l.points > 0 ? "+" : "−"}{Math.abs(l.points).toLocaleString("en-IN")}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {adjusting && data && <AdjustDialog customerId={customerId} have={data.points} onClose={() => setAdjusting(false)} onDone={() => { setAdjusting(false); toast("Points changed"); void reload(); }} />}
    </Card>
  );
}

function AdjustDialog({ customerId, have, onClose, onDone }: { customerId: string; have: number; onClose: () => void; onDone: () => void }) {
  const [dir, setDir] = useState<"add" | "take">("add");
  const [pts, setPts] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  async function save(e: React.FormEvent) {
    e.preventDefault();
    err.clear();
    const v = Number(pts);
    if (!Number.isInteger(v) || v <= 0) return err.set({ field: "points", message: "Enter how many points." });
    if (dir === "take" && v > have) return err.set({ field: "points", message: `They have ${have} points.` });
    if (!note.trim()) return err.set({ field: "note", message: "Say why. It shows in the guest's history." });
    setBusy(true);
    try {
      await api(`/customers/${customerId}/points`, { method: "POST", body: { points: dir === "add" ? v : -v, note: note.trim() } });
      onDone();
    } catch (x) { err.set(x); setBusy(false); }
  }
  return (
    <Dialog open onClose={onClose} title="Change points" width={420}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="pts-form" busy={busy}>{dir === "add" ? "Add points" : "Take away points"}</Button></>}>
      <form id="pts-form" onSubmit={save} className="space-y-4">
        <Segmented label="Change" value={dir} onChange={setDir} options={[{ value: "add", label: "Add" }, { value: "take", label: "Take away" }]} />
        <Field id="pts" label="Points" hint={`They have ${have.toLocaleString("en-IN")} now.`} error={err.field("points")}>
          <Input id="pts" inputMode="numeric" value={pts} onChange={(e) => setPts(e.target.value.replace(/\D/g, ""))} autoFocus invalid={!!err.field("points")} className="tabular-nums" />
        </Field>
        <Field id="pts-note" label="Reason" error={err.field("note")}>
          <Textarea id="pts-note" rows={2} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Birthday treat, points from the old system…" />
        </Field>
        {err.general && <Banner tone="bad">{err.general}</Banner>}
      </form>
    </Dialog>
  );
}
