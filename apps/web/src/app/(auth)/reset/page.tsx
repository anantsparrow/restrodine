"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { AuthCard } from "@/components/auth-card";
import { Banner, Button, Field, Input } from "@/components/ui";
import { api, useFormError } from "@/lib/client";

function ResetForm() {
  const params = useSearchParams();
  const token = params.get("token") ?? "";
  // ?welcome=1: an account the Restrodine team made for the restaurant; this is the owner's first password.
  const welcome = params.has("welcome");
  const [password, setPassword] = useState("");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const err = useFormError();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    err.clear();
    try {
      await api("/auth/reset", { method: "POST", body: { token, password } });
      setDone(true);
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthCard title={welcome ? "Welcome to Restrodine. Choose your password" : "Choose a new password"}>
      {done ? (
        <div className="space-y-4">
          <Banner tone="ok">{welcome ? "Your password is set. Sign in with your email and this password." : "Your password is changed. You've been signed out everywhere else."}</Banner>
          <Link href="/login" className="inline-flex h-9 w-full items-center justify-center rounded-md bg-brand text-sm font-medium text-brand-ink hover:bg-brand-hover">Sign in</Link>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          {err.general && <Banner tone="bad">{err.general}</Banner>}
          <Field id="password" label={welcome ? "Password" : "New password"} hint="At least 8 characters." error={err.field("password")}>
            <Input id="password" type="password" autoComplete="new-password" required minLength={8} autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Button type="submit" variant="primary" busy={busy} disabled={!token} className="w-full">Save password</Button>
        </form>
      )}
    </AuthCard>
  );
}

export default function ResetPage() {
  return <Suspense><ResetForm /></Suspense>;
}
