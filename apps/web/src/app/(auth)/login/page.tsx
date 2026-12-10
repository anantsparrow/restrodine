"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { AuthCard } from "@/components/auth-card";
import { Banner, Button, Field, Input } from "@/components/ui";
import { api, useFormError } from "@/lib/client";
import type { Me } from "@/lib/types";

function safeNext(n: string | null) {
  return n && n.startsWith("/") && !n.startsWith("//") ? n : null;
}

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const err = useFormError();

  async function finish() {
    const next = safeNext(params.get("next"));
    if (next) return router.replace(next);
    const me = await api<Me>("/me");
    // A waiter goes straight to the captain app on their phone.
    router.replace(me.restaurant ? (me.role?.name === "Waiter" ? "/captain" : "/app") : me.user.isSuperadmin ? "/admin" : "/app");
  }

  async function submitCode(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    err.clear();
    try {
      await api("/auth/login/2fa", { method: "POST", body: { challenge, code } });
      await finish();
    } catch (e) {
      err.set(e);
      if ((e as { code?: string }).code === "challenge_expired") { setChallenge(null); setCode(""); }
      setBusy(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    err.clear();
    try {
      const r = await api<{ twoFactor?: boolean; challenge?: string }>("/auth/login", { method: "POST", body: { email, password } });
      if (r.twoFactor && r.challenge) {
        setChallenge(r.challenge);
        setBusy(false);
        return;
      }
      await finish();
    } catch (e) {
      err.set(e);
      setBusy(false);
    }
  }

  if (challenge)
    return (
      <AuthCard title="Enter your code" description="Open your authenticator app and enter the 6-digit code for Restrodine." footer={<button type="button" className="font-medium text-brand hover:underline" onClick={() => { setChallenge(null); setCode(""); err.clear(); }}>Back</button>}>
        <form onSubmit={submitCode} className="space-y-4">
          {err.general && <Banner tone="bad">{err.general}</Banner>}
          <Field id="code" label="Code" hint="Lost your phone? Enter one of your recovery codes." error={err.field("code")}>
            <Input id="code" autoComplete="one-time-code" required autoFocus value={code} onChange={(e) => setCode(e.target.value)} />
          </Field>
          <Button type="submit" variant="primary" busy={busy} className="w-full">Sign in</Button>
        </form>
      </AuthCard>
    );

  return (
    <AuthCard title="Sign in" description="Welcome back." footer={<>New to Restrodine? <Link href="/signup" className="font-medium text-brand hover:underline">Create your restaurant</Link></>}>
      <form onSubmit={submit} className="space-y-4">
        {err.general && <Banner tone="bad">{err.general}</Banner>}
        <Field id="email" label="Email or mobile number" hint="Staff without email: use the mobile number your manager set up.">
          <Input id="email" type="text" inputMode="email" autoComplete="username" autoCapitalize="none" spellCheck={false} required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field id="password" label="Password">
          <Input id="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <div className="flex items-center justify-between pt-1">
          <Link href="/forgot" className="text-[13px] text-muted hover:text-heading">Forgot your password?</Link>
          <Button type="submit" variant="primary" busy={busy}>Sign in</Button>
        </div>
      </form>
    </AuthCard>
  );
}

export default function LoginPage() {
  return <Suspense><LoginForm /></Suspense>;
}
