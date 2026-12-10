"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Field, Input, PageHeader, Segmented, Select, Skeleton } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { dateTime } from "@/lib/format";

interface Tpl { name: string; lang: string }
interface Settings {
  smsEnabled: boolean; smsProvider: "" | "twilio" | "msg91"; smsAccount: string; smsSender: string; smsTemplates: Record<string, string>;
  waEnabled: boolean; waPhoneId: string; waTemplates: Record<string, Tpl>; events: string[];
  waVia: "restrodine" | "own"; reportFreqs: string[]; reportPhones: string[]; reportHour: number;
}
interface Sent { id: string; channel: "sms" | "whatsapp"; to: string; event: string; body: string; status: "queued" | "sending" | "sent" | "failed"; error: string | null; attempts: number; createdAt: string; sentAt: string | null }
interface Data {
  settings: Settings; platformWhatsapp: { live: boolean; number: string }; hasSmsSecret: boolean; hasWaToken: boolean; planSms: boolean; planWhatsapp: boolean; canStore: boolean;
  events: { key: string; label: string; example: string }[]; recent: Sent[]; sent30: number; failed30: number; dailyCap: number;
}

const STATUS: Record<Sent["status"], { label: string; tone: "ok" | "bad" | "neutral" | "warn" }> = {
  queued: { label: "Waiting", tone: "neutral" }, sending: { label: "Sending", tone: "neutral" }, sent: { label: "Sent", tone: "ok" }, failed: { label: "Not sent", tone: "bad" },
};
const CHANNEL = { sms: "SMS", whatsapp: "WhatsApp" };

export default function MessagesPage() {
  const { data, error, reload } = useApi<Data>("/messaging");
  if (error && !data) return (
    <div>
      <PageHeader title="Messages" description="Order updates, bills and sales reports on WhatsApp and SMS." />
      <Banner tone={error.code === "feature_unavailable" ? "neutral" : "bad"}>
        {error.code === "feature_unavailable" ? <>Your plan doesn&apos;t include messages. <Link href="/app/billing" className="font-medium underline">See plans</Link></> : error.message}
      </Banner>
    </div>
  );
  if (!data) return <div className="space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-80" /></div>;
  const on = data.settings.smsEnabled || data.settings.waEnabled;
  return (
    <div>
      <PageHeader title="Messages to guests"
        description={on ? `${data.sent30.toLocaleString("en-IN")} sent in the last 30 days${data.failed30 ? `, ${data.failed30} not sent` : ""}.` : "Message guests on WhatsApp when their order is ready, on its way, their table is booked, or their bill is paid. Get your sales reports on WhatsApp too."} />
      {!data.canStore && <div className="mb-6"><Banner tone="warn">Keys can&apos;t be stored on this server yet, so messages can&apos;t be switched on. Ask support to set APP_SECRET.</Banner></div>}
      <div className="grid gap-5 xl:grid-cols-[1.2fr_1fr]">
        <SettingsForm data={data} onSaved={() => void reload()} />
        <div className="space-y-5">
          <TestCard data={data} onSent={() => void reload()} />
          <Recent data={data} />
        </div>
      </div>
    </div>
  );
}

