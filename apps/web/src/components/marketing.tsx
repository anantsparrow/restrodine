import type { ReactNode } from "react";

/* Product pictures drawn in HTML, so they stay sharp, match the real app and never go stale like screenshots. */

export function BrowserFrame({ children, url = "app.restrodine.com", className = "" }: { children: ReactNode; url?: string; className?: string }) {
  return (
    <div className={`overflow-hidden rounded-xl bg-bg shadow-[0_24px_60px_-24px_rgb(20_23_31/0.35),0_0_0_1px_rgb(20_23_31/0.08)] ${className}`}>
      <div className="flex h-9 items-center gap-2 border-b border-line bg-subtle px-3">
        <span className="flex gap-1.5" aria-hidden="true">{[0, 1, 2].map((i) => <span key={i} className="size-2.5 rounded-full bg-line-strong" />)}</span>
        <span className="mx-auto rounded-md bg-bg px-3 py-0.5 text-[11px] text-muted ring-1 ring-line">{url}</span>
        <span className="w-10" />
      </div>
      {children}
    </div>
  );
}

export function PhoneFrame({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div className={`rounded-[34px] bg-[#14171f] p-[7px] shadow-[0_30px_60px_-20px_rgb(20_23_31/0.5)] ${className}`}>
      <div className="relative overflow-hidden rounded-[28px] bg-bg">
        <div className="absolute top-2 left-1/2 z-10 h-[18px] w-20 -translate-x-1/2 rounded-full bg-[#14171f]" aria-hidden="true" />
        {children}
      </div>
    </div>
  );
}

const Veg = () => <span className="inline-flex size-[11px] shrink-0 items-center justify-center rounded-[2px] border-[1.5px] border-[#1a8a3a]"><span className="size-[5px] rounded-full bg-[#1a8a3a]" /></span>;
const NonVeg = () => <span className="inline-flex size-[11px] shrink-0 items-center justify-center rounded-[2px] border-[1.5px] border-[#b3261e]"><svg viewBox="0 0 10 10" className="size-[6px]"><path d="M5 1 9.2 8.6H.8Z" fill="#b3261e" /></svg></span>;

/** The guest's phone: a menu with the table chip, items and the cart bar. */
export function GuestMenuShot() {
  const items: [string, string, string, boolean][] = [
    ["Masala dosa", "Crisp rice crepe, potato masala", "₹140", true],
    ["Chicken 65", "Curry leaves, green chilli", "₹260", false],
    ["Paneer tikka", "Charred in the tandoor", "₹240", true],
    ["Filter coffee", "Small or large", "₹40", true],
  ];
  return (
    <div className="w-[248px] text-left">
      <div className="h-[86px] bg-[linear-gradient(135deg,#b4532a,#7c3a1d)]" />
      <div className="px-4 pt-3">
        <div className="flex items-center justify-between">
          <p className="text-[15px] font-semibold text-heading">Spice Route Cafe</p>
          <span className="rounded-full bg-[#b4532a1a] px-2 py-0.5 text-[10px] font-semibold text-[#b4532a]">Table 4</span>
        </div>
        <div className="mt-2.5 flex gap-1.5 text-[10px]">
          {["Starters", "Mains", "Drinks"].map((c, i) => <span key={c} className={`rounded-full px-2 py-1 font-medium ${i === 0 ? "bg-[#b4532a] text-white" : "text-muted"}`}>{c}</span>)}
        </div>
      </div>
      <ul className="divide-y divide-line px-4 pb-16">
        {items.map(([n, d, p, v]) => (
          <li key={n} className="flex items-center gap-3 py-2.5">
            <div className="min-w-0 flex-1">
              {v ? <Veg /> : <NonVeg />}
              <p className="mt-0.5 text-[12px] font-semibold text-heading">{n}</p>
              <p className="text-[11px] text-heading">{p}</p>
              <p className="truncate text-[10px] text-muted">{d}</p>
            </div>
            <span className="rounded-md bg-bg px-2.5 py-1 text-[10px] font-semibold text-[#b4532a] shadow-card ring-1 ring-line">{n === "Masala dosa" ? "2 added" : "Add"}</span>
          </li>
        ))}
      </ul>
      <div className="absolute inset-x-3 bottom-3 flex items-center justify-between rounded-xl bg-[#b4532a] px-3.5 py-2.5 text-white">
        <span className="text-[10px]">3 items</span><span className="text-[11px] font-semibold">View order · ₹320</span>
      </div>
    </div>
  );
}

