"use client";
import { useState } from "react";
import { useMe } from "@/components/app-shell";
import { IconPlus } from "@/components/icons";
import { useToast } from "@/components/toast";
import { Banner, Button, Card, Drawer, Field, Input, Menu, PageHeader, SkeletonRows } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import type { Permission } from "@/lib/types";

interface Role { id: string; name: string; permissions: string[]; isOwner: boolean; members: number }

export default function RolesPage() {
  const { data, loading, reload } = useApi<{ roles: Role[]; permissions: Permission[] }>("/roles");
  const [editing, setEditing] = useState<Role | "new" | null>(null);
  const toast = useToast();
  const perms = data?.permissions ?? [];

  async function remove(r: Role) {
    if (!window.confirm(`Delete the ${r.name} role?`)) return;
    try {
      await api(`/roles/${r.id}`, { method: "DELETE" });
      toast("Role deleted");
      void reload();
    } catch (e) {
      toast((e as Error).message, "bad");
    }
  }

  return (
    <div>
      <PageHeader title="Roles" description="What each kind of staff member can see and do." actions={<Button variant="primary" onClick={() => setEditing("new")}><IconPlus />New role</Button>} />
      <Card flush>
        <div className="overflow-x-auto">
          <table className="data-table in-card">
            <thead><tr><th>Role</th><th>Can</th><th className="r">People</th><th className="w-10" /></tr></thead>
            <tbody>
              {loading && !data ? <SkeletonRows cols={4} rows={4} /> : data?.roles.map((r) => (
                <tr key={r.id} className={r.isOwner ? "" : "is-link"} onClick={() => !r.isOwner && setEditing(r)}>
                  <td className="font-medium text-heading">{r.name}</td>
                  <td className="max-w-[520px] text-muted">
                    <span className="line-clamp-1">{r.isOwner ? "Everything, including billing and closing the account" : r.permissions.length === 0 ? "Nothing yet" : r.permissions.map((p) => perms.find((x) => x.key === p)?.label ?? p).join(", ")}</span>
                  </td>
                  <td className="r num">{r.members}</td>
                  <td className="r" onClick={(e) => e.stopPropagation()}>
                    {!r.isOwner && <Menu items={[{ label: "Edit", onSelect: () => setEditing(r) }, { label: "Delete", danger: true, onSelect: () => void remove(r) }]} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      {editing && <RoleEditor role={editing === "new" ? null : editing} permissions={perms} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void reload(); toast("Role saved"); }} />}
    </div>
  );
}

function RoleEditor({ role, permissions, onClose, onSaved }: { role: Role | null; permissions: Permission[]; onClose: () => void; onSaved: () => void }) {
  const { me } = useMe();
  const [name, setName] = useState(role?.name ?? "");
  const [chosen, setChosen] = useState<string[]>(role?.permissions ?? []);
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const mine = new Set(me?.role?.permissions ?? []);
  const groups = [...new Set(permissions.map((p) => p.group))];

  async function save() {
    setBusy(true);
    err.clear();
    try {
      await api(role ? `/roles/${role.id}` : "/roles", { method: role ? "PATCH" : "POST", body: { name, permissions: chosen } });
      onSaved();
    } catch (e) {
      err.set(e);
      setBusy(false);
    }
  }

  return (
    <Drawer open onClose={onClose} title={role ? `Edit ${role.name}` : "New role"} width={480}>
      <div className="space-y-6">
        {err.general && <Banner tone="bad">{err.general}</Banner>}
        <Field id="name" label="Name" error={err.field("name")}><Input id="name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Head chef" /></Field>
        {groups.map((g) => (
          <fieldset key={g}>
            <legend className="mb-2 text-[13px] font-semibold text-heading">{g}</legend>
            <div className="space-y-2">
              {permissions.filter((p) => p.group === g).map((p) => {
                const allowed = me?.role?.isOwner || mine.has(p.key);
                return (
                  <label key={p.key} className={`flex items-center gap-2.5 text-sm ${allowed ? "" : "opacity-50"}`} title={allowed ? undefined : "You can only give permissions you have yourself"}>
                    <input type="checkbox" className="size-4 accent-[var(--brand)]" disabled={!allowed} checked={chosen.includes(p.key)} onChange={(e) => setChosen(e.target.checked ? [...chosen, p.key] : chosen.filter((x) => x !== p.key))} />
                    {p.label}
                  </label>
                );
              })}
            </div>
          </fieldset>
        ))}
        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" busy={busy} onClick={save}>{role ? "Save role" : "Create role"}</Button>
        </div>
      </div>
    </Drawer>
  );
}
