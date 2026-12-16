"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { can, useMe } from "@/components/app-shell";
import { IconArrowLeft, IconClose, IconPlus, IconPrint, IconScooter, IconScreen, IconSearch, IconUser } from "@/components/icons";
import { CustomerFields, type FoundCustomer, fmtPhone } from "@/components/guests";
import { DietMark, JainTag } from "@/components/menu-bits";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Dialog, Empty, Field, Input, Menu, Segmented, Select, Skeleton } from "@/components/ui";
import { api, ApiError, useApi } from "@/lib/client";
import { type Terminal, savedTill, saveTill } from "@/lib/till";
import { printBill, printKot } from "@/lib/print";
import { OptionsDialog } from "@/components/options-dialog";
import { suggest } from "@/lib/suggest";
import { type OfflineBilling, offlineBill } from "@/lib/bill-math";
import { cachedPos, cachePos, discardOffline, newRef, nextLocalNo, type OfflineOrder, printOfflineReceipt, readOutbox, saveOffline, useOffline } from "@/lib/offline";
import { money } from "@/lib/format";
import { type Category, type Group, type MenuItem, fromPrice, groupRule, itemGroups } from "@/lib/menu";
import { MoveDialog, SplitDialog } from "@/components/table-moves";
import { type Bill, BillSummary, CompDialog, CouponDialog, CoversDialog, DiscountDialog, GstinDialog, PaymentDialog, PaymentList, RefundDialog, VoidPaymentDialog, type Payment } from "@/components/billing";
import { DELIVERY_STATUS, KOT_STATUS, type Kot, type Order, ORDER_STATUS, minsSince, sentSound, sinceLabel, useLive, useNow } from "@/lib/orders";
import { VariantPrices } from "@/components/variant-prices";

interface OpenOrder { id: string; tableId: string | null; number: number; type: string; status: string; customerName: string | null; total: number; paymentStatus: string; source: string; createdAt: string }
interface PosData {
  branchId: string; branches: { id: string; name: string }[]; areas: { id: string; name: string }[];
  tables: { id: string; areaId: string | null; name: string; seats: number }[]; open: OpenOrder[];
  categories: Category[]; groups: Group[]; currency: string; kitchen: boolean; registerOpen: boolean | null;
  terminals: Terminal[]; billing: OfflineBilling; pairings?: Record<string, string[]>;
}

interface NewLine { key: string; itemId: string; variantId: string; options: string[]; quantity: number; note: string; name: string; detail: string; unit: number }

/** What the ticket is about: a new order on a table or for takeaway, or an existing order. */
type Target = { kind: "new"; type: "dine_in" | "takeaway" | "delivery"; tableId?: string; tableName?: string } | { kind: "order"; id: string } | { kind: "offline"; ref: string };

