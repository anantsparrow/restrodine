"use client";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "./client";

/**
 * Offline billing. While the internet is down the POS keeps new orders and their payments here, on this
 * device, and sends them once it's back. Each order and payment carries its own reference, so sending
 * twice (a dropped connection mid-sync) never makes a second copy on the server.
 */
export interface OfflineLine { itemId: string; variantId: string; options: string[]; quantity: number; note: string; name: string; detail: string; unit: number; taxGroupId: string | null; packaging?: number }
export interface OfflinePayment { ref: string; method: "cash" | "card" | "upi" | "other"; amount: number; tendered: number }
export interface OfflineOrder {
  ref: string;
  restaurantId: string;
  branchId: string;
  terminalId: string;
  type: "dine_in" | "takeaway";
  tableId: string;
  tableName: string;
  customerName: string;
  customerPhone: string;
  note: string;
  lines: OfflineLine[];
  total: number;          // worked out on the device; the server's figure wins after sync
  payments: OfflinePayment[];
  createdAt: string;
  localNo: number;         // shown to staff until the server number arrives
  serverId?: string;
  serverNumber?: number;
  sentPayments?: string[];
  error?: string;
}

const KEY = "rd_outbox_v1";
const listeners = new Set<() => void>();

export function readOutbox(): OfflineOrder[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]");
  } catch {
    return [];
  }
}
function writeOutbox(list: OfflineOrder[]) {
  localStorage.setItem(KEY, JSON.stringify(list));
  listeners.forEach((f) => f());
}
export function saveOffline(o: OfflineOrder) {
  const list = readOutbox().filter((x) => x.ref !== o.ref);
  writeOutbox([...list, o]);
}
export function nextLocalNo(): number {
  const n = Number(localStorage.getItem("rd_offline_no") ?? "0") + 1;
  localStorage.setItem("rd_offline_no", String(n));
  return n;
}
export const newRef = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** The POS's last good start-up data for a branch, kept so it can open offline. */
export function cachePos(key: string, data: unknown) {
  try { localStorage.setItem(`rd_pos_cache:${key}`, JSON.stringify({ at: Date.now(), data })); } catch { /* full */ }
}
export function cachedPos<T>(key: string): { at: number; data: T } | null {
  try { return JSON.parse(localStorage.getItem(`rd_pos_cache:${key}`) ?? "null"); } catch { return null; }
}

let syncing: Promise<void> | null = null;

