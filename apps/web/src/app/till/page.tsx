"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Mark } from "@/components/logo";
import { api, ApiError } from "@/lib/client";

interface Till { id: string; name: string; restaurant: string; staff: { id: string; name: string }[] }

/** The shared till's lock screen: tap your name, enter your PIN. */
export default function TillPage() {
  const [till, setTill] = useState<Till | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [who, setWho] = useState<{ id: string; name: string } | null>(null);
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);

  useEffect(() => {
    api<Till>("/till").then(setTill, (e: ApiError) => setError(e.message));
  }, []);

  async function enter(code = pin) {
    if (!who || code.length < 4) return;
    setBusy(true);
    setWrong(null);
    try {
      await api("/till/switch", { method: "POST", body: { userId: who.id, pin: code } });
      window.location.href = "/app";
    } catch (e) {
      setWrong((e as ApiError).message);
      setPin("");
      setBusy(false);
    }
  }
  function press(k: string) {
    if (busy) return;
    setWrong(null);
    if (k === "back") return setPin((p) => p.slice(0, -1));
    setPin((p) => (p.length < 6 ? p + k : p));
  }
  useEffect(() => {
    if (!who) return;
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === "Backspace") press("back");
      else if (e.key === "Enter") void enter();
      else if (e.key === "Escape") { setWho(null); setPin(""); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (error) {
    return (
      <main className="grid min-h-dvh place-items-center bg-subtle p-6">
        <div className="max-w-sm rounded-[10px] bg-bg p-6 text-center shadow-card ring-1 ring-line">
          <p className="text-base font-semibold text-heading">Not a shared till</p>
          <p className="mt-1.5 text-sm text-muted">{error} A manager can set it up from Staff, on this device.</p>
          <Link href="/login" className="mt-4 inline-block text-sm font-medium text-brand hover:underline">Sign in with email</Link>
        </div>
      </main>
    );
  }
  if (!till) return <main className="min-h-dvh bg-subtle" />;

  return (
    <main className="flex min-h-dvh flex-col bg-subtle">
      <header className="flex items-center justify-between px-6 py-4">
        <span className="flex items-center gap-2.5"><Mark size={24} /><span className="text-sm font-semibold text-heading">{till.restaurant}</span><span className="text-sm text-muted">· {till.name}</span></span>
        <Link href="/login" className="text-[13px] text-muted hover:text-heading">Sign in with email</Link>
      </header>
      <div className="flex flex-1 items-center justify-center p-6">
        {!who ? (
          <div className="w-full max-w-3xl">
            <h1 className="mb-1 text-center text-xl font-semibold text-heading">Who&rsquo;s working?</h1>
            <p className="mb-6 text-center text-sm text-muted">Tap your name, then enter your PIN.</p>
            {till.staff.length === 0 ? (
              <p className="mx-auto max-w-md rounded-[10px] bg-bg p-5 text-center text-sm text-muted ring-1 ring-line">Nobody has a PIN yet. Each person sets one under Your account, after signing in once with their email.</p>
            ) : (
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {till.staff.map((s) => (
                  <li key={s.id}>
                    <button type="button" onClick={() => { setWho(s); setPin(""); }} className="flex h-24 w-full flex-col items-center justify-center gap-2 rounded-[10px] bg-bg shadow-card ring-1 ring-line hover:ring-brand">
                      <span className="grid size-9 place-items-center rounded-full bg-brand-soft text-sm font-semibold text-brand">{s.name.slice(0, 1).toUpperCase()}</span>
                      <span className="max-w-full truncate px-2 text-sm font-medium text-heading">{s.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <div className="w-full max-w-[300px]">
            <button type="button" onClick={() => { setWho(null); setPin(""); setWrong(null); }} className="mb-4 text-[13px] text-muted hover:text-heading">← Not {who.name}?</button>
            <p className="text-center text-base font-semibold text-heading">{who.name}</p>
            <div className="mt-4 mb-2 flex justify-center gap-3" aria-label={`${pin.length} digits entered`}>
              {Array.from({ length: Math.max(4, pin.length) }, (_, i) => <span key={i} className={`size-3 rounded-full ${i < pin.length ? "bg-heading" : "ring-1 ring-line-strong"}`} />)}
            </div>
            <p role="alert" className="mb-3 h-5 text-center text-[13px] text-bad">{wrong}</p>
            <div className="grid grid-cols-3 gap-2">
              {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((k) => (
                <button key={k} type="button" onClick={() => press(k)} className="h-16 rounded-[10px] bg-bg text-2xl font-medium text-heading tabular-nums shadow-card ring-1 ring-line active:bg-hover">{k}</button>
              ))}
              <button type="button" onClick={() => press("back")} aria-label="Delete a digit" className="h-16 rounded-[10px] text-sm font-medium text-muted active:bg-hover">Delete</button>
              <button type="button" onClick={() => press("0")} className="h-16 rounded-[10px] bg-bg text-2xl font-medium text-heading tabular-nums shadow-card ring-1 ring-line active:bg-hover">0</button>
              <button type="button" onClick={() => void enter()} disabled={pin.length < 4 || busy} className="h-16 rounded-[10px] bg-brand text-base font-semibold text-brand-ink disabled:opacity-40">{busy ? "…" : "Enter"}</button>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
