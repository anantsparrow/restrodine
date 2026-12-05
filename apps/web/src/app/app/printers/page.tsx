"use client";
import { useState } from "react";
import { IconPlus } from "@/components/icons";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Dialog, Field, Input, Menu, PageHeader, Segmented, Select, SkeletonRows, Switch } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { dateTime } from "@/lib/format";

interface Named { id: string; name: string }
interface Agent { id: string; branchId: string; name: string; tokenHint: string; version: string | null; lastSeenAt: string | null; lastIp: string | null; online: boolean }
interface Printer { id: string; branchId: string; agentId: string | null; name: string; role: "receipt" | "kitchen"; address: string; width: 32 | 42 | 48; stationId: string | null; autoKot: boolean; autoBill: boolean; openDrawer: boolean; copies: number }
interface Job { id: string; printer: string; kind: string; status: "queued" | "printing" | "done" | "failed"; attempts: number; error: string | null; createdAt: string }
interface Data { agents: Agent[]; printers: Printer[]; jobs: Job[]; branches: Named[]; stations: Named[]; apiUrl: string; downloadBase: string }

const KIND: Record<string, string> = { kot: "Kitchen ticket", bill: "Bill", drawer: "Open drawer", test: "Test page" };
const JOB: Record<Job["status"], { label: string; tone: "ok" | "bad" | "warn" | "neutral" }> = {
  queued: { label: "Waiting", tone: "warn" }, printing: { label: "Printing", tone: "neutral" }, done: { label: "Printed", tone: "ok" }, failed: { label: "Failed", tone: "bad" },
};
const DOWNLOADS = [["windows", "Windows"], ["mac", "Mac (Apple chip)"], ["mac-intel", "Mac (Intel)"], ["linux", "Linux"]] as const;

