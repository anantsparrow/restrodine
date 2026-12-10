"use client";
import { useEffect, useState } from "react";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Field, Input, PageHeader, Select, Skeleton, Switch } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { dateTime } from "@/lib/format";

interface Settings { enabled: boolean; appId: string; businessId: string; wabaId: string; phoneNumberId: string; displayPhone: string; checkedAt: string | null; checkError: string | null }
interface Template { name: string; purpose: string; header: string; body: string; footer: string; examples: string[]; button: { text: string; url: string; example: string } | null; status: string; reason: string }
interface Data { settings: Settings; hasToken: boolean; canStore: boolean; templates: Template[]; metaError: string; restaurantsUsing: number; sent30: number; language: string }
interface Number { id: string; display_phone_number: string; verified_name: string; quality_rating: string; status: string; name_status: string }
interface Check { numbers: Number[] | null; phone: Number | null; problems: string[] }

const STATUS: Record<string, { label: string; tone: "ok" | "bad" | "warn" | "neutral" }> = {
  APPROVED: { label: "Approved", tone: "ok" }, PENDING: { label: "In review at Meta", tone: "warn" }, IN_APPEAL: { label: "In appeal", tone: "warn" },
  REJECTED: { label: "Rejected", tone: "bad" }, PAUSED: { label: "Paused by Meta", tone: "bad" }, DISABLED: { label: "Disabled by Meta", tone: "bad" },
};

export default function PlatformWhatsApp() {
  const { data, reload } = useApi<Data>("/admin/whatsapp");
  if (!data) return <div className="max-w-[880px]"><Skeleton className="h-9 w-48" /><Skeleton className="mt-8 h-80 w-full" /></div>;
  const live = data.settings.enabled;
  return (
    <div className="max-w-[880px]">
      <PageHeader title="WhatsApp"
        description={live
          ? `Restrodine's number ${data.settings.displayPhone || ""} is live. ${data.restaurantsUsing} ${data.restaurantsUsing === 1 ? "restaurant sends" : "restaurants send"} through it; ${data.sent30.toLocaleString("en-IN")} messages in the last 30 days.`
          : "Connect Restrodine's WhatsApp Business number. Restaurants can then send order updates, bills and sales reports from it without a Meta account of their own."} />
      {!data.canStore && <div className="mb-6"><Banner tone="warn">Keys can&apos;t be stored on this server yet. Set APP_SECRET.</Banner></div>}
      <div className="space-y-6">
        <Connection data={data} onSaved={() => void reload()} />
        <Templates data={data} onChanged={() => void reload()} />
        <Test data={data} />
      </div>
    </div>
  );
}