function SettingsForm({ data, onSaved }: { data: Data; onSaved: () => void }) {
  const [f, setF] = useState<Settings>(data.settings);
  const [smsSecret, setSmsSecret] = useState("");
  const [waToken, setWaToken] = useState("");
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const toast = useToast();
  useEffect(() => setF(data.settings), [data.settings]);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setF((x) => ({ ...x, [k]: v }));
  const chosen = data.events.filter((e) => f.events.includes(e.key));
  const own = f.waVia === "own";
  // With your own WhatsApp account: a template per message (waitlist calls go by SMS), and one for reports.
  const ownTemplates = [...chosen.filter((e) => e.key !== "table_ready"), ...(f.reportFreqs.length ? [{ key: "report", label: "Sales report", example: "" }] : [])];

  async function save(e: React.FormEvent) {
    e.preventDefault();
    err.clear();
    setBusy(true);
    try {
      await api("/messaging", { method: "PUT", body: { ...f, smsProvider: f.smsProvider || (f.smsEnabled ? "twilio" : ""), smsSecret, waToken } });
      setSmsSecret(""); setWaToken("");
      toast("Messages saved");
      onSaved();
    } catch (x) { err.set(x); }
    setBusy(false);
  }

  return (
    <form onSubmit={save} className="space-y-5">
      <Card title="What guests are told" description="Each message goes once, to the phone number on the order or booking.">
        <div className="space-y-3">
          {data.events.map((ev) => (
            <label key={ev.key} className="flex items-start gap-3 text-sm">
              <input type="checkbox" className="mt-0.5 size-4 accent-[var(--color-brand)]" checked={f.events.includes(ev.key)}
                onChange={(e) => set("events", e.target.checked ? [...f.events, ev.key] : f.events.filter((x) => x !== ev.key))} />
              <span><span className="font-medium text-heading">{ev.label}</span><span className="block text-muted">{ev.example}</span></span>
            </label>
          ))}
        </div>
      </Card>

      {data.planWhatsapp && (
        <Card title="WhatsApp" description={own ? "Uses the WhatsApp Cloud API with your own Meta business account. WhatsApp only sends templates Meta has approved." : "Messages come from Restrodine's WhatsApp number and name your restaurant. Nothing to set up."}>
          <div className="space-y-4">
            <label className="flex items-start gap-3 text-sm">
              <input type="checkbox" className="mt-0.5 size-4 accent-[var(--color-brand)]" disabled={!data.canStore} checked={f.waEnabled} onChange={(e) => set("waEnabled", e.target.checked)} />
              <span className="font-medium text-heading">Send WhatsApp messages</span>
            </label>
            {f.waEnabled && (
              <Segmented label="Send from" value={f.waVia} onChange={(v) => set("waVia", v)}
                options={[{ value: "restrodine", label: data.platformWhatsapp.number ? `Restrodine (${data.platformWhatsapp.number})` : "Restrodine's number" }, { value: "own", label: "My own WhatsApp account" }]} />
            )}
            {err.field("waVia") && <p className="text-[13px] text-bad">{err.field("waVia")}</p>}
            {f.waEnabled && !own && !data.platformWhatsapp.live && (
              <Banner tone="warn">Restrodine&apos;s WhatsApp number is still being set up. Use your own WhatsApp account for now, or check back soon.</Banner>
            )}
            {f.waEnabled && own && (
              <>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field id="wa-phone" label="Phone number ID" hint="In WhatsApp Manager, under API setup." error={err.field("waPhoneId")}>
                    <Input id="wa-phone" value={f.waPhoneId} onChange={(e) => set("waPhoneId", e.target.value)} autoComplete="off" invalid={!!err.field("waPhoneId")} className="font-mono text-[13px]" />
                  </Field>
                  <Field id="wa-token" label="Access token" hint={data.hasWaToken ? "Saved. Leave blank to keep it." : "A permanent token from a system user."} error={err.field("waToken")}>
                    <Input id="wa-token" type="password" value={waToken} onChange={(e) => setWaToken(e.target.value)} autoComplete="new-password" placeholder={data.hasWaToken ? "Saved" : ""} invalid={!!err.field("waToken")} />
                  </Field>
                </div>
                {ownTemplates.length > 0 && (
                  <fieldset>
                    <legend className="text-sm font-medium text-heading">Template for each message</legend>
                    <p className="mt-0.5 text-[13px] text-muted">The template&apos;s body gets the restaurant name, then the order number (or party size and time for bookings). Bills: restaurant, bill number, amount, and a URL button ending in {"{{1}}"} for the bill link. Reports: period, restaurant, dates, sales, bills, average bill, top item.</p>
                    <div className="mt-2 space-y-2">
                      {ownTemplates.map((ev) => {
                        const t = f.waTemplates[ev.key] ?? { name: "", lang: "en" };
                        return (
                          <div key={ev.key} className="grid grid-cols-[140px_1fr_80px] items-center gap-2 text-sm">
                            <span className="text-ink">{ev.label}</span>
                            <Input aria-label={`${ev.label} template name`} value={t.name} placeholder="Template name" onChange={(e) => set("waTemplates", { ...f.waTemplates, [ev.key]: { ...t, name: e.target.value } })} className="font-mono text-[13px]" invalid={!!err.field("waTemplates") && !t.name.trim()} />
                            <Input aria-label={`${ev.label} template language`} value={t.lang} placeholder="en" onChange={(e) => set("waTemplates", { ...f.waTemplates, [ev.key]: { ...t, lang: e.target.value } })} className="font-mono text-[13px]" />
                          </div>
                        );
                      })}
                    </div>
                    {err.field("waTemplates") && <p className="mt-2 text-[13px] text-bad">{err.field("waTemplates")}</p>}
                  </fieldset>
                )}
              </>
            )}
          </div>
        </Card>
      )}

      {data.planWhatsapp && <ReportsCard f={f} set={set} err={err} />}

      {data.planSms && (
        <Card title="SMS" description="Through your Twilio or MSG91 account. In India, SMS needs DLT-registered templates; MSG91 handles that by template ID.">
          <div className="space-y-4">
            <label className="flex items-start gap-3 text-sm">
              <input type="checkbox" className="mt-0.5 size-4 accent-[var(--color-brand)]" disabled={!data.canStore} checked={f.smsEnabled} onChange={(e) => set("smsEnabled", e.target.checked)} />
              <span className="font-medium text-heading">Send SMS</span>
            </label>
            {f.smsEnabled && (
              <>
                <Segmented label="Provider" value={f.smsProvider || "twilio"} onChange={(v) => set("smsProvider", v)} options={[{ value: "twilio", label: "Twilio" }, { value: "msg91", label: "MSG91" }]} />
                {err.field("smsProvider") && <p className="text-[13px] text-bad">{err.field("smsProvider")}</p>}
                {(f.smsProvider || "twilio") === "twilio" ? (
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field id="tw-sid" label="Account SID" error={err.field("smsAccount")}>
                      <Input id="tw-sid" value={f.smsAccount} onChange={(e) => set("smsAccount", e.target.value)} autoComplete="off" placeholder="AC…" invalid={!!err.field("smsAccount")} className="font-mono text-[13px]" />
                    </Field>
                    <Field id="tw-token" label="Auth token" hint={data.hasSmsSecret ? "Saved. Leave blank to keep it." : undefined} error={err.field("smsSecret")}>
                      <Input id="tw-token" type="password" value={smsSecret} onChange={(e) => setSmsSecret(e.target.value)} autoComplete="new-password" placeholder={data.hasSmsSecret ? "Saved" : ""} invalid={!!err.field("smsSecret")} />
                    </Field>
                    <Field id="tw-from" label="Send from" hint="A Twilio number, such as +14155550100, or an approved sender ID." error={err.field("smsSender")}>
                      <Input id="tw-from" value={f.smsSender} onChange={(e) => set("smsSender", e.target.value)} autoComplete="off" invalid={!!err.field("smsSender")} />
                    </Field>
                  </div>
                ) : (
                  <>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <Field id="m91-key" label="Auth key" hint={data.hasSmsSecret ? "Saved. Leave blank to keep it." : undefined} error={err.field("smsSecret")}>
                        <Input id="m91-key" type="password" value={smsSecret} onChange={(e) => setSmsSecret(e.target.value)} autoComplete="new-password" placeholder={data.hasSmsSecret ? "Saved" : ""} invalid={!!err.field("smsSecret")} />
                      </Field>
                      <Field id="m91-sender" label="Sender ID" hint="Six letters, as registered on DLT." error={err.field("smsSender")}>
                        <Input id="m91-sender" value={f.smsSender} onChange={(e) => set("smsSender", e.target.value.toUpperCase())} maxLength={6} autoComplete="off" />
                      </Field>
                    </div>
                    {chosen.length > 0 && (
                      <fieldset>
                        <legend className="text-sm font-medium text-heading">Template ID for each message</legend>
                        <p className="mt-0.5 text-[13px] text-muted">Variables: ##var1## is the restaurant name, ##var2## the order number or party size, ##var3## the driver or booking time.</p>
                        <div className="mt-2 space-y-2">
                          {chosen.map((ev) => (
                            <div key={ev.key} className="grid grid-cols-[140px_1fr] items-center gap-2 text-sm">
                              <span className="text-ink">{ev.label}</span>
                              <Input aria-label={`${ev.label} template ID`} value={f.smsTemplates[ev.key] ?? ""} onChange={(e) => set("smsTemplates", { ...f.smsTemplates, [ev.key]: e.target.value })} className="font-mono text-[13px]" invalid={!!err.field("smsTemplates") && !(f.smsTemplates[ev.key] ?? "").trim()} />
                            </div>
                          ))}
                        </div>
                        {err.field("smsTemplates") && <p className="mt-2 text-[13px] text-bad">{err.field("smsTemplates")}</p>}
                      </fieldset>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        </Card>
      )}

      {err.general && <Banner tone="bad">{err.general}</Banner>}
      <div className="flex justify-end"><Button variant="primary" type="submit" busy={busy}>Save messages</Button></div>
    </form>
  );
}

function TestCard({ data, onSent }: { data: Data; onSent: () => void }) {
  const channels = [...(data.settings.waEnabled ? ["whatsapp" as const] : []), ...(data.settings.smsEnabled ? ["sms" as const] : [])];
  const [channel, setChannel] = useState<"sms" | "whatsapp">(channels[0] ?? "whatsapp");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const toast = useToast();
  if (!channels.length) return null;
  async function send(e: React.FormEvent) {
    e.preventDefault();
    err.clear();
    setBusy(true);
    try {
      await api("/messaging/test", { method: "POST", body: { channel: channels.includes(channel) ? channel : channels[0], phone } });
      toast("Test message sent");
      onSent();
    } catch (x) { err.set(x); }
    setBusy(false);
  }
  return (
    <Card title="Send a test" description="Goes out at once through the saved settings, so a wrong key or template shows up here.">
      <form onSubmit={send} className="space-y-3">
        {channels.length > 1 && <Segmented label="Channel" value={channel} onChange={setChannel} options={[{ value: "whatsapp", label: "WhatsApp" }, { value: "sms", label: "SMS" }]} />}
        <div className="flex gap-2">
          <Input aria-label="Mobile number" inputMode="tel" placeholder="Your mobile number" value={phone} onChange={(e) => setPhone(e.target.value)} invalid={!!err.field("phone")} />
          <Button type="submit" busy={busy}>Send test</Button>
        </div>
        {(err.field("phone") || err.field("channel") || err.general) && <p className="text-[13px] text-bad">{err.field("phone") || err.field("channel") || err.general}</p>}
      </form>
    </Card>
  );
}

function Recent({ data }: { data: Data }) {
  return (
    <Card flush title="Recent messages">
      {data.recent.length === 0 ? <p className="px-5 py-10 text-center text-sm text-muted">Nothing sent yet.</p> : (
        <ul className="divide-y divide-line">
          {data.recent.slice(0, 20).map((m) => (
            <li key={m.id} className="px-5 py-3 text-sm">
              <div className="flex items-center justify-between gap-3">
                <span className="text-heading tabular-nums">{m.to}<span className="text-muted"> · {CHANNEL[m.channel]}</span></span>
                <Badge tone={STATUS[m.status].tone}>{STATUS[m.status].label}</Badge>
              </div>
              <p className="mt-0.5 line-clamp-2 text-[13px] text-ink">{m.body}</p>
              <p className="mt-0.5 text-[12px] text-muted">{dateTime(m.createdAt)}{m.error ? ` · ${m.error}` : ""}</p>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

const FREQS = [
  { key: "daily", label: "Daily", hint: "Yesterday's sales, every morning" },
  { key: "weekly", label: "Weekly", hint: "Last week, on Mondays" },
  { key: "monthly", label: "Monthly", hint: "Last month, on the 1st" },
];

function ReportsCard({ f, set, err }: { f: Settings; set: <K extends keyof Settings>(k: K, v: Settings[K]) => void; err: ReturnType<typeof useFormError> }) {
  const [phones, setPhones] = useState(f.reportPhones.join(", "));
  useEffect(() => setPhones(f.reportPhones.join(", ")), [f.reportPhones]);
  const hour = (h: number) => `${h % 12 || 12}:00 ${h < 12 ? "am" : "pm"}`;
  return (
    <Card title="Sales reports on WhatsApp" description="Sales, bills, average bill and the top item, sent to you on WhatsApp. Needs WhatsApp switched on above.">
      <div className="space-y-4">
        <div className="grid gap-2 sm:grid-cols-3">
          {FREQS.map((x) => (
            <label key={x.key} className="flex items-start gap-3 rounded-md p-3 text-sm ring-1 ring-inset ring-line">
              <input type="checkbox" className="mt-0.5 size-4 accent-[var(--color-brand)]" checked={f.reportFreqs.includes(x.key)}
                onChange={(e) => set("reportFreqs", e.target.checked ? [...f.reportFreqs, x.key] : f.reportFreqs.filter((k) => k !== x.key))} />
              <span><span className="font-medium text-heading">{x.label}</span><span className="block text-[13px] text-muted">{x.hint}</span></span>
            </label>
          ))}
        </div>
        {err.field("reportFreqs") && <p className="text-[13px] text-bad">{err.field("reportFreqs")}</p>}
        {f.reportFreqs.length > 0 && (
          <div className="grid gap-4 sm:grid-cols-[1fr_160px]">
            <Field id="rep-phones" label="Send to" hint="Up to 5 mobile numbers, separated by commas." error={err.field("reportPhones")}>
              <Input id="rep-phones" inputMode="tel" value={phones} placeholder="+91 98765 43210"
                onChange={(e) => { setPhones(e.target.value); set("reportPhones", e.target.value.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean)); }} invalid={!!err.field("reportPhones")} />
            </Field>
            <Field id="rep-hour" label="Time">
              <Select id="rep-hour" value={String(f.reportHour)} onChange={(e) => set("reportHour", Number(e.target.value))}>
                {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hour(h)}</option>)}
              </Select>
            </Field>
          </div>
        )}
      </div>
    </Card>
  );
}