type T = { table: string; kot: number; mins: number; lines: [number, string, string?][]; note?: string };
const TICKETS: T[] = [
  { table: "T4", kot: 31, mins: 2, lines: [[2, "Masala dosa", "+ Ghee"], [1, "Filter coffee", "Large"]] },
  { table: "T9", kot: 29, mins: 12, lines: [[1, "Paneer tikka"], [2, "Butter naan"], [1, "Lime soda"]], note: "No onion on the tikka" },
  { table: "Takeaway", kot: 27, mins: 21, lines: [[3, "Veg biryani"], [3, "Raita"]] },
];

/** Kitchen display: tickets that change colour as they wait. */
export function KitchenShot({ compact = false }: { compact?: boolean }) {
  return (
    <div className="grid grid-cols-3 gap-2.5 bg-app p-3 text-left">
      {TICKETS.map((t) => {
        const tone = t.mins >= 20 ? "bg-bad" : t.mins >= 10 ? "bg-warn" : "bg-heading";
        return (
          <div key={t.kot} className="overflow-hidden rounded-lg bg-bg shadow-card ring-1 ring-line">
            <div className={`flex items-center justify-between px-2.5 py-1.5 text-white ${tone}`}>
              <div><p className="text-[12px] font-semibold">{t.table}</p><p className="text-[9px] opacity-80">KOT {t.kot}</p></div>
              <p className="text-[12px] font-semibold tabular-nums">{t.mins}<span className="text-[9px] font-normal"> min</span></p>
            </div>
            {t.note && !compact && <p className="bg-warn-soft px-2.5 py-1 text-[9px] font-medium text-warn">{t.note}</p>}
            <ul className="divide-y divide-line">
              {t.lines.map(([q, n, m], i) => (
                <li key={i} className={`flex gap-2 px-2.5 py-1.5 ${i === 0 && t.mins >= 10 ? "text-faint line-through" : ""}`}>
                  <span className="text-[11px] font-semibold text-heading">{q}</span>
                  <span className="min-w-0"><span className="block text-[11px] text-heading">{n}</span>{m && <span className="block text-[9px] text-muted">{m}</span>}</span>
                </li>
              ))}
            </ul>
            <div className="flex gap-1.5 p-2"><span className="flex-1 rounded bg-brand py-1 text-center text-[10px] font-medium text-white">Ready</span></div>
          </div>
        );
      })}
    </div>
  );
}

