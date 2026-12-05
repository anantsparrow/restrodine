"use client";
import { useState } from "react";
import { IconPlus } from "@/components/icons";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Dialog, Drawer, Empty, Field, Input, Menu, PageHeader, Select, SkeletonRows } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { type ApiKey, type Delivery, type DeveloperData, ENDPOINTS, SIGNATURE_SNIPPET, type Webhook } from "@/lib/developer";
import { ago, date, dateTime } from "@/lib/format";

function useCopy() {
  const toast = useToast();
  return (v: string, what = "Copied") => void navigator.clipboard.writeText(v).then(() => toast(what), () => toast("Couldn't copy. Select the text and copy it.", "bad"));
}

export default function DevelopersPage() {
  const { data, setData, reload } = useApi<DeveloperData>("/developer");
  return (
    <div>
      <PageHeader title="API and webhooks" description="Connect your own systems: accounting, a delivery app, a CRM or a data warehouse. Keys let them read and change your data; webhooks tell them when something happens." />
      {!data ? (
        <Card flush><table className="data-table in-card"><tbody><SkeletonRows cols={5} rows={4} /></tbody></table></Card>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-[minmax(0,1fr)_400px]">
          <div className="space-y-6">
            <Keys data={data} onChange={reload} />
            <Webhooks data={data} onChange={(webhooks) => setData({ ...data, webhooks })} reload={reload} />
          </div>
          <Reference apiUrl={data.apiUrl} />
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- keys

function Keys({ data, onChange }: { data: DeveloperData; onChange: () => void }) {
  const [making, setMaking] = useState(false);
  const toast = useToast();
  const label = (k: string) => data.scopes.find((s) => s.key === k)?.label ?? k;
  async function revoke(k: ApiKey) {
    if (!window.confirm(`Revoke "${k.name}"? Anything using it stops working at once.`)) return;
    try { await api(`/developer/keys/${k.id}`, { method: "DELETE" }); toast("Key revoked"); onChange(); } catch (e) { toast((e as Error).message, "bad"); }
  }
  return (
    <Card flush title="API keys" description="A key can do only what its scopes allow, and never more than the person who made it." actions={<Button size="sm" onClick={() => setMaking(true)}><IconPlus />Make a key</Button>}>
      {data.keys.length === 0 ? (
        <div className="px-5 py-8"><Empty title="No keys yet">Make one for each system you connect, so you can revoke one without touching the others.</Empty></div>
      ) : (
        <div className="overflow-x-auto">
          <table className="data-table in-card">
            <thead><tr><th>Name</th><th>Key</th><th>Can</th><th>Made by</th><th>Last used</th><th className="w-10" /></tr></thead>
            <tbody>
              {data.keys.map((k) => (
                <tr key={k.id}>
                  <td className="whitespace-nowrap">
                    <div className="font-medium text-heading">{k.name}</div>
                    {k.expiresAt && <div className="text-[12.5px] text-muted">Expires {date(k.expiresAt)}</div>}
                  </td>
                  <td className="whitespace-nowrap font-mono text-[12.5px] text-ink">{k.prefix}...</td>
                  <td className="max-w-[300px] text-[13px] text-ink" title={k.scopes.map(label).join("\n")}>
                    {k.scopes.length > 2 ? `${label(k.scopes[0])} and ${k.scopes.length - 1} more` : k.scopes.map(label).join(", ")}
                  </td>
                  <td className="whitespace-nowrap text-[13px] text-ink">{k.createdBy}<div className="text-muted">{date(k.createdAt)}</div></td>
                  <td className="whitespace-nowrap text-[13px] text-ink">{k.lastUsedAt ? <>{ago(k.lastUsedAt)}<div className="text-muted">{k.lastUsedIp}</div></> : <span className="text-muted">Never</span>}</td>
                  <td><Menu items={[{ label: "Revoke", danger: true, onSelect: () => void revoke(k) }]} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <NewKey open={making} data={data} onClose={() => setMaking(false)} onMade={onChange} />
    </Card>
  );
}

function NewKey({ open, data, onClose, onMade }: { open: boolean; data: DeveloperData; onClose: () => void; onMade: () => void }) {
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>([]);
  const [expires, setExpires] = useState("0");
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<string | null>(null);
  const err = useFormError();
  const copy = useCopy();
  function close() {
    setName(""); setScopes([]); setExpires("0"); setMade(null); err.clear(); onClose();
  }
  async function make(e: React.FormEvent) {
    e.preventDefault();
    err.clear();
    setBusy(true);
    try {
      const r = await api<{ key: string }>("/developer/keys", { method: "POST", body: { name, scopes, expiresInDays: Number(expires) } });
      setMade(r.key);
      onMade();
    } catch (x) { err.set(x); }
    setBusy(false);
  }
  if (made) {
    return (
      <Dialog open={open} onClose={close} title="Your new key" footer={<Button variant="primary" onClick={close}>Done</Button>}>
        <div className="space-y-4">
          <Banner tone="warn">Copy it now and keep it somewhere safe. It won&apos;t be shown again.</Banner>
          <button type="button" onClick={() => copy(made, "Key copied")} className="block w-full break-all rounded-md bg-subtle px-3 py-2.5 text-left font-mono text-[13px] text-heading ring-1 ring-line hover:ring-line-strong">{made}</button>
          <p className="text-sm text-muted">Send it with each request as <span className="font-mono text-[12.5px] text-ink">Authorization: Bearer {made.slice(0, 12)}...</span></p>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog open={open} onClose={close} title="Make an API key" width={560}
      footer={<><Button onClick={close}>Cancel</Button><Button variant="primary" type="submit" form="new-key" busy={busy}>Make key</Button></>}>
      <form id="new-key" onSubmit={make} className="space-y-5">
        <Field id="key-name" label="Name" hint="What will use it, so you know which key to revoke." error={err.field("name")}>
          <Input id="key-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Accounting sync" autoFocus invalid={!!err.field("name")} />
        </Field>
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-heading">What it can do</legend>
          <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
            {data.scopes.map((s) => (
              <label key={s.key} className={`flex items-start gap-2.5 text-sm ${s.allowed ? "text-ink" : "text-muted"}`} title={s.allowed ? s.key : "Your role doesn't allow this"}>
                <input type="checkbox" className="mt-0.5 size-4 accent-[var(--color-brand)]" disabled={!s.allowed} checked={scopes.includes(s.key)}
                  onChange={(e) => setScopes(e.target.checked ? [...scopes, s.key] : scopes.filter((k) => k !== s.key))} />
                <span>{s.label}</span>
              </label>
            ))}
          </div>
          {err.field("scopes") && <p className="mt-2 text-[13px] text-bad">{err.field("scopes")}</p>}
        </fieldset>
        <Field id="key-exp" label="Expires">
          <Select id="key-exp" value={expires} onChange={(e) => setExpires(e.target.value)}>
            <option value="0">Never</option><option value="30">In 30 days</option><option value="90">In 90 days</option><option value="365">In a year</option>
          </Select>
        </Field>
        {err.general && <Banner tone="bad">{err.general}</Banner>}
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------- webhooks

function hookState(w: Webhook): { label: string; tone: "ok" | "bad" | "warn" | "neutral" } {
  if (!w.active) return { label: "Off", tone: w.disabledReason ? "bad" : "neutral" };
  if (w.failStreak >= 3) return { label: "Failing", tone: "bad" };
  if (w.failStreak > 0) return { label: "Retrying", tone: "warn" };
  return { label: "On", tone: "ok" };
}

function Webhooks({ data, onChange, reload }: { data: DeveloperData; onChange: (w: Webhook[]) => void; reload: () => void }) {
  const [editing, setEditing] = useState<Webhook | "new" | null>(null);
  const [log, setLog] = useState<Webhook | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const toast = useToast();
  async function patch(w: Webhook, body: object, msg: string) {
    try { onChange((await api<{ webhooks: Webhook[] }>(`/developer/webhooks/${w.id}`, { method: "PATCH", body })).webhooks); toast(msg); } catch (e) { toast((e as Error).message, "bad"); }
  }
  async function test(w: Webhook) {
    try { await api(`/developer/webhooks/${w.id}/test`, { method: "POST" }); toast("Test event sent"); setLog(w); } catch (e) { toast((e as Error).message, "bad"); }
  }
  async function roll(w: Webhook) {
    if (!window.confirm("Make a new signing secret? Deliveries are signed with the new one straight away, so update your endpoint too.")) return;
    try { setSecret((await api<{ secret: string }>(`/developer/webhooks/${w.id}/secret`, { method: "POST" })).secret); } catch (e) { toast((e as Error).message, "bad"); }
  }
  async function remove(w: Webhook) {
    if (!window.confirm(`Delete the endpoint ${w.url}? Its delivery history goes with it.`)) return;
    try { await api(`/developer/webhooks/${w.id}`, { method: "DELETE" }); toast("Endpoint deleted"); reload(); } catch (e) { toast((e as Error).message, "bad"); }
  }
  return (
    <Card flush title="Webhooks" description="We POST a signed JSON message to your address when something happens, and retry for about a day if it doesn't answer."
      actions={<Button size="sm" onClick={() => setEditing("new")}><IconPlus />Add endpoint</Button>}>
      {data.webhooks.length === 0 ? (
        <div className="px-5 py-8"><Empty title="No endpoints yet">Add the address of your server, then choose which events it hears about.</Empty></div>
      ) : (
        <ul className="divide-y divide-line">
          {data.webhooks.map((w) => {
            const st = hookState(w);
            return (
              <li key={w.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 px-5 py-4">
                <button type="button" onClick={() => setLog(w)} className="min-w-0 flex-1 text-left">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-mono text-[13px] text-heading hover:underline">{w.url}</span>
                    <Badge tone={st.tone}>{st.label}</Badge>
                  </div>
                  <div className="mt-1 text-[13px] text-muted">
                    {w.description ? `${w.description}. ` : ""}{w.events.length} {w.events.length === 1 ? "event" : "events"}.{" "}
                    {w.lastAt ? `Last sent ${ago(w.lastAt)}${w.lastResponse ? `, answered ${w.lastResponse}` : ", no answer"}.` : "Nothing sent yet."}
                    {" "}{w.delivered24} delivered in the last day{w.failing ? `, ${w.failing} not delivered` : ""}.
                  </div>
                  {w.disabledReason && <div className="mt-1 text-[13px] text-bad">{w.disabledReason}</div>}
                </button>
                <div className="flex items-center gap-2">
                  <Button size="sm" onClick={() => void test(w)} disabled={!w.active}>Send test</Button>
                  <Menu items={[
                    { label: "Deliveries", onSelect: () => setLog(w) },
                    { label: "Edit", onSelect: () => setEditing(w) },
                    w.active ? { label: "Switch off", onSelect: () => void patch(w, { active: false }, "Endpoint switched off") } : { label: "Switch on", onSelect: () => void patch(w, { active: true }, "Endpoint switched on") },
                    { label: "Make a new secret", onSelect: () => void roll(w) },
                    { label: "Delete", danger: true, onSelect: () => void remove(w) },
                  ]} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <HookDialog open={editing !== null} hook={editing === "new" ? null : editing} data={data} onClose={() => setEditing(null)}
        onSaved={(s) => { setEditing(null); reload(); if (s) setSecret(s); }} />
      <Dialog open={!!secret} onClose={() => setSecret(null)} title="Signing secret" footer={<Button variant="primary" onClick={() => setSecret(null)}>Done</Button>}>
        {secret && <SecretBox secret={secret} />}
      </Dialog>
      <DeliveryLog hook={log} onClose={() => { setLog(null); reload(); }} />
    </Card>
  );
}

function SecretBox({ secret }: { secret: string }) {
  const copy = useCopy();
  return (
    <div className="space-y-4">
      <Banner tone="warn">Copy it now. It won&apos;t be shown again; you can always make a new one.</Banner>
      <button type="button" onClick={() => copy(secret, "Secret copied")} className="block w-full break-all rounded-md bg-subtle px-3 py-2.5 text-left font-mono text-[13px] text-heading ring-1 ring-line hover:ring-line-strong">{secret}</button>
      <p className="text-sm text-muted">Use it to check the Restrodine-Signature header on each delivery, so you only act on messages that really came from us.</p>
    </div>
  );
}

function HookDialog({ open, hook, data, onClose, onSaved }: { open: boolean; hook: Webhook | null; data: DeveloperData; onClose: () => void; onSaved: (secret?: string) => void }) {
  const [f, setF] = useState<{ url: string; description: string; events: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const form = f ?? { url: hook?.url ?? "", description: hook?.description ?? "", events: hook?.events ?? [] };
  function close() { setF(null); err.clear(); onClose(); }
  async function save(e: React.FormEvent) {
    e.preventDefault();
    err.clear();
    setBusy(true);
    try {
      if (hook) {
        await api(`/developer/webhooks/${hook.id}`, { method: "PATCH", body: form });
        setF(null); onSaved();
      } else {
        const r = await api<{ secret: string }>("/developer/webhooks", { method: "POST", body: form });
        setF(null); onSaved(r.secret);
      }
    } catch (x) { err.set(x); }
    setBusy(false);
  }
  const all = form.events.length === data.events.length;
  return (
    <Dialog open={open} onClose={close} title={hook ? "Edit endpoint" : "Add an endpoint"} width={560}
      footer={<><Button onClick={close}>Cancel</Button><Button variant="primary" type="submit" form="hook-form" busy={busy}>{hook ? "Save" : "Add endpoint"}</Button></>}>
      <form id="hook-form" onSubmit={save} className="space-y-5">
        <Field id="hook-url" label="Address" hint="Must be https. It should answer within 10 seconds with any 2xx status." error={err.field("url")}>
          <Input id="hook-url" value={form.url} onChange={(e) => setF({ ...form, url: e.target.value })} placeholder="https://example.com/restrodine" autoFocus spellCheck={false} invalid={!!err.field("url")} />
        </Field>
        <Field id="hook-desc" label="Description" error={err.field("description")}>
          <Input id="hook-desc" value={form.description} onChange={(e) => setF({ ...form, description: e.target.value })} placeholder="Accounting sync" />
        </Field>
        <fieldset>
          <div className="mb-2 flex items-center justify-between">
            <legend className="text-sm font-medium text-heading">Events</legend>
            <button type="button" className="text-[13px] text-brand hover:underline" onClick={() => setF({ ...form, events: all ? [] : data.events.map((e) => e.key) })}>{all ? "Clear all" : "Choose all"}</button>
          </div>
          <div className="space-y-2.5">
            {data.events.map((ev) => (
              <label key={ev.key} className="flex items-start gap-2.5 text-sm">
                <input type="checkbox" className="mt-0.5 size-4 accent-[var(--color-brand)]" checked={form.events.includes(ev.key)}
                  onChange={(e) => setF({ ...form, events: e.target.checked ? [...form.events, ev.key] : form.events.filter((k) => k !== ev.key) })} />
                <span><span className="font-mono text-[12.5px] text-heading">{ev.key}</span><span className="block text-muted">{ev.label}</span></span>
              </label>
            ))}
          </div>
          {err.field("events") && <p className="mt-2 text-[13px] text-bad">{err.field("events")}</p>}
        </fieldset>
        {err.general && <Banner tone="bad">{err.general}</Banner>}
      </form>
    </Dialog>
  );
}

const DELIVERY_TONE = { delivered: "ok", failed: "bad", pending: "warn", sending: "neutral" } as const;
const DELIVERY_LABEL = { delivered: "Delivered", failed: "Not delivered", pending: "Will retry", sending: "Sending" };

function DeliveryLog({ hook, onClose }: { hook: Webhook | null; onClose: () => void }) {
  return (
    <Drawer open={!!hook} onClose={onClose} title={hook ? <span className="font-mono text-[13px]">{hook.url}</span> : ""} width={620}>
      {hook && <Deliveries hookId={hook.id} />}
    </Drawer>
  );
}

function Deliveries({ hookId }: { hookId: string }) {
  const { data, reload } = useApi<{ deliveries: Delivery[] }>(`/developer/webhooks/${hookId}/deliveries`);
  const [open, setOpen] = useState<string | null>(null);
  const toast = useToast();
  async function retry(d: Delivery) {
    try { await api(`/developer/deliveries/${d.id}/retry`, { method: "POST" }); toast("Sending again"); setTimeout(reload, 6000); } catch (e) { toast((e as Error).message, "bad"); }
  }
  if (!data) return <table className="data-table"><tbody><SkeletonRows cols={3} rows={6} /></tbody></table>;
  if (data.deliveries.length === 0) return <Empty title="Nothing sent yet">Deliveries show here as events happen. Send a test to try your endpoint.</Empty>;
  return (
    <div className="space-y-3">
      <div className="flex justify-between text-[13px] text-muted"><span>The last 50 deliveries. Kept for 30 days.</span><button type="button" onClick={reload} className="text-brand hover:underline">Refresh</button></div>
      <ul className="divide-y divide-line rounded-md ring-1 ring-line">
        {data.deliveries.map((d) => (
          <li key={d.id}>
            <button type="button" onClick={() => setOpen(open === d.id ? null : d.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-subtle" aria-expanded={open === d.id}>
              <span className="min-w-0 flex-1">
                <span className="font-mono text-[12.5px] text-heading">{d.event}</span>
                <span className="block text-[12.5px] text-muted">
                  {dateTime(d.createdAt)}{d.response ? `, answered ${d.response}` : ""}{d.durationMs != null ? ` in ${d.durationMs} ms` : ""}
                  {d.attempts > 1 ? `, ${d.attempts} tries` : ""}
                </span>
              </span>
              <Badge tone={DELIVERY_TONE[d.status]}>{DELIVERY_LABEL[d.status]}</Badge>
            </button>
            {open === d.id && (
              <div className="space-y-3 border-t border-line bg-subtle/60 px-4 py-3">
                {d.error && <p className="text-[13px] text-bad">{d.error}</p>}
                {d.status === "pending" && d.nextAt && <p className="text-[13px] text-muted">Next try {dateTime(d.nextAt)}.</p>}
                <pre className="max-h-72 overflow-auto rounded bg-bg p-3 font-mono text-[12px] leading-relaxed text-ink ring-1 ring-line">{JSON.stringify(d.payload, null, 2)}</pre>
                {(d.status === "failed" || d.status === "delivered" || (d.status === "pending" && d.attempts > 0)) && (
                  <div className="flex justify-end"><Button size="sm" onClick={() => void retry(d)}>{d.status === "delivered" ? "Send again" : "Retry now"}</Button></div>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- reference

function Reference({ apiUrl }: { apiUrl: string }) {
  const copy = useCopy();
  const curl = `curl ${apiUrl}/v1/orders \\\n  -H "Authorization: Bearer $RESTRODINE_KEY"`;
  return (
    <div className="min-w-0 space-y-6 xl:sticky xl:top-6">
      <Card title="Reference">
        <div className="space-y-4 text-sm">
          <div>
            <div className="mb-1 text-[13px] text-muted">Base address</div>
            <button type="button" onClick={() => copy(apiUrl)} className="font-mono text-[13px] text-heading hover:underline">{apiUrl}</button>
          </div>
          <pre className="overflow-x-auto rounded-md bg-subtle p-3 font-mono text-[12px] leading-relaxed text-ink ring-1 ring-line">{curl}</pre>
          <p className="text-[13px] text-muted">
            JSON in and out. Amounts are in the smallest unit of your currency (paise, cents). Errors come back as {"{ error: { code, message, field } }"}.
            Each key can make 600 requests a minute. Send an Idempotency-Key header with a POST and a retry won&apos;t create a second order.
          </p>
        </div>
      </Card>
      <Card flush title="Endpoints">
        <ul className="divide-y divide-line">
          {ENDPOINTS.map((e) => (
            <li key={e.method + e.path} className="px-5 py-2.5">
              <div className="flex items-baseline gap-2 font-mono text-[12.5px]">
                <span className={`w-11 shrink-0 font-semibold ${e.method === "GET" ? "text-muted" : "text-brand"}`}>{e.method}</span>
                <span className="truncate text-heading">{e.path}</span>
              </div>
              <div className="pl-[3.25rem] text-[12.5px] text-muted">{e.note}. Needs {e.scope}.</div>
            </li>
          ))}
        </ul>
      </Card>
      <Card title="Checking a webhook">
        <p className="mb-3 text-[13px] text-muted">Each delivery carries Restrodine-Signature: t=time,v1=signature. Sign the time, a dot and the raw body with your secret, compare, and turn away anything older than five minutes.</p>
        <pre className="overflow-x-auto rounded-md bg-subtle p-3 font-mono text-[11.5px] leading-relaxed text-ink ring-1 ring-line">{SIGNATURE_SNIPPET}</pre>
      </Card>
    </div>
  );
}