function Connection({ data, onSaved }: { data: Data; onSaved: () => void }) {
  const [f, setF] = useState<Settings>(data.settings);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState<Check | null>(null);
  const err = useFormError();
  const toast = useToast();
  useEffect(() => setF(data.settings), [data.settings]);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setF((x) => ({ ...x, [k]: v }));

  async function save(e?: React.FormEvent) {
    e?.preventDefault();
    err.clear();
    setBusy(true);
    try {
      await api("/admin/whatsapp", { method: "PUT", body: { ...f, token } });
      setToken("");
      toast("WhatsApp settings saved");
      onSaved();
    } catch (x) { err.set(x); }
    setBusy(false);
  }
  async function runCheck() {
    err.clear();
    setChecking(true);
    try {
      setCheck(await api<Check>("/admin/whatsapp/check", { method: "POST" }));
      onSaved();
    } catch (x) { err.set(x); }
    setChecking(false);
  }

  return (
    <form onSubmit={save}>
      <Card title="Meta connection" description="From Meta Business Settings and WhatsApp Manager. The token is a system user's permanent token with whatsapp_business_management and whatsapp_business_messaging.">
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field id="app" label="App ID" error={err.field("appId")}><Input id="app" value={f.appId} onChange={(e) => set("appId", e.target.value)} className="font-mono text-[13px]" autoComplete="off" /></Field>
            <Field id="biz" label="Business ID" error={err.field("businessId")}><Input id="biz" value={f.businessId} onChange={(e) => set("businessId", e.target.value)} className="font-mono text-[13px]" autoComplete="off" /></Field>
            <Field id="waba" label="WhatsApp Business Account ID" error={err.field("wabaId")}><Input id="waba" value={f.wabaId} onChange={(e) => set("wabaId", e.target.value)} className="font-mono text-[13px]" autoComplete="off" invalid={!!err.field("wabaId")} /></Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field id="pid" label="Phone number ID" hint="Not the number itself. Check connection lists it." error={err.field("phoneNumberId")}><Input id="pid" value={f.phoneNumberId} onChange={(e) => set("phoneNumberId", e.target.value)} className="font-mono text-[13px]" autoComplete="off" invalid={!!err.field("phoneNumberId")} /></Field>
            <Field id="disp" label="Number shown to restaurants" error={err.field("displayPhone")}><Input id="disp" value={f.displayPhone} onChange={(e) => set("displayPhone", e.target.value)} placeholder="+91 89368 87760" autoComplete="off" /></Field>
            <Field id="tok" label="Access token" hint={data.hasToken ? "Saved. Leave blank to keep it." : undefined} error={err.field("token")}>
              <Input id="tok" type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder={data.hasToken ? "Saved" : ""} autoComplete="new-password" invalid={!!err.field("token")} />
            </Field>
          </div>
          <label className="flex items-center justify-between gap-4 rounded-md p-3 text-sm ring-1 ring-inset ring-line">
            <span><span className="font-medium text-heading">Restaurants can send from this number</span><span className="block text-[13px] text-muted">Switch on once the templates below are approved.</span></span>
            <Switch label="Live" checked={f.enabled} onChange={(v) => set("enabled", v)} />
          </label>
          {err.general && <Banner tone="bad">{err.general}</Banner>}
          {data.settings.checkedAt && !check && (
            data.settings.checkError
              ? <Banner tone="bad">Last check, {dateTime(data.settings.checkedAt)}: {data.settings.checkError}</Banner>
              : <p className="text-[13px] text-muted">Last checked {dateTime(data.settings.checkedAt)}: connected.</p>
          )}
          {check && <CheckResult check={check} onUse={(n) => setF((x) => ({ ...x, phoneNumberId: n.id, displayPhone: x.displayPhone || n.display_phone_number }))} />}
          <div className="flex justify-end gap-2">
            <Button onClick={runCheck} busy={checking} disabled={!data.hasToken || !data.settings.wabaId}>Check connection</Button>
            <Button variant="primary" type="submit" busy={busy}>Save</Button>
          </div>
        </div>
      </Card>
    </form>
  );
}

