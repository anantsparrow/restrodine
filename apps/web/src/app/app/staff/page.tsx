"use client";
import { useState } from "react";
import { takesOrders, useMe } from "@/components/app-shell";
import { IconPlus } from "@/components/icons";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Dialog, Field, Input, Menu, PageHeader, Select, SkeletonRows, Switch } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { ago, date } from "@/lib/format";

interface Member { userId: string; name: string; email: string; phone?: string; phoneLogin?: boolean; roleId: string; role: string; isOwner: boolean; branchIds: string[] | null; disabled: boolean; joinedAt: string; lastLoginAt: string | null; isYou: boolean; hasPin?: boolean }
interface Invite { id: string; name: string; email: string; role: string; expiresAt: string; expired: boolean }
interface StaffData { members: Member[]; invites: Invite[]; limit: number | null; mailLive: boolean }
interface Role { id: string; name: string; isOwner: boolean }
interface Branch { id: string; name: string }

export default function StaffPage() {
  const { me } = useMe();
  const { data, loading, reload } = useApi<StaffData>("/staff");
  const roles = useApi<{ roles: Role[] }>("/roles");
  const branches = useApi<{ branches: Branch[] }>("/branches");
  const toast = useToast();
  const [inviting, setInviting] = useState<{ name: string; email: string; roleId?: string } | null>(null);
  const [editing, setEditing] = useState<Member | null>(null);
  const [creating, setCreating] = useState(false);
  const [resetting, setResetting] = useState<Member | null>(null);

  const assignable = (roles.data?.roles ?? []).filter((r) => !r.isOwner);
  const branchList = branches.data?.branches ?? [];
  const branchName = (ids: string[] | null) => (!ids || ids.length === 0 ? "All branches" : ids.map((id) => branchList.find((b) => b.id === id)?.name ?? "—").join(", "));
  const used = (data?.members.length ?? 0) + (data?.invites.filter((i) => !i.expired).length ?? 0);
  const full = data?.limit != null && used >= data.limit;

  async function remove(m: Member) {
    if (!window.confirm(`Remove ${m.name} from this restaurant? They lose access right away.`)) return;
    try {
      await api(`/staff/${m.userId}`, { method: "DELETE" });
      toast(`${m.name} was removed`);
      void reload();
    } catch (e) {
      toast((e as Error).message, "bad");
    }
  }
  async function clearPin(m: Member) {
    try {
      await api(`/staff-pins/${m.userId}`, { method: "DELETE" });
      toast(`${m.name}'s PIN cleared. They set a new one under Your account.`);
      void reload();
    } catch (e) {
      toast((e as Error).message, "bad");
    }
  }

  async function revoke(i: Invite) {
    try {
      await api(`/staff/invites/${i.id}`, { method: "DELETE" });
      toast("Invite cancelled");
      void reload();
    } catch (e) {
      toast((e as Error).message, "bad");
    }
  }

  return (
    <div>
      <PageHeader
        title="Staff"
        description={data ? `${used}${data.limit != null ? ` of ${data.limit}` : ""} staff accounts in use` : "Everyone who can sign in to this restaurant."}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button disabled={full} title={full ? "Your plan's staff limit is reached" : undefined} onClick={() => setInviting({ name: "", email: "" })}>Invite by email</Button>
            <Button variant="primary" disabled={full} title={full ? "Your plan's staff limit is reached" : "For staff without email: you set their mobile number and password"} onClick={() => setCreating(true)}><IconPlus />Add staff</Button>
          </div>
        }
      />
      {full && <div className="mb-6"><Banner tone="warn">You&apos;ve reached your plan&apos;s limit of {data?.limit} staff accounts. Upgrade the plan or remove someone to invite more.</Banner></div>}

      <Card flush>
        <div className="overflow-x-auto">
          <table className="data-table in-card">
            <thead><tr><th>Name</th><th>Role</th><th>Branches</th><th>Till PIN</th><th>Last signed in</th><th className="w-10" /></tr></thead>
            <tbody>
              {loading && !data ? <SkeletonRows cols={6} rows={3} /> : data?.members.map((m) => (
                <tr key={m.userId}>
                  <td>
                    <div className="font-medium text-heading">{m.name}{m.isYou && <span className="ml-1.5 font-normal text-muted">(you)</span>}</div>
                    <div className="text-[13px] text-muted">{m.email || m.phone}</div>
                  </td>
                  <td><span className="flex items-center gap-2">{m.role}{m.disabled && <Badge tone="bad">Disabled</Badge>}</span></td>
                  <td className="text-muted">{branchName(m.branchIds)}</td>
                  <td className="text-muted">{m.isOwner ? "Password only" : m.hasPin ? "Set" : "Not set"}</td>
                  <td className="text-muted">{ago(m.lastLoginAt)}</td>
                  <td className="r">
                    {!m.isOwner && !m.isYou && (
                      <Menu items={[{ label: "Edit access", onSelect: () => setEditing(m) }, ...(m.phoneLogin ? [{ label: "Set new password", onSelect: () => setResetting(m) }] : []), ...(m.hasPin ? [{ label: "Clear PIN", onSelect: () => void clearPin(m) }] : []), { label: "Remove", danger: true, onSelect: () => void remove(m) }]} />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {takesOrders(me) && <Tills />}

      {data && data.invites.length > 0 && (
        <Card title="Pending invites" description="Links work for 7 days. Sending again makes a new link and stops the old one." flush className="mt-6">
          <div className="overflow-x-auto">
            <table className="data-table in-card">
              <thead><tr><th>Name</th><th>Role</th><th>Expires</th><th className="w-10" /></tr></thead>
              <tbody>
                {data.invites.map((i) => (
                  <tr key={i.id}>
                    <td><div className="font-medium text-heading">{i.name}</div><div className="text-[13px] text-muted">{i.email}</div></td>
                    <td>{i.role}</td>
                    <td>{i.expired ? <Badge tone="warn">Expired</Badge> : <span className="text-muted">{date(i.expiresAt)}</span>}</td>
                    <td className="r">
                      <Menu items={[
                        { label: "Send a new link", onSelect: () => setInviting({ name: i.name, email: i.email, roleId: assignable.find((r) => r.name === i.role)?.id }) },
                        { label: "Cancel invite", danger: true, onSelect: () => void revoke(i) },
                      ]} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {inviting && (
        <InviteDialog initial={inviting} roles={assignable} branches={branchList} mailLive={!!data?.mailLive} onClose={() => setInviting(null)} onDone={() => void reload()} />
      )}
      {creating && (
        <AddStaffDialog roles={assignable} branches={branchList} onClose={() => setCreating(false)} onDone={() => void reload()} />
      )}
      {resetting && <PasswordDialog member={resetting} onClose={() => setResetting(null)} />}
      {editing && (
        <EditDialog member={editing} roles={assignable} branches={branchList} onClose={() => setEditing(null)} onDone={() => { setEditing(null); void reload(); toast("Access updated"); }} />
      )}
    </div>
  );
}

function BranchPicker({ branches, value, onChange }: { branches: Branch[]; value: string[]; onChange: (v: string[]) => void }) {
  if (branches.length < 2) return null;
  return (
    <Field id="branches" label="Branches" hint="Leave all unticked to give access to every branch.">
      <div className="space-y-1.5 rounded-md p-3 ring-1 ring-inset ring-line">
        {branches.map((b) => (
          <label key={b.id} className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-[var(--brand)]" checked={value.includes(b.id)} onChange={(e) => onChange(e.target.checked ? [...value, b.id] : value.filter((x) => x !== b.id))} />
            {b.name}
          </label>
        ))}
      </div>
    </Field>
  );
}

function InviteDialog({ initial, roles, branches, mailLive, onClose, onDone }: { initial: { name: string; email: string; roleId?: string }; roles: Role[]; branches: Branch[]; mailLive: boolean; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ name: initial.name, email: initial.email, roleId: initial.roleId ?? roles.find((r) => r.name === "Waiter")?.id ?? roles[0]?.id ?? "" });
  const [branchIds, setBranchIds] = useState<string[]>([]);
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const err = useFormError();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    err.clear();
    try {
      const res = await api<{ link: string }>("/staff/invites", { method: "POST", body: { ...f, branchIds } });
      setLink(res.link);
      onDone();
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={onClose} title={link ? "Invite ready" : "Invite staff"} footer={link ? <Button variant="primary" onClick={onClose}>Done</Button> : <><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="invite-form" busy={busy}>Create invite</Button></>}>
      {link ? (
        <div className="space-y-4">
          <p className="text-sm text-muted">{mailLive ? `We emailed ${f.email}. You can also share this link yourself.` : `Email sending isn't set up yet, so share this link with ${f.name} yourself.`}</p>
          <div className="flex gap-2">
            <Input readOnly value={link} onFocus={(e) => e.currentTarget.select()} aria-label="Invite link" />
            <Button onClick={() => { void navigator.clipboard.writeText(link); toast("Link copied"); }}>Copy</Button>
          </div>
        </div>
      ) : (
        <form id="invite-form" onSubmit={submit} className="space-y-4">
          {err.general && <Banner tone="bad">{err.general}</Banner>}
          <Field id="name" label="Name" error={err.field("name")}><Input id="name" required autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field id="email" label="Email" error={err.field("email")}><Input id="email" type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field id="role" label="Role" error={err.field("roleId")}>
            <Select id="role" value={f.roleId} onChange={(e) => setF({ ...f, roleId: e.target.value })}>{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select>
          </Field>
          <BranchPicker branches={branches} value={branchIds} onChange={setBranchIds} />
        </form>
      )}
    </Dialog>
  );
}

function newPassword() {
  // Easy to read out loud and type on a phone: no 0/O or 1/l.
  const chars = "abcdefghjkmnpqrstuvwxyz23456789";
  const a = new Uint32Array(8);
  crypto.getRandomValues(a);
  return Array.from(a, (n) => chars[n % chars.length]).join("");
}

/** For staff without email: the owner sets their mobile number and password and tells them. */
function AddStaffDialog({ roles, branches, onClose, onDone }: { roles: Role[]; branches: Branch[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ name: "", phone: "", password: newPassword(), roleId: roles.find((r) => r.name === "Waiter")?.id ?? roles[0]?.id ?? "" });
  const [branchIds, setBranchIds] = useState<string[]>([]);
  const [made, setMade] = useState<{ phone: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const err = useFormError();
  const site = typeof window === "undefined" ? "" : window.location.origin;
  const role = roles.find((r) => r.id === f.roleId)?.name;
  const note = made ? `Restrodine sign-in for ${f.name}\nOpen: ${site}${role === "Waiter" ? "/captain" : "/login"}\nMobile: ${made.phone}\nPassword: ${f.password}` : "";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    err.clear();
    try {
      const res = await api<{ phone: string }>("/staff/accounts", { method: "POST", body: { ...f, branchIds } });
      setMade(res);
      onDone();
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={onClose} title={made ? `${f.name} can sign in now` : "Add staff"} footer={made ? <Button variant="primary" onClick={onClose}>Done</Button> : <><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="add-staff-form" busy={busy}>Create sign-in</Button></>}>
      {made ? (
        <div className="space-y-4">
          <p className="text-sm text-muted">Give these details to {f.name}. They can change the password later under Your account. If they forget it, set a new one here.</p>
          <pre className="whitespace-pre-wrap rounded-md bg-subtle p-3 text-sm text-heading ring-1 ring-inset ring-line">{note}</pre>
          <Button onClick={() => { void navigator.clipboard.writeText(note); toast("Copied. Paste it in WhatsApp or SMS."); }}>Copy details</Button>
        </div>
      ) : (
        <form id="add-staff-form" onSubmit={submit} className="space-y-4">
          {err.general && <Banner tone="bad">{err.general}</Banner>}
          <p className="text-sm text-muted">No email needed. They sign in with their mobile number and the password you set.</p>
          <Field id="sname" label="Name" error={err.field("name")}><Input id="sname" required autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field id="sphone" label="Mobile number" error={err.field("phone")}><Input id="sphone" type="tel" inputMode="tel" required placeholder="98765 43210" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
          <Field id="spass" label="Password" hint="At least 8 characters. We made one up; change it if you like." error={err.field("password")}>
            <div className="flex gap-2">
              <Input id="spass" required minLength={8} autoComplete="off" spellCheck={false} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
              <Button type="button" onClick={() => setF({ ...f, password: newPassword() })}>New</Button>
            </div>
          </Field>
          <Field id="srole" label="Role" error={err.field("roleId")}>
            <Select id="srole" value={f.roleId} onChange={(e) => setF({ ...f, roleId: e.target.value })}>{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select>
          </Field>
          <BranchPicker branches={branches} value={branchIds} onChange={setBranchIds} />
        </form>
      )}
    </Dialog>
  );
}

function PasswordDialog({ member, onClose }: { member: Member; onClose: () => void }) {
  const [password, setPassword] = useState(newPassword());
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const err = useFormError();
  const note = `Restrodine sign-in for ${member.name}\nMobile: ${member.phone ?? ""}\nNew password: ${password}`;

  async function save() {
    setBusy(true);
    err.clear();
    try {
      await api(`/staff/${member.userId}/password`, { method: "POST", body: { password } });
      setDone(true);
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={onClose} title={done ? "Password changed" : `New password for ${member.name}`} footer={done ? <Button variant="primary" onClick={onClose}>Done</Button> : <><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={save}>Set password</Button></>}>
      {done ? (
        <div className="space-y-4">
          <p className="text-sm text-muted">{member.name} is signed out everywhere and signs in again with the new password.</p>
          <pre className="whitespace-pre-wrap rounded-md bg-subtle p-3 text-sm text-heading ring-1 ring-inset ring-line">{note}</pre>
          <Button onClick={() => { void navigator.clipboard.writeText(note); toast("Copied"); }}>Copy details</Button>
        </div>
      ) : (
        <div className="space-y-4">
          {err.general && <Banner tone="bad">{err.general}</Banner>}
          <Field id="npass" label="New password" hint="At least 8 characters." error={err.field("password")}>
            <div className="flex gap-2">
              <Input id="npass" autoComplete="off" spellCheck={false} value={password} onChange={(e) => setPassword(e.target.value)} />
              <Button type="button" onClick={() => setPassword(newPassword())}>New</Button>
            </div>
          </Field>
        </div>
      )}
    </Dialog>
  );
}

function EditDialog({ member, roles, branches, onClose, onDone }: { member: Member; roles: Role[]; branches: Branch[]; onClose: () => void; onDone: () => void }) {
  const [roleId, setRoleId] = useState(member.roleId);
  const [branchIds, setBranchIds] = useState<string[]>(member.branchIds ?? []);
  const [disabled, setDisabled] = useState(member.disabled);
  const [busy, setBusy] = useState(false);
  const err = useFormError();

  async function save() {
    setBusy(true);
    err.clear();
    try {
      await api(`/staff/${member.userId}`, { method: "PATCH", body: { roleId, branchIds, disabled } });
      onDone();
    } catch (e) {
      err.set(e);
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={onClose} title={`Edit access for ${member.name}`} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={save}>Save</Button></>}>
      <div className="space-y-4">
        {(err.general || err.field("roleId")) && <Banner tone="bad">{err.general ?? err.field("roleId")}</Banner>}
        <Field id="role" label="Role"><Select id="role" value={roleId} onChange={(e) => setRoleId(e.target.value)}>{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select></Field>
        <BranchPicker branches={branches} value={branchIds} onChange={setBranchIds} />
        <div className="flex items-center justify-between gap-4 rounded-md p-3 ring-1 ring-inset ring-line">
          <div>
            <p className="text-sm font-medium text-heading">Disable sign-in</p>
            <p className="text-[13px] text-muted">Keeps their history but stops them signing in here.</p>
          </div>
          <Switch label="Disable sign-in" checked={disabled} onChange={setDisabled} />
        </div>
      </div>
    </Dialog>
  );
}

/** Shared tills: tablets at the counter where staff switch in with a PIN. */
function Tills() {
  const { data, reload } = useApi<{ tills: { id: string; name: string }[]; thisDevice: string }>("/till-devices");
  const [name, setName] = useState("");
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  async function add() {
    setBusy(true);
    try {
      await api("/till-devices", { method: "POST", body: { name } });
      toast("This device is now a shared till");
      setAdding(false);
      setName("");
      void reload();
    } catch (e) {
      toast((e as Error).message, "bad");
    } finally {
      setBusy(false);
    }
  }
  async function remove(id: string) {
    try {
      await api(`/till-devices/${id}`, { method: "DELETE" });
      toast("Till removed. Staff on it now sign in with email.");
      void reload();
    } catch (e) {
      toast((e as Error).message, "bad");
    }
  }
  const tills = data?.tills ?? [];
  return (
    <Card title="Shared tills" className="mt-6" description="A tablet at the counter that several people use. Staff tap their name and enter their PIN, and lock it when they step away. Every order still shows who took it."
      actions={!data?.thisDevice && !adding && <Button onClick={() => setAdding(true)}>Make this device a shared till</Button>}>
      {adding && (
        <form className="mb-4 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <Field id="till-name" label="Name for this device"><Input id="till-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Counter tablet" maxLength={40} className="w-64" /></Field>
          <Button type="submit" variant="primary" busy={busy} disabled={!name.trim()}>Set up</Button>
          <Button type="button" onClick={() => setAdding(false)}>Cancel</Button>
        </form>
      )}
      {tills.length === 0 ? (
        <p className="text-sm text-muted">No shared tills yet. Open this page on the counter tablet and set it up there.</p>
      ) : (
        <ul className="divide-y divide-line">
          {tills.map((t) => (
            <li key={t.id} className="flex items-center justify-between gap-3 py-2.5">
              <span className="text-sm text-heading">{t.name}{data?.thisDevice === t.id && <span className="ml-2 text-[13px] text-muted">This device · <a href="/till" className="text-brand hover:underline">Open the PIN screen</a></span>}</span>
              <Button size="sm" variant="ghost" onClick={() => void remove(t.id)}>Remove</Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