/** Sends what's waiting, oldest first. Stops at the first network failure and tries again later. */
export function syncOutbox(restaurantId: string): Promise<void> {
  if (!restaurantId) return Promise.resolve();
  syncing ??= (async () => {
    try {
      // Only this restaurant's: another account signed in on the same device must never send them.
      for (const o of readOutbox().filter((x) => x.restaurantId === restaurantId)) {
        try {
          let cur = o;
          if (!cur.serverId) {
            const r = await api<{ id: string; number: number }>("/pos/orders", {
              method: "POST",
              body: {
                branchId: cur.branchId, type: cur.type, tableId: cur.tableId, customerName: cur.customerName, customerPhone: cur.customerPhone, note: cur.note,
                items: cur.lines.map((l) => ({ itemId: l.itemId, variantId: l.variantId, options: l.options, quantity: l.quantity, note: l.note })),
                clientRef: cur.ref, offlineAt: cur.createdAt,
              },
            });
            cur = { ...cur, serverId: r.id, serverNumber: r.number, error: undefined };
            saveOffline(cur);
          }
          for (const p of cur.payments) {
            if (cur.sentPayments?.includes(p.ref)) continue;
            await api(`/orders/${cur.serverId}/payments`, {
              method: "POST",
              // amount 0 = the whole balance: the server's total wins if it differs from the device's
              body: { method: p.method, amount: cur.payments.length === 1 ? 0 : p.amount, tendered: 0, terminalId: cur.terminalId, clientRef: p.ref, reference: "Taken offline" },
            });
            cur = { ...cur, sentPayments: [...(cur.sentPayments ?? []), p.ref] };
            saveOffline(cur);
          }
          if (cur.payments.length > 0) {
            await api(`/orders/${cur.serverId}/status`, { method: "POST", body: { status: "completed" } }).catch(() => {});
          }
          writeOutbox(readOutbox().filter((x) => x.ref !== cur.ref));
        } catch (e) {
          const err = e as ApiError;
          if (err.status === 0) return; // still offline: leave the rest for next time
          // The server refused it (an item deleted, the register closed...): keep it and say why.
          saveOffline({ ...readOutbox().find((x) => x.ref === o.ref)!, error: err.message });
        }
      }
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

export function discardOffline(ref: string) {
  writeOutbox(readOutbox().filter((x) => x.ref !== ref));
}

/**
 * The Android app's screens always reach the phone's own engine, which keeps billing and printing (Bluetooth,
 * USB and Wi-Fi printers) with no internet or no network at all. So there the phone having no network isn't
 * "offline" for the POS: it carries on through the engine, and only a request that fails says so.
 */
export const inAndroidApp = () => typeof navigator !== "undefined" && /RestrodineAndroid\//.test(navigator.userAgent);
const isOnline = () => inAndroidApp() || navigator.onLine;

/** Online state, waiting orders, and a sync every 20 seconds and whenever the connection comes back. */
export function useOffline(restaurantId: string) {
  const [online, setOnline] = useState(true);
  const [outbox, setOutbox] = useState<OfflineOrder[]>([]);
  const refresh = useCallback(() => setOutbox(readOutbox().filter((x) => x.restaurantId === restaurantId)), [restaurantId]);
  useEffect(() => {
    setOnline(isOnline());
    refresh();
    listeners.add(refresh);
    const up = () => { setOnline(true); void syncOutbox(restaurantId); };
    const down = () => setOnline(isOnline());
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    const t = setInterval(() => { if (isOnline() && readOutbox().length) void syncOutbox(restaurantId); }, 20_000);
    if (isOnline() && readOutbox().length) void syncOutbox(restaurantId);
    return () => {
      listeners.delete(refresh);
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
      clearInterval(t);
    };
  }, [refresh, restaurantId]);
  return { online, setOnline, outbox, sync: () => syncOutbox(restaurantId) };
}

/** A plain receipt the browser can print with no server: for orders taken offline. */
export function printOfflineReceipt(o: OfflineOrder, r: { name: string; currency: string; header: string; footer: string; logoUrl?: string | null }, bill: { subtotal: number; taxes: { name: string; rateBp: number; amount: number }[]; service: number; rounding: number; total: number }, fmt: (v: number) => string) {
  const w = window.open("", "_blank", "width=420,height=640");
  if (!w) return;
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  // The slip is a blank window, so the picture needs a full address; a picture that can't load (offline and
  // never cached) hides itself rather than printing a broken-image box.
  const logo = r.logoUrl ? `<img class="logo" src="${esc(new URL(r.logoUrl, window.location.origin).href)}" alt="" onerror="this.remove()">` : "";
  const row = (l: string, v: string, b = false) => `<tr${b ? ' class="b"' : ""}><td>${esc(l)}</td><td class="r">${esc(v)}</td></tr>`;
  w.document.write(`<!doctype html><html><head><title>Receipt</title><style>
    body{font:13px/1.35 ui-monospace,Menlo,Consolas,monospace;width:72mm;margin:0 auto;padding:4mm 0;color:#000}
    h1{font-size:16px;text-align:center;margin:0 0 2px} p{margin:0;text-align:center} table{width:100%;border-collapse:collapse;margin-top:6px}
    td{padding:1px 0;vertical-align:top} .r{text-align:right;white-space:nowrap;padding-left:8px} .b td{font-weight:700;font-size:15px;border-top:1px dashed #000;padding-top:4px}
    hr{border:0;border-top:1px dashed #000;margin:6px 0} @media print{@page{margin:0}}
    .logo{display:block;max-height:64px;max-width:60%;margin:0 auto 4px;object-fit:contain;filter:grayscale(1)}
  </style></head><body>
    ${logo}<h1>${esc(r.name)}</h1>${r.header ? `<p>${esc(r.header)}</p>` : ""}
    <p>Order slip (offline) · No. O-${o.localNo}</p><p>${esc(new Date(o.createdAt).toLocaleString())}</p>
    ${o.tableName ? `<p>Table ${esc(o.tableName)}</p>` : "<p>Takeaway</p>"}<hr>
    <table>${o.lines.map((l) => row(`${l.quantity} x ${l.name}${l.detail ? ` (${l.detail})` : ""}`, fmt(l.unit * l.quantity))).join("")}</table><hr>
    <table>${row("Subtotal", fmt(bill.subtotal))}${bill.service ? row("Service charge", fmt(bill.service)) : ""}${bill.taxes.map((t) => row(`${t.name} ${t.rateBp / 100}%`, fmt(t.amount))).join("")}${bill.rounding ? row("Rounding", fmt(bill.rounding)) : ""}${row("Total", fmt(bill.total), true)}
    ${o.payments.map((p) => row(`Paid ${p.method}`, fmt(p.amount))).join("")}</table><hr>
    <p>The tax invoice number is issued when this device is back online.</p>${r.footer ? `<p>${esc(r.footer)}</p>` : ""}
    <script>window.onload=()=>{window.print();setTimeout(()=>window.close(),300)}</script></body></html>`);
  w.document.close();
}
