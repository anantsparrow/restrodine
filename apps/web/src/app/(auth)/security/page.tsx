"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { AuthCard } from "@/components/auth-card";
import { QR } from "@/components/qr";
import { Banner, Button, Field, Input } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import type { Me } from "@/lib/types";

type Status = { enabled: boolean; recoveryLeft: number; required: boolean };

function Codes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const text = codes.join("\n");
  function download() {
    const url = URL.createObjectURL(new Blob([`Restrodine recovery codes\nEach code works once.\n\n${text}\n`], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "restrodine-recovery-codes.txt";
    a.click();
    URL.revokeObjectURL(url);
  }
  return (
    <div className="space-y-4">
      <p className="text-sm text-body">Keep these somewhere safe. If you lose your phone, each code signs you in once. You won&apos;t see them again.</p>
      <ol className="grid grid-cols-2 gap-x-6 gap-y-1.5 rounded-md bg-subtle px-4 py-3 font-mono text-[13px] text-heading">
        {codes.map((c) => <li key={c}>{c}</li>)}
      </ol>
      <div className="flex gap-2">
        <Button onClick={() => void navigator.clipboard.writeText(text)}>Copy</Button>
        <Button onClick={download}>Download</Button>
        <Button variant="primary" className="ml-auto" onClick={onDone}>I&apos;ve saved them</Button>
      </div>
    </div>
  );
}

export default function SecurityPage() {
  const me = useApi<Me>("/me");
  const st = useApi<Status>("/me/2fa");
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [mode, setMode] = useState<"idle" | "disable" | "recovery">("idle");
  const [busy, setBusy] = useState(false);
  const err = useFormError();

  const back = me.data?.user.isSuperadmin && !me.data.restaurant ? "/admin" : "/app/settings";
  useEffect(() => { err.clear(); setCode(""); setPassword(""); }, [mode]); // eslint-disable-line react-hooks/exhaustive-deps

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    err.clear();
    try { await fn(); } catch (e) { err.set(e); } finally { setBusy(false); }
  }
  const start = () => run(async () => { setSetup(await api<{ secret: string; uri: string }>("/me/2fa/setup", { method: "POST", body: {} })); });
  const enable = (e: React.FormEvent) => { e.preventDefault(); void run(async () => {
    const r = await api<{ recoveryCodes: string[] }>("/me/2fa/enable", { method: "POST", body: { code } });
    setSetup(null); setCode(""); setCodes(r.recoveryCodes); await st.reload();
  }); };
  const disable = (e: React.FormEvent) => { e.preventDefault(); void run(async () => {
    await api("/me/2fa/disable", { method: "POST", body: { password, code } });
    setMode("idle"); await st.reload();
  }); };
  const regen = (e: React.FormEvent) => { e.preventDefault(); void run(async () => {
    const r = await api<{ recoveryCodes: string[] }>("/me/2fa/recovery", { method: "POST", body: { password, code } });
    setMode("idle"); setCodes(r.recoveryCodes); await st.reload();
  }); };

  const s = st.data;
  return (
    <AuthCard width={480} title="Two-step sign-in" description="After your password, enter a code from an authenticator app on your phone." footer={<Link href={back} className="font-medium text-brand hover:underline">Back</Link>}>
      {!s ? <p className="text-sm text-muted">Loading…</p> : codes ? (
        <Codes codes={codes} onDone={() => setCodes(null)} />
      ) : setup ? (
        <form onSubmit={enable} className="space-y-4">
          <p className="text-sm text-body">Scan this with Google Authenticator, 1Password, Authy or any authenticator app.</p>
          <div className="flex items-center gap-4">
            <QR text={setup.uri} size={148} className="rounded-md bg-white p-2 ring-1 ring-line" />
            <div className="min-w-0 text-[13px] text-muted">Can&apos;t scan? Enter this key:<div className="mt-1 break-all font-mono text-heading">{setup.secret.match(/.{1,4}/g)?.join(" ")}</div></div>
          </div>
          {err.general && <Banner tone="bad">{err.general}</Banner>}
          <Field id="code" label="Code from the app" error={err.field("code")}>
            <Input id="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={() => setSetup(null)}>Cancel</Button>
            <Button type="submit" variant="primary" busy={busy}>Turn on</Button>
          </div>
        </form>
      ) : !s.enabled ? (
        <div className="space-y-4">
          {s.required && <Banner tone="warn">Platform admins must use two-step sign-in before opening the admin panel.</Banner>}
          {err.general && <Banner tone="bad">{err.general}</Banner>}
          <p className="text-sm text-body">Two-step sign-in is <span className="font-medium text-heading">off</span>. Anyone with your password can sign in.</p>
          <Button variant="primary" busy={busy} onClick={start}>Set up two-step sign-in</Button>
        </div>
      ) : mode === "idle" ? (
        <div className="space-y-4">
          <p className="text-sm text-body">Two-step sign-in is <span className="font-medium text-ok">on</span>. {s.recoveryLeft} recovery code{s.recoveryLeft === 1 ? "" : "s"} left.</p>
          {s.recoveryLeft <= 3 && <Banner tone="warn">You&apos;re running low on recovery codes. Make new ones.</Banner>}
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setMode("recovery")}>New recovery codes</Button>
            {!s.required && <Button variant="danger" onClick={() => setMode("disable")}>Turn off</Button>}
          </div>
        </div>
      ) : (
        <form onSubmit={mode === "disable" ? disable : regen} className="space-y-4">
          <p className="text-sm text-body">{mode === "disable" ? "Confirm it's you to turn two-step sign-in off." : "Confirm it's you. Your old recovery codes stop working."}</p>
          {err.general && <Banner tone="bad">{err.general}</Banner>}
          <Field id="password" label="Password" error={err.field("password")}>
            <Input id="password" type="password" autoComplete="current-password" required autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Field id="code" label="Code from the app, or a recovery code" error={err.field("code")}>
            <Input id="code" autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value)} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={() => setMode("idle")}>Cancel</Button>
            <Button type="submit" variant={mode === "disable" ? "danger" : "primary"} busy={busy}>{mode === "disable" ? "Turn off" : "Make new codes"}</Button>
          </div>
        </form>
      )}
    </AuthCard>
  );
}
