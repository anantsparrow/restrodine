"use client";
import { useEffect, useRef, useState } from "react";
import { can, has, useMe } from "@/components/app-shell";
import { IconExpand, IconPrint } from "@/components/icons";
import { useToast } from "@/components/toast";
import { Button, Segmented, Select, Skeleton, Switch } from "@/components/ui";
import { api, useApi } from "@/lib/client";
import { inAndroidApp } from "@/lib/offline";
import { printKot } from "@/lib/print";
import { type Kot, chime, minsSince, useLive, useNow } from "@/lib/orders";

import { StationsDialog } from "./stations";

interface KitchenData { branchId: string; branches: { id: string; name: string }[]; kots: Kot[]; stations: { id: string; name: string }[] }

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** Minutes after which a ticket turns amber, then red. */
const SLOW = 10, LATE = 20;

export default function KitchenPage() {
  const { me } = useMe();
  const [branchId, setBranchId] = useState("");
  // Each screen remembers which station it shows: the bar tablet keeps showing the bar.
  const [station, setStation] = useState<string | null>(null);
  const [setup, setSetup] = useState(false);
  const qs = new URLSearchParams({ ...(branchId ? { branchId } : {}), ...(station ? { station } : {}) }).toString();
  const { data, reload, setData } = useApi<KitchenData>(station === null ? null : `/kitchen${qs ? `?${qs}` : ""}`);
  const toast = useToast();
  const now = useNow(15_000);
  const live = useLive(() => void reload());
  const [filter, setFilter] = useState<"all" | "new" | "preparing">("all");
  const [sound, setSound] = useState(true);
  const [dark, setDark] = useState(false);
  useEffect(() => setDark(localStorage.getItem("rd_kitchen_dark") === "on"), []);
  // Dark applies to the whole page while the kitchen screen is open, and goes away when you leave it.
  useEffect(() => {
    document.documentElement.classList.toggle("theme-dark", dark);
    return () => document.documentElement.classList.remove("theme-dark");
  }, [dark]);
  const [done, setDone] = useState<Record<string, boolean>>({});
  const seen = useRef<Set<string> | null>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSound(localStorage.getItem("rd_kitchen_sound") !== "off");
    setStation(localStorage.getItem("rd_kitchen_station") ?? "");
    try { setDone(JSON.parse(localStorage.getItem("rd_kitchen_done") ?? "{}")); } catch { /* none */ }
  }, []);
  // A remembered station that was since removed falls back to every ticket, and says so.
  useEffect(() => {
    if (data && station && station !== "main" && !data.stations.some((x) => x.id === station)) {
      localStorage.removeItem("rd_kitchen_station");
      setStation("");
      toast("The station this screen showed was removed. Showing every ticket.");
    }
  }, [data, station, toast]);
  useEffect(() => {
    if (!data) return;
    const ids = new Set(data.kots.filter((k) => k.status === "new").map((k) => k.id));
    if (seen.current && [...ids].some((id) => !seen.current!.has(id)) && sound) chime();
    seen.current = new Set([...(seen.current ?? []), ...ids]);
  }, [data, sound]);

  // Chefs tick off lines as they plate them; kept on this screen only.
  function tick(lineId: string) {
    const next = { ...done, [lineId]: !done[lineId] };
    setDone(next);
    localStorage.setItem("rd_kitchen_done", JSON.stringify(Object.fromEntries(Object.entries(next).filter(([, v]) => v).slice(-300))));
  }
  async function move(k: Kot, status: Kot["status"]) {
    setData((d) => d && { ...d, kots: d.kots.map((x) => (x.id === k.id ? { ...x, status, readyAt: status === "ready" ? new Date().toISOString() : x.readyAt } : x)) });
    try {
      await api(`/kots/${k.id}/status`, { method: "POST", body: { status } });
    } catch (e) {
      toast((e as Error).message, "bad");
    }
    void reload();
  }

  function pickStation(v: string) {
    seen.current = null;
    setStation(v);
    localStorage.setItem("rd_kitchen_station", v);
  }
  const canSetup = can(me, "menu.manage") && has(me, "multi_kitchen");

  if (!data) return <div className="grid gap-4 sm:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-72" />)}</div>;
  const active = data.kots.filter((k) => k.status === "new" || k.status === "preparing");
  const shown = active.filter((k) => filter === "all" || k.status === filter);
  const ready = data.kots.filter((k) => k.status === "ready").sort((a, b) => (b.readyAt ?? "").localeCompare(a.readyAt ?? ""));
  const count = (s: string) => active.filter((k) => k.status === s).length;

  return (
    <div ref={root} className="min-h-full bg-app [&:fullscreen]:overflow-y-auto [&:fullscreen]:p-6">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="rd-page-title text-[28px] leading-tight font-semibold tracking-tight text-heading">Kitchen</h1>
          <p className="mt-1 flex items-center gap-2 text-sm text-muted">
            <span className={`size-2 rounded-full ${live === "live" ? "bg-ok" : "bg-warn"}`} aria-hidden="true" />
            {active.length ? `${count("new")} waiting · ${count("preparing")} cooking` : "All caught up"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {data.stations.length > 0 && (
            <Select aria-label="Station" value={station ?? ""} onChange={(e) => pickStation(e.target.value)} className="w-auto min-w-[150px]">
              <option value="">Every station</option>
              <option value="main">Main kitchen</option>
              {data.stations.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </Select>
          )}
          {data.branches.length > 1 && <Select aria-label="Branch" value={data.branchId} onChange={(e) => setBranchId(e.target.value)} className="w-auto">{data.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>}
          <div className="max-lg:app:w-full max-lg:app:[&>*]:flex max-lg:app:[&_button]:h-10 max-lg:app:[&_button]:flex-1"><Segmented label="Show" value={filter} onChange={setFilter} options={[{ value: "all", label: `All ${active.length}` }, { value: "new", label: `Waiting ${count("new")}` }, { value: "preparing", label: `Cooking ${count("preparing")}` }]} /></div>
          <label className="flex items-center gap-2 text-[13px] text-muted"><Switch checked={dark} onChange={(v) => { setDark(v); localStorage.setItem("rd_kitchen_dark", v ? "on" : "off"); }} label="Dark screen" />Dark</label>
          <label className="flex items-center gap-2 text-[13px] text-muted"><Switch checked={sound} onChange={(v) => { setSound(v); localStorage.setItem("rd_kitchen_sound", v ? "on" : "off"); if (v) chime(); }} label="Sound for new tickets" />Sound</label>
          {canSetup && <Button onClick={() => setSetup(true)}>Stations</Button>}
          <Button onClick={() => (document.fullscreenElement ? document.exitFullscreen() : root.current?.requestFullscreen())}><IconExpand />Full screen</Button>
        </div>
      </div>

      {shown.length === 0 ? (
        <div className="rounded-[10px] bg-bg py-20 text-center shadow-card ring-1 ring-line">
          <p className="text-base font-medium text-heading">No tickets {filter === "all" ? "right now" : "here"}</p>
          <p className="mt-1 text-sm text-muted">New tickets appear the moment an order is sent.</p>
        </div>
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(270px,1fr))] items-start gap-4">
          {shown.map((k) => {
            const age = minsSince(now, k.createdAt);
            const tone = age >= LATE ? "bg-bad text-white" : age >= SLOW ? "bg-warn text-white" : k.status === "preparing" ? "bg-brand text-brand-ink" : "bg-heading text-white";
            const live = k.items.filter((i) => !i.voided);
            const allTicked = live.length > 0 && live.every((i) => done[i.id]);
            return (
              <li key={k.id} className="overflow-hidden rounded-[10px] bg-bg shadow-card ring-1 ring-line">
                <header className={`flex items-center justify-between px-3.5 py-2.5 ${tone}`}>
                  <div>
                    <p className="text-lg leading-tight font-semibold">{k.table ?? "Takeaway"}</p>
                    <p className="text-[12px] opacity-85">KOT {k.number} · Order #{k.orderNumber}{k.customerName ? ` · ${k.customerName}` : ""}</p>
                    {k.station && !station && <p className="text-[12px] font-semibold">{k.station}</p>}
                  </div>
                  <div className="text-right">
                    <p className="text-lg leading-tight font-semibold tabular-nums">{age}<span className="text-[12px] font-normal"> min</span></p>
                    <p className="text-[12px] opacity-85">{k.status === "preparing" ? "Cooking" : "Waiting"}</p>
                  </div>
                </header>
                {k.orderNote && <p className="border-b border-line bg-warn-soft px-3.5 py-2 text-[13px] font-medium text-warn">{k.orderNote}</p>}
                <ul className="divide-y divide-line">
                  {k.items.map((it) => (
                    <li key={it.id}>
                      <button type="button" disabled={it.voided} onClick={() => tick(it.id)} className={`flex w-full gap-3 px-3.5 py-2.5 text-left ${it.voided ? "bg-bad-soft/50" : "hover:bg-subtle"}`}>
                        <span className={`text-lg leading-6 font-semibold tabular-nums ${it.voided || done[it.id] ? "text-faint" : "text-heading"}`}>{it.quantity}</span>
                        <span className={`min-w-0 flex-1 ${it.voided || done[it.id] ? "text-faint line-through" : ""}`}>
                          <span className="block text-[15px] leading-6 font-medium text-heading">{it.name}{it.variant && <span className="font-normal"> · {it.variant}</span>}</span>
                          {it.modifiers.length > 0 && <span className="block text-[13px] text-ink">{it.modifiers.map((m) => `+ ${m.name}`).join("  ")}</span>}
                          {it.note && <span className="mt-0.5 block text-[13px] font-semibold text-warn">{it.note}</span>}
                        </span>
                        {it.voided && <span className="self-center text-[12px] font-semibold text-bad no-underline">REMOVED</span>}
                      </button>
                    </li>
                  ))}
                </ul>
                <footer className="flex gap-2 border-t border-line p-2.5">
                  <a href={`/app/kots/${k.id}/print`} target="_blank" rel="noreferrer" aria-label="Print ticket" onClick={(e) => { if (!inAndroidApp()) return; e.preventDefault(); void printKot(k.id).then((m) => toast(m)).catch((er: Error) => toast(er.message, "bad")); }} className="flex h-10 w-10 items-center justify-center rounded-md text-muted ring-1 ring-line hover:bg-subtle hover:text-heading"><IconPrint /></a>
                  {k.status === "new" ? (
                    <>
                      <Button size="lg" className="flex-1" onClick={() => void move(k, "preparing")}>Start</Button>
                      <Button size="lg" variant="primary" className="flex-1" onClick={() => void move(k, "ready")}>Ready</Button>
                    </>
                  ) : (
                    <Button size="lg" variant="primary" className={`flex-1 ${allTicked ? "ring-2 ring-ok ring-offset-1" : ""}`} onClick={() => void move(k, "ready")}>Ready</Button>
                  )}
                </footer>
              </li>
            );
          })}
        </ul>
      )}

      {setup && <StationsDialog onClose={() => { setSetup(false); void reload(); }} />}

      {ready.length > 0 && (
        <section className="mt-8">
          <h2 className="mb-2 text-sm font-semibold text-heading">Ready in the last 30 minutes</h2>
          <ul className="flex flex-wrap gap-2">
            {ready.map((k) => (
              <li key={k.id} className="flex items-center gap-3 rounded-lg bg-bg py-1.5 pr-1.5 pl-3 text-sm shadow-card ring-1 ring-line">
                <span className="font-medium text-heading">{k.table ?? "Takeaway"}</span>
                <span className="text-muted">KOT {k.number} · {plural(k.items.filter((i) => !i.voided).reduce((s, i) => s + i.quantity, 0), "item")}</span>
                <Button size="sm" variant="ghost" onClick={() => void move(k, "preparing")}>Recall</Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
