"use client";
import { useState } from "react";
import { IconPlus } from "@/components/icons";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Dialog, Field, Input, Menu, PageHeader, Select, SkeletonRows, Switch } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";

type Provider = "pinelabs" | "razorpay_pos" | "razorpay_qr" | "test";
interface Device { id: string; provider: Provider; kind: "card" | "qr"; name: string; branchId: string | null; branch: string | null; config: Record<string, string>; hasSecret: boolean; live: boolean; isActive: boolean }
interface Branch { id: string; name: string }
interface Data { devices: Device[]; branches: Branch[]; testDevices: boolean; currency: string }

interface FieldDef { key: string; label: string; hint?: string; optional?: boolean; numeric?: boolean }
interface Meta { title: string; blurb: string; how: string; fields: FieldDef[]; secret?: { label: string; hint: string }; anyBranch?: boolean; uat?: boolean; noun: string }

const META: Record<Provider, Meta> = {
  pinelabs: {
    title: "Pine Labs card machine",
    noun: "machine",
    blurb: "Send the bill amount straight to a Pine Labs machine. The guest taps, swipes or scans the UPI code on it, and the bill closes by itself.",
    how: "Ask Pine Labs for Plutus cloud billing integration on your machine. They give you the Merchant ID, Security Token and Store ID, and the Client ID of each machine.",
    fields: [
      { key: "merchantId", label: "Merchant ID", numeric: true },
      { key: "storeId", label: "Store ID", numeric: true },
      { key: "clientId", label: "Client ID of the machine", numeric: true, optional: true, hint: "Pine Labs' id for this machine. Leave empty if Pine Labs says the Store ID is enough." },
    ],
    secret: { label: "Security Token", hint: "Given by Pine Labs with the Merchant ID." },
    uat: true,
  },
  razorpay_pos: {
    title: "Razorpay POS card machine",
    noun: "machine",
    blurb: "Send the bill amount to a Razorpay POS machine over the internet. Card and UPI payments on it close the bill by themselves.",
    how: "Your Key ID and Key Secret are in the Razorpay Dashboard under API Keys. The machine's Device ID comes from Razorpay's POS team (pos-support@razorpay.com).",
    fields: [
      { key: "keyId", label: "Key ID", hint: "Starts with rzp_live_ (or rzp_test_ while testing)." },
      { key: "deviceId", label: "Device ID" },
    ],
    secret: { label: "Key Secret", hint: "Stored encrypted. Only used to talk to Razorpay." },
  },
  razorpay_qr: {
    title: "UPI QR that confirms itself",
    noun: "account",
    blurb: "Show a one-time UPI QR for the exact amount on the POS and on the customer display. When the guest pays, the bill closes by itself. No staff check needed.",
    how: "Use your Razorpay account's Key ID and Key Secret. Razorpay switches QR Codes on for an account on request: raise it from the Razorpay Dashboard or with your account manager.",
    fields: [{ key: "keyId", label: "Key ID", hint: "Starts with rzp_live_ (or rzp_test_ while testing)." }],
    secret: { label: "Key Secret", hint: "Stored encrypted. Only used to talk to Razorpay." },
    anyBranch: true,
  },
  test: {
    title: "Test card machine",
    noun: "machine",
    blurb: "A pretend machine for trying the flow. You approve or decline each payment on the POS. Only on test servers, never on the live site.",
    how: "Nothing to enter.",
    fields: [],
  },
};

