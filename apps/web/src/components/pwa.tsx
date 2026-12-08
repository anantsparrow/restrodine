"use client";
import { useEffect, useState } from "react";

interface InstallEvent extends Event { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }

/**
 * Registers the service worker (production only: in development it would serve stale code). Not inside
 * Restrodine for Windows: the app serves its own pages and keeps its own offline copy, and a cached page
 * would outlive an app update.
 */
export function useServiceWorker() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    if (window.restrodineDesktop) {
      void navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => void r.unregister()));
      return;
    }
    if (process.env.NODE_ENV !== "production") return;
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }, []);
}

/**
 * On sign-out: clears the saved pages, account and menu, so the next person on this device starts clean.
 * Orders still waiting to send (rd_outbox_v1) are kept: they are money taken and must still reach the server.
 */
export function forgetDevice() {
  navigator.serviceWorker?.controller?.postMessage("signed-out");
  try {
    localStorage.removeItem("rd_me");
    for (const k of Object.keys(localStorage)) if (k.startsWith("rd_pos_cache:")) localStorage.removeItem(k);
  } catch {}
}

/** "Install app" in the header, shown only when the browser offers to install. */
export function InstallButton() {
  useServiceWorker();
  const [evt, setEvt] = useState<InstallEvent | null>(null);
  useEffect(() => {
    const on = (e: Event) => { e.preventDefault(); setEvt(e as InstallEvent); };
    const done = () => setEvt(null);
    window.addEventListener("beforeinstallprompt", on);
    window.addEventListener("appinstalled", done);
    return () => { window.removeEventListener("beforeinstallprompt", on); window.removeEventListener("appinstalled", done); };
  }, []);
  if (!evt || window.restrodineDesktop) return null;
  return (
    <button type="button" onClick={() => void evt.prompt().then(() => setEvt(null))} title="Open Restrodine in its own window, with a desktop or home-screen icon, and use the POS offline"
      className="hidden h-8 items-center rounded-md px-2.5 text-[13px] font-medium text-heading ring-1 ring-inset ring-line hover:bg-subtle sm:inline-flex">
      Install app
    </button>
  );
}
