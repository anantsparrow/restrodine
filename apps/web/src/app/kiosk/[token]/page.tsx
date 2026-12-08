"use client";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccentButton, Notice, Sheet, startPayment } from "@/components/guest";
import { ItemSheet } from "@/components/item-sheet";
import { DietMark } from "@/components/menu-bits";
import { api, ApiError } from "@/lib/client";
import { money } from "@/lib/format";
import { QR } from "@/components/qr";
import { type CartLine, type GuestCheckout, onAccent } from "@/lib/guest";
import { type Category, type Group, type MenuItem, fromPrice } from "@/lib/menu";
import { VariantPrices } from "@/components/variant-prices";

/*
 * The self-order kiosk: a touch screen at the counter. One guest at a time, nothing kept between guests.
 * Welcome -> menu and order -> order number. It resets itself when a guest walks away.
 */

interface KioskMenu {
  restaurant: { name: string; currency: string; logoUrl: string | null; accent: string };
  kiosk: { name: string; dineIn: boolean; payOnline: boolean; askPhone: boolean };
  open: boolean; reason: string; categories: Category[]; groups: Group[];
}
interface Quote { subtotal: number; serviceCharge: number; serviceBp: number; taxes: { name: string; rateBp: number; amount: number }[]; taxInclusive: boolean; rounding: number; total: number }
interface Placed { token: string; number: number; payment?: GuestCheckout }
interface Done { number: number; paid: boolean; total: number; token?: string }

const IDLE_MS = 90_000;   // no touch for this long on the menu asks "Still there?"
const WARN_S = 15;        // seconds the question stays before starting over
const DONE_S = 20;        // the order number stays this long
const DONE_UPI_S = 60;    // longer when there is a UPI code to scan
const REFRESH_MS = 5 * 60_000;

function Kiosk() {
  const { token } = useParams<{ token: string }>();
  const sp = useSearchParams();
  const router = useRouter();
  const [data, setData] = useState<KioskMenu | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stage, setStage] = useState<"welcome" | "menu" | "done">("welcome");
  const [eatHere, setEatHere] = useState(false);
  const [lines, setLines] = useState<CartLine[]>([]);
  const [done, setDone] = useState<Done | null>(null);

  const load = useCallback(() => {
    api<KioskMenu>(`/public/kiosk/${token}`).then((d) => { setData(d); setError(null); document.title = d.restaurant.name; }, (e: ApiError) => setError(e.message));
  }, [token]);
  // Reload the menu every few minutes between guests, so sold-out dishes and opening hours stay right.
  useEffect(() => {
    load();
    const id = setInterval(() => { if (document.visibilityState === "visible") load(); }, REFRESH_MS);
    return () => clearInterval(id);
  }, [load]);

  const reset = useCallback(() => {
    setLines([]); setDone(null); setEatHere(false); setStage("welcome");
    if (sp.get("order")) router.replace(`/kiosk/${token}`);
  }, [router, sp, token]);

  // Back from an online payment page: show the order number, or the test payment buttons outside production.
  const returning = sp.get("order");
  const simulate = sp.get("simulate");
  useEffect(() => {
    if (!returning) return;
    api<{ number: number; paymentStatus: string; total: number }>(`/public/orders/${returning}`).then((o) => {
      if (simulate && o.paymentStatus === "pending") return;
      setDone({ number: o.number, paid: o.paymentStatus === "paid", total: o.total, token: returning });
      setStage("done");
    }, () => reset());
  }, [returning, simulate, reset]);

  if (error) return <Notice title="This kiosk isn't set up" text={error} />;
  if (!data) return <div className="min-h-dvh bg-bg" />;
  const accent = data.restaurant.accent, ink = onAccent(accent);

  if (returning && simulate && stage !== "done") {
    return <TestPayment token={returning} paymentId={simulate} accent={accent} ink={ink} onDone={() => router.replace(`/kiosk/${token}?order=${returning}&paid=1`)} onCancel={reset} />;
  }
  if (!data.open) return <Closed data={data} />;
  if (stage === "done" && done) return <OrderNumber done={done} currency={data.restaurant.currency} accent={accent} ink={ink} onNext={reset} />;
  if (stage === "welcome") {
    return <Welcome data={data} accent={accent} ink={ink} onStart={(here) => { setEatHere(here); setStage("menu"); }} />;
  }
  return (
    <Ordering data={data} token={token} eatHere={eatHere} setEatHere={setEatHere} lines={lines} setLines={setLines} accent={accent} ink={ink}
      onCancel={reset}
      onPlaced={async (p, total) => {
        if (p.payment) {
          const paid = await startPayment(p.payment, p.token, { name: data.restaurant.name, color: accent });
          if (!paid) return; // redirected to the payment page, or the guest closed it: the order waits for payment at the counter
          setDone({ number: p.number, paid: true, total });
        } else {
          setDone({ number: p.number, paid: false, total, token: p.token });
        }
        setLines([]);
        setStage("done");
      }} />
  );
}

