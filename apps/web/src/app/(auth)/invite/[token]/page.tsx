"use client";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { AuthCard } from "@/components/auth-card";
import { Banner, Button, Field, Input, Skeleton } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";

interface Invite { restaurant: string; email: string; name: string; role: string; hasAccount: boolean }

export default function InvitePage() {
  const { token } = useParams<{ token: string }>();
  const router = useRouter();
  const { data, error, loading } = useApi<Invite>(`/invites/${token}`);
  const [name, setName] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const err = useFormError();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    err.clear();
    try {
      await api(`/invites/${token}/accept`, { method: "POST", body: { name: name ?? data?.name ?? "", password } });
      router.replace("/app");
    } catch (e) {
      err.set(e);
      setBusy(false);
    }
  }

  if (loading) return <div className="w-full max-w-[400px] rounded-[10px] bg-bg p-8 ring-1 ring-line"><Skeleton className="h-6 w-2/3" /><Skeleton className="mt-4 h-4 w-full" /></div>;
  if (error || !data)
    return (
      <AuthCard title="This invite doesn't work" footer={<Link href="/login" className="font-medium text-brand hover:underline">Go to sign in</Link>}>
        <p className="text-sm text-muted">{error?.message ?? "The link may be incomplete."}</p>
      </AuthCard>
    );

  return (
    <AuthCard title={`Join ${data.restaurant}`} description={<>You&apos;ve been added as <span className="font-medium text-heading">{data.role}</span>.</>}>
      <form onSubmit={submit} className="space-y-4">
        {err.general && <Banner tone="bad">{err.general}</Banner>}
        <Field id="email" label="Email"><Input id="email" value={data.email} disabled /></Field>
        {data.hasAccount ? (
          <Field id="password" label="Your Restrodine password" hint="You already have an account. Sign in with it to join." error={err.field("password")}>
            <Input id="password" type="password" autoComplete="current-password" required autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
        ) : (
          <>
            <Field id="name" label="Your name" error={err.field("name")}>
              <Input id="name" autoComplete="name" required value={name ?? data.name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field id="password" label="Choose a password" hint="At least 8 characters." error={err.field("password")}>
              <Input id="password" type="password" autoComplete="new-password" required minLength={8} autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
          </>
        )}
        <Button type="submit" variant="primary" busy={busy} className="w-full">Join {data.restaurant}</Button>
      </form>
    </AuthCard>
  );
}
