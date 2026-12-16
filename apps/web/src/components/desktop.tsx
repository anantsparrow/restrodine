"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "./ui";
import { api } from "@/lib/client";

/** What Restrodine for Windows reports about its connection and its offline copy (see apps/desktop/preload.cjs). */
export interface DesktopStatus {
  version: string;
  mode: "cloud" | "edge" | "starting" | "down";
  cloudReachable: boolean;
  registered: boolean;
  ready: boolean;
  pending: number;
  failed: { kind: string; id: string; label: string; error: string }[];
  lastSyncAt: string | null;
  deviceCode: string;
  restaurantName: string;
  syncing: boolean;
  updateNeeded: boolean;
  setupNote: string;
  printError: string;
  printers: { address: string; name: string; kind: "windows" | "network" | "bluetooth" | "usb" }[];
  /** "android" in the Android app; the Windows app leaves it out. */
  platform?: string;
}

interface DesktopBridge {
  version: string;
  status(): Promise<DesktopStatus>;
  onStatus(cb: (s: DesktopStatus) => void): () => void;
  syncNow(): Promise<DesktopStatus>;
  scanPrinters(): Promise<boolean>;
}

declare global {
  interface Window { restrodineDesktop?: DesktopBridge }
}

/** True when version a is newer than b (1.2.10 > 1.2.9; 0.2.0-beta.1 < 0.2.0). */
export function newerVersion(a: string, b: string) {
  const parse = (v: string) => { const [main, pre] = v.split("-"); return { n: main.split(".").map((x) => Number(x) || 0), pre: pre ?? "" }; };
  const x = parse(a), y = parse(b);
  for (let i = 0; i < 3; i++) if ((x.n[i] ?? 0) !== (y.n[i] ?? 0)) return (x.n[i] ?? 0) > (y.n[i] ?? 0);
  if (x.pre === y.pre) return false;
  return x.pre === "" ? true : y.pre === "" ? false : x.pre > y.pre;
}

/** The newest Windows app version, checked once per page load inside the app. */
function useLatestVersion(enabled: boolean) {
  const [v, setV] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    api<{ version: string }>("/public/desktop-app").then((r) => setV(r.version), () => {});
  }, [enabled]);
  return v;
}

export const isDesktop = () => typeof window !== "undefined" && !!window.restrodineDesktop;

export function useDesktopStatus() {
  const [s, setS] = useState<DesktopStatus | null>(null);
  useEffect(() => {
    const d = window.restrodineDesktop;
    if (!d) return;
    // Only a real status: an error answer ({ error }) has none of its fields and would break the header.
    const take = (st: DesktopStatus | null) => { if (st && typeof st.mode === "string" && Array.isArray(st.failed)) setS(st); };
    d.status().then(take).catch(() => {});
    return d.onStatus(take);
  }, []);
  return s;
}