/* ---------------------------------------------------------------- screens */

function Brand({ data, size = "lg" }: { data: KioskMenu; size?: "lg" | "sm" }) {
  const r = data.restaurant;
  return (
    <div className="flex items-center gap-3">
      {r.logoUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={r.logoUrl} alt="" className={`${size === "lg" ? "size-20 rounded-2xl" : "size-10 rounded-xl"} shrink-0 bg-bg object-cover ring-1 ring-line`} />
      )}
      <p className={`${size === "lg" ? "text-[40px] tracking-[-0.02em]" : "text-[20px]"} leading-tight font-semibold text-heading`}>{r.name}</p>
    </div>
  );
}

function Welcome({ data, accent, ink, onStart }: { data: KioskMenu; accent: string; ink: string; onStart: (eatHere: boolean) => void }) {
  return (
    <main className="flex min-h-dvh flex-col bg-bg px-10 py-12 select-none">
      <Brand data={data} />
      <div className="flex flex-1 flex-col justify-center">
        <h1 className="text-[56px] leading-[1.05] font-semibold tracking-[-0.03em] text-heading">Order here,<br />pick up at the counter.</h1>
        <p className="mt-4 text-[20px] text-muted">{data.kiosk.payOnline ? "Pay on this screen or at the counter." : "Pay at the counter when your number is called."}</p>
        {data.kiosk.dineIn ? (
          <div className="mt-12 grid max-w-[720px] gap-4 sm:grid-cols-2">
            <button type="button" onClick={() => onStart(true)} className="flex h-36 flex-col items-start justify-end rounded-3xl p-7 text-left active:scale-[0.99]" style={{ background: accent, color: ink }}>
              <span className="text-[30px] font-semibold">Eat here</span><span className="mt-1 text-[16px] opacity-85">We bring it on a tray</span>
            </button>
            <button type="button" onClick={() => onStart(false)} className="flex h-36 flex-col items-start justify-end rounded-3xl bg-subtle p-7 text-left text-heading ring-1 ring-line active:scale-[0.99]">
              <span className="text-[30px] font-semibold">Take away</span><span className="mt-1 text-[16px] text-muted">Packed to go</span>
            </button>
          </div>
        ) : (
          <button type="button" onClick={() => onStart(false)} className="mt-12 h-20 w-full max-w-[420px] rounded-3xl text-[24px] font-semibold active:scale-[0.99]" style={{ background: accent, color: ink }}>Start your order</button>
        )}
      </div>
    </main>
  );
}

function Closed({ data }: { data: KioskMenu }) {
  return (
    <main className="flex min-h-dvh flex-col bg-bg px-10 py-12">
      <Brand data={data} />
      <div className="flex flex-1 flex-col justify-center">
        <h1 className="text-[44px] leading-tight font-semibold tracking-[-0.02em] text-heading">Please order at the counter.</h1>
        <p className="mt-3 max-w-[560px] text-[20px] text-muted">{data.reason || "This screen isn't taking orders right now."}</p>
      </div>
    </main>
  );
}

