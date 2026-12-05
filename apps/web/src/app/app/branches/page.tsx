"use client";
import Link from "next/link";
import { useState } from "react";
import { can, useMe } from "@/components/app-shell";
import { IconPlus } from "@/components/icons";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Dialog, Field, Input, Menu, PageHeader, SkeletonRows, Textarea } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { date } from "@/lib/format";

interface Branch { id: string; name: string; address: string | null; phone: string | null; isDefault: boolean; createdAt: string }

export default function BranchesPage() {
  const { me } = useMe();
  const { data, loading, reload } = useApi<{ branches: Branch[]; limit: number | null; multiBranch: boolean }>("/branches");
  const [editing, setEditing] = useState<Branch | "new" | null>(null);
  const toast = useToast();
  const manage = can(me, "branches.manage");
  const full = data?.limit != null && data.branches.length >= data.limit;

  // A link for one branch: guests order, book or join the waitlist at that outlet, not the main one.
  async function copyLink(b: Branch, page: "" | "/book" | "/wait") {
    const url = `${window.location.origin}/r/${me?.restaurant?.slug}${page}?b=${b.id}`;
    try {
      await navigator.clipboard.writeText(url);
      toast(`Link for ${b.name} copied`);
    } catch {
      window.prompt("Copy this link", url);
    }
  }

  async function remove(b: Branch) {
    if (!window.confirm(`Delete the ${b.name} branch? Staff limited to it will get access to every branch instead.`)) return;
    try {
      await api(`/branches/${b.id}`, { method: "DELETE" });
      toast("Branch deleted");
      void reload();
    } catch (e) {
      toast((e as Error).message, "bad");
    }
  }

  return (
    <div>
      <PageHeader
        title="Branches"
        description={data ? `${data.branches.length}${data.limit != null ? ` of ${data.limit}` : ""} branches` : "Each outlet of your restaurant."}
        actions={manage && <Button variant="primary" disabled={full} onClick={() => setEditing("new")}><IconPlus />Add branch</Button>}
      />
      {data && !data.multiBranch && manage && (
        <div className="mb-6">
          <Banner>Your plan includes one branch. {can(me, "billing.manage") ? <Link href="/app/billing" className="font-medium underline underline-offset-2">Upgrade to add more outlets.</Link> : "Ask the owner to upgrade to add more outlets."}</Banner>
        </div>
      )}
      <Card flush>
        <div className="overflow-x-auto">
          <table className="data-table in-card">
            <thead><tr><th>Branch</th><th>Address</th><th>Phone</th><th>Added</th><th className="w-10" /></tr></thead>
            <tbody>
              {loading && !data ? <SkeletonRows cols={5} rows={2} /> : data?.branches.map((b) => (
                <tr key={b.id}>
                  <td><span className="flex items-center gap-2 font-medium text-heading">{b.name}{b.isDefault && <Badge>Main</Badge>}</span></td>
                  <td className="max-w-[320px] truncate text-muted">{b.address ?? "—"}</td>
                  <td className="text-muted">{b.phone ?? "—"}</td>
                  <td className="text-muted">{date(b.createdAt)}</td>
                  <td className="r">
                    {manage && <Menu items={[
                      { label: "Edit", onSelect: () => setEditing(b) },
                      ...(data && data.branches.length > 1 ? [
                        { label: "Copy order link", onSelect: () => void copyLink(b, "") },
                        { label: "Copy booking link", onSelect: () => void copyLink(b, "/book") },
                        { label: "Copy waitlist link", onSelect: () => void copyLink(b, "/wait") },
                      ] : []),
                      ...(b.isDefault ? [] : [{ label: "Delete", danger: true, onSelect: () => void remove(b) }]),
                    ]} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      {editing && <BranchDialog branch={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void reload(); toast("Branch saved"); }} />}
    </div>
  );
}

function BranchDialog({ branch, onClose, onSaved }: { branch: Branch | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: branch?.name ?? "", address: branch?.address ?? "", phone: branch?.phone ?? "" });
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    err.clear();
    try {
      await api(branch ? `/branches/${branch.id}` : "/branches", { method: branch ? "PATCH" : "POST", body: f });
      onSaved();
    } catch (e) {
      err.set(e);
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title={branch ? `Edit ${branch.name}` : "Add branch"} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="branch-form" busy={busy}>Save</Button></>}>
      <form id="branch-form" onSubmit={submit} className="space-y-4">
        {err.general && <Banner tone="bad">{err.general}</Banner>}
        <Field id="name" label="Name" error={err.field("name")}><Input id="name" required autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Koramangala" /></Field>
        <Field id="address" label="Address" error={err.field("address")}><Textarea id="address" rows={3} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
        <Field id="phone" label="Phone" error={err.field("phone")}><Input id="phone" type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
      </form>
    </Dialog>
  );
}
