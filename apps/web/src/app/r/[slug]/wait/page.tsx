"use client";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { AccentButton, Notice } from "@/components/guest";
import { api } from "@/lib/client";
import { onAccent } from "@/lib/guest";

interface Info { open: boolean; branches: { id: string; name: string }[]; restaurant: { name: string; accent: string; logoUrl: string | null } }

/** The door QR code: guests add themselves to the queue. */
export default function JoinQueue() {
  const { slug } = useParams<{ slug: string }>();
  const router = useRouter();
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState({ name: "", phone: "", partySize: 2, branchId: "" });
  const [busy, setBusy] = useState(false);
  const [formErr, setFormErr] = useState<string | null>(null);
  useEffect(() => {
    const saved = localStorage.getItem(`rd_wait:${slug}`);
    if (saved) { router.replace(`/r/${slug}/wait/${saved}`); return; }
    // A chain's waitlist link for one branch carries ?b=<branch id>.
    const b = new URLSearchParams(window.location.search).get("b");
    if (b) setF((x) => ({ ...x, branchId: b }));
    api<Info>(`/public/r/${slug}/waitlist`).then(setInfo).catch((e) => setError((e as Error).message));
  }, [slug, router]);
  if (error) return <Notice title="We couldn't open the queue" text={error} />;
  if (!info) return null;
  if (!info.open) return <Notice title={`${info.restaurant.name}`} text="Please ask at the door to join the queue." />;
  const accent = info.restaurant.accent, ink = onAccent(accent);
  async function join(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setFormErr(null);
    try {
      const r = await api<{ token: string }>(`/public/r/${slug}/waitlist`, { method: "POST", body: { ...f, branchId: f.branchId || info!.branches[0]?.id } });
      localStorage.setItem(`rd_wait:${slug}`, r.token);
      router.replace(`/r/${slug}/wait/${r.token}`);
    } catch (x) { setFormErr((x as Error).message); setBusy(false); }
  }
  const input = "h-12 w-full rounded-xl bg-subtle px-4 text-[15px] text-heading outline-none focus:ring-2";
  return (
    <div className="mx-auto min-h-dvh max-w-[480px] bg-bg px-5 pt-10 pb-16">
      {info.restaurant.logoUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={info.restaurant.logoUrl} alt="" className="size-14 rounded-xl object-cover ring-1 ring-line" />
      )}
      <h1 className="mt-4 text-2xl font-semibold text-heading">Join the queue at {info.restaurant.name}</h1>
      <p className="mt-1 text-sm text-muted">We&apos;ll show your place here, and call you when your table is ready.</p>
      <form onSubmit={join} className="mt-6 space-y-4">
        <label className="block"><span className="mb-1.5 block text-sm font-medium text-heading">Name</span><input required maxLength={60} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} className={input} autoComplete="given-name" /></label>
        <label className="block"><span className="mb-1.5 block text-sm font-medium text-heading">Phone</span><input required type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} className={input} autoComplete="tel" /></label>
        <div>
          <span className="mb-1.5 block text-sm font-medium text-heading">How many of you?</span>
          <div className="grid grid-cols-6 gap-2">
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <button key={n} type="button" onClick={() => setF({ ...f, partySize: n })} aria-pressed={f.partySize === n}
                className="h-12 rounded-xl text-[15px] font-semibold ring-1 ring-inset ring-line-strong" style={f.partySize === n ? { background: accent, color: ink, boxShadow: "none" } : undefined}>{n === 6 ? "6+" : n}</button>
            ))}
          </div>
          {f.partySize >= 6 && <input inputMode="numeric" aria-label="Exact number" value={f.partySize} onChange={(e) => setF({ ...f, partySize: Math.min(50, Math.max(6, Number(e.target.value.replace(/\D/g, "")) || 6)) })} className={`${input} mt-2`} />}
        </div>
        {info.branches.length > 1 && (
          <label className="block"><span className="mb-1.5 block text-sm font-medium text-heading">Branch</span>
            <select value={f.branchId} onChange={(e) => setF({ ...f, branchId: e.target.value })} className={input}>{info.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
        )}
        {formErr && <p role="alert" className="text-[13px] text-bad">{formErr}</p>}
        <AccentButton accent={accent} ink={ink} className="w-full" disabled={busy}>{busy ? "Joining…" : "Join the queue"}</AccentButton>
      </form>
    </div>
  );
}