/** The POS: floor on the left, a ticket on the right. */
export function PosShot() {
  const tables: [string, string | null, string?][] = [["T1", "₹1,240", "38 min"], ["T2", null], ["T3", "₹560", "12 min"], ["T4", "₹320", "4 min"], ["T5", null], ["T6", "₹2,180", "51 min"], ["T7", null], ["T8", null], ["T9", "₹880", "22 min"]];
  return (
    <div className="flex text-left">
      <div className="hidden w-[150px] shrink-0 border-r border-line bg-bg p-3 sm:block">
        <div className="mb-3 flex items-center gap-2"><span className="size-5 rounded-md bg-brand" /><span className="text-[11px] font-semibold text-heading">Spice Route</span></div>
        {["POS", "Orders", "Kitchen", "Tables", "Menu", "Reports"].map((n, i) => (
          <p key={n} className={`mb-0.5 rounded-md px-2 py-1.5 text-[11px] ${i === 0 ? "bg-brand-soft font-medium text-brand" : "text-muted"}`}>{n}</p>
        ))}
      </div>
      <div className="min-w-0 flex-1 bg-app p-4">
        <p className="text-[15px] font-semibold text-heading">Floor</p>
        <p className="mb-3 text-[10px] text-muted">5 of 9 tables seated · 2 takeaway open</p>
        <div className="grid grid-cols-3 gap-2">
          {tables.map(([n, amt, t]) => (
            <div key={n} className={`flex h-[74px] flex-col rounded-lg p-2 ring-1 ${amt ? "bg-brand-soft ring-brand/40" : "bg-bg ring-line"} ${n === "T4" ? "ring-2 ring-brand" : ""}`}>
              <span className="text-[12px] font-semibold text-heading">{n}</span>
              {amt ? <span className="mt-auto"><span className="block text-[11px] font-semibold text-heading">{amt}</span><span className="block text-[9px] text-muted">{t}</span></span> : <span className="mt-auto text-[9px] text-faint">free</span>}
            </div>
          ))}
        </div>
      </div>
      <div className="hidden w-[190px] shrink-0 border-l border-line bg-bg sm:block">
        <div className="border-b border-line px-3 py-2.5"><p className="text-[13px] font-semibold text-heading">Table T4</p><p className="text-[10px] text-muted">#42 · 4 min</p></div>
        <div className="px-3 py-2">
          <p className="mb-1 text-[9px] font-medium text-muted">KOT 31 · Cooking</p>
          {[["2×", "Masala dosa", "₹280"], ["1×", "Filter coffee", "₹40"]].map(([q, n, p]) => (
            <p key={n} className="flex gap-2 py-0.5 text-[11px]"><span className="font-semibold">{q}</span><span className="flex-1 text-heading">{n}</span><span>{p}</span></p>
          ))}
          <p className="mt-2 mb-1 text-[9px] font-medium text-brand">Adding</p>
          <p className="flex gap-2 py-0.5 text-[11px]"><span className="font-semibold">1×</span><span className="flex-1 text-heading">Gulab jamun</span><span>₹90</span></p>
        </div>
        <div className="mt-6 border-t border-line p-3">
          <p className="mb-2 flex justify-between text-[11px]"><span className="text-muted">Total</span><span className="text-[14px] font-semibold text-heading">₹410</span></p>
          <p className="rounded-md bg-brand py-1.5 text-center text-[10px] font-medium text-white">Send to kitchen · ₹90</p>
        </div>
      </div>
    </div>
  );
}

