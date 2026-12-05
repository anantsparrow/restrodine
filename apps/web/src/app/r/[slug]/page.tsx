"use client";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { AccentButton, Notice, Sheet, Stepper, startPayment } from "@/components/guest";
import { IconSearch } from "@/components/icons";
import { DietMark } from "@/components/menu-bits";
import { api, ApiError } from "@/lib/client";
import { money } from "@/lib/format";
import { type CartLine, type GuestCheckout, type GuestMenu, onAccent, recentOrders, rememberOrder, useCart } from "@/lib/guest";
import { type MenuItem, fromPrice } from "@/lib/menu";
import { ItemSheet } from "@/components/item-sheet";
import { needsChoice, suggest } from "@/lib/suggest";

function GuestMenuPage() {
  const { slug } = useParams<{ slug: string }>();
  const table = useSearchParams().get("t") ?? "";
  const router = useRouter();
  const [data, setData] = useState<GuestMenu | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cart = useCart(slug, table);
  const [open, setOpen] = useState<MenuItem | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const [waiterOpen, setWaiterOpen] = useState(false);
  const [q, setQ] = useState("");
  const [vegOnly, setVegOnly] = useState(false);
  const [activeCat, setActiveCat] = useState("");
  const [recent, setRecent] = useState<{ token: string; number: number }[]>([]);
  const tabs = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api<GuestMenu>(`/public/r/${slug}${table ? `?t=${encodeURIComponent(table)}` : ""}`)
      .then((d) => {
        setData(d);
        document.title = d.restaurant.name;
        // The order page links back to this table's menu, not the takeaway one.
        if (table && d.table) localStorage.setItem(`rd_table:${slug}`, table);
      })
      .catch((e: ApiError) => setError(e.message));
    setRecent(recentOrders(slug));
  }, [slug, table]);

  // Highlight the category being read, and keep its tab in view.
  useEffect(() => {
    if (!data) return;
    const obs = new IntersectionObserver((entries) => {
      const top = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (top) setActiveCat(top.target.id.replace("cat-", ""));
    }, { rootMargin: "-120px 0px -60% 0px" });
    document.querySelectorAll("[data-cat]").forEach((el) => obs.observe(el));
    return () => obs.disconnect();
  }, [data, q, vegOnly]);
  useEffect(() => {
    tabs.current?.querySelector(`[data-tab="${activeCat}"]`)?.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
  }, [activeCat]);

  const cats = useMemo(() => {
    if (!data) return [];
    const s = q.trim().toLowerCase();
    return data.categories
      .map((c) => ({ ...c, items: c.items.filter((i) => (!vegOnly || i.diet === "veg" || i.diet === "vegan") && (!s || i.name.toLowerCase().includes(s) || i.description.toLowerCase().includes(s))) }))
      .filter((c) => c.items.length);
  }, [data, q, vegOnly]);

  if (error) return <Notice title="This menu isn't available" text={error} />;
  if (!data) return <MenuSkeleton />;

  const { restaurant: r, ordering } = data;
  const accent = r.accent, ink = onAccent(accent);
  const cur = r.currency;
  const anyDiet = data.categories.some((c) => c.items.some((i) => i.diet));
  const canOrder = ordering.open;

  return (
    <div className="mx-auto min-h-dvh max-w-[640px] bg-bg pb-32" style={{ ["--accent" as string]: accent }}>
      <header>
        {r.coverUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={r.coverUrl} alt="" className="aspect-[16/7] w-full object-cover" />
        ) : (
          <div className="h-16" style={{ background: accent }} />
        )}
        <div className="px-5 pt-4">
          <div className="flex items-start gap-3">
            {r.logoUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={r.logoUrl} alt="" className={`size-14 shrink-0 rounded-xl bg-bg object-cover ring-1 ring-line ${r.coverUrl ? "-mt-10 shadow-card ring-4 ring-bg" : ""}`} />
            )}
            <div className="min-w-0 flex-1">
              <h1 className="text-[22px] leading-tight font-semibold text-heading">{r.name}</h1>
              {r.address && <p className="mt-0.5 truncate text-[13px] text-muted">{r.address}</p>}
            </div>
            {data.table && <span className="shrink-0 rounded-full px-3 py-1 text-[13px] font-semibold" style={{ background: `${accent}1a`, color: accent }}>Table {data.table}</span>}
          </div>
          {r.welcome && <p className="mt-3 text-sm text-ink">{r.welcome}</p>}
          {!canOrder && <p className="mt-3 rounded-lg bg-subtle px-3 py-2.5 text-[13px] text-muted">{ordering.reason}</p>}
          {(data.booking || (canOrder && ordering.delivery)) && (
            <div className="mt-3 flex flex-wrap gap-2 text-[13px]">
              {canOrder && ordering.delivery && <span className="rounded-lg bg-subtle px-3 py-2 text-muted ring-1 ring-line">Delivery in about {ordering.delivery.etaMinutes} min{ordering.delivery.areaNote ? ` · ${ordering.delivery.areaNote}` : ""}</span>}
              {data.booking && <Link href={`/r/${slug}/book`} className="rounded-lg bg-subtle px-3 py-2 font-medium ring-1 ring-line" style={{ color: accent }}>Book a table</Link>}
            </div>
          )}
          {recent.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {recent.slice(0, 2).map((o) => (
                <Link key={o.token} href={`/r/${slug}/order/${o.token}`} className="rounded-lg bg-subtle px-3 py-2 text-[13px] text-heading ring-1 ring-line">Your order #{o.number} <span className="font-medium" style={{ color: accent }}>Track it</span></Link>
              ))}
            </div>
          )}
        </div>
      </header>

      <div className="sticky top-0 z-20 mt-4 border-b border-line bg-bg/95 backdrop-blur">
        <div className="flex items-center gap-2 px-5 pt-3">
          <label className="flex h-10 flex-1 items-center gap-2 rounded-xl bg-subtle px-3 ring-1 ring-line focus-within:ring-2 focus-within:ring-[color:var(--accent)]">
            <IconSearch className="text-muted" />
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the menu" className="h-full w-full bg-transparent text-[15px] outline-none placeholder:text-faint" aria-label="Search the menu" />
          </label>
          {anyDiet && (
            <button type="button" aria-pressed={vegOnly} onClick={() => setVegOnly(!vegOnly)} className={`flex h-10 shrink-0 items-center gap-2 rounded-xl px-3 text-[13px] font-medium ring-1 ${vegOnly ? "bg-[#1a8a3a14] text-[#1a8a3a] ring-[#1a8a3a]" : "text-ink ring-line"}`}>
              <DietMark diet="veg" size={13} />Veg
            </button>
          )}
        </div>
        <div ref={tabs} className="no-scrollbar flex gap-1 overflow-x-auto px-4 py-2">
          {cats.map((c) => (
            <a key={c.id} data-tab={c.id} href={`#cat-${c.id}`} onClick={(e) => { e.preventDefault(); document.getElementById(`cat-${c.id}`)?.scrollIntoView({ behavior: "smooth" }); }}
              className={`shrink-0 rounded-full px-3 py-1.5 text-[13px] font-medium whitespace-nowrap ${activeCat === c.id ? "" : "text-muted"}`}
              style={activeCat === c.id ? { background: accent, color: ink } : undefined}>
              {c.name}
            </a>
          ))}
        </div>
      </div>

      <main>
        {cats.length === 0 && <p className="px-5 py-16 text-center text-sm text-muted">{q || vegOnly ? "Nothing matches. Try another word." : "The menu is being updated. Please ask your server."}</p>}
        {cats.map((c) => (
          <section key={c.id} id={`cat-${c.id}`} data-cat className="scroll-mt-[118px] px-5 pt-6">
            <h2 className="text-lg font-semibold text-heading">{c.name}</h2>
            {c.description && <p className="mt-0.5 text-[13px] text-muted">{c.description}</p>}
            <ul className="mt-2 divide-y divide-line">
              {c.items.map((it) => {
                const p = fromPrice(it);
                const inCart = cart.lines.filter((l) => l.itemId === it.id).reduce((s, l) => s + l.quantity, 0);
                return (
                  <li key={it.id}>
                    <button type="button" onClick={() => setOpen(it)} disabled={!it.isAvailable} className="flex w-full gap-4 py-4 text-left disabled:opacity-60">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2"><DietMark diet={it.diet} size={13} />{!it.isAvailable && <span className="text-[12px] font-medium text-bad">Sold out</span>}</div>
                        <p className="mt-1 text-[15px] font-semibold text-heading">{it.name}</p>
                        <p className="mt-0.5 text-[15px] text-heading tabular-nums">{p.from && <span className="text-[13px] text-muted">from </span>}{money(p.price, cur)}</p>
                        {it.description && <p className="mt-1 line-clamp-2 text-[13px] text-muted">{it.description}</p>}
                      </div>
                      <div className="relative w-28 shrink-0">
                        {it.imageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={it.imageUrl} alt="" loading="lazy" className="aspect-square w-28 rounded-xl object-cover" />
                        ) : <div className="h-14" />}
                        {canOrder && it.isAvailable && (
                          <span className={`absolute left-1/2 flex h-9 min-w-[84px] -translate-x-1/2 items-center justify-center rounded-lg bg-bg px-3 text-sm font-semibold shadow-card ring-1 ring-line ${it.imageUrl ? "-bottom-3" : "top-2"}`} style={{ color: accent }}>
                            {inCart ? `${inCart} added` : "Add"}
                          </span>
                        )}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        <footer className="px-5 pt-10 text-center text-[12px] text-faint">
          {r.phone && <p>Questions about allergens? Call {r.phone} or ask your server.</p>}
          <p className="mt-2">Ordering by Restrodine</p>
        </footer>
      </main>

      {/* Bottom bar: cart and waiter */}
      {(cart.count > 0 || ordering.waiter) && (
        <div className="fixed inset-x-0 bottom-0 z-30 mx-auto max-w-[640px] px-4 pb-[max(16px,env(safe-area-inset-bottom))]">
          <div className="flex gap-2">
            {ordering.waiter && (
              <button type="button" onClick={() => setWaiterOpen(true)} className={`flex h-14 shrink-0 items-center justify-center rounded-2xl bg-bg px-4 text-sm font-semibold text-heading shadow-pop ring-1 ring-line ${cart.count ? "" : "flex-1"}`}>
                Call waiter
              </button>
            )}
            {cart.count > 0 && canOrder && (
              <button type="button" onClick={() => setCartOpen(true)} className="flex h-14 flex-1 items-center justify-between rounded-2xl px-5 shadow-pop" style={{ background: accent, color: ink }}>
                <span className="text-sm font-medium">{cart.count} item{cart.count === 1 ? "" : "s"}</span>
                <span className="text-[15px] font-semibold">View order · {money(cart.total, cur)}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {open && <ItemSheet item={open} groups={data.groups} currency={cur} accent={accent} ink={ink} canOrder={canOrder} onClose={() => setOpen(null)} onAdd={(l) => { cart.add(l); setOpen(null); }} />}
      {cartOpen && (
        <CartSheet data={data} slug={slug} table={table} cart={cart} accent={accent} ink={ink} onClose={() => setCartOpen(false)}
          onPlaced={(token, number) => { rememberOrder(slug, token, number); cart.clear(); router.push(`/r/${slug}/order/${token}`); }}
          onOpenItem={(it) => { setCartOpen(false); setOpen(it); }} />
      )}
      {waiterOpen && <WaiterSheet slug={slug} table={table} tableName={data.table} accent={accent} ink={ink} onClose={() => setWaiterOpen(false)} />}
    </div>
  );
}

/* ---------------------------------------------------------------- cart */

function CartSheet({ data, slug, table, cart, accent, ink, onClose, onPlaced, onOpenItem }: { data: GuestMenu; slug: string; table: string; cart: ReturnType<typeof useCart>; accent: string; ink: string; onClose: () => void; onPlaced: (token: string, number: number) => void; onOpenItem: (it: MenuItem) => void }) {
  const ideas = suggest(data.pairings, cart.lines.map((l) => l.itemId), data.categories);
  const o = data.ordering, cur = data.restaurant.currency;
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [note, setNote] = useState("");
  const [payOnline, setPayOnline] = useState(o.payMode === "now");
  const canDeliver = !table && !!o.delivery;
  const [delivery, setDelivery] = useState(canDeliver && !o.takeaway);
  const [address, setAddress] = useState("");
  const [landmark, setLandmark] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<{ field?: string; message: string } | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const items = cart.lines.map((l) => ({ itemId: l.itemId, variantId: l.variantId, options: l.options, quantity: l.quantity, note: l.note }));
  const sig = JSON.stringify(items);

  // The server works out taxes and charges exactly as the bill will, so the amount shown is the amount paid.
  useEffect(() => {
    if (!cart.count) return setQuote(null);
    let live = true;
    const t = setTimeout(() => {
      api<Quote>(`/public/r/${slug}/quote`, { method: "POST", body: { table, items: JSON.parse(sig), delivery } }).then((q) => live && setQuote(q), () => live && setQuote(null));
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [sig, slug, table, cart.count, delivery]);
  const short = delivery && o.delivery && cart.total < o.delivery.minOrder ? o.delivery.minOrder - cart.total : 0;
  const total = quote?.total ?? cart.total;

  useEffect(() => {
    setName(localStorage.getItem("rd_guest_name") ?? "");
    setPhone(localStorage.getItem("rd_guest_phone") ?? "");
    setAddress(localStorage.getItem("rd_guest_address") ?? "");
    setLandmark(localStorage.getItem("rd_guest_landmark") ?? "");
  }, []);

  async function place() {
    setBusy(true);
    setErr(null);
    try {
      if (name) localStorage.setItem("rd_guest_name", name);
      if (phone) localStorage.setItem("rd_guest_phone", phone);
      if (delivery && address) { localStorage.setItem("rd_guest_address", address); localStorage.setItem("rd_guest_landmark", landmark); }
      const res = await api<{ token: string; number: number; payment?: GuestCheckout }>(`/public/r/${slug}/orders`, {
        method: "POST",
        body: { table, name, phone, note, payOnline, items, delivery, address, landmark },
      });
      if (res.payment) {
        rememberOrder(slug, res.token, res.number);
        cart.clear();
        const done = await startPayment(res.payment, res.token, { name: data.restaurant.name, color: accent });
        if (res.payment.url) return; // redirected
        window.location.href = `/r/${slug}/order/${res.token}${done ? "?paid=1" : ""}`;
        return;
      }
      onPlaced(res.token, res.number);
    } catch (e) {
      const ae = e as ApiError;
      setErr({ field: ae.field, message: ae.message });
      setBusy(false);
    }
  }

  return (
    <Sheet open onClose={onClose} title={data.table ? `Your order · Table ${data.table}` : "Your order"} footer={
      <div>
        {err && <p role="alert" className="mb-2 text-[13px] text-bad">{err.message}</p>}
        {short > 0 && <p className="mb-2 text-[13px] text-muted">Add {money(short, cur)} more for delivery. The minimum is {money(o.delivery!.minOrder, cur)}.</p>}
        <AccentButton accent={accent} ink={ink} className="w-full" disabled={busy || !cart.count || short > 0} onClick={() => void place()}>
          {busy ? "Sending…" : payOnline ? `Pay ${money(total, cur, { exact: true })}` : `Place order · ${money(total, cur, { exact: true })}`}
        </AccentButton>
        <p className="mt-2 text-center text-[12px] text-muted">{payOnline ? "Your order goes to the kitchen with your payment." : delivery ? "Pay the driver when your order arrives." : "Pay at your table or the counter."}</p>
      </div>
    }>
      <ul className="divide-y divide-line px-5">
        {cart.lines.map((l) => (
          <li key={l.key} className="flex items-center gap-3 py-3.5">
            <div className="min-w-0 flex-1">
              <p className="text-[15px] font-medium text-heading">{l.name}</p>
              {l.detail && <p className="text-[13px] text-muted">{l.detail}</p>}
              {l.note && <p className="text-[13px] text-muted">&ldquo;{l.note}&rdquo;</p>}
              <p className="mt-0.5 text-sm text-heading tabular-nums">{money(l.unit * l.quantity, cur)}</p>
            </div>
            <Stepper value={l.quantity} onChange={(n) => cart.setQty(l.key, n)} label={`${l.name} quantity`} />
          </li>
        ))}
      </ul>
      {ideas.length > 0 && (
        <div className="border-t border-line px-5 py-4">
          <p className="mb-2.5 text-[13px] font-semibold text-heading">Goes well with</p>
          <div className="-mx-5 flex gap-2.5 overflow-x-auto px-5 pb-1">
            {ideas.map((it) => (
              <button key={it.id} type="button" onClick={() => (needsChoice(it, data.groups) ? onOpenItem(it) : cart.add({ itemId: it.id, variantId: "", options: [], quantity: 1, note: "", name: it.name, detail: "", unit: it.price }))}
                className="flex w-[150px] shrink-0 flex-col overflow-hidden rounded-xl text-left ring-1 ring-line">
                {it.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={it.imageUrl} alt="" className="h-20 w-full object-cover" />
                ) : <span className="h-2 w-full" style={{ background: accent, opacity: 0.25 }} />}
                <span className="flex flex-1 flex-col px-3 py-2">
                  <span className="line-clamp-2 text-[13px] font-medium text-heading">{it.name}</span>
                  <span className="mt-auto flex items-center justify-between pt-1 text-[13px] tabular-nums"><span className="text-muted">{money(it.variants[0]?.price ?? it.price, cur)}</span><span className="font-semibold" style={{ color: accent }}>+ Add</span></span>
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="space-y-3 border-t border-line px-5 py-4">
        {canDeliver && o.takeaway && (
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="How you get your order">
            {[{ v: false, t: "Pick up", s: "From the counter" }, { v: true, t: "Delivery", s: o.delivery!.fee ? `${money(o.delivery!.fee, cur)} fee${o.delivery!.freeAbove != null ? `, free over ${money(o.delivery!.freeAbove, cur)}` : ""}` : "No delivery fee" }].map((x) => (
              <button key={x.t} type="button" role="radio" aria-checked={delivery === x.v} onClick={() => setDelivery(x.v)}
                className={`rounded-xl px-3 py-2.5 text-left ${delivery === x.v ? "ring-2 ring-[color:var(--accent)]" : "ring-1 ring-line"}`}>
                <span className="block text-sm font-semibold text-heading">{x.t}</span><span className="text-[12px] text-muted">{x.s}</span>
              </button>
            ))}
          </div>
        )}
        {(o.askName || delivery) && <GuestInput label="Your name" value={name} onChange={setName} autoComplete="name" invalid={err?.field === "name"} accent={accent} />}
        {(o.askPhone || delivery) && <GuestInput label="Phone number" value={phone} onChange={setPhone} type="tel" autoComplete="tel" invalid={err?.field === "phone"} accent={accent} />}
        {delivery && <>
          <GuestInput label="Delivery address" value={address} onChange={setAddress} autoComplete="street-address" invalid={err?.field === "address"} accent={accent} max={300} />
          <GuestInput label="Landmark (optional)" value={landmark} onChange={setLandmark} accent={accent} max={120} />
        </>}
        <GuestInput label="Note for the restaurant (optional)" value={note} onChange={setNote} accent={accent} />
        {o.payMode === "either" && (
          <div className="grid grid-cols-2 gap-2 pt-1" role="radiogroup" aria-label="When to pay">
            {[{ v: false, t: "Pay later", s: "At the table or counter" }, { v: true, t: "Pay now", s: "Online, by card or UPI" }].map((x) => (
              <button key={x.t} type="button" role="radio" aria-checked={payOnline === x.v} onClick={() => setPayOnline(x.v)}
                className={`rounded-xl px-3 py-2.5 text-left ${payOnline === x.v ? "ring-2 ring-[color:var(--accent)]" : "ring-1 ring-line"}`}>
                <span className="block text-sm font-semibold text-heading">{x.t}</span><span className="text-[12px] text-muted">{x.s}</span>
              </button>
            ))}
          </div>
        )}
        <dl className="space-y-1 pt-1 text-[13px] text-muted">
          {quote && quote.deliveryFee > 0 && <div className="flex justify-between"><dt>Delivery</dt><dd className="tabular-nums">{money(quote.deliveryFee, cur, { exact: true })}</dd></div>}
          {quote && (quote.taxes.length > 0 || quote.serviceCharge > 0 || quote.deliveryFee > 0) && <div className="flex justify-between"><dt>Items</dt><dd className="tabular-nums">{money(quote.subtotal, cur, { exact: true })}</dd></div>}
          {quote && quote.serviceCharge > 0 && <div className="flex justify-between"><dt>Service charge {quote.serviceBp / 100}%</dt><dd className="tabular-nums">{money(quote.serviceCharge, cur, { exact: true })}</dd></div>}
          {quote?.taxes.map((t) => <div key={t.name + t.rateBp} className="flex justify-between"><dt>{t.name} {t.rateBp / 100}%{quote.taxInclusive ? " (included)" : ""}</dt><dd className="tabular-nums">{money(t.amount, cur, { exact: true })}</dd></div>)}
          {quote && quote.rounding !== 0 && <div className="flex justify-between"><dt>Rounding</dt><dd className="tabular-nums">{quote.rounding < 0 ? "−" : ""}{money(Math.abs(quote.rounding), cur, { exact: true })}</dd></div>}
          <div className="flex items-center justify-between pt-1 text-[15px]"><dt className="text-muted">Total</dt><dd className="font-semibold text-heading tabular-nums">{money(total, cur, { exact: true })}</dd></div>
        </dl>
      </div>
    </Sheet>
  );
}

interface Quote { subtotal: number; deliveryFee: number; serviceCharge: number; serviceBp: number; taxes: { name: string; rateBp: number; amount: number }[]; taxTotal: number; taxInclusive: boolean; rounding: number; total: number }

function GuestInput({ label, value, onChange, type = "text", autoComplete, invalid, accent, max = 60 }: { label: string; value: string; onChange: (v: string) => void; type?: string; autoComplete?: string; invalid?: boolean; accent: string; max?: number }) {
  return (
    <label className="block">
      <span className="text-[13px] font-medium text-ink">{label}</span>
      <input type={type} value={value} autoComplete={autoComplete} onChange={(e) => onChange(e.target.value)} maxLength={max} aria-invalid={invalid || undefined}
        className={`mt-1 h-11 w-full rounded-xl bg-subtle px-3 text-[15px] ring-1 outline-none focus:ring-2 ${invalid ? "ring-bad" : "ring-line focus:ring-[color:var(--accent)]"}`} />
    </label>
  );
}

/* ---------------------------------------------------------------- waiter */

function WaiterSheet({ slug, table, tableName, accent, ink, onClose }: { slug: string; table: string; tableName: string | null; accent: string; ink: string; onClose: () => void }) {
  const [sent, setSent] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  async function send(kind: "waiter" | "bill" | "water") {
    setBusy(kind);
    setErr(null);
    try {
      await api(`/public/r/${slug}/waiter`, { method: "POST", body: { table, kind } });
      setSent(kind);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  const options = [{ k: "waiter" as const, t: "Call a waiter" }, { k: "bill" as const, t: "Bring the bill" }, { k: "water" as const, t: "Water, please" }];
  return (
    <Sheet open onClose={onClose} title={tableName ? `Table ${tableName}` : "Call a waiter"}>
      <div className="px-5 py-5">
        {sent ? (
          <div className="py-6 text-center">
            <p className="text-lg font-semibold text-heading">On the way</p>
            <p className="mt-1 text-sm text-muted">We&apos;ve let the staff know. Someone will be with you shortly.</p>
            <AccentButton accent={accent} ink={ink} className="mt-6 w-full" onClick={onClose}>Back to the menu</AccentButton>
          </div>
        ) : (
          <div className="space-y-2">
            {options.map((o) => (
              <button key={o.k} type="button" disabled={!!busy} onClick={() => void send(o.k)} className="flex h-14 w-full items-center justify-between rounded-xl px-4 text-[15px] font-medium text-heading ring-1 ring-line hover:bg-subtle disabled:opacity-60">
                {o.t}{busy === o.k && <span className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" />}
              </button>
            ))}
            {err && <p role="alert" className="pt-1 text-[13px] text-bad">{err}</p>}
          </div>
        )}
      </div>
    </Sheet>
  );
}

/* ---------------------------------------------------------------- states */

function MenuSkeleton() {
  return (
    <div className="mx-auto max-w-[640px] animate-pulse">
      <div className="aspect-[16/7] bg-subtle" />
      <div className="space-y-3 px-5 pt-5"><div className="h-6 w-2/3 rounded bg-subtle" /><div className="h-4 w-1/2 rounded bg-subtle" /></div>
      <div className="mt-8 space-y-6 px-5">{[0, 1, 2, 3].map((i) => <div key={i} className="flex gap-4"><div className="flex-1 space-y-2"><div className="h-4 w-3/4 rounded bg-subtle" /><div className="h-4 w-1/4 rounded bg-subtle" /></div><div className="size-24 rounded-xl bg-subtle" /></div>)}</div>
    </div>
  );
}

export default function Page() {
  return <Suspense fallback={<MenuSkeleton />}><GuestMenuPage /></Suspense>;
}
