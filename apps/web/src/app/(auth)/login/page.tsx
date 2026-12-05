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
  const err = useFormError();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    err.clear();
    try {
      await api("/auth/login", { method: "POST", body: { email, password } });
      const next = safeNext(params.get("next"));
      if (next) return router.replace(next);
      const me = await api<Me>("/me");
      router.replace(me.restaurant ? "/app" : me.user.isSuperadmin ? "/admin" : "/app");
    } catch (e) {
      err.set(e);
      setBusy(false);
    }
  }

  return (
    <AuthCard title="Sign in" description="Welcome back." footer={<>New to Restrodine? <Link href="/signup" className="font-medium text-brand hover:underline">Create your restaurant</Link></>}>
      <form onSubmit={submit} className="space-y-4">
        {err.general && <Banner tone="bad">{err.general}</Banner>}
        <Field id="email" label="Email">
          <Input id="email" type="email" autoComplete="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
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
