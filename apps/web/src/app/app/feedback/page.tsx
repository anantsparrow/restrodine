"use client";
import { useState } from "react";
import { useMe } from "@/components/app-shell";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Dialog, Empty, Field, Input, PageHeader, Segmented, Skeleton, Switch, Textarea } from "@/components/ui";
import { can } from "@/components/app-shell";
import { api, useApi, useFormError } from "@/lib/client";
import { dateTime, money } from "@/lib/format";

interface Item {
  id: string; orderId: string; number: number; billNo: string | null; branch: string; table: string | null; rating: number; food: number | null; service: number | null;
  comment: string | null; name: string | null; phone: string | null; wentToGoogle: boolean; total: number; resolvedAt: string | null; resolvedBy: string | null; replyNote: string | null; createdAt: string;
}
interface Data {
  feedback: Item[]; days: number; settings: { enabled: boolean; googleReviewUrl: string | null };
  stats: { count: number; average: number | null; food: number | null; service: number | null; google: number; low: number; open: number; distribution: number[]; bills: number };
}

const stars = (n: number) => "★".repeat(n) + "☆".repeat(5 - n);

export default function FeedbackPage() {
  const { me } = useMe();
  const [days, setDays] = useState("30");
  const [filter, setFilter] = useState("");
  const { data, reload } = useApi<Data>(`/feedback?days=${days}&filter=${filter}`);
  const [resolving, setResolving] = useState<Item | null>(null);
  const [settings, setSettings] = useState(false);
  const toast = useToast();
  const cur = me?.restaurant?.currency ?? "INR";
  if (!data) return <div className="space-y-4"><Skeleton className="h-10 w-56" /><Skeleton className="h-64" /></div>;
  const st = data.stats;
  const maxDist = Math.max(1, ...st.distribution);

  return (
    <div>
      <PageHeader title="Feedback" description="What guests said after paying, from the QR code on their bill."
        actions={can(me, "settings.manage") ? <Button onClick={() => setSettings(true)}>Settings</Button> : undefined} />
      {!data.settings.googleReviewUrl && can(me, "settings.manage") && (
        <Banner tone="warn">Add your Google review link so guests can post a review straight after rating you. <button type="button" className="font-medium underline" onClick={() => setSettings(true)}>Add it</button></Banner>
      )}
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <Segmented label="Period" value={days} onChange={setDays} options={[{ value: "7", label: "7 days" }, { value: "30", label: "30 days" }, { value: "90", label: "90 days" }]} />
        <Segmented label="Show" value={filter} onChange={setFilter} options={[{ value: "", label: "All" }, { value: "low", label: "3 stars or less" }, { value: "open", label: `To follow up${st.open ? ` (${st.open})` : ""}` }]} />
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <Card title="Rating">
          {st.count === 0 ? <p className="text-sm text-muted">No ratings in this period yet.</p> : (
            <>
              <p className="flex items-baseline gap-2"><span className="text-[36px] leading-none font-semibold text-heading tabular-nums">{st.average?.toFixed(1)}</span><span className="text-lg text-[#f5b301]">{stars(Math.round(st.average ?? 0))}</span></p>
              <p className="mt-1 text-[13px] text-muted">{st.count} rating{st.count === 1 ? "" : "s"} from {st.bills} bills ({st.bills ? Math.round((st.count / st.bills) * 100) : 0}%) · {st.google} went on to Google</p>
              <ul className="mt-4 space-y-1.5">
                {[5, 4, 3, 2, 1].map((n) => (
                  <li key={n} className="flex items-center gap-2 text-[13px]">
                    <span className="w-8 text-muted tabular-nums">{n} ★</span>
                    <span className="h-2 flex-1 rounded-full bg-subtle"><span className="block h-full rounded-full bg-brand" style={{ width: `${(st.distribution[n - 1] / maxDist) * 100}%` }} /></span>
                    <span className="w-8 text-right text-muted tabular-nums">{st.distribution[n - 1]}</span>
                  </li>
                ))}
              </ul>
              <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-line pt-3 text-sm">
                <div><dt className="text-muted">Food</dt><dd className="font-semibold text-heading">{st.food ? st.food.toFixed(1) : "–"}</dd></div>
                <div><dt className="text-muted">Service</dt><dd className="font-semibold text-heading">{st.service ? st.service.toFixed(1) : "–"}</dd></div>
              </dl>
            </>
          )}
        </Card>

        <Card flush title="What guests said">
          {data.feedback.length === 0 ? <div className="p-6"><Empty title="Nothing here yet">Ratings arrive once guests scan the QR code on a paid bill.</Empty></div> : (
            <ul className="divide-y divide-line">
              {data.feedback.map((f) => (
                <li key={f.id} className="px-5 py-4">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className={`text-[15px] ${f.rating <= 3 ? "text-bad" : "text-[#f5b301]"}`} aria-label={`${f.rating} stars`}>{stars(f.rating)}</span>
                    <span className="text-[13px] text-muted">{f.name ?? "Guest"} · {f.table ? `Table ${f.table}` : `Order #${f.number}`}{f.billNo ? ` · ${f.billNo}` : ""} · {money(f.total, cur)} · {dateTime(f.createdAt)}</span>
                    {f.wentToGoogle && <Badge tone="ok">Opened Google</Badge>}
                    {f.rating <= 3 && (f.resolvedAt ? <Badge tone="neutral">Followed up</Badge> : <Badge tone="warn">Follow up</Badge>)}
                  </div>
                  {(f.food || f.service) && <p className="mt-1 text-[13px] text-muted">{f.food ? `Food ${f.food}/5` : ""}{f.food && f.service ? " · " : ""}{f.service ? `Service ${f.service}/5` : ""}</p>}
                  {f.comment && <p className="mt-1.5 text-sm text-body">&ldquo;{f.comment}&rdquo;</p>}
                  {f.resolvedAt && f.replyNote && <p className="mt-1.5 text-[13px] text-muted">{f.resolvedBy ?? "Someone"}: {f.replyNote}</p>}
                  <div className="mt-2 flex flex-wrap gap-2">
                    {f.phone && <a href={`tel:${f.phone}`} className="text-[13px] font-medium text-brand">Call {f.phone}</a>}
                    {f.rating <= 3 && !f.resolvedAt && <button type="button" className="text-[13px] font-medium text-heading underline" onClick={() => setResolving(f)}>Mark followed up</button>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      {resolving && <ResolveDialog item={resolving} onClose={() => setResolving(null)} onDone={() => { setResolving(null); toast("Marked as followed up"); void reload(); }} />}
      {settings && <SettingsDialog initial={data.settings} onClose={() => setSettings(false)} onDone={() => { setSettings(false); toast("Saved"); void reload(); }} />}
    </div>
  );
}

function ResolveDialog({ item, onClose, onDone }: { item: Item; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  async function save() {
    setBusy(true);
    try { await api(`/feedback/${item.id}/resolve`, { method: "POST", body: { note } }); onDone(); } catch (e) { err.set(e); setBusy(false); }
  }
  return (
    <Dialog open onClose={onClose} title="Followed up" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={() => void save()}>Save</Button></>}>
      <Field id="fb-note" label="What did you do?" hint="Such as: called and apologised, offered a dessert next visit.">
        <Textarea id="fb-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} autoFocus />
      </Field>
      {err.general && <Banner tone="bad">{err.general}</Banner>}
    </Dialog>
  );
}

function SettingsDialog({ initial, onClose, onDone }: { initial: Data["settings"]; onClose: () => void; onDone: () => void }) {
  const [enabled, setEnabled] = useState(initial.enabled);
  const [url, setUrl] = useState(initial.googleReviewUrl ?? "");
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  async function save(e: React.FormEvent) {
    e.preventDefault();
    err.clear();
    setBusy(true);
    try { await api("/feedback-settings", { method: "PUT", body: { enabled, googleReviewUrl: url } }); onDone(); } catch (x) { err.set(x); setBusy(false); }
  }
  return (
    <Dialog open onClose={onClose} title="Feedback settings" width={540} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="fb-settings" busy={busy}>Save</Button></>}>
      <form id="fb-settings" onSubmit={save} className="space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div><p className="text-sm font-medium text-heading">Ask guests to rate their visit</p><p className="text-[13px] text-muted">On their bill page once it&apos;s paid.</p></div>
          <Switch checked={enabled} onChange={setEnabled} label="Ask guests to rate their visit" />
        </div>
        <Field id="fb-google" label="Google review link" error={err.field("googleReviewUrl")}
          hint="In your Google Business Profile, choose Ask for reviews and copy the link. After rating you, every guest is offered this link, whatever they rated: Google doesn't allow asking only happy guests.">
          <Input id="fb-google" value={url} onChange={(e) => setUrl(e.target.value.trim())} placeholder="https://g.page/r/..." className="font-mono" />
        </Field>
        {err.general && <Banner tone="bad">{err.general}</Banner>}
      </form>
    </Dialog>
  );
}