function Pos() {
  const { me } = useMe();
  const sp = useSearchParams();
  const router = useRouter();
  const [branchId, setBranchId] = useState("");
  const [till, setTill] = useState<string | null>(null);
  useEffect(() => setTill(savedTill()), []);
  const qs = new URLSearchParams({ ...(branchId ? { branchId } : {}), ...(till ? { terminalId: till } : {}) }).toString();
  const { data: fresh, error, reload } = useApi<PosData>(till === null ? null : `/pos${qs ? `?${qs}` : ""}`);
  const toast = useToast();
  const off = useOffline(me?.restaurant?.id ?? "");
  // Keep the last good start-up data so the POS can open and bill with no internet.
  const cacheKey = `${me?.restaurant?.id ?? ""}:${branchId || "default"}`;
  const [cached, setCached] = useState<PosData | null>(null);
  useEffect(() => { if (fresh && me?.restaurant) cachePos(cacheKey, fresh); }, [fresh, cacheKey, me?.restaurant]);
  useEffect(() => { if (me?.restaurant) setCached(cachedPos<PosData>(cacheKey)?.data ?? null); }, [cacheKey, me?.restaurant]);
  const offline = !off.online || error?.code === "network";
  const data = fresh ?? (offline ? cached : null);
  // A till removed or switched off since this device last used it: fall back to the main register and say so.
  useEffect(() => {
    if (till && error && (error.code === "terminal_gone" || error.code === "terminal_off" || error.code === "feature")) {
      toast(`${error.message} Using the main register.`, "bad");
      saveTill("");
      setTill("");
    }
  }, [error, till, toast]);
  const pickTill = (id: string) => { saveTill(id); setTill(id); };
  const [target, setTarget] = useState<Target | null>(null);
  const [area, setArea] = useState("all");
  const now = useNow();
  const live = useLive(() => void reload());

  // /app/pos?order=… opens that order (from the Orders board).
  useEffect(() => {
    const id = sp.get("order");
    if (id) setTarget({ kind: "order", id });
  }, [sp]);
  const close = useCallback(() => { setTarget(null); router.replace("/app/pos"); void reload(); }, [router, reload]);

  if (!data) {
    if (offline) return <Empty title="You're offline" action={<Button onClick={() => void reload()}>Try again</Button>}>This device hasn&apos;t opened the POS online yet, so it has no menu saved. Connect once and it will work offline after that.</Empty>;
    return <div className="space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-96" /></div>;
  }
  if (target?.kind === "offline") return <OfflinePanel orderRef={target.ref} data={data} restaurant={me?.restaurant?.name ?? ""} onClose={() => setTarget(null)} />;
  const feats = me?.restaurant?.plan.features ?? [];
  const canDeliver = feats.includes("delivery");
  const display = feats.includes("customer_display");
  const tills = data.terminals.filter((x) => x.isActive && x.branchId === data.branchId);
  if (target) return <Ticket data={data} offline={offline} till={till ?? ""} target={target} setTarget={setTarget} onClose={close} reloadFloor={reload} canVoid={can(me, "orders.manage")} canPay={can(me, "payments.take")} canDiscount={can(me, "discounts.give")} canCash={can(me, "cash.manage")} canCancel={can(me, "orders.cancel")} india={me?.restaurant?.country === "IN"} display={display} customers={feats.includes("customers") && can(me, "customers.view")} />;

  const openByTable = new Map<string, OpenOrder[]>();
  for (const o of data.open) if (o.tableId) openByTable.set(o.tableId, [...(openByTable.get(o.tableId) ?? []), o]);
  const takeaway = data.open.filter((o) => !o.tableId && o.type !== "delivery");
  const deliveries = data.open.filter((o) => o.type === "delivery");
  const tables = data.tables.filter((t) => area === "all" || t.areaId === area);
  const busy = data.tables.filter((t) => openByTable.has(t.id)).length;

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="rd-page-title text-[28px] leading-tight font-semibold tracking-tight text-heading">POS</h1>
          <p className="mt-1 flex items-center gap-2 text-sm text-muted">
            <span className={`size-2 rounded-full ${live === "live" ? "bg-ok" : "bg-warn"}`} aria-hidden="true" />
            {busy} of {data.tables.length} tables seated · {takeaway.length} takeaway{canDeliver ? ` · ${deliveries.length} delivery` : ""} open
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {tills.length > 0 && (
            <label htmlFor="till-pick" className="flex items-center gap-2 text-sm text-muted">
              Till
              <Select id="till-pick" title="The till this device takes payments on" value={till ?? ""} onChange={(e) => pickTill(e.target.value)} className="w-auto min-w-[150px]">
                <option value="">Main register</option>
                {tills.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </Select>
            </label>
          )}
          {data.branches.length > 1 && (
            <Select aria-label="Branch" value={data.branchId} onChange={(e) => { setBranchId(e.target.value); pickTill(""); }} className="w-auto min-w-[160px]">
              {data.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          )}
          {display && <a href={`/display${data.branches.length > 1 ? `?branchId=${data.branchId}` : ""}`} target="_blank" rel="noreferrer"><Button title="Open on the screen that faces the guest"><IconScreen />Customer display</Button></a>}
          {canDeliver && !offline && <Button onClick={() => setTarget({ kind: "new", type: "delivery" })}><IconScooter />New delivery</Button>}
          <Button variant="primary" onClick={() => setTarget({ kind: "new", type: "takeaway" })}><IconPlus />New takeaway</Button>
        </div>
      </div>

      <OfflineBar offline={offline} outbox={off.outbox} onSync={() => void off.sync().then(() => reload())} onOpen={(ref) => setTarget({ kind: "offline", ref })} currency={data.currency} />

      {data.areas.length > 0 && (
        <div className="mb-4"><Segmented label="Area" value={area} onChange={setArea} options={[{ value: "all", label: "All" }, ...data.areas.map((a) => ({ value: a.id, label: a.name }))]} /></div>
      )}

      {data.tables.length === 0 ? (
        <div className="rounded-[10px] bg-bg p-8 text-center shadow-card ring-1 ring-line">
          <p className="text-sm font-medium text-heading">No tables yet</p>
          <p className="mt-1 text-[13px] text-muted">Add tables to take dine-in orders, or start a takeaway.</p>
          <Link href="/app/tables" className="mt-4 inline-block"><Button>Add tables</Button></Link>
        </div>
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3">
          {tables.map((t) => {
            const orders = openByTable.get(t.id) ?? [];
            const first = orders[0];
            const total = orders.reduce((s, o) => s + o.total, 0);
            const needsAccept = orders.some((o) => o.status === "placed");
            const ready = orders.some((o) => o.status === "ready");
            return (
              <li key={t.id}>
                <button type="button" onClick={() => (first && offline ? toast("This table's order was open before the internet dropped. Change it once you're back online.", "bad") : setTarget(first ? { kind: "order", id: first.id } : { kind: "new", type: "dine_in", tableId: t.id, tableName: t.name }))}
                  className={`flex h-[112px] w-full flex-col rounded-[10px] p-3 text-left shadow-card ring-1 transition-colors ${first ? "bg-brand-soft ring-brand/40 hover:ring-brand" : "bg-bg ring-line hover:ring-line-strong"}`}>
                  <span className="flex w-full items-start justify-between gap-2">
                    <span className="text-lg font-semibold text-heading">{t.name}</span>
                    {needsAccept ? <Badge tone="warn">New</Badge> : ready ? <Badge tone="ok">Ready</Badge> : null}
                  </span>
                  {first ? (
                    <span className="mt-auto">
                      <span className="block text-[15px] font-semibold text-heading tabular-nums">{money(total, data.currency)}</span>
                      <span className="block text-[12px] text-muted tabular-nums">#{orders.map((o) => o.number).join(", #")} · {sinceLabel(minsSince(now, first.createdAt))}</span>
                    </span>
                  ) : (
                    <span className="mt-auto text-[12px] text-faint">{t.seats} seats · free</span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {[{ title: "Takeaway", list: takeaway }, { title: "Delivery", list: deliveries }].filter((g) => g.list.length > 0).map((g) => (
        <section key={g.title} className="mt-8">
          <h2 className="mb-3 text-sm font-semibold text-heading">{g.title}</h2>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-3">
            {g.list.map((o) => (
              <li key={o.id}>
                <button type="button" onClick={() => setTarget({ kind: "order", id: o.id })} className="flex w-full items-center justify-between gap-3 rounded-[10px] bg-bg p-3 text-left shadow-card ring-1 ring-line hover:ring-line-strong">
                  <span className="min-w-0">
                    <span className="block text-[15px] font-semibold text-heading">#{o.number}{o.customerName && <span className="font-normal text-muted"> · {o.customerName}</span>}</span>
                    <span className="block text-[12px] text-muted">{ORDER_STATUS[o.status]?.label} · {sinceLabel(minsSince(now, o.createdAt))}</span>
                  </span>
                  <span className="text-sm font-medium text-heading tabular-nums">{money(o.total, data.currency)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/* ---------------------------------------------------------------- the ticket screen */

function Ticket({ data, offline, till, target, setTarget, onClose, reloadFloor, canVoid, canPay, canDiscount, canCash, canCancel, india, display, customers }: { data: PosData; offline: boolean; till: string; target: Target; setTarget: (t: Target) => void; onClose: () => void; reloadFloor: () => Promise<void> | void; canVoid: boolean; canPay: boolean; canDiscount: boolean; canCash: boolean; canCancel: boolean; india: boolean; display: boolean; customers: boolean }) {
  const { me } = useMe();
  const cur = data.currency;
  const toast = useToast();
  const now = useNow();
  const [order, setOrder] = useState<{ order: Order; kots: Kot[]; bill: Bill } | null>(null);
  const [dialog, setDialog] = useState<null | "pay" | "discount" | "refund" | "gstin" | "coupon" | "comp" | "covers" | "move" | "split">(null);
  const [voidPay, setVoidPay] = useState<Payment | null>(null);
  const [change, setChange] = useState(0);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [lines, setLines] = useState<NewLine[]>([]);
  // Android phones: the ticket is a panel that slides up over the menu ("View ticket").
  const [sheet, setSheet] = useState(false);
  const [cat, setCat] = useState<string>("all");
  const [q, setQ] = useState("");
  // Dish photos on the tiles, on or off for this device: a busy counter may want more dishes on screen.
  const [photosOff, setPhotosOff] = useState(false);
  useEffect(() => { setPhotosOff(localStorage.getItem("rd_pos_photos") === "off"); }, []);
  const togglePhotos = () => setPhotosOff((v) => { localStorage.setItem("rd_pos_photos", v ? "on" : "off"); return !v; });
  const anyPhoto = useMemo(() => data.categories.some((c) => c.items.some((i) => i.imageUrl)), [data.categories]);
  const photos = anyPhoto && !photosOff;
  const [picking, setPicking] = useState<MenuItem | null>(null);
  const [customer, setCustomer] = useState({ name: "", phone: "", note: "", address: "", landmark: "" });
  const [saved, setSaved] = useState<FoundCustomer["addresses"]>([]);
  const [guestDialog, setGuestDialog] = useState(false);
  const delivery = target.kind === "new" && target.type === "delivery";
  const [busy, setBusy] = useState(false);
  const [voiding, setVoiding] = useState<Order["items"][number] | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const [hl, setHl] = useState(0);
  const [keysHelp, setKeysHelp] = useState(false);
  // Undo: every change to the unsent lines keeps the version before it.
  const history = useRef<NewLine[][]>([]);
  const [canUndo, setCanUndo] = useState(false);
  const linesRef = useRef<NewLine[]>([]);
  linesRef.current = lines;
  const changeLines = useCallback((fn: (ls: NewLine[]) => NewLine[]) => {
    history.current = [...history.current.slice(-49), linesRef.current];
    setCanUndo(true);
    setLines(fn(linesRef.current));
  }, []);
  const undo = useCallback(() => {
    const prev = history.current.pop();
    if (prev === undefined) return;
    setLines(prev);
    setCanUndo(history.current.length > 0);
  }, []);
  const resetLines = useCallback(() => { history.current = []; setCanUndo(false); setLines([]); }, []);
  const orderId = target.kind === "order" ? target.id : null;

  const load = useCallback(async () => {
    if (!orderId) return setOrder(null);
    try {
      setOrder(await api(`/orders/${orderId}`));
      setLoadErr(null);
    } catch (e) {
      setLoadErr((e as ApiError).message);
    }
  }, [orderId]);
  useEffect(() => { void load(); }, [load]);
  useLive(() => void load());

  // The screen facing the guest follows the ticket that's open here.
  useEffect(() => {
    if (!display) return;
    void api("/display", { method: "POST", body: { branchId: data.branchId, orderId: orderId ?? "" } }).catch(() => {});
  }, [display, orderId, data.branchId]);

  // Keyboard billing. Latest actions live in a ref so the listener is added once.
  const keys = useRef({ send: () => {}, pay: () => {}, blocked: false, close: onClose });
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const typing = el?.closest("input,textarea,select");
      const inSearch = el === search.current;
      const k = keys.current;
      if (k.blocked) return;
      if ((e.key === "/" && !typing) || e.key === "F2") { e.preventDefault(); search.current?.focus(); search.current?.select(); return; }
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && (!typing || inSearch)) { e.preventDefault(); k.send(); return; }
      if (e.key === "F8") { e.preventDefault(); k.pay(); return; }
      if (e.key.toLowerCase() === "z" && (e.ctrlKey || e.metaKey) && !e.shiftKey && (!typing || (inSearch && !search.current?.value))) { e.preventDefault(); undo(); return; }
      if (e.key === "?" && !typing) { e.preventDefault(); setKeysHelp(true); return; }
      if (e.key === "Escape" && !typing) k.close();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [undo]);

  // "3*paneer" or "3 x pt" sets the quantity for the next item added from the search.
  const parsed = useMemo(() => {
    const m = q.match(/^\s*(\d{1,2})\s*[*x×]\s*(.*)$/i);
    return m ? { qty: Math.max(1, Math.min(99, Number(m[1]))), term: m[2].trim().toLowerCase() } : { qty: 1, term: q.trim().toLowerCase() };
  }, [q]);
  const items = useMemo(() => {
    const s = parsed.term;
    const all = data.categories.filter((c) => s || cat === "all" || c.id === cat).flatMap((c) => c.items);
    if (!s) return all;
    // Exact short code first, then names that start with the text, then the rest that contain it.
    const rank = (i: MenuItem) => (i.code?.toLowerCase() === s ? 0 : i.name.toLowerCase().startsWith(s) ? 1 : i.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(s)) ? 2 : 3);
    return all
      .filter((i) => i.code?.toLowerCase() === s || i.name.toLowerCase().includes(s))
      .map((i) => ({ i, r: rank(i) }))
      .sort((a, b) => a.r - b.r)
      .map((x) => x.i);
  }, [data.categories, cat, parsed.term]);
  useEffect(() => setHl(0), [q, cat]);

  function addLine(l: Omit<NewLine, "key">) {
    const key = `${l.itemId}|${l.variantId}|${[...l.options].sort().join(",")}|${l.note.trim()}`;
    changeLines((ls) => (ls.some((x) => x.key === key) ? ls.map((x) => (x.key === key ? { ...x, quantity: Math.min(99, x.quantity + l.quantity) } : x)) : [...ls, { ...l, key }]));
  }
  function tapItem(it: MenuItem, qty = 1) {
    if (!it.isAvailable) return;
    const groups = itemGroups(it, data.groups);
    if (it.variants.length || groups.length) return setPicking(it);
    addLine({ itemId: it.id, variantId: "", options: [], quantity: qty, note: "", name: it.name, detail: "", unit: it.price });
  }
  function searchKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setHl((h) => Math.max(0, Math.min(items.length - 1, h + (e.key === "ArrowDown" ? 1 : -1))));
    } else if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      const it = items[hl];
      if (!q.trim() || !it || closed) return;
      if (!it.isAvailable) return toast(`${it.name} is sold out`, "bad");
      tapItem(it, parsed.qty);
      setQ("");
    } else if (e.key === "Escape" && q) {
      e.preventDefault();
      e.stopPropagation();
      setQ("");
    }
  }

  const o = order?.order;
  const closed = o && (o.status === "completed" || o.status === "cancelled");
  const newTotal = lines.reduce((s, l) => s + l.unit * l.quantity, 0);
  const title = target.kind === "new" ? (target.type === "takeaway" ? "New takeaway" : target.type === "delivery" ? "New delivery" : `Table ${target.tableName}`) : o ? (o.table ? `Table ${o.table}` : o.type === "delivery" ? "Delivery" : "Takeaway") : "…";
  const tableOrders = o?.tableId ? data.open.filter((x) => x.tableId === o.tableId) : [];

  keys.current = {
    send: () => { if (lines.length && !busy && !(delivery && (!customer.phone.trim() || !customer.name.trim() || customer.address.trim().length < 5))) void send(); },
    pay: () => { if (canPay && order?.bill && order.bill.balance > 0 && !lines.length && !closed) { setChange(0); setDialog("pay"); } },
    blocked: !!(picking || voiding || dialog || voidPay || guestDialog || keysHelp),
    close: onClose,
  };

  // No internet: the order is kept on this device and sent when the connection is back.
  function keepOffline() {
    if (target.kind !== "new" || target.type === "delivery") return false;
    const itemOf = (id: string) => data.categories.flatMap((c) => c.items).find((i) => i.id === id);
    const ol = lines.map((l) => ({ itemId: l.itemId, variantId: l.variantId, options: l.options, quantity: l.quantity, note: l.note, name: l.name, detail: l.detail, unit: l.unit, taxGroupId: itemOf(l.itemId)?.taxGroupId ?? null, packaging: itemOf(l.itemId)?.packaging ?? 0 }));
    const bill = offlineBill(data.billing, target.type, ol.map((l) => ({ gross: l.unit * l.quantity, taxGroupId: l.taxGroupId, packaging: l.packaging * l.quantity })));
    const o: OfflineOrder = {
      ref: newRef(), restaurantId: me?.restaurant?.id ?? "", branchId: data.branchId, terminalId: till, type: target.type, tableId: target.tableId ?? "", tableName: target.tableName ?? "",
      customerName: customer.name, customerPhone: customer.phone, note: customer.note, lines: ol, total: bill.total, payments: [], createdAt: new Date().toISOString(), localNo: nextLocalNo(),
    };
    saveOffline(o);
    sentSound();
    toast(`Saved on this device as O-${o.localNo}. It goes to the kitchen screen when you're back online.`);
    resetLines();
    setTarget({ kind: "offline", ref: o.ref });
    return true;
  }

  async function send() {
    if (!lines.length) return;
    if (offline && keepOffline()) return;
    setBusy(true);
    const body = lines.map((l) => ({ itemId: l.itemId, variantId: l.variantId, options: l.options, quantity: l.quantity, note: l.note }));
    try {
      if (target.kind === "new") {
        const r = await api<{ id: string; number: number; kotId: string | null }>("/pos/orders", {
          method: "POST",
          body: { branchId: data.branchId, type: target.type, tableId: target.tableId, customerName: customer.name, customerPhone: customer.phone, note: customer.note, address: customer.address, landmark: customer.landmark, items: body },
        });
        toast(data.kitchen ? `Order #${r.number} sent to the kitchen` : `Order #${r.number} saved`);
        sentSound();
        resetLines();
        setTarget({ kind: "order", id: r.id });
      } else if (target.kind === "order") {
        await api(`/orders/${target.id}/items`, { method: "POST", body: { items: body } });
        toast(o?.status === "placed" ? "Added. Accept the order to send it to the kitchen." : "Added and sent to the kitchen");
        sentSound();
        resetLines();
        await load();
      }
      void reloadFloor();
    } catch (e) {
      // The connection dropped just now: keep a new order on the device instead of losing it.
      if ((e as ApiError).status === 0 && keepOffline()) return;
      toast((e as Error).message, "bad");
    } finally {
      setBusy(false);
    }
  }
  async function status(s: string, label: string) {
    if (!o) return;
    try {
      await api(`/orders/${o.id}/status`, { method: "POST", body: { status: s } });
      toast(label);
      if (s === "completed") return onClose();
      await load();
      void reloadFloor();
    } catch (e) {
      toast((e as Error).message, "bad");
    }
  }
  const bill = order?.bill;
  function billChanged(b: Bill) {
    setOrder((x) => x && { ...x, bill: b });
    void load();
    void reloadFloor();
  }

  // Sent lines, grouped by the ticket they went on.
  const groups = useMemo(() => {
    if (!order) return [];
    const byKot = new Map<string, Order["items"]>();
    for (const it of order.order.items) {
      const k = it.kotId ?? "unsent";
      byKot.set(k, [...(byKot.get(k) ?? []), it]);
    }
    return [...byKot.entries()].map(([k, its]) => ({ kot: order.kots.find((x) => x.id === k) ?? null, items: its }));
  }, [order]);

  return (
    <div className="-mx-6 -my-8 flex h-[calc(100dvh-56px)] min-h-[560px] lg:-mx-8 max-lg:app:-mx-4 max-lg:app:-mt-5 max-lg:app:-mb-28 max-lg:app:h-[calc(100dvh-128px)] max-lg:app:min-h-0">
      {/* menu */}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-line bg-bg px-4 py-3">
          <Button variant="ghost" onClick={onClose} aria-label="Back to tables"><IconArrowLeft />Tables</Button>
          <label className="flex h-9 max-w-[360px] flex-1 items-center gap-2 rounded-md bg-subtle px-3 ring-1 ring-line focus-within:ring-2 focus-within:ring-brand">
            <IconSearch className="text-muted" />
            <input ref={search} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={searchKey} placeholder="Search name or code · 2*code for two" className="h-full w-full bg-transparent text-sm outline-none placeholder:text-faint" aria-label="Search items" />
            <kbd className="rounded border border-line-strong px-1 text-[11px] text-muted max-lg:app:hidden">/</kbd>
          </label>
          {parsed.qty > 1 && <span className="rounded-md bg-brand-soft px-2 py-1 text-[13px] font-medium text-heading">{parsed.qty} ×</span>}
          {anyPhoto && <Button variant="ghost" className="ml-auto" onClick={togglePhotos} aria-pressed={!photosOff} title="Show or hide dish photos on this device">{photosOff ? "Show photos" : "Hide photos"}</Button>}
          <Button variant="ghost" className={`${anyPhoto ? "" : "ml-auto "}hidden xl:inline-flex max-lg:app:!hidden`} onClick={() => setKeysHelp(true)} title="Keyboard shortcuts (?)">Shortcuts</Button>
        </div>
        <div className="flex min-h-0 flex-1">
          <nav aria-label="Categories" className="hidden w-44 shrink-0 overflow-y-auto border-r border-line bg-bg p-2 xl:block">
            {[{ id: "all", name: "All items", items: data.categories.flatMap((c) => c.items) }, ...data.categories].map((c) => (
              <button key={c.id} type="button" onClick={() => { setCat(c.id); setQ(""); }}
                className={`mb-0.5 flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-sm ${cat === c.id && !q ? "bg-brand-soft font-medium text-heading" : "text-ink hover:bg-subtle"}`}>
                <span className="truncate">{c.name}</span><span className="text-[12px] text-muted tabular-nums">{c.items.length}</span>
              </button>
            ))}
          </nav>
          <div className="min-w-0 flex-1 overflow-y-auto bg-app p-4 max-lg:app:p-3 max-lg:app:pb-24">
            {/* On a 1024 px tablet the category list becomes a row of chips, leaving the width to the dishes. */}
            <div className="-mx-4 -mt-4 mb-3 flex gap-1.5 overflow-x-auto border-b border-line bg-bg px-4 py-2 xl:hidden max-lg:app:-mx-3 max-lg:app:-mt-3 max-lg:app:gap-2 max-lg:app:px-3 max-lg:app:py-2.5" role="group" aria-label="Categories">
              {[{ id: "all", name: "All", items: [] as unknown[] }, ...data.categories].map((c) => (
                <button key={c.id} type="button" onClick={() => { setCat(c.id); setQ(""); }}
                  className={`h-8 shrink-0 rounded-full px-3 text-[13px] ring-1 ring-inset max-lg:app:h-9 max-lg:app:px-4 max-lg:app:text-[14px] ${cat === c.id && !q ? "bg-heading font-medium text-bg ring-heading" : "text-ink ring-line-strong hover:bg-subtle"}`}>{c.name}</button>
              ))}
            </div>
            {items.length === 0 ? <p className="py-16 text-center text-sm text-muted">No items match.</p> : (
              <ul className={`grid gap-2.5 ${photos ? "grid-cols-[repeat(auto-fill,minmax(150px,1fr))]" : "grid-cols-[repeat(auto-fill,minmax(140px,1fr))]"}`}>
                {items.map((it, idx) => {
                  const p = fromPrice(it);
                  const active = !!q.trim() && idx === hl;
                  const inTicket = lines.filter((l) => l.itemId === it.id).reduce((s, l) => s + l.quantity, 0);
                  return (
                    <li key={it.id}>
                      <button type="button" disabled={!it.isAvailable || !!closed} onClick={() => tapItem(it)}
                        className={`relative flex min-h-[92px] w-full flex-col rounded-lg bg-bg p-3 text-left shadow-card ring-1 transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${active ? "ring-2 ring-brand" : inTicket ? "ring-brand" : "ring-line hover:ring-line-strong"}`}>
                        {photos && (
                          <span className="-mx-3 -mt-3 mb-2 block aspect-[4/3] overflow-hidden rounded-t-lg bg-subtle">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            {it.imageUrl && <img src={it.imageUrl} alt="" loading="lazy" decoding="async" draggable={false} className="h-full w-full object-cover" onError={(e) => { e.currentTarget.style.display = "none"; }} />}
                          </span>
                        )}
                        <span className="flex items-start gap-1.5"><DietMark diet={it.diet} size={11} />{it.jain && <JainTag />}<span className="line-clamp-2 flex-1 text-[13px] leading-snug font-medium text-heading">{it.name}</span>{it.code && <span className="shrink-0 rounded bg-subtle px-1 font-mono text-[10px] text-muted">{it.code}</span>}</span>
                        {/* Every size with its price on the tile, so the cashier sees M, L, XL or the 4-piece rate without opening it. */}
                        {it.variants.length > 0 && (
                          <VariantPrices variants={it.variants} currency={cur} className="mt-1.5 text-[11.5px] leading-tight text-ink" />
                        )}
                        <span className="mt-auto flex items-center justify-between pt-1 text-[13px]">
                          <span className="text-ink tabular-nums">{it.variants.length === 0 && money(p.price, cur)}</span>
                          {!it.isAvailable ? <span className="text-[12px] text-bad">Sold out</span> : it.groupIds.length > 0 && <span className="text-[11px] text-faint">Add-ons</span>}
                        </span>
                        {inTicket > 0 && <span className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full bg-brand text-[11px] font-semibold text-brand-ink">{inTicket}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </div>

      {/* Android phones: the ticket's summary bar over the menu, and the dimmed menu behind the open ticket. */}
      {!sheet && (lines.length > 0 || o) && (
        <button type="button" onClick={() => setSheet(true)}
          className="fixed inset-x-3 bottom-[80px] z-20 hidden h-14 items-center gap-3 rounded-[14px] bg-brand px-4 text-brand-ink shadow-pop max-lg:app:flex">
          <span className="flex h-7 min-w-7 items-center justify-center rounded-lg bg-white/20 px-1.5 font-bold tabular-nums">{lines.reduce((n, l) => n + l.quantity, 0) || (o?.items.length ?? 0)}</span>
          <span className="flex-1 truncate text-left text-[16px] font-semibold">{o ? (lines.length ? `Adding to #${o.number}` : `Order #${o.number}`) : "View ticket"}</span>
          <span className="text-[16px] font-bold tabular-nums">{money(lines.length || !o ? newTotal : o.total, cur)}</span>
        </button>
      )}
      {sheet && <div className="fixed inset-0 z-40 hidden bg-black/45 max-lg:app:block" onClick={() => setSheet(false)} aria-hidden="true" />}

      {/* ticket */}
      <aside className={`flex w-[330px] shrink-0 flex-col border-l border-line bg-bg xl:w-[380px] max-lg:app:fixed max-lg:app:inset-x-0 max-lg:app:top-14 max-lg:app:bottom-0 max-lg:app:z-50 max-lg:app:w-auto max-lg:app:rounded-t-[20px] max-lg:app:border-l-0 max-lg:app:shadow-pop ${sheet ? "" : "max-lg:app:hidden"}`}>
        <header className="border-b border-line px-4 py-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-heading">{title}</h2>
            {o && <Badge tone={ORDER_STATUS[o.status]?.tone}>{ORDER_STATUS[o.status]?.label}</Badge>}
            <button type="button" onClick={() => setSheet(false)} aria-label="Close ticket" className="-mr-2 ml-auto hidden size-11 items-center justify-center rounded-full text-heading hover:bg-hover max-lg:app:flex"><IconClose className="size-5" /></button>
          </div>
          <p className="text-[13px] text-muted">
            {o ? <>#{o.number} · {o.source === "qr" ? "QR order" : o.source === "online" ? "Online" : "POS"} · {sinceLabel(minsSince(now, o.createdAt))}</> : "Tap items to add them."}
          </p>
          {o && (
            <div className="mt-2 flex items-center gap-2 text-[13px]">
              <IconUser className="shrink-0 text-muted" />
              {o.customerName || o.customerPhone ? (
                <span className="min-w-0 flex-1 truncate">
                  {customers && o.customerId ? <Link href={`/app/customers/${o.customerId}`} target="_blank" className="text-heading hover:underline">{o.customerName ?? "Guest"}</Link> : <span className="text-heading">{o.customerName ?? "Guest"}</span>}
                  {o.customerPhone && <span className="text-muted tabular-nums"> · {fmtPhone(o.customerPhone)}</span>}
                </span>
              ) : <span className="flex-1 text-muted">No guest details</span>}
              {!closed && o.type !== "delivery" && <button type="button" onClick={() => setGuestDialog(true)} className="shrink-0 text-muted hover:text-heading">{o.customerName || o.customerPhone ? "Change" : "Add guest"}</button>}
            </div>
          )}
          {tableOrders.length > 1 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {tableOrders.map((x) => (
                <button key={x.id} type="button" onClick={() => { resetLines(); setTarget({ kind: "order", id: x.id }); }} className={`rounded px-2 py-0.5 text-[12px] ring-1 ${x.id === o?.id ? "bg-brand-soft font-medium ring-brand" : "ring-line hover:bg-subtle"}`}>#{x.number}</button>
              ))}
            </div>
          )}
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {loadErr && <p className="m-4 text-sm text-bad">{loadErr}</p>}
          {o?.awaitingPayment && o.paymentStatus !== "paid" && <p className="mx-4 mt-3 rounded-md bg-warn-soft px-3 py-2 text-[13px] text-warn">The guest is paying online. The kitchen gets this order once they have, or when you accept it.</p>}
          {o?.type === "delivery" && (
            <div className="mx-4 mt-3 rounded-md bg-subtle px-3 py-2.5 text-[13px]">
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="font-medium text-heading">Deliver to</span>
                {o.deliveryStatus && <Badge tone={DELIVERY_STATUS[o.deliveryStatus].tone}>{DELIVERY_STATUS[o.deliveryStatus].label}</Badge>}
              </div>
              <p className="text-ink">{o.deliveryAddress}</p>
              {o.deliveryLandmark && <p className="text-muted">{o.deliveryLandmark}</p>}
              <p className="mt-1 text-muted">{o.driver ? `Driver: ${o.driver} · ` : ""}<Link href="/app/deliveries" className="text-brand hover:underline">Open deliveries</Link></p>
            </div>
          )}
          {o?.note && <p className="mx-4 mt-3 rounded-md bg-subtle px-3 py-2 text-[13px] text-ink">Note: {o.note}</p>}
          {groups.map(({ kot, items: its }) => (
            <section key={kot?.id ?? "unsent"} className="border-b border-line px-4 py-3">
              <div className="mb-1.5 flex items-center justify-between text-[12px]">
                <span className="font-medium text-muted">{kot ? `KOT ${kot.number} · ${KOT_STATUS[kot.status]}` : "Not sent yet (waiting for you to accept)"}</span>
                {kot && <button type="button" onClick={() => void printKot(kot.id).then((m) => toast(m))} className="flex items-center gap-1 text-muted hover:text-heading"><IconPrint />Print</button>}
              </div>
              <ul className="space-y-1.5">
                {its.map((it) => (
                  <li key={it.id} className={`flex items-start gap-2 text-sm ${it.voided ? "text-faint line-through" : ""}`}>
                    <span className="w-6 shrink-0 font-semibold tabular-nums">{it.quantity}×</span>
                    <span className="min-w-0 flex-1">
                      <span className={it.voided ? "" : "text-heading"}>{it.name}</span>
                      {(it.variant || it.modifiers.length > 0) && <span className="block text-[12px] text-muted">{[it.variant, ...it.modifiers.map((m) => m.name)].filter(Boolean).join(", ")}</span>}
                      {it.note && <span className="block text-[12px] text-warn">&ldquo;{it.note}&rdquo;</span>}
                      {it.voided && <span className="block text-[12px] no-underline">Removed: {it.voidReason}</span>}
                    </span>
                    <span className="tabular-nums">{money(it.lineTotal, cur)}</span>
                    {canVoid && !it.voided && !closed && o?.paymentStatus !== "paid" && (
                      <button type="button" onClick={() => setVoiding(it)} aria-label={`Remove ${it.name}`} className="rounded p-0.5 text-faint hover:bg-hover hover:text-bad"><IconClose /></button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))}

          {lines.length > 0 && (
            <section className="px-4 py-3">
              <p className="mb-1.5 text-[12px] font-medium text-brand">{o ? "Adding" : "New order"}</p>
              <ul className="space-y-2">
                {lines.map((l) => (
                  <li key={l.key} className="flex items-center gap-2 text-sm">
                    <div className="flex shrink-0 items-center rounded-md ring-1 ring-line">
                      <button type="button" className="flex size-8 items-center justify-center text-base text-muted hover:bg-subtle hover:text-heading max-lg:app:size-11 max-lg:app:text-xl" aria-label="One less" onClick={() => changeLines((ls) => ls.flatMap((x) => (x.key === l.key ? (x.quantity > 1 ? [{ ...x, quantity: x.quantity - 1 }] : []) : [x])))}>−</button>
                      <span className="w-6 text-center font-semibold tabular-nums">{l.quantity}</span>
                      <button type="button" className="flex size-8 items-center justify-center text-base text-muted hover:bg-subtle hover:text-heading max-lg:app:size-11 max-lg:app:text-xl max-lg:app:text-brand" aria-label="One more" onClick={() => changeLines((ls) => ls.map((x) => (x.key === l.key ? { ...x, quantity: Math.min(99, x.quantity + 1) } : x)))}>+</button>
                    </div>
                    <span className="min-w-0 flex-1">
                      <span className="text-heading">{l.name}</span>
                      {l.detail && <span className="block text-[12px] text-muted">{l.detail}</span>}
                      {l.note && <span className="block text-[12px] text-warn">&ldquo;{l.note}&rdquo;</span>}
                    </span>
                    <span className="tabular-nums">{money(l.unit * l.quantity, cur)}</span>
                  </li>
                ))}
              </ul>
              {(() => {
                const ideas = suggest(data.pairings, [...lines.map((l) => l.itemId), ...(o?.items ?? []).map((x) => (x as { itemId?: string }).itemId ?? "")].filter(Boolean), data.categories);
                return ideas.length > 0 ? (
                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    <span className="text-[12px] text-muted">Suggest:</span>
                    {ideas.map((it) => (
                      <button key={it.id} type="button" onClick={() => tapItem(it)} className="rounded-full px-2.5 py-1 text-[12px] font-medium text-brand ring-1 ring-inset ring-brand/40 hover:bg-brand-soft">+ {it.name}</button>
                    ))}
                  </div>
                ) : null;
              })()}
            </section>
          )}

          {!o && (
            <section className="space-y-2 border-t border-line px-4 py-3">
              <p className="text-[12px] font-medium text-muted">{delivery ? "Customer" : "Guest"}</p>
              <CustomerFields name={customer.name} phone={customer.phone} required={delivery} autoFocus={delivery}
                onChange={(v) => setCustomer({ ...customer, ...v })}
                onPick={(c) => { setSaved(c.addresses); if (delivery && c.addresses[0] && !customer.address) setCustomer((x) => ({ ...x, name: c.customer.name ?? x.name, phone: c.customer.phone ?? x.phone, address: c.addresses[0].address, landmark: c.addresses[0].landmark ?? "" })); }} />
              {delivery && (
                <>
                  {saved.length > 1 && (
                    <div className="flex flex-wrap gap-1">
                      {saved.map((a) => <button key={a.address} type="button" onClick={() => setCustomer({ ...customer, address: a.address, landmark: a.landmark ?? "" })} className={`max-w-full truncate rounded px-2 py-0.5 text-[12px] ring-1 ${customer.address === a.address ? "bg-brand-soft ring-brand" : "ring-line hover:bg-subtle"}`}>{a.address}</button>)}
                    </div>
                  )}
                  <Input placeholder="Address" aria-label="Delivery address" value={customer.address} maxLength={300} onChange={(e) => setCustomer({ ...customer, address: e.target.value })} />
                  <Input placeholder="Landmark (optional)" aria-label="Landmark" value={customer.landmark} maxLength={120} onChange={(e) => setCustomer({ ...customer, landmark: e.target.value })} />
                </>
              )}
              <Input placeholder="Note for the kitchen" aria-label="Order note" value={customer.note} onChange={(e) => setCustomer({ ...customer, note: e.target.value })} />
            </section>
          )}
          {!o && !lines.length && <p className="px-4 py-10 text-center text-sm text-faint">Nothing on this ticket yet.</p>}
        </div>

        <footer className="border-t border-line px-4 py-3">
          {bill && !lines.length ? (
            <div className="mb-3 space-y-2.5">
              <BillSummary bill={bill} currency={cur} compact />
              <PaymentList bill={bill} currency={cur} canVoid={canCash && !closed} onVoid={setVoidPay} />
              {change > 0 && <p className="flex justify-between rounded-md bg-ok-soft px-3 py-2 text-sm font-medium text-ok"><span>Give change</span><span className="tabular-nums">{money(change, cur, { exact: true })}</span></p>}
            </div>
          ) : (
            <dl className="mb-3 space-y-1 text-sm">
              {o && lines.length > 0 && <div className="flex justify-between text-muted"><dt>On the order</dt><dd className="tabular-nums">{money(o.total, cur)}</dd></div>}
              <div className="flex items-baseline justify-between"><dt className="font-medium text-heading">{o ? "Adding" : "Items"}</dt><dd className="text-xl font-semibold text-heading tabular-nums">{money(newTotal, cur)}</dd></div>
              <p className="text-[12px] text-faint">Taxes and charges are added on the bill.</p>
            </dl>
          )}
          {lines.length > 0 || !o ? (
            <div className="flex gap-2">
              {canUndo && <Button size="lg" onClick={undo} title="Undo (Ctrl+Z)">Undo</Button>}
              {lines.length > 0 && <Button size="lg" onClick={() => changeLines(() => [])}>Clear</Button>}
              <Button variant="primary" size="lg" className="flex-1" busy={busy} disabled={!lines.length || (delivery && (!customer.phone.trim() || !customer.name.trim() || customer.address.trim().length < 5))}
                title={delivery && lines.length ? "Add the customer's name, phone and address" : undefined} onClick={() => void send()}>
                {data.kitchen && o?.status !== "placed" ? `Send to kitchen · ${money(newTotal, cur)}` : `Save · ${money(newTotal, cur)}`}
              </Button>
            </div>
          ) : !closed && bill ? (
            <div className="space-y-2">
              <div className="flex gap-2">
                {o.status === "placed" && <Button variant="primary" size="lg" className="flex-1" onClick={() => void status("accepted", "Accepted and sent to the kitchen")}>Accept</Button>}
                {o.status === "ready" && <Button variant="primary" size="lg" className="flex-1 whitespace-nowrap" onClick={() => void status("served", "Marked served")}>Served</Button>}
                {canPay && bill.balance > 0 && (o.status === "placed" || o.status === "ready") && <Button size="lg" className="flex-1 whitespace-nowrap" onClick={() => { setChange(0); setDialog("pay"); }}>Take payment</Button>}
                {canPay && bill.balance > 0 && o.status !== "placed" && o.status !== "ready" && (
                  <Button variant="primary" size="lg" className="flex-1" onClick={() => { setChange(0); setDialog("pay"); }}>Take payment · {money(bill.balance, cur, { exact: true })}</Button>
                )}
                {bill.balance <= 0 && o.status !== "placed" && o.status !== "ready" && (
                  <Button variant="primary" size="lg" className="flex-1" onClick={() => void status("completed", `Order #${o.number} closed`)}>Close order</Button>
                )}
              </div>
              <div className="flex gap-2">
                <Button className="flex-1 whitespace-nowrap" onClick={() => void printBill(o.id).then((m) => toast(m))}><IconPrint />Print bill</Button>
                {canDiscount && bill.paid === 0 && (!bill.billNo || canCancel) && <Button className="flex-1 whitespace-nowrap" onClick={() => setDialog("discount")}>{bill.discountKind ? "Edit discount" : "Discount"}</Button>}
                <Menu label="More bill actions" items={[
                  ...(o.type === "dine_in" && o.status !== "placed" && !o.awaitingPayment ? [{ label: "Move or merge table", onSelect: () => setDialog("move") }] : []),
                  ...(o.status !== "placed" && !o.awaitingPayment && !bill.complimentary && o.items.filter((i) => !i.voided).reduce((n, i) => n + i.quantity, 0) > 1 ? [{ label: "Split the bill", onSelect: () => setDialog("split") }] : []),
                  ...(o.type === "dine_in" ? [{ label: bill.covers ? `Guests: ${bill.covers}` : "Number of guests", onSelect: () => setDialog("covers") }] : []),
                  ...(canPay && bill.paid === 0 && !bill.complimentary && (!bill.billNo || canCancel) ? [{ label: bill.coupon ? `Coupon ${bill.coupon}` : "Apply a coupon", onSelect: () => setDialog("coupon") }] : []),
                  ...(india && canPay && (!bill.billNo || canCancel) ? [{ label: bill.customerGstin ? "Business GSTIN added" : "Business GSTIN", onSelect: () => setDialog("gstin") }] : []),
                  ...(canCancel && bill.paid === 0 ? [{ label: bill.complimentary ? "On the house" : "Make it on the house", onSelect: () => setDialog("comp") }] : []),
                ]} />
              </div>
            </div>
          ) : bill ? (
            <div className="space-y-2">
              <p className="text-center text-sm text-muted">This order is {o!.status === "cancelled" ? "cancelled" : "closed"}{bill.billNo ? ` · Bill ${bill.billNo}` : ""}.</p>
              {o!.status === "completed" && (
                <div className="flex gap-2">
                  <Button className="flex-1 whitespace-nowrap" onClick={() => void printBill(o!.id).then((m) => toast(m))}><IconPrint />Reprint bill</Button>
                  {canCash && canCancel && bill.paid > 0 && <Button className="flex-1 whitespace-nowrap" onClick={() => setDialog("refund")}>Refund</Button>}
                </div>
              )}
            </div>
          ) : null}
        </footer>
      </aside>

      {picking && <OptionsDialog item={picking} groups={data.groups} currency={cur} onClose={() => setPicking(null)} onAdd={(l) => { addLine(l); setPicking(null); }} />}
      {dialog === "pay" && o && bill && <PaymentDialog orderId={o.id} bill={bill} currency={cur} registerOpen={data.registerOpen} terminalId={till} onClose={() => setDialog(null)}
        onDone={(b, ch) => { setDialog(null); setChange(ch); billChanged(b); toast(b.balance <= 0 ? (ch > 0 ? `Paid. Give ${money(ch, cur, { exact: true })} change.` : "Paid in full") : `Part paid. ${money(b.balance, cur, { exact: true })} still due.`); }} />}
      {dialog === "discount" && o && bill && <DiscountDialog orderId={o.id} bill={bill} currency={cur} onClose={() => setDialog(null)} onDone={(b) => { setDialog(null); billChanged(b); toast("Discount updated"); }} />}
      {dialog === "gstin" && o && bill && <GstinDialog orderId={o.id} bill={bill} onClose={() => setDialog(null)} onDone={(b) => { setDialog(null); billChanged(b); toast(b.customerGstin ? "GSTIN added to the bill" : "GSTIN removed"); }} />}
      {dialog === "coupon" && o && bill && <CouponDialog orderId={o.id} bill={bill} onClose={() => setDialog(null)} onDone={(b) => { setDialog(null); billChanged(b); toast(b.coupon ? `Coupon ${b.coupon} applied` : "Coupon removed"); }} />}
      {dialog === "move" && o && <MoveDialog order={o} tables={data.tables} areas={data.areas} open={data.open} currency={cur} onClose={() => setDialog(null)}
        onDone={(id, msg) => { setDialog(null); toast(msg); resetLines(); void reloadFloor(); if (id !== o.id) setTarget({ kind: "order", id }); else void load(); }} />}
      {dialog === "split" && o && <SplitDialog order={o} currency={cur} onClose={() => setDialog(null)}
        onDone={(id, n) => { setDialog(null); toast(`Split into #${n}. Each bill is paid on its own.`); void reloadFloor(); void load(); setTarget({ kind: "order", id }); }} />}
      {dialog === "comp" && o && bill && <CompDialog orderId={o.id} bill={bill} onClose={() => setDialog(null)} onDone={(b) => { setDialog(null); billChanged(b); toast(b.complimentary ? "On the house" : "Charged again"); }} />}
      {dialog === "covers" && o && bill && <CoversDialog orderId={o.id} covers={bill.covers ?? null} onClose={() => setDialog(null)} onDone={(n) => { setDialog(null); billChanged({ ...bill, covers: n }); toast(n ? `${n} guest${n === 1 ? "" : "s"}` : "Guests cleared"); }} />}
      {dialog === "refund" && o && bill && <RefundDialog orderId={o.id} bill={bill} currency={cur} terminalId={till} onClose={() => setDialog(null)} onDone={(b) => { setDialog(null); billChanged(b); toast("Refund recorded"); }} />}
      {voidPay && <VoidPaymentDialog payment={voidPay} currency={cur} onClose={() => setVoidPay(null)} onDone={(b) => { setVoidPay(null); billChanged(b); toast("Payment voided"); }} />}
      <Dialog open={keysHelp} onClose={() => setKeysHelp(false)} title="Keyboard shortcuts" width={440} footer={<Button variant="primary" onClick={() => setKeysHelp(false)}>Got it</Button>}>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2.5 text-sm">
          {([
            ["/ or F2", "Search items by name or short code"],
            ["↑ ↓", "Move through the results"],
            ["Enter", "Add the highlighted item"],
            ["3*pt", "Add three of the item with code PT"],
            ["Ctrl + Enter", data.kitchen ? "Send to the kitchen" : "Save the order"],
            ["F8", "Take payment"],
            ["Ctrl + Z", "Undo the last change to the ticket"],
            ["Esc", "Clear the search, then back to tables"],
          ] as const).map(([k, v]) => (
            <div key={k} className="contents"><dt><kbd className="whitespace-nowrap rounded border border-line-strong bg-subtle px-1.5 py-0.5 font-mono text-[12px] text-heading">{k}</kbd></dt><dd className="text-body">{v}</dd></div>
          ))}
        </dl>
        <p className="mt-4 text-[13px] text-muted">Give items short codes in Menu to bill without touching the screen.</p>
      </Dialog>
      {guestDialog && o && <GuestDialog order={o} onClose={() => setGuestDialog(false)} onDone={() => { setGuestDialog(false); toast("Guest saved"); void load(); }} />}
      {voiding && <VoidDialog item={voiding} onClose={() => setVoiding(null)} onDone={() => { setVoiding(null); void load(); void reloadFloor(); }} />}
    </div>
  );
}

function GuestDialog({ order, onClose, onDone }: { order: Order; onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState({ name: order.customerName ?? "", phone: order.customerPhone ?? "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function go() {
    setBusy(true);
    try {
      await api(`/orders/${order.id}/customer`, { method: "POST", body: v });
      onDone();
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title={`Guest on order #${order.number}`} width={440} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={() => void go()}>Save</Button></>}>
      <p className="mb-3 text-sm text-muted">Type a phone number to find a regular. New numbers are added to your customers.</p>
      <div className="min-h-[220px]"><CustomerFields name={v.name} phone={v.phone} onChange={setV} autoFocus /></div>
      {err && <p role="alert" className="mt-3 text-sm text-bad">{err}</p>}
    </Dialog>
  );
}

const VOID_REASONS = ["Guest changed their mind", "Entered by mistake", "Sold out", "Quality issue"];

function VoidDialog({ item, onClose, onDone }: { item: Order["items"][number]; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState(VOID_REASONS[0]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function go() {
    setBusy(true);
    try {
      await api(`/order-items/${item.id}/void`, { method: "POST", body: { reason } });
      onDone();
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title={`Remove ${item.quantity}× ${item.name}`} width={420} footer={<><Button onClick={onClose}>Keep it</Button><Button variant="danger" busy={busy} onClick={() => void go()}>Remove item</Button></>}>
      <p className="mb-4 text-sm text-muted">{item.kotId ? "The kitchen sees it crossed out on the ticket." : "It comes off the order."} The removal is recorded with your name.</p>
      <Field id="void-reason" label="Reason"><Select id="void-reason" value={reason} onChange={(e) => setReason(e.target.value)}>{VOID_REASONS.map((r) => <option key={r}>{r}</option>)}</Select></Field>
      {err && <p role="alert" className="mt-3 text-sm text-bad">{err}</p>}
    </Dialog>
  );
}

export default function PosPage() {
  return <Suspense fallback={<Skeleton className="h-96" />}><Pos /></Suspense>;
}

/* ---------------------------------------------------------------- offline */

function OfflineBar({ offline, outbox, onSync, onOpen, currency }: { offline: boolean; outbox: OfflineOrder[]; onSync: () => void; onOpen: (ref: string) => void; currency: string }) {
  if (!offline && outbox.length === 0) return null;
  const failed = outbox.filter((o) => o.error);
  return (
    <div className="mb-5 space-y-3">
      {offline && <Banner tone="warn"><span className="font-medium">You&apos;re offline.</span> Keep billing: new takeaway and table orders are saved on this device and sent as soon as the internet is back. Kitchen tickets print from here meanwhile.</Banner>}
      {outbox.length > 0 && (
        <div className="rounded-[10px] bg-bg shadow-card ring-1 ring-line">
          <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5">
            <p className="text-sm font-medium text-heading">{outbox.length} order{outbox.length === 1 ? "" : "s"} waiting to send{failed.length ? <span className="text-bad"> · {failed.length} need attention</span> : null}</p>
            {!offline && <Button size="sm" onClick={onSync}>Send now</Button>}
          </div>
          <ul className="divide-y divide-line">
            {outbox.map((o) => (
              <li key={o.ref} className="flex items-center gap-3 px-4 py-2 text-sm">
                <button type="button" onClick={() => onOpen(o.ref)} className="font-medium text-heading hover:underline">O-{o.localNo}</button>
                <span className="text-muted">{o.tableName ? `Table ${o.tableName}` : "Takeaway"} · {o.lines.reduce((s, l) => s + l.quantity, 0)} items · {money(o.total, currency)}</span>
                <span className="ml-auto text-[13px]">{o.error ? <span className="text-bad" title={o.error}>{o.error}</span> : o.serverNumber ? <span className="text-muted">Sent as #{o.serverNumber}, finishing payment</span> : o.payments.length ? <span className="text-muted">Paid, waiting</span> : <span className="text-warn">Not paid yet</span>}</span>
                {o.error && <Button size="sm" variant="ghost" onClick={() => { if (confirm(`Remove O-${o.localNo} from this device? It won't be sent.`)) discardOffline(o.ref); }}>Remove</Button>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function OfflinePanel({ orderRef, data, restaurant, onClose }: { orderRef: string; data: PosData; restaurant: string; onClose: () => void }) {
  const toast = useToast();
  const [o, setO] = useState<OfflineOrder | null>(() => readOutbox().find((x) => x.ref === orderRef) ?? null);
  const [method, setMethod] = useState<"cash" | "card" | "upi" | "other">("cash");
  const [tendered, setTendered] = useState("");
  if (!o) return <Empty title="This order was sent" action={<Button onClick={onClose}>Back to tables</Button>}>It reached the server and now shows with the other orders.</Empty>;
  const cur = data.currency;
  const bill = offlineBill(data.billing, o.type, o.lines.map((l) => ({ gross: l.unit * l.quantity, taxGroupId: l.taxGroupId, packaging: (l.packaging ?? 0) * l.quantity })));
  const paid = o.payments.reduce((s, p) => s + p.amount, 0);
  const due = Math.max(0, bill.total - paid);
  const t = Math.round(Number(tendered || "0") * 100);
  const change = method === "cash" && t > due ? t - due : 0;

  function pay() {
    if (method === "cash" && tendered && t < due) return toast("That's less than the amount due.", "bad");
    const next = { ...o!, payments: [...o!.payments, { ref: newRef(), method, amount: due, tendered: method === "cash" ? t : 0 }] };
    saveOffline(next);
    setO(next);
    setTendered("");
    toast(change > 0 ? `Paid. Give ${money(change, cur, { exact: true })} change.` : "Paid");
  }
  const slip = () => printOfflineReceipt(o, { name: restaurant, currency: cur, header: data.billing.header, footer: data.billing.footer, logoUrl: data.billing.logoUrl }, bill, (v) => money(v, cur, { exact: true }));
  const kitchenSlip = () => {
    const w = window.open("", "_blank", "width=380,height=600");
    if (!w) return;
    const esc = (x: string) => x.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
    w.document.write(`<!doctype html><title>Kitchen</title><style>body{font:15px/1.4 ui-monospace,Menlo,monospace;width:72mm;margin:0 auto;padding:4mm 0}h1{font-size:22px;text-align:center;margin:0}p{text-align:center;margin:2px 0}li{margin:4px 0;font-weight:700}small{display:block;font-weight:400}@media print{@page{margin:0}}</style>
      <h1>${o.tableName ? `TABLE ${esc(o.tableName)}` : "TAKEAWAY"}</h1><p>O-${o.localNo} · ${new Date(o.createdAt).toLocaleTimeString()}</p><hr><ul style="padding-left:0;list-style:none">${o.lines.map((l) => `<li>${l.quantity} x ${esc(l.name)}${l.detail ? `<small>${esc(l.detail)}</small>` : ""}${l.note ? `<small>** ${esc(l.note)}</small>` : ""}</li>`).join("")}</ul>${o.note ? `<hr><b>NOTE: ${esc(o.note)}</b>` : ""}<script>onload=()=>{print();setTimeout(()=>close(),300)}</script>`);
    w.document.close();
  };

  return (
    <div className="mx-auto max-w-[560px]">
      <Button variant="ghost" onClick={onClose}><IconArrowLeft />Tables</Button>
      <div className="mt-4 rounded-[10px] bg-bg shadow-card ring-1 ring-line">
        <header className="border-b border-line px-5 py-4">
          <div className="flex items-center justify-between gap-3">
            <h1 className="text-lg font-semibold text-heading">{o.tableName ? `Table ${o.tableName}` : "Takeaway"} · O-{o.localNo}</h1>
            <Badge tone="warn">Saved on this device</Badge>
          </div>
          <p className="mt-1 text-[13px] text-muted">The kitchen screen and the bill number update when this device is back online. Print a kitchen slip now so cooking can start.</p>
        </header>
        <ul className="space-y-1.5 px-5 py-4 text-sm">
          {o.lines.map((l, i) => (
            <li key={i} className="flex gap-2"><span className="w-6 font-semibold tabular-nums">{l.quantity}×</span><span className="flex-1 text-heading">{l.name}{l.detail && <span className="block text-[12px] text-muted">{l.detail}</span>}</span><span className="tabular-nums">{money(l.unit * l.quantity, cur)}</span></li>
          ))}
        </ul>
        <dl className="space-y-1 border-t border-line px-5 py-3 text-sm">
          <div className="flex justify-between text-muted"><dt>Subtotal</dt><dd className="tabular-nums">{money(bill.subtotal, cur, { exact: true })}</dd></div>
          {bill.service > 0 && <div className="flex justify-between text-muted"><dt>Service charge</dt><dd className="tabular-nums">{money(bill.service, cur, { exact: true })}</dd></div>}
          {bill.packaging > 0 && <div className="flex justify-between text-muted"><dt>Packaging</dt><dd className="tabular-nums">{money(bill.packaging, cur, { exact: true })}</dd></div>}
          {bill.taxes.map((x) => <div key={`${x.name}${x.rateBp}`} className="flex justify-between text-muted"><dt>{x.name} {x.rateBp / 100}%</dt><dd className="tabular-nums">{money(x.amount, cur, { exact: true })}</dd></div>)}
          {bill.rounding !== 0 && <div className="flex justify-between text-muted"><dt>Rounding</dt><dd className="tabular-nums">{money(bill.rounding, cur, { exact: true })}</dd></div>}
          <div className="flex items-baseline justify-between pt-1"><dt className="font-medium text-heading">Total</dt><dd className="text-xl font-semibold text-heading tabular-nums">{money(bill.total, cur, { exact: true })}</dd></div>
          {o.payments.map((p) => <div key={p.ref} className="flex justify-between text-ok"><dt>Paid {p.method}</dt><dd className="tabular-nums">{money(p.amount, cur, { exact: true })}</dd></div>)}
        </dl>
        <footer className="space-y-3 border-t border-line px-5 py-4">
          {due > 0 ? (
            <>
              <Segmented label="Paid by" value={method} onChange={setMethod} options={[{ value: "cash", label: "Cash" }, { value: "card", label: "Card" }, { value: "upi", label: "UPI" }, { value: "other", label: "Other" }]} />
              {method === "cash" && (
                <Field id="off-tendered" label="Cash handed over (optional)">
                  <Input id="off-tendered" inputMode="decimal" value={tendered} onChange={(e) => setTendered(e.target.value.replace(/[^\d.]/g, ""))} placeholder={(due / 100).toFixed(2)} />
                </Field>
              )}
              {change > 0 && <p className="flex justify-between rounded-md bg-ok-soft px-3 py-2 text-sm font-medium text-ok"><span>Give change</span><span className="tabular-nums">{money(change, cur, { exact: true })}</span></p>}
              <Button variant="primary" size="lg" className="w-full" onClick={pay}>Take {money(due, cur, { exact: true })}</Button>
            </>
          ) : <p className="rounded-md bg-ok-soft px-3 py-2 text-center text-sm font-medium text-ok">Paid. It will close itself once it&apos;s sent.</p>}
          <div className="flex gap-2">
            <Button className="flex-1" onClick={kitchenSlip}><IconPrint />Kitchen slip</Button>
            <Button className="flex-1" onClick={slip}><IconPrint />Print receipt</Button>
            <Button className="flex-1" onClick={onClose}>Done</Button>
          </div>
        </footer>
      </div>
    </div>
  );
}
