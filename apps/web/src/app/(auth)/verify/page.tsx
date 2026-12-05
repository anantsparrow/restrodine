"use client";
import { forgetDevice } from "@/components/pwa";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { AuthCard } from "@/components/auth-card";
import { Banner, Button } from "@/components/ui";
import { api, ApiError } from "@/lib/client";
import type { Me } from "@/lib/types";

/** /verify?token=… confirms an address; /verify alone asks the signed-in user to check their inbox. */
function Verify() {
  const router = useRouter();
  const token = useSearchParams().get("token");
  const [state, setState] = useState<"checking" | "done" | "failed" | "waiting">(token ? "checking" : "waiting");
  const [message, setMessage] = useState("");
  const [me, setMe] = useState<Me | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const ran = useRef(false);

  useEffect(() => {
    if (!token || ran.current) return;
    ran.current = true;
    api("/auth/verify", { method: "POST", body: { token } })
      .then(() => setState("done"))
      .catch((e) => { setMessage(e instanceof ApiError ? e.message : "Something went wrong."); setState("failed"); });
  }, [token]);

  useEffect(() => {
    if (token) return;
    api<Me>("/me").then((m) => {
      if (m.user.emailVerified) router.replace("/app");
      else setMe(m);
    }).catch(() => {});
  }, [token, router]);

  async function resend() {
    setBusy(true);
    try {
      await api("/me/verify/resend", { method: "POST", body: {} });
      setSent(true);
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    await api("/auth/logout", { method: "POST", body: {} }).catch(() => {});
    forgetDevice();
    router.replace("/login");
  }

  if (state === "checking") return <AuthCard title="Confirming your email"><p className="text-sm text-muted">One moment.</p></AuthCard>;
  if (state === "done")
    return (
      <AuthCard title="Email confirmed" description="Thanks. Your restaurant is ready to set up.">
        <Button variant="primary" className="w-full" onClick={() => router.replace("/app")}>Continue</Button>
      </AuthCard>
    );
  if (state === "failed")
    return (
      <AuthCard title="This link didn't work" footer={<Link href="/login" className="font-medium text-brand hover:underline">Sign in</Link>}>
        <Banner tone="bad">{message}</Banner>
      </AuthCard>
    );
  return (
    <AuthCard
      title="Check your inbox"
      description={me ? <>We sent a link to <span className="font-medium text-heading">{me.user.email}</span>. Open it to start using Restrodine.</> : "We sent you a link to confirm your email."}
      footer={<button type="button" onClick={signOut} className="font-medium text-brand hover:underline">Use a different account</button>}
    >
      <div className="space-y-4">
        {sent && <Banner tone="ok">A new link is on its way. It works for 48 hours.</Banner>}
        {message && !sent && <Banner tone="bad">{message}</Banner>}
        <p className="text-sm text-muted">Nothing there? Check spam, or send it again.</p>
        <Button className="w-full" busy={busy} onClick={resend} disabled={!me}>Send the link again</Button>
      </div>
    </AuthCard>
  );
}

export default function VerifyPage() {
  return <Suspense><Verify /></Suspense>;
}