/** A day's sales by hour, plus the end-of-day close. */
export function ReportShot() {
  const bars = [8, 14, 22, 18, 10, 6, 9, 16, 28, 34, 30, 19];
  const hours = ["8", "9", "10", "11", "12", "1", "2", "3", "7", "8", "9", "10"];
  return (
    <div className="grid gap-3 bg-app p-4 sm:grid-cols-[1fr_190px] text-left">
      <div className="rounded-lg bg-bg p-3.5 shadow-card ring-1 ring-line">
        <div className="flex items-end justify-between">
          <div><p className="text-[10px] text-muted">Sales today</p><p className="text-[20px] font-semibold text-heading">₹48,920</p></div>
          <p className="text-[10px] font-medium text-ok">+12% vs last Friday</p>
        </div>
        <div className="mt-3 flex h-[92px] items-end gap-1.5">
          {bars.map((b, i) => <div key={i} className="flex-1 rounded-t-[3px] bg-brand" style={{ height: `${(b / 34) * 100}%`, opacity: i === 9 ? 1 : 0.55 }} />)}
        </div>
        <div className="mt-1 flex gap-1.5 text-[8px] text-faint">{hours.map((h, i) => <span key={i} className="flex-1 text-center">{h}</span>)}</div>
        <div className="mt-3 grid grid-cols-3 gap-2 border-t border-line pt-2.5 text-[10px]">
          {[["Orders", "164"], ["Avg. bill", "₹298"], ["Top item", "Dosa"]].map(([k, v]) => <div key={k}><p className="text-muted">{k}</p><p className="font-semibold text-heading">{v}</p></div>)}
        </div>
      </div>
      <div className="rounded-lg bg-bg p-3 font-mono text-[10px] text-heading shadow-card ring-1 ring-line">
        <p className="text-center font-bold">Z REPORT</p>
        <p className="text-center text-[9px] text-muted">Fri 4 Dec · Main</p>
        <div className="my-2 border-t border-dashed border-line-strong" />
        {[["Cash", "18,400"], ["Card", "12,260"], ["UPI", "16,810"], ["Online", "1,450"]].map(([k, v]) => <p key={k} className="flex justify-between"><span>{k}</span><span>{v}</span></p>)}
        <div className="my-2 border-t border-dashed border-line-strong" />
        <p className="flex justify-between font-bold"><span>Total</span><span>48,920</span></p>
        <p className="flex justify-between"><span>GST</span><span>2,330</span></p>
        <p className="mt-2 flex justify-between text-ok"><span>Drawer</span><span>matches</span></p>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- the ticket rail (home hero) */

export interface RailTicket { where: string; kot: number; from: string; lines: [number, string, string?][]; mins: string; late?: boolean; station?: string }

const RAIL: RailTicket[] = [
  { where: "Table 11", kot: 39, from: "QR order", mins: "14:40", late: true, lines: [[3, "Idli"], [1, "Medu vada"], [2, "Filter coffee", "one no sugar"]] },
  { where: "Table 6", kot: 41, from: "Waiter, Asha", mins: "06:12", lines: [[2, "Masala dosa"], [1, "Onion uttapam", "less spicy"]] },
  { where: "Takeaway", kot: 42, from: "Counter, Priya", mins: "04:55", lines: [[1, "Paneer tikka roll"], [2, "Mango lassi"]] },
  { where: "Table 2", kot: 43, from: "QR order", mins: "03:08", station: "Bar", lines: [[2, "Fresh lime soda", "salted"], [1, "Cold coffee"]] },
  { where: "Delivery", kot: 44, from: "Indiranagar", mins: "01:30", lines: [[1, "Veg biryani"], [1, "Raita"], [2, "Gulab jamun"]] },
  { where: "Table 4", kot: 45, from: "Waiter, Ravi", mins: "00:20", station: "Tandoor", lines: [[4, "Butter naan"], [1, "Tandoori chicken", "half"]] },
];

/** A kitchen ticket as it comes off an 80 mm printer: monospace, dashed rule, torn bottom edge. */
export function PrintedTicket({ t, className = "" }: { t: RailTicket; className?: string }) {
  return (
    <div className={`rd-paper bg-white px-3.5 pt-6 pb-5 font-mono text-[11.5px] leading-[1.45] text-[#23292a] shadow-[0_10px_24px_-12px_rgb(20_30_28/0.35),0_1px_2px_rgb(20_30_28/0.08)] ${className}`}>
      <p className="flex items-baseline justify-between">
        <span className="text-[15px] font-bold tracking-tight">{t.where}</span>
        <span className={t.late ? "font-bold text-[#b45309]" : "text-[#6b7472]"}>{t.mins}</span>
      </p>
      <p className="text-[#6b7472]">KOT {t.kot}{t.station ? `, ${t.station}` : ""}</p>
      <p className="border-b border-dashed border-[#9aa4a2] pb-1.5 text-[#6b7472]">{t.from}</p>
      <ul className="mt-2 space-y-1">
        {t.lines.map(([q, n, note]) => (
          <li key={n}>
            <p className="flex gap-2 font-semibold"><span className="w-4 shrink-0 text-right">{q}</span><span>{n}</span></p>
            {note && <p className="pl-6 text-[#6b7472]">** {note}</p>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Kitchen tickets clipped to a steel rail, the way a busy pass looks. They slide in once on load. */
export function TicketRail() {
  return (
    <div className="relative" aria-label="Kitchen tickets waiting on the rail" role="img">
      <div className="mx-auto max-w-[1160px] px-6">
        <div className="relative h-3 rounded-full bg-[linear-gradient(#e3e7e6,#b9c1bf_55%,#9aa4a2)] shadow-[inset_0_1px_0_rgb(255_255_255/0.8),0_2px_3px_rgb(20_30_28/0.18)]" />
      </div>
      <div className="-mt-1.5 overflow-x-auto pb-10 [scrollbar-width:none]">
        <ol className="mx-auto flex w-max gap-5 px-6 lg:w-auto lg:max-w-[1160px] lg:justify-between lg:gap-0">
          {RAIL.map((t, i) => (
            <li key={t.kot} className="rd-ticket relative w-[196px] shrink-0 lg:w-[172px]" style={{ ["--i" as string]: i, rotate: `${[-0.6, 0.4, -0.2, 0.7, -0.5, 0.3][i]}deg` }}>
              <span className="absolute -top-0.5 left-1/2 z-10 h-4 w-9 -translate-x-1/2 rounded-[3px] bg-[linear-gradient(#5d6866,#3c4543)] shadow-[0_1px_2px_rgb(0_0_0/0.3)]" aria-hidden="true" />
              <PrintedTicket t={t} />
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