export default function PrintersPage() {
  const { data, loading, reload } = useApi<Data>("/printing");
  const [agentDialog, setAgentDialog] = useState(false);
  const [editing, setEditing] = useState<Printer | "new" | null>(null);
  const toast = useToast();
  const many = (data?.branches.length ?? 0) > 1;
  const branch = (id: string) => data?.branches.find((b) => b.id === id)?.name ?? "";
  const agentName = (id: string | null) => data?.agents.find((a) => a.id === id)?.name;

  async function run(fn: () => Promise<unknown>, done: string) {
    try { await fn(); toast(done); void reload(); } catch (e) { toast((e as Error).message, "bad"); }
  }

  return (
    <div>
      <PageHeader title="Printers" description="Print kitchen tickets and bills straight to your receipt printers, and open the cash drawer, without the print dialog." />
      <div className="space-y-6">
        <Card flush title="Print agent" description="A small program on any computer at the restaurant that's on the same network as your printers. It picks up print jobs and sends them to each printer."
          actions={<Button onClick={() => setAgentDialog(true)}><IconPlus />Add print agent</Button>}>
          <div className="overflow-x-auto">
            <table className="data-table in-card">
              <thead><tr><th>Computer</th>{many && <th>Branch</th>}<th>Status</th><th>Version</th><th>Token</th><th className="w-10" /></tr></thead>
              <tbody>
                {loading && !data ? <SkeletonRows cols={5} rows={1} /> : data?.agents.length === 0 ? (
                  <tr><td colSpan={6} className="py-8 text-center text-muted">No print agent yet. Add one, then run it on the billing computer.</td></tr>
                ) : data?.agents.map((a) => (
                  <tr key={a.id}>
                    <td className="font-medium text-heading">{a.name}</td>
                    {many && <td className="text-muted">{branch(a.branchId)}</td>}
                    <td>{a.online ? <Badge tone="ok">Connected</Badge> : <Badge tone={a.lastSeenAt ? "warn" : "neutral"}>{a.lastSeenAt ? `Last seen ${dateTime(a.lastSeenAt)}` : "Never connected"}</Badge>}</td>
                    <td className="text-muted">{a.version ?? "–"}</td>
                    <td className="font-mono text-[12px] text-muted">rdp_…{a.tokenHint}</td>
                    <td className="r"><Menu items={[{ label: "Remove", danger: true, onSelect: () => void run(() => api(`/print-agents/${a.id}`, { method: "DELETE" }), `${a.name} removed`) }]} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        <Card flush title="Printers" description="Receipt printers for bills and the cash drawer, kitchen printers for tickets. Find a printer's IP address by holding its feed button while switching it on: it prints its settings."
          actions={<Button disabled={!data?.agents.length} title={!data?.agents.length ? "Add a print agent first" : undefined} onClick={() => setEditing("new")}><IconPlus />Add printer</Button>}>
          <div className="overflow-x-auto">
            <table className="data-table in-card">
              <thead><tr><th>Printer</th><th>For</th><th>Address</th><th>Paper</th><th>Prints</th><th className="w-10" /></tr></thead>
              <tbody>
                {loading && !data ? <SkeletonRows cols={6} rows={2} /> : data?.printers.length === 0 ? (
                  <tr><td colSpan={6} className="py-8 text-center text-muted">No printers yet.</td></tr>
                ) : data?.printers.map((p) => (
                  <tr key={p.id}>
                    <td><span className="font-medium text-heading">{p.name}</span><span className="block text-[12px] text-muted">{[many ? branch(p.branchId) : null, agentName(p.agentId) ? `via ${agentName(p.agentId)}` : "No agent"].filter(Boolean).join(" · ")}</span></td>
                    <td className="text-muted">{p.role === "receipt" ? "Bills" : `Kitchen${p.stationId ? ` · ${data.stations.find((s) => s.id === p.stationId)?.name ?? ""}` : ""}`}</td>
                    <td className="font-mono text-[13px] text-muted">{p.address}</td>
                    <td className="text-muted">{p.width === 32 ? "58 mm" : "80 mm"}</td>
                    <td className="text-muted">{p.role === "kitchen" ? (p.autoKot ? "Every new ticket" : "On request") : [p.autoBill ? "Bill when paid" : "Bill on request", p.openDrawer ? "opens drawer" : null].filter(Boolean).join(", ")}{p.copies > 1 ? ` · ${p.copies} copies` : ""}</td>
                    <td className="r">
                      <Menu items={[
                        { label: "Print a test page", onSelect: () => void run(() => api(`/printers/${p.id}/test`, { method: "POST", body: {} }), "Test page sent") },
                        { label: "Edit", onSelect: () => setEditing(p) },
                        { label: "Remove", danger: true, onSelect: () => void run(() => api(`/printers/${p.id}`, { method: "DELETE" }), `${p.name} removed`) },
                      ]} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        <Card flush title="Recent print jobs" actions={<Button onClick={() => void reload()}>Refresh</Button>}>
          <div className="overflow-x-auto">
            <table className="data-table in-card">
              <thead><tr><th>When</th><th>What</th><th>Printer</th><th>Status</th><th>Problem</th></tr></thead>
              <tbody>
                {data?.jobs.length === 0 ? <tr><td colSpan={5} className="py-8 text-center text-muted">Nothing printed yet.</td></tr> : data?.jobs.map((j) => (
                  <tr key={j.id}>
                    <td className="text-muted tabular-nums">{dateTime(j.createdAt)}</td>
                    <td>{KIND[j.kind] ?? j.kind}</td>
                    <td className="text-muted">{j.printer}</td>
                    <td><Badge tone={JOB[j.status].tone}>{JOB[j.status].label}</Badge></td>
                    <td className="max-w-[360px] truncate text-[13px] text-bad" title={j.error ?? undefined}>{j.error ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
      {agentDialog && data && <AgentDialog data={data} onClose={() => { setAgentDialog(false); void reload(); }} />}
      {editing && data && <PrinterDialog printer={editing === "new" ? null : editing} data={data} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); toast("Printer saved"); void reload(); }} />}
    </div>
  );
}

function AgentDialog({ data, onClose }: { data: Data; onClose: () => void }) {
  const [name, setName] = useState("Billing computer");
  const [branchId, setBranchId] = useState(data.branches[0]?.id ?? "");
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  async function create(e: React.FormEvent) {
    e.preventDefault();
    err.clear();
    setBusy(true);
    try {
      const r = await api<{ token: string }>("/print-agents", { method: "POST", body: { name, branchId } });
      setToken(r.token);
    } catch (x) { err.set(x); } finally { setBusy(false); }
  }
  const command = token ? `restrodine-print --url ${data.apiUrl} --token ${token}` : "";
  return (
    <Dialog open onClose={onClose} title={token ? "Run the print agent" : "Add a print agent"} width={560}
      footer={token ? <Button variant="primary" onClick={onClose}>Done</Button> : <><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="agent-form" busy={busy}>Create</Button></>}>
      {!token ? (
        <form id="agent-form" onSubmit={create} className="space-y-4">
          <Field id="ag-name" label="Which computer" hint="So you can tell agents apart, such as Billing computer or Kitchen PC." error={err.field("name")}>
            <Input id="ag-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoFocus />
          </Field>
          {data.branches.length > 1 && (
            <Field id="ag-branch" label="Branch" error={err.field("branchId")}>
              <Select id="ag-branch" value={branchId} onChange={(e) => setBranchId(e.target.value)}>{data.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>
            </Field>
          )}
          {err.general && <Banner tone="bad">{err.general}</Banner>}
        </form>
      ) : (
        <div className="space-y-5 text-sm">
          <ol className="list-decimal space-y-4 pl-5 text-body">
            <li>
              Download it on the computer that will stay on during service:
              <div className="mt-2 flex flex-wrap gap-2">
                {DOWNLOADS.map(([k, label]) => <a key={k} href={`${data.downloadBase}/${k}`} className="inline-flex h-8 items-center rounded-md px-3 text-[13px] font-medium text-heading ring-1 ring-inset ring-line-strong hover:bg-subtle">{label}</a>)}
              </div>
            </li>
            <li>
              Run it once with this command. It remembers the settings, so afterwards just open it.
              <pre className="mt-2 overflow-x-auto rounded-md bg-[var(--code-bg)] px-3 py-2.5 font-mono text-[12px] text-[var(--code-ink)]">{command}</pre>
              <Button size="sm" className="mt-2" onClick={() => void navigator.clipboard.writeText(command)}>Copy command</Button>
            </li>
            <li>Add your printers on this page and print a test page.</li>
          </ol>
          <Banner tone="warn">This token is shown once. Anyone with it can read the tickets this agent prints, so keep it on that computer.</Banner>
        </div>
      )}
    </Dialog>
  );
}

function PrinterDialog({ printer, data, onClose, onSaved }: { printer: Printer | null; data: Data; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<Omit<Printer, "id">>(printer ?? {
    branchId: data.branches[0]?.id ?? "", agentId: data.agents[0]?.id ?? null, name: "", role: "receipt", address: "", width: 48,
    stationId: null, autoKot: true, autoBill: false, openDrawer: true, copies: 1,
  });
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const set = (v: Partial<typeof f>) => setF((x) => ({ ...x, ...v }));
  const agents = data.agents.filter((a) => a.branchId === f.branchId);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    err.clear();
    setBusy(true);
    try {
      await api(printer ? `/printers/${printer.id}` : "/printers", { method: printer ? "PUT" : "POST", body: f });
      onSaved();
    } catch (x) { err.set(x); setBusy(false); }
  }
  return (
    <Dialog open onClose={onClose} title={printer ? `Edit ${printer.name}` : "Add a printer"} width={520}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="printer-form" busy={busy}>{printer ? "Save" : "Add printer"}</Button></>}>
      <form id="printer-form" onSubmit={save} className="space-y-4">
        <Segmented label="Printer for" value={f.role} onChange={(v) => set({ role: v })} options={[{ value: "receipt", label: "Bills and cash drawer" }, { value: "kitchen", label: "Kitchen tickets" }]} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="pr-name" label="Name" error={err.field("name")}><Input id="pr-name" value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder={f.role === "receipt" ? "Counter" : "Kitchen"} maxLength={60} autoFocus /></Field>
          <Field id="pr-addr" label="IP address" hint="Port 9100 unless your printer says otherwise." error={err.field("address")}><Input id="pr-addr" value={f.address} onChange={(e) => set({ address: e.target.value })} placeholder="192.168.1.50" className="font-mono" /></Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {data.branches.length > 1 && <Field id="pr-branch" label="Branch"><Select id="pr-branch" value={f.branchId} onChange={(e) => set({ branchId: e.target.value, agentId: data.agents.find((a) => a.branchId === e.target.value)?.id ?? null })}>{data.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>}
          <Field id="pr-agent" label="Print agent" error={err.field("agentId")}>
            <Select id="pr-agent" value={f.agentId ?? ""} onChange={(e) => set({ agentId: e.target.value || null })}>
              {agents.length === 0 && <option value="">No agent at this branch</option>}
              {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
          </Field>
          <Field id="pr-width" label="Paper"><Select id="pr-width" value={f.width} onChange={(e) => set({ width: Number(e.target.value) as Printer["width"] })}><option value={48}>80 mm</option><option value={42}>80 mm, larger font</option><option value={32}>58 mm</option></Select></Field>
          <Field id="pr-copies" label="Copies"><Select id="pr-copies" value={f.copies} onChange={(e) => set({ copies: Number(e.target.value) })}>{[1, 2, 3].map((n) => <option key={n} value={n}>{n}</option>)}</Select></Field>
          {f.role === "kitchen" && data.stations.length > 0 && (
            <Field id="pr-station" label="Station" hint="Only this station's tickets, or all of them.">
              <Select id="pr-station" value={f.stationId ?? ""} onChange={(e) => set({ stationId: e.target.value || null })}><option value="">Every ticket</option>{data.stations.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
            </Field>
          )}
        </div>
        <div className="space-y-3 rounded-md bg-subtle px-4 py-3">
          {f.role === "kitchen" ? (
            <Toggle label="Print every new ticket" hint="Including QR, kiosk and online orders, the moment they reach the kitchen." on={f.autoKot} set={(v) => set({ autoKot: v })} />
          ) : (
            <>
              <Toggle label="Open the cash drawer on cash payments" hint="The drawer plugs into this printer." on={f.openDrawer} set={(v) => set({ openDrawer: v })} />
              <Toggle label="Print the bill when it's paid in full" hint="Otherwise bills print when someone presses Print bill." on={f.autoBill} set={(v) => set({ autoBill: v })} />
            </>
          )}
        </div>
        {err.general && <Banner tone="bad">{err.general}</Banner>}
      </form>
    </Dialog>
  );
}

function Toggle({ label, hint, on, set }: { label: string; hint: string; on: boolean; set: (v: boolean) => void }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div><p className="text-sm font-medium text-heading">{label}</p><p className="text-[13px] text-muted">{hint}</p></div>
      <Switch checked={on} onChange={set} label={label} />
    </div>
  );
}