function OrderNumber({ done, currency, accent, ink, onNext }: { done: Done; currency: string; accent: string; ink: string; onNext: () => void }) {
  const [left, setLeft] = useState(DONE_S);
  // Unpaid: offer the restaurant's UPI with the exact amount, so the guest can pay from their phone right here.
  const [upi, setUpi] = useState<string | null>(null);
  useEffect(() => {
    if (done.paid || !done.token) return;
    api<{ upi: { link: string } | null }>(`/public/orders/${done.token}`).then((o) => {
      if (o.upi?.link) { setUpi(o.upi.link); setLeft(DONE_UPI_S); }
    }).catch(() => {});
  }, [done.paid, done.token]);
  useEffect(() => {
    const id = setInterval(() => setLeft((s) => s - 1), 1000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => { if (left <= 0) onNext(); }, [left, onNext]);
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-bg px-10 text-center">
      <p className="text-[22px] text-muted">Your order number</p>
      <p className="mt-2 text-[160px] leading-none font-semibold tracking-[-0.04em] tabular-nums" style={{ color: accent }}>{done.number}</p>
      <p className="mt-8 max-w-[560px] text-[26px] leading-snug font-medium text-heading">
        {done.paid ? "Paid. We'll call this number when it's ready." : upi ? `Pay ${money(done.total, currency, { exact: true })} by UPI below, or at the counter. Tell them number ${done.number}.` : `Please pay ${money(done.total, currency, { exact: true })} at the counter. Tell them number ${done.number}.`}
      </p>
      {upi && (
        <div className="mt-8 flex items-center gap-6 rounded-2xl bg-bg p-5 text-left ring-1 ring-line">
          <QR text={upi} size={176} />
          <div className="max-w-[260px]">
            <p className="text-[22px] font-semibold text-heading">Scan with any UPI app</p>
            <p className="mt-1 text-[17px] text-muted">The amount is filled in. Show the payment at the counter.</p>
          </div>
        </div>
      )}
      <button type="button" onClick={onNext} className="mt-14 h-16 rounded-2xl px-10 text-[20px] font-semibold" style={{ background: accent, color: ink }}>Done</button>
      <p className="mt-4 text-[15px] text-muted tabular-nums">This screen starts over in {Math.max(left, 0)} s</p>
    </main>
  );
}

function TestPayment({ token, paymentId, accent, ink, onDone, onCancel }: { token: string; paymentId: string; accent: string; ink: string; onDone: () => void; onCancel: () => void }) {
  const [busy, setBusy] = useState(false);
  async function finish(outcome: "paid" | "failed") {
    setBusy(true);
    try {
      await api(`/public/orders/${token}/simulate`, { method: "POST", body: { paymentId, outcome } });
      if (outcome === "paid") onDone(); else onCancel();
    } catch { setBusy(false); }
  }
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-bg px-10 text-center">
      <p className="text-[28px] font-semibold text-heading">Test payment</p>
      <p className="mt-2 max-w-[480px] text-[17px] text-muted">No payment gateway is connected, so this stands in for one. Nothing is charged.</p>
      <div className="mt-8 flex gap-3">
        <button type="button" disabled={busy} onClick={() => void finish("failed")} className="h-14 rounded-2xl px-8 text-[18px] font-semibold text-heading ring-1 ring-line-strong">Payment fails</button>
        <button type="button" disabled={busy} onClick={() => void finish("paid")} className="h-14 rounded-2xl px-8 text-[18px] font-semibold" style={{ background: accent, color: ink }}>Payment succeeds</button>
      </div>
    </main>
  );
}

/* ---------------------------------------------------------------- ordering */