export default function IntegrationsPage() {
  const { data, loading, reload } = useApi<Data>("/payment-devices");
  const [editing, setEditing] = useState<{ provider: Provider; device: Device | null } | null>(null);
  const toast = useToast();
  const providers: Provider[] = ["pinelabs", "razorpay_pos", "razorpay_qr", ...(data?.testDevices ? ["test" as const] : [])];
  const many = (data?.branches.length ?? 0) > 1;

  async function patch(d: Device, change: Partial<Device>, done: string) {
    try {
      await api(`/payment-devices/${d.id}`, { method: "PATCH", body: { name: d.name, branchId: d.branchId ?? "", config: d.config, live: d.live, isActive: d.isActive, ...change } });
      toast(done);
      void reload();
    } catch (e) { toast((e as Error).message, "bad"); }
  }
  async function remove(d: Device) {
    if (!window.confirm(`Disconnect ${d.name}? Payments already taken on it stay on their bills.`)) return;
    try {
      await api(`/payment-devices/${d.id}`, { method: "DELETE" });
      toast(`${d.name} disconnected`);
      void reload();
    } catch (e) { toast((e as Error).message, "bad"); }
  }

  return (
    <div>
      <PageHeader title="Integrations" description="Connect your own card machines and UPI QR, so payments land on the bill without anyone typing an amount twice." />
      {data && data.currency !== "INR" && <div className="mb-6"><Banner tone="warn">These integrations take payments in Indian rupees. Your restaurant bills in {data.currency}.</Banner></div>}
      <div className="space-y-6">
        {providers.map((p) => {
          const m = META[p];
          const list = data?.devices.filter((d) => d.provider === p) ?? [];
          return (
            <Card key={p} flush title={m.title} description={m.blurb}
              actions={<Button onClick={() => setEditing({ provider: p, device: null })}><IconPlus />{list.length ? `Add ${m.noun}` : "Connect"}</Button>}>
              {loading && !data ? <table className="data-table in-card"><tbody><SkeletonRows cols={4} rows={1} /></tbody></table> : list.length === 0 ? (
                <p className="border-t border-line px-5 py-4 text-[13px] text-muted">{m.how}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="data-table in-card">
                    <thead><tr><th>Name</th>{(many || m.anyBranch) && <th>Branch</th>}<th>Account</th><th>Status</th><th className="w-10" /></tr></thead>
                    <tbody>
                      {list.map((d) => (
                        <tr key={d.id}>
                          <td className="font-medium text-heading">{d.name}</td>
                          {(many || m.anyBranch) && <td className="text-muted">{d.branch ?? "All branches"}</td>}
                          <td className="text-muted tabular-nums">{accountLine(d)}</td>
                          <td>{d.isActive ? <Badge tone="ok">On</Badge> : <Badge>Off</Badge>}{p === "pinelabs" && !d.live && <span className="ml-2"><Badge tone="warn">Pine Labs test server</Badge></span>}</td>
                          <td className="r">
                            <Menu items={[
                              { label: "Edit", onSelect: () => setEditing({ provider: p, device: d }) },
                              d.isActive ? { label: "Switch off", onSelect: () => void patch(d, { isActive: false }, `${d.name} switched off`) } : { label: "Switch on", onSelect: () => void patch(d, { isActive: true }, `${d.name} switched on`) },
                              { label: "Disconnect", danger: true, onSelect: () => void remove(d) },
                            ]} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          );
        })}
        <p className="text-[13px] text-muted">The money goes straight from the guest to your own Pine Labs or Razorpay account, on your rates with them. Restrodine never holds it. Card machines are rented from Pine Labs or Razorpay.</p>
      </div>
      {editing && data && <DeviceDialog provider={editing.provider} device={editing.device} branches={data.branches} onClose={() => setEditing(null)}
        onSaved={() => { toast(editing.device ? "Saved" : `${META[editing.provider].title} connected`); setEditing(null); void reload(); }} />}
    </div>
  );
}

function accountLine(d: Device) {
  switch (d.provider) {
    case "pinelabs": return `Merchant ${d.config.merchantId} · Store ${d.config.storeId}${d.config.clientId ? ` · Client ${d.config.clientId}` : ""}`;
    case "razorpay_pos": return `${d.config.keyId} · Device ${d.config.deviceId}`;
    case "razorpay_qr": return d.config.keyId;
    default: return "Approve or decline on the POS";
  }
}

function DeviceDialog({ provider, device, branches, onClose, onSaved }: { provider: Provider; device: Device | null; branches: Branch[]; onClose: () => void; onSaved: () => void }) {
  const m = META[provider];
  const [name, setName] = useState(device?.name ?? (provider === "razorpay_qr" ? "Razorpay UPI QR" : provider === "test" ? "Test machine" : "Counter"));
  const [branchId, setBranchId] = useState(device ? device.branchId ?? "" : m.anyBranch ? "" : branches[0]?.id ?? "");
  const [config, setConfig] = useState<Record<string, string>>(device?.config ?? {});
  const [secret, setSecret] = useState("");
  const [live, setLive] = useState(device?.live ?? true);
  const [busy, setBusy] = useState(false);
  const err = useFormError();

  async function save(e: React.FormEvent) {
    e.preventDefault();
    err.clear();
    setBusy(true);
    try {
      await api(device ? `/payment-devices/${device.id}` : "/payment-devices", { method: device ? "PATCH" : "POST", body: { provider, name, branchId, config, secret, live, isActive: device?.isActive ?? true } });
      onSaved();
    } catch (x) { err.set(x); setBusy(false); }
  }

  return (
    <Dialog open onClose={onClose} title={device ? `Edit ${device.name}` : `Connect: ${m.title}`} width={500}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="device-form" busy={busy}>{device ? "Save" : "Connect"}</Button></>}>
      <form id="device-form" onSubmit={save} className="space-y-4">
        <p className="text-[13px] text-muted">{m.how}</p>
        <Field id="d-name" label="Name" hint={provider === "razorpay_qr" ? "Shown to staff on the POS." : "Where the machine is, such as Counter or Bar."} error={err.field("name")}>
          <Input id="d-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} invalid={!!err.field("name")} />
        </Field>
        {(branches.length > 1 || m.anyBranch) && (m.anyBranch || !device) && (
          <Field id="d-branch" label="Branch" error={err.field("branchId")}>
            <Select id="d-branch" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              {m.anyBranch && <option value="">All branches</option>}
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
        )}
        {m.fields.map((f) => (
          <Field key={f.key} id={`d-${f.key}`} label={f.optional ? `${f.label} (optional)` : f.label} hint={f.hint} error={err.field(f.key)}>
            <Input id={`d-${f.key}`} value={config[f.key] ?? ""} onChange={(e) => setConfig({ ...config, [f.key]: f.numeric ? e.target.value.replace(/\D/g, "") : e.target.value.trim() })}
              inputMode={f.numeric ? "numeric" : undefined} autoComplete="off" spellCheck={false} className="font-mono text-[13px]" invalid={!!err.field(f.key)} />
          </Field>
        ))}
        {m.secret && (
          <Field id="d-secret" label={m.secret.label} hint={device?.hasSecret ? "Saved. Leave empty to keep it, or enter a new one." : m.secret.hint} error={err.field("secret")}>
            <Input id="d-secret" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="new-password" spellCheck={false} className="font-mono text-[13px]"
              placeholder={device?.hasSecret ? "••••••••••••" : undefined} invalid={!!err.field("secret")} />
          </Field>
        )}
        {m.uat && (
          <div className="flex items-start justify-between gap-4 rounded-md bg-subtle px-3.5 py-3">
            <span className="text-sm"><span className="font-medium text-heading">Pine Labs test server (UAT)</span><span className="block text-[13px] text-muted">On while Pine Labs has given you test details. Off for real payments.</span></span>
            <Switch checked={!live} onChange={(v) => setLive(!v)} label="Use Pine Labs' test server" />
          </div>
        )}
        {err.general && <Banner tone="bad">{err.general}</Banner>}
      </form>
    </Dialog>
  );
}
