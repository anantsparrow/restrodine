"use client";
import { useState } from "react";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Field, Input, PageHeader, Skeleton } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { dateTime } from "@/lib/format";

interface Domain { id: string; hostname: string; token: string; txtName: string; target: string; verifiedAt: string | null; checkedAt: string | null; lastError: string | null }
interface Data { domain: Domain | null; target: string; slug: string; webUrl: string }

export default function DomainPage() {
  const { data, setData } = useApi<Data>("/domain");
  if (!data) return <div className="space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-64" /></div>;
  return (
    <div>
      <PageHeader title="Your own domain" description={`Guests reach your menu and booking page at an address of your own, instead of ${data.webUrl.replace(/^https?:\/\//, "")}/r/${data.slug}.`} />
      <div>
        {data.domain ? <Connected data={data} domain={data.domain} onChange={setData} /> : <AddDomain onAdded={setData} />}
      </div>
    </div>
  );
}

function AddDomain({ onAdded }: { onAdded: (d: Data) => void }) {
  const [host, setHost] = useState("");
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  async function add(e: React.FormEvent) {
    e.preventDefault();
    err.clear();
    setBusy(true);
    try { onAdded(await api<Data>("/domain", { method: "POST", body: { hostname: host } })); } catch (x) { err.set(x); setBusy(false); }
  }
  return (
    <Card title="Connect a domain" description="Use a subdomain of a domain you already own. Your main website stays where it is.">
      <form onSubmit={add} className="space-y-4">
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_auto]">
          <Field id="host" label="Address" hint="For example order.yourrestaurant.com or menu.yourrestaurant.in." error={err.field("hostname")}>
            <Input id="host" value={host} onChange={(e) => setHost(e.target.value)} placeholder="order.yourrestaurant.com" autoComplete="off" spellCheck={false} autoFocus invalid={!!err.field("hostname")} />
          </Field>
          <div className="lg:pt-6"><Button variant="primary" type="submit" busy={busy}>Continue</Button></div>
        </div>
        {err.general && <Banner tone="bad">{err.general}</Banner>}
      </form>
    </Card>
  );
}

function Record({ type, name, value }: { type: string; name: string; value: string }) {
  const toast = useToast();
  const copy = (v: string) => void navigator.clipboard.writeText(v).then(() => toast("Copied"), () => toast("Couldn't copy. Select the text and copy it.", "bad"));
  return (
    <tr>
      <td className="font-medium text-heading">{type}</td>
      <td><button type="button" onClick={() => copy(name)} title="Copy" className="max-w-[260px] truncate text-left font-mono text-[12.5px] text-ink hover:underline">{name}</button></td>
      <td><button type="button" onClick={() => copy(value)} title="Copy" className="max-w-[300px] truncate text-left font-mono text-[12.5px] text-ink hover:underline">{value}</button></td>
    </tr>
  );
}

function Connected({ data, domain: d, onChange }: { data: Data; domain: Domain; onChange: (d: Data) => void }) {
  const [busy, setBusy] = useState<"check" | "remove" | null>(null);
  const toast = useToast();
  const live = !!d.verifiedAt;
  async function check() {
    setBusy("check");
    try {
      const r = await api<Data>("/domain/check", { method: "POST" });
      onChange(r);
      toast(r.domain?.lastError ? "Not ready yet" : "Domain connected", r.domain?.lastError ? "bad" : undefined);
    } catch (e) { toast((e as Error).message, "bad"); }
    setBusy(null);
  }
  async function remove() {
    if (!window.confirm(`Disconnect ${d.hostname}? Guests using it will get an error page until you remove its DNS records or connect it again.`)) return;
    setBusy("remove");
    try {
      await api("/domain", { method: "DELETE" });
      onChange({ ...data, domain: null });
      toast("Domain disconnected");
    } catch (e) { toast((e as Error).message, "bad"); setBusy(null); }
  }
  return (
    <div className="grid items-start gap-5 xl:grid-cols-2">
      <div className="space-y-5">
      <Card title={d.hostname} actions={live ? <Badge tone="ok">Connected</Badge> : <Badge tone="warn">Waiting for DNS</Badge>}>
        {live ? (
          <div className="space-y-2 text-sm">
            <p className="text-ink">Your menu is at <a href={`https://${d.hostname}`} target="_blank" rel="noreferrer" className="font-medium text-heading underline underline-offset-2">https://{d.hostname}</a> and bookings at <span className="font-medium text-heading">https://{d.hostname}/book</span>. Print new table QR codes from Tables so they use it.</p>
            <p className="text-muted">Connected {dateTime(d.verifiedAt!)}. Keep both DNS records in place.</p>
          </div>
        ) : (
          <p className="text-sm text-ink">Add these two records where your domain&apos;s DNS is managed, such as GoDaddy, Cloudflare or your web host. Then check. Changes usually show within a few minutes, sometimes up to an hour.</p>
        )}
        {d.lastError && <div className="mt-4"><Banner tone={live ? "warn" : "bad"}>{live ? `The last check found a problem: ${d.lastError}` : d.lastError}</Banner></div>}
      </Card>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button variant="danger" busy={busy === "remove"} onClick={() => void remove()}>Disconnect domain</Button>
        <div className="flex items-center gap-3">
          {d.checkedAt && <span className="text-[13px] text-muted">Last checked {dateTime(d.checkedAt)}</span>}
          <Button variant="primary" busy={busy === "check"} onClick={() => void check()}>{live ? "Check again" : "Check DNS"}</Button>
        </div>
      </div>
      </div>
      <Card flush title="DNS records" description="Click a value to copy it.">
        <table className="data-table in-card">
          <thead><tr><th className="w-20">Type</th><th>Name</th><th>Value</th></tr></thead>
          <tbody>
            <Record type="TXT" name={d.txtName} value={d.token} />
            <Record type="CNAME" name={d.hostname} value={d.target} />
          </tbody>
        </table>
        <p className="border-t border-line px-5 py-3 text-[13px] text-muted">Some providers add your domain to the name for you; there, enter only {d.txtName.replace(/\.[^.]+\.[^.]+$/, "")} and {d.hostname.replace(/\.[^.]+\.[^.]+$/, "")}. On Cloudflare, leave the CNAME as DNS only, not proxied.</p>
      </Card>
    </div>
  );
}