function ago(iso: string | null) {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 10) return "just now";
  if (s < 60) return `${s} seconds ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} hour${h === 1 ? "" : "s"} ago` : new Date(iso).toLocaleString();
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The connection pill in the header, with the sync panel. Renders nothing outside the Windows and Android apps. */
export function DesktopSync() {
  const s = useDesktopStatus();
  // The version check is for the Windows app; the Android app is updated separately.
  const latest = useLatestVersion(!!s && s.mode === "cloud" && s.platform !== "android");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [, tick] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const t = setInterval(() => tick((n) => n + 1), 5000);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { clearInterval(t); document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  if (!s) return null;

  const here = s.platform === "android" ? "this phone" : "this computer";
  const Here = here[0].toUpperCase() + here.slice(1);
  const offline = s.mode === "edge" || s.mode === "down";
  const sending = !offline && s.pending > 0;
  const preparing = s.registered && !s.ready;
  const tone = s.updateNeeded || s.failed.length > 0 ? "bg-bad" : offline || !s.registered ? "bg-warn" : sending || s.syncing || preparing ? "bg-brand" : "bg-ok";
  const label = offline
    ? s.pending > 0 ? `Offline · ${plural(s.pending, "change", "changes")} to send` : "Offline"
    : sending ? `Sending ${s.pending}…` : preparing ? "Getting ready for offline…" : s.syncing ? "Syncing…" : s.registered ? "Online · ready offline" : "Offline not set up";

  // The Android phone header is narrow: a short word with the dot, the rest in the panel it opens.
  const short = s.updateNeeded || s.failed.length > 0 ? "Check" : offline ? (s.pending > 0 ? `Offline · ${s.pending}` : "Offline") : sending ? "Sending" : s.syncing ? "Syncing" : preparing ? "Getting ready" : s.registered ? "Online" : "Online only";

  let summary: string;
  if (s.mode === "down") summary = `No internet, and ${here} has no offline copy yet. Connect once and sign in to set it up.`;
  else if (offline) summary = "Working offline. Bills, kitchen tickets and the cash register work as usual and go online when the internet is back. Menu, staff and settings can be viewed but not changed.";
  else if (!s.registered) summary = s.setupNote || `${Here} works online only for now. It sets itself up for offline billing a few seconds after the owner or a manager signs in here.`;
  else if (preparing) summary = `Downloading the menu, tables, staff and recent orders to ${here}. Billing works online meanwhile; offline billing is ready when this finishes.`;
  else if (sending) summary = "The internet is back. Sending the work done offline; screens switch back to online when it's done.";
  else summary = `Online. ${Here} keeps a copy of the restaurant, so billing carries on if the internet drops.`;

  async function sync() {
    setBusy(true);
    try { await window.restrodineDesktop?.syncNow(); } finally { setBusy(false); }
  }

  return (
    <div ref={box} className="relative">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} title="Connection and sync"
        className="inline-flex h-8 items-center gap-2 rounded-md px-2.5 text-[13px] font-medium text-heading ring-1 ring-inset ring-line hover:bg-subtle max-lg:app:h-10 max-lg:app:rounded-full max-lg:app:px-3.5">
        <span className={`h-2 w-2 rounded-full ${tone}`} aria-hidden="true" />
        <span className="max-lg:app:hidden">{label}</span>
        <span className="hidden max-lg:app:inline">{short}</span>
      </button>
      {open && (
        <div className="absolute right-0 top-full z-50 mt-1.5 w-[340px] max-w-[calc(100vw-24px)] rounded-lg bg-bg p-4 text-sm shadow-pop" role="dialog" aria-label="Connection and sync">
          <p className="text-ink">{summary}</p>
          {latest && newerVersion(latest, s.version) && !s.updateNeeded && (
            <p className="mt-2 text-[13px] text-ink">Version {latest} of this app is out. <Link href="/app/apps" className="font-medium text-brand hover:underline" onClick={() => setOpen(false)}>Get it</Link></p>
          )}
          {s.updateNeeded && <p className="mt-2 text-bad">Restrodine was updated online. <Link href="/app/apps" className="font-medium underline" onClick={() => setOpen(false)}>Install the new version</Link> of this app to keep syncing. Nothing made offline is lost.</p>}
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px]">
            {s.registered && <><dt className="text-muted">{Here}</dt><dd className="text-heading">{s.deviceCode}{s.restaurantName ? ` · ${s.restaurantName}` : ""}</dd></>}
            {s.registered && <><dt className="text-muted">Last synced</dt><dd className="text-heading">{ago(s.lastSyncAt)}</dd></>}
            {s.registered && <><dt className="text-muted">Waiting to send</dt><dd className="text-heading">{s.pending === 0 ? "Nothing" : plural(s.pending, "change", "changes")}</dd></>}
            {s.registered && <><dt className="text-muted">Printing</dt><dd className={s.printError ? "text-bad" : "text-heading"}>{s.printError || `Ready on ${here}`}</dd></>}
            <dt className="text-muted">App version</dt><dd className="text-heading">{s.version}</dd>
          </dl>
          {s.failed.length > 0 && (
            <div className="mt-3 rounded-md bg-bad-soft px-3 py-2 text-[13px] text-bad">
              <p className="font-medium">Couldn&apos;t send {plural(s.failed.length, "item", "items")}. They stay on {here} and are tried again.</p>
              <ul className="mt-1 space-y-1">
                {s.failed.map((f) => <li key={f.kind + f.id}><span className="font-medium">{f.label}:</span> {f.error}</li>)}
              </ul>
            </div>
          )}
          {s.registered && (
            <div className="mt-4 flex justify-end">
              <Button size="sm" onClick={sync} busy={busy || s.syncing} disabled={!s.cloudReachable}>{s.cloudReachable ? "Sync now" : "Sync when online"}</Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