function useIdle(onIdle: () => void, active: boolean) {
  const [asking, setAsking] = useState(false);
  const [left, setLeft] = useState(WARN_S);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const arm = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { setLeft(WARN_S); setAsking(true); }, IDLE_MS);
  }, []);
  useEffect(() => {
    if (!active) return;
    arm();
    const touch = () => { if (!asking) arm(); };
    window.addEventListener("pointerdown", touch);
    window.addEventListener("keydown", touch);
    return () => { window.removeEventListener("pointerdown", touch); window.removeEventListener("keydown", touch); if (timer.current) clearTimeout(timer.current); };
  }, [active, arm, asking]);
  useEffect(() => {
    if (!asking) return;
    const id = setInterval(() => setLeft((s) => s - 1), 1000);
    return () => clearInterval(id);
  }, [asking]);
  useEffect(() => { if (asking && left <= 0) { setAsking(false); onIdle(); } }, [asking, left, onIdle]);
  return { asking, left, stay: () => { setAsking(false); arm(); } };
}

function Ordering({ data, token, eatHere, setEatHere, lines, setLines, accent, ink, onCancel, onPlaced }: {
  data: KioskMenu; token: string; eatHere: boolean; setEatHere: (v: boolean) => void; lines: CartLine[]; setLines: (f: (l: CartLine[]) => CartLine[]) => void;
  accent: string; ink: string; onCancel: () => void; onPlaced: (p: Placed, total: number) => Promise<void>;
}) {
  const cur = data.restaurant.currency;
  const [cat, setCat] = useState(data.categories[0]?.id ?? "");
  const [open, setOpen] = useState<MenuItem | null>(null);
  const [review, setReview] = useState(false);
  const idle = useIdle(onCancel, true);
  const shown = data.categories.find((c) => c.id === cat) ?? data.categories[0];
  const count = lines.reduce((s, l) => s + l.quantity, 0);

  function add(l: Omit<CartLine, "key">) {
    const k = `${l.itemId}|${l.variantId}|${[...l.options].sort().join(",")}|${l.note.trim()}`;
    setLines((ls) => (ls.some((x) => x.key === k) ? ls.map((x) => (x.key === k ? { ...x, quantity: Math.min(99, x.quantity + l.quantity) } : x)) : [...ls, { ...l, key: k }]));
    setOpen(null);
  }
  const setQty = (k: string, q: number) => setLines((ls) => (q <= 0 ? ls.filter((x) => x.key !== k) : ls.map((x) => (x.key === k ? { ...x, quantity: Math.min(99, q) } : x))));

  const panel = <OrderPanel data={data} token={token} eatHere={eatHere} setEatHere={setEatHere} lines={lines} setQty={setQty} accent={accent} ink={ink} onCancel={onCancel} onPlaced={onPlaced} />;

  return (
    <div className="flex h-dvh flex-col bg-bg select-none lg:flex-row" style={{ ["--accent" as string]: accent }}>
      {/* Categories: a rail on wide screens, tabs on tall ones */}
      <nav aria-label="Menu sections" className="no-scrollbar flex shrink-0 gap-1 overflow-x-auto border-b border-line px-4 py-3 lg:w-[240px] lg:flex-col lg:overflow-y-auto lg:border-r lg:border-b-0 lg:px-3 lg:py-6">
        <div className="hidden px-3 pb-6 lg:block"><Brand data={data} size="sm" /></div>
        {data.categories.map((c) => (
          <button key={c.id} type="button" onClick={() => setCat(c.id)} aria-current={c.id === shown?.id}
            className={`shrink-0 rounded-xl px-4 py-3 text-left text-[17px] font-medium whitespace-nowrap ${c.id === shown?.id ? "" : "text-ink active:bg-subtle"}`}
            style={c.id === shown?.id ? { background: accent, color: ink } : undefined}>
            {c.name}
          </button>
        ))}
      </nav>

      <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pt-6 pb-28 lg:pb-8">
        {shown ? (
          <>
            <h1 className="text-[28px] font-semibold tracking-[-0.02em] text-heading">{shown.name}</h1>
            {shown.description && <p className="mt-1 text-[16px] text-muted">{shown.description}</p>}
            <ul className="mt-5 grid grid-cols-2 items-start gap-4 xl:grid-cols-3">
              {shown.items.map((it) => {
                const p = fromPrice(it);
                const n = lines.filter((l) => l.itemId === it.id).reduce((s, l) => s + l.quantity, 0);
                return (
                  <li key={it.id}>
                    <button type="button" disabled={!it.isAvailable} onClick={() => setOpen(it)}
                      className={`relative flex w-full flex-col overflow-hidden rounded-2xl bg-bg text-left ring-1 active:scale-[0.99] disabled:opacity-50 ${n ? "ring-2" : "ring-line"}`}
                      style={n ? { ["--tw-ring-color" as string]: accent } : undefined}>
                      {it.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={it.imageUrl} alt="" loading="lazy" className="aspect-[4/3] w-full object-cover" />
                      ) : null}
                      <div className={`flex flex-1 flex-col p-4 ${it.imageUrl ? "" : "min-h-[112px] pr-14"}`}>
                        <p className="flex items-start gap-2 text-[17px] leading-snug font-semibold text-heading"><span className="mt-[5px]"><DietMark diet={it.diet} size={12} /></span>{it.name}</p>
                        <p className="mt-auto pt-2 text-[17px] text-heading tabular-nums">{it.variants.length > 0 ? <VariantPrices variants={it.variants} currency={cur} className="text-[15px]" /> : money(p.price, cur)}</p>
                      </div>
                      {!it.isAvailable && <span className="absolute top-3 right-3 rounded-lg bg-bg px-2.5 py-1 text-[14px] font-medium text-bad shadow-card">Sold out</span>}
                      {n > 0 && <span className="absolute top-3 right-3 flex h-9 min-w-9 items-center justify-center rounded-full px-2 text-[16px] font-semibold tabular-nums shadow-card" style={{ background: accent, color: ink }}>{n}</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        ) : <p className="py-20 text-center text-[18px] text-muted">The menu is being updated. Please order at the counter.</p>}
      </main>

      <aside className="hidden w-[380px] shrink-0 border-l border-line lg:flex lg:flex-col">{panel}</aside>

      {/* Tall screens: the order sits behind a bar at the bottom */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-bg p-4 lg:hidden">
        <div className="flex gap-3">
          <button type="button" onClick={onCancel} className="h-16 rounded-2xl px-6 text-[17px] font-medium text-heading ring-1 ring-line-strong">Start over</button>
          <button type="button" disabled={!count} onClick={() => setReview(true)} className="flex h-16 flex-1 items-center justify-between rounded-2xl px-6 text-[18px] font-semibold disabled:opacity-40" style={{ background: accent, color: ink }}>
            <span>{count ? `${count} item${count === 1 ? "" : "s"}` : "Your order is empty"}</span>
            {count > 0 && <span className="tabular-nums">Review · {money(lines.reduce((s, l) => s + l.unit * l.quantity, 0), cur)}</span>}
          </button>
        </div>
      </div>
      {review && <Sheet open title="Your order" onClose={() => setReview(false)}><div className="flex min-h-[60dvh] flex-col">{panel}</div></Sheet>}

      {open && <ItemSheet item={open} groups={data.groups} currency={cur} accent={accent} ink={ink} canOrder onClose={() => setOpen(null)} onAdd={add} />}

      {idle.asking && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-[rgb(20_23_31/0.55)] px-6" role="alertdialog" aria-modal="true" aria-label="Still there?">
          <div className="w-full max-w-[460px] rounded-3xl bg-bg p-8 text-center shadow-pop">
            <p className="text-[28px] font-semibold text-heading">Still there?</p>
            <p className="mt-2 text-[18px] text-muted tabular-nums">This order will be cleared in {Math.max(idle.left, 0)} s.</p>
            <div className="mt-7 flex gap-3">
              <button type="button" onClick={onCancel} className="h-16 flex-1 rounded-2xl text-[18px] font-medium text-heading ring-1 ring-line-strong">Start over</button>
              <button type="button" onClick={idle.stay} className="h-16 flex-1 rounded-2xl text-[18px] font-semibold" style={{ background: accent, color: ink }}>Keep ordering</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function OrderPanel({ data, token, eatHere, setEatHere, lines, setQty, accent, ink, onCancel, onPlaced }: {
  data: KioskMenu; token: string; eatHere: boolean; setEatHere: (v: boolean) => void; lines: CartLine[]; setQty: (k: string, q: number) => void;
  accent: string; ink: string; onCancel: () => void; onPlaced: (p: Placed, total: number) => Promise<void>;
}) {
  const cur = data.restaurant.currency;
  const [quote, setQuote] = useState<Quote | null>(null);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [payOnline, setPayOnline] = useState(data.kiosk.payOnline);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<{ field?: string; message: string } | null>(null);
  const items = useMemo(() => lines.map((l) => ({ itemId: l.itemId, variantId: l.variantId, options: l.options, quantity: l.quantity, note: l.note })), [lines]);
  const sig = JSON.stringify(items);

  useEffect(() => {
    if (!items.length) { setQuote(null); return; }
    let live = true;
    const t = setTimeout(() => {
      api<Quote>(`/public/kiosk/${token}/quote`, { method: "POST", body: { items: JSON.parse(sig), eatHere } }).then((q) => live && setQuote(q), () => live && setQuote(null));
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [sig, eatHere, token, items.length]);

  const total = quote?.total ?? lines.reduce((s, l) => s + l.unit * l.quantity, 0);

  async function place() {
    setErr(null);
    if (!name.trim()) return setErr({ field: "name", message: "Type your name so we can call you." });
    if (data.kiosk.askPhone && phone.replace(/\D/g, "").length < 6) return setErr({ field: "phone", message: "Enter your phone number." });
    setBusy(true);
    try {
      const p = await api<Placed>(`/public/kiosk/${token}/orders`, { method: "POST", body: { items, name: name.trim(), phone, eatHere, payOnline } });
      await onPlaced(p, total);
    } catch (e) {
      const a = e as ApiError;
      setErr({ field: a.field, message: a.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-3 border-b border-line px-6 py-4">
        <p className="text-[20px] font-semibold text-heading">Your order</p>
        {data.kiosk.dineIn && (
          <div className="flex rounded-xl bg-subtle p-1 text-[15px] font-medium" role="radiogroup" aria-label="Where you'll eat">
            {[[true, "Eat here"], [false, "Take away"]].map(([v, label]) => (
              <button key={String(v)} type="button" role="radio" aria-checked={eatHere === v} onClick={() => setEatHere(v as boolean)}
                className={`rounded-lg px-3 py-2 ${eatHere === v ? "bg-bg text-heading shadow-card" : "text-muted"}`}>{label as string}</button>
            ))}
          </div>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-6">
        {lines.length === 0 ? (
          <p className="py-14 text-center text-[17px] text-muted">Tap a dish to add it.</p>
        ) : (
          <ul className="divide-y divide-line">
            {lines.map((l) => (
              <li key={l.key} className="py-4">
                <div className="flex justify-between gap-3">
                  <p className="text-[17px] font-medium text-heading">{l.name}</p>
                  <p className="text-[17px] text-heading tabular-nums">{money(l.unit * l.quantity, cur)}</p>
                </div>
                {(l.detail || l.note) && <p className="mt-0.5 text-[14px] text-muted">{[l.detail, l.note].filter(Boolean).join(". ")}</p>}
                <div className="mt-3 flex items-center gap-1">
                  <button type="button" onClick={() => setQty(l.key, l.quantity - 1)} aria-label={`One less ${l.name}`} className="flex size-12 items-center justify-center rounded-xl text-[24px] text-heading ring-1 ring-line-strong">−</button>
                  <span className="w-12 text-center text-[19px] font-semibold tabular-nums">{l.quantity}</span>
                  <button type="button" onClick={() => setQty(l.key, l.quantity + 1)} aria-label={`One more ${l.name}`} className="flex size-12 items-center justify-center rounded-xl text-[24px] text-heading ring-1 ring-line-strong">+</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="space-y-3 border-t border-line px-6 py-5">
        {quote && (quote.taxes.length > 0 || quote.serviceCharge > 0) && (
          <dl className="space-y-1 text-[15px] text-muted">
            <div className="flex justify-between"><dt>Items</dt><dd className="tabular-nums">{money(quote.subtotal, cur, { exact: true })}</dd></div>
            {quote.serviceCharge > 0 && <div className="flex justify-between"><dt>Service charge {quote.serviceBp / 100}%</dt><dd className="tabular-nums">{money(quote.serviceCharge, cur, { exact: true })}</dd></div>}
            {quote.taxes.map((t) => <div key={t.name + t.rateBp} className="flex justify-between"><dt>{t.name} {t.rateBp / 100}%{quote.taxInclusive ? " (included)" : ""}</dt><dd className="tabular-nums">{money(t.amount, cur, { exact: true })}</dd></div>)}
            {quote.rounding !== 0 && <div className="flex justify-between"><dt>Rounding</dt><dd className="tabular-nums">{quote.rounding < 0 ? "−" : ""}{money(Math.abs(quote.rounding), cur, { exact: true })}</dd></div>}
          </dl>
        )}
        <p className="flex items-baseline justify-between text-[22px] font-semibold text-heading"><span>Total</span><span className="tabular-nums">{money(total, cur, { exact: true })}</span></p>
        {lines.length > 0 && (
          <>
            <label className="block">
              <span className="text-[15px] font-medium text-heading">Your name</span>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoComplete="off" aria-invalid={err?.field === "name" || undefined}
                className={`mt-1.5 h-14 w-full rounded-xl bg-subtle px-4 text-[19px] outline-none ring-1 focus:ring-2 focus:ring-[color:var(--accent)] ${err?.field === "name" ? "ring-bad" : "ring-line"}`} />
            </label>
            {data.kiosk.askPhone && (
              <label className="block">
                <span className="text-[15px] font-medium text-heading">Phone number</span>
                <input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" maxLength={20} autoComplete="off" aria-invalid={err?.field === "phone" || undefined}
                  className={`mt-1.5 h-14 w-full rounded-xl bg-subtle px-4 text-[19px] outline-none ring-1 focus:ring-2 focus:ring-[color:var(--accent)] ${err?.field === "phone" ? "ring-bad" : "ring-line"}`} />
              </label>
            )}
            {data.kiosk.payOnline && (
              <div className="grid grid-cols-2 gap-2 text-[16px] font-medium" role="radiogroup" aria-label="How you'll pay">
                {[[true, "Pay here"], [false, "Pay at counter"]].map(([v, label]) => (
                  <button key={String(v)} type="button" role="radio" aria-checked={payOnline === v} onClick={() => setPayOnline(v as boolean)}
                    className={`h-12 rounded-xl ring-1 ${payOnline === v ? "ring-2" : "text-muted ring-line"}`} style={payOnline === v ? { ["--tw-ring-color" as string]: accent, color: accent } : undefined}>{label as string}</button>
                ))}
              </div>
            )}
          </>
        )}
        {err && <p role="alert" className="text-[15px] font-medium text-bad">{err.message}</p>}
        <AccentButton accent={accent} ink={ink} className="h-16 w-full text-[20px]" disabled={!lines.length || busy} onClick={() => void place()}>
          {busy ? "Placing your order…" : payOnline && data.kiosk.payOnline ? `Pay ${money(total, cur, { exact: true })}` : "Place order"}
        </AccentButton>
        <button type="button" onClick={onCancel} className="hidden h-12 w-full rounded-xl text-[16px] font-medium text-muted lg:block">Start over</button>
      </div>
    </div>
  );
}

export default function Page() {
  return <Suspense><Kiosk /></Suspense>;
}