function CheckResult({ check, onUse }: { check: Check; onUse: (n: Number) => void }) {
  return (
    <div className="space-y-3">
      {check.problems.map((p) => <Banner key={p} tone="bad">{p}</Banner>)}
      {check.phone && (
        <Banner tone="ok">Phone number {check.phone.display_phone_number} ({check.phone.verified_name}) answers. Status {check.phone.status || "unknown"}, quality {check.phone.quality_rating || "unknown"}, display name {check.phone.name_status || "unknown"}.</Banner>
      )}
      {check.numbers && check.numbers.length > 0 && (
        <div className="rounded-md ring-1 ring-inset ring-line">
          <p className="border-b border-line px-3 py-2 text-[13px] font-medium text-heading">Numbers on this account</p>
          <ul className="divide-y divide-line text-sm">
            {check.numbers.map((n) => (
              <li key={n.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <span><span className="tabular-nums text-heading">{n.display_phone_number}</span><span className="text-muted"> · {n.verified_name} · ID <span className="font-mono">{n.id}</span></span></span>
                <Button size="sm" onClick={() => onUse(n)}>Use this number</Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Templates({ data, onChanged }: { data: Data; onChanged: () => void }) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const toast = useToast();
  async function submit(name: string) {
    setBusy(name);
    setError("");
    try {
      const r = await api<{ status: string }>(`/admin/whatsapp/templates/${name}/submit`, { method: "POST" });
      toast(r.status === "APPROVED" ? "Approved by Meta" : "Sent to Meta for review");
      onChanged();
    } catch (x) { setError(x instanceof Error ? x.message : String(x)); }
    setBusy("");
  }
  const connected = data.hasToken && !!data.settings.wabaId;
  return (
    <Card flush title="Message templates" description={`WhatsApp only sends templates Meta has approved. Send each one for review; Meta usually answers within minutes, at most a day. Category Utility, language "${data.language}".`}>
      {data.metaError && <div className="px-5 pb-3"><Banner tone="bad">Couldn&apos;t read the templates from Meta: {data.metaError}</Banner></div>}
      {error && <div className="px-5 pb-3"><Banner tone="bad">{error}</Banner></div>}
      <ul className="divide-y divide-line border-t border-line">
        {data.templates.map((t) => {
          const st = STATUS[t.status];
          const canSubmit = connected && (!t.status || t.status === "REJECTED");
          return (
            <li key={t.name} className="grid gap-3 px-5 py-4 md:grid-cols-[1fr_auto]">
              <div className="min-w-0">
                <p className="text-sm"><span className="font-medium text-heading">{t.purpose}</span><span className="font-mono text-[12px] text-muted"> · {t.name}</span></p>
                <p className="mt-1.5 whitespace-pre-line rounded-md bg-subtle px-3 py-2 text-[13px] text-ink">{fill(t.body, t.examples)}{t.footer && <span className="mt-1 block text-[12px] text-muted">{t.footer}</span>}</p>
                {t.header === "DOCUMENT" && <p className="mt-1 text-[12px] text-muted">Attachment: the bill as a PDF (a sample bill goes to Meta for review).</p>}
                {t.button && <p className="mt-1 text-[12px] text-muted">Button: {t.button.text} → {t.button.example || t.button.url}</p>}
                {t.reason && t.reason !== "NONE" && <p className="mt-1 text-[13px] text-bad">Meta: {t.reason}</p>}
              </div>
              <div className="flex items-start gap-2 md:flex-col md:items-end">
                {st ? <Badge tone={st.tone}>{st.label}</Badge> : <Badge>Not sent to Meta</Badge>}
                {canSubmit && <Button size="sm" onClick={() => void submit(t.name)} busy={busy === t.name}>{t.status === "REJECTED" ? "Send again" : "Send for review"}</Button>}
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

const fill = (body: string, ex: string[]) => body.replace(/\{\{(\d+)\}\}/g, (_, n) => ex[Number(n) - 1] ?? `{{${n}}}`);

function Test({ data }: { data: Data }) {
  const approved = data.templates.filter((t) => t.status === "APPROVED");
  const [tpl, setTpl] = useState(approved[0]?.name ?? "hello_world");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const toast = useToast();
  if (!data.hasToken || !data.settings.phoneNumberId) return null;
  async function send(e: React.FormEvent) {
    e.preventDefault();
    err.clear();
    setBusy(true);
    try {
      await api("/admin/whatsapp/test", { method: "POST", body: { phone, template: tpl } });
      toast("Test message sent");
    } catch (x) { err.set(x); }
    setBusy(false);
  }
  return (
    <Card title="Send a test" description="Sends a template filled with its example values, at once.">
      <form onSubmit={send} className="flex flex-wrap items-end gap-2">
        <Field id="tt" label="Template">
          <Select id="tt" value={tpl} onChange={(e) => setTpl(e.target.value)}>
            <option value="hello_world">hello_world (Meta&apos;s sample)</option>
            {approved.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
          </Select>
        </Field>
        <Field id="tp" label="Mobile number" error={err.field("phone") || err.field("template")}>
          <Input id="tp" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91 98765 43210" invalid={!!err.field("phone")} />
        </Field>
        <Button type="submit" busy={busy}>Send test</Button>
      </form>
      {err.general && <div className="mt-3"><Banner tone="bad">{err.general}</Banner></div>}
    </Card>
  );
}
