"use client";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { AccentButton, Notice, Stepper } from "@/components/guest";
import { api, ApiError } from "@/lib/client";
import { onAccent } from "@/lib/guest";

interface Info {
  restaurant: { name: string; slug: string; accent: string; logoUrl: string | null };
  minParty: number; maxParty: number; daysAhead: number; note: string; today: string; durationMinutes: number; slots?: string[];
}

/** A chain's booking link for one branch carries ?b=<branch id>; keep it on every call. */
function withBranch(url: string) {
  const b = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("b");
  return b ? `${url}${url.includes("?") ? "&" : "?"}b=${encodeURIComponent(b)}` : url;
}

const addDays = (d: string, n: number) => { const x = new Date(`${d}T12:00:00`); x.setDate(x.getDate() + n); return x.toLocaleDateString("en-CA"); };

export default function BookPage() {
  const { slug } = useParams<{ slug: string }>();
  const router = useRouter();
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [party, setParty] = useState(2);
  const [day, setDay] = useState("");
  const [slots, setSlots] = useState<string[] | null>(null);
  const [time, setTime] = useState("");
  const [f, setF] = useState({ name: "", phone: "", email: "", occasion: "", notes: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<{ field?: string; message: string } | null>(null);

  useEffect(() => {
    api<Info>(withBranch(`/public/r/${slug}/book`)).then((i) => { setInfo(i); setDay(i.today); setParty(Math.max(2, i.minParty)); }, (e) => setError((e as ApiError).message));
    setF((x) => ({ ...x, name: localStorage.getItem("rd_guest_name") ?? "", phone: localStorage.getItem("rd_guest_phone") ?? "" }));
  }, [slug]);
  useEffect(() => {
    if (!day || !info) return;
    let live = true;
    setSlots(null);
    setTime("");
    api<Info>(withBranch(`/public/r/${slug}/book?date=${day}&party=${party}`)).then((i) => live && setSlots(i.slots ?? []), () => live && setSlots([]));
    return () => { live = false; };
  }, [slug, day, party, info]);

  const days = useMemo(() => (info ? Array.from({ length: Math.min(14, info.daysAhead + 1) }, (_, i) => addDays(info.today, i)) : []), [info]);

  if (error) return <Notice title="Booking isn't available" text={error} />;
  if (!info) return <div className="mx-auto max-w-[560px] animate-pulse px-5 pt-10"><div className="h-8 w-1/2 rounded bg-subtle" /><div className="mt-8 h-64 rounded-xl bg-subtle" /></div>;
  const accent = info.restaurant.accent, ink = onAccent(accent);

  async function book() {
    setBusy(true);
    setErr(null);
    try {
      localStorage.setItem("rd_guest_name", f.name);
      localStorage.setItem("rd_guest_phone", f.phone);
      const r = await api<{ token: string }>(withBranch(`/public/r/${slug}/book`), { method: "POST", body: { ...f, partySize: party, date: day, time } });
      router.push(`/r/${slug}/booking/${r.token}`);
    } catch (e) {
      const ae = e as ApiError;
      setErr({ field: ae.field, message: ae.message });
      if (ae.code === "slot_taken") { setTime(""); setSlots((s) => s?.filter((x) => x !== time) ?? s); }
      setBusy(false);
    }
  }
  const input = (k: keyof typeof f, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="block">
      <span className="text-[13px] font-medium text-ink">{label}</span>
      <input {...props} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} aria-invalid={err?.field === k || undefined}
        className={`mt-1 h-11 w-full rounded-xl bg-subtle px-3 text-[15px] ring-1 outline-none focus:ring-2 ${err?.field === k ? "ring-bad" : "ring-line focus:ring-[color:var(--accent)]"}`} />
    </label>
  );

  return (
    <div className="mx-auto min-h-dvh max-w-[560px] bg-bg px-5 pt-8 pb-16" style={{ ["--accent" as string]: accent }}>
      <header className="flex items-center gap-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {info.restaurant.logoUrl && <img src={info.restaurant.logoUrl} alt="" className="size-12 rounded-xl object-cover ring-1 ring-line" />}
        <div>
          <p className="text-[13px] text-muted">Book a table</p>
          <h1 className="text-[22px] leading-tight font-semibold text-heading">{info.restaurant.name}</h1>
        </div>
      </header>
      {info.note && <p className="mt-4 rounded-lg bg-subtle px-3 py-2.5 text-[13px] text-ink">{info.note}</p>}

      <section className="mt-6 flex items-center justify-between">
        <h2 className="text-[15px] font-semibold text-heading">Guests</h2>
        <Stepper value={party} min={info.minParty} onChange={(n) => setParty(Math.min(info.maxParty, Math.max(info.minParty, n)))} label="Number of guests" />
      </section>
      {party >= info.maxParty && <p className="mt-1 text-right text-[12px] text-muted">For more than {info.maxParty}, please call the restaurant.</p>}

      <section className="mt-6">
        <h2 className="mb-2 text-[15px] font-semibold text-heading">Date</h2>
        <div className="-mx-5 flex gap-2 overflow-x-auto px-5 pb-1">
          {days.map((d) => {
            const x = new Date(`${d}T12:00:00`);
            const on = d === day;
            return (
              <button key={d} type="button" onClick={() => setDay(d)} aria-pressed={on}
                className={`flex w-16 shrink-0 flex-col items-center rounded-xl py-2 ${on ? "" : "ring-1 ring-line"}`} style={on ? { background: accent, color: ink } : undefined}>
                <span className="text-[12px] opacity-80">{d === info.today ? "Today" : x.toLocaleDateString("en-IN", { weekday: "short" })}</span>
                <span className="text-lg font-semibold">{x.getDate()}</span>
                <span className="text-[11px] opacity-80">{x.toLocaleDateString("en-IN", { month: "short" })}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="mt-6">
        <h2 className="mb-2 text-[15px] font-semibold text-heading">Time</h2>
        {slots === null ? <div className="h-24 animate-pulse rounded-xl bg-subtle" /> : slots.length === 0 ? (
          <p className="rounded-xl bg-subtle px-4 py-5 text-center text-sm text-muted">{day === info.today ? `No more times today for ${party}. Try tomorrow.` : `No tables free for ${party} on this day. Try another date.`}</p>
        ) : (
          <div className="grid grid-cols-4 gap-2">
            {slots.map((s) => (
              <button key={s} type="button" onClick={() => setTime(s)} aria-pressed={time === s}
                className={`h-11 rounded-xl text-[15px] font-medium tabular-nums ${time === s ? "" : "text-heading ring-1 ring-line"}`} style={time === s ? { background: accent, color: ink } : undefined}>{s}</button>
            ))}
          </div>
        )}
      </section>

      {time && (
        <section className="mt-6 space-y-3">
          <h2 className="text-[15px] font-semibold text-heading">Your details</h2>
          {input("name", "Name", { autoComplete: "name", maxLength: 80 })}
          {input("phone", "Phone number", { type: "tel", autoComplete: "tel", inputMode: "tel" })}
          {input("email", "Email (optional)", { type: "email", autoComplete: "email" })}
          {input("occasion", "Occasion (optional)", { maxLength: 60, placeholder: "Birthday, anniversary" })}
          {input("notes", "Anything we should know (optional)", { maxLength: 500, placeholder: "Allergies, a high chair" })}
          {err && <p role="alert" className="text-[13px] text-bad">{err.message}</p>}
          <AccentButton accent={accent} ink={ink} className="w-full" disabled={busy || !f.name.trim() || !f.phone.trim()} onClick={() => void book()}>
            {busy ? "Booking…" : `Book for ${party} at ${time}`}
          </AccentButton>
          <p className="text-center text-[12px] text-muted">We hold your table for {info.durationMinutes} minutes. You can cancel from the confirmation page.</p>
        </section>
      )}
      <p className="mt-10 text-center text-[12px] text-faint"><Link href={`/r/${slug}`}>See the menu</Link> · Bookings by Restrodine</p>
    </div>
  );
}
