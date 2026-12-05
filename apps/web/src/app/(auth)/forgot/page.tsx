"use client";
import Link from "next/link";
import { useState } from "react";
import { AuthCard } from "@/components/auth-card";
import { Captcha } from "@/components/captcha";
import { Banner, Button, Field, Input } from "@/components/ui";
import { api, useFormError } from "@/lib/client";

export default function ForgotPage() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const [captcha, setCaptcha] = useState("");
  const [captchaReset, setCaptchaReset] = useState(0);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    err.clear();
    try {
      await api("/auth/forgot", { method: "POST", body: { email, captcha } });
      setSent(true);
    } catch (e) {
      err.set(e);
      setCaptchaReset((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthCard title="Reset your password" description="We'll email you a link to choose a new one." footer={<Link href="/login" className="font-medium text-brand hover:underline">Back to sign in</Link>}>
      {sent ? (
        <Banner tone="ok">If an account uses {email}, a reset link is on its way. It works for one hour.</Banner>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          {err.general && <Banner tone="bad">{err.general}</Banner>}
          <Field id="email" label="Email">
            <Input id="email" type="email" autoComplete="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Captcha onToken={setCaptcha} resetKey={captchaReset} />
          <Button type="submit" variant="primary" busy={busy} className="w-full">Send reset link</Button>
        </form>
      )}
    </AuthCard>
  );
}
