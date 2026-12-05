"use client";
import { type KeyboardEvent, type ReactNode, useRef, useState } from "react";
import { PhoneFrame, PrintedTicket } from "./marketing";
import { QR } from "./qr";

/*
 * One order followed through a Friday night: Table 6, two masala dosas and a large filter coffee.
 * Every screen shows the same order and the same amounts (₹340 + 5% GST = ₹357).
 */

const Row = ({ k, v, strong, tone }: { k: ReactNode; v: ReactNode; strong?: boolean; tone?: string }) => (
  <p className={`flex justify-between gap-4 py-[3px] ${strong ? "font-semibold text-heading" : "text-ink"}`}><span>{k}</span><span className={`tabular-nums ${tone ?? ""}`}>{v}</span></p>
);

function GuestOrder() {
  return (
    <PhoneFrame className="w-[250px]">
      <div className="px-4 pt-9 pb-4 text-[12px]">
        <p className="text-[15px] font-semibold text-heading">Spice Route Café</p>
        <p className="mt-0.5 inline-flex rounded-md bg-brand-soft px-1.5 py-0.5 text-[11px] font-medium text-brand">Table 6</p>
        <p className="mt-4 mb-1.5 text-[11px] font-medium text-muted">Your order</p>
        <div className="divide-y divide-line">
          <div className="flex justify-between py-2"><span><span className="font-semibold">2</span>  Masala dosa</span><span className="tabular-nums">₹280</span></div>
          <div className="py-2">
            <div className="flex justify-between"><span><span className="font-semibold">1</span>  Filter coffee, large</span><span className="tabular-nums">₹60</span></div>
            <p className="mt-0.5 text-[11px] text-muted">Note: no sugar</p>
          </div>
        </div>
        <div className="mt-3 space-y-0.5 border-t border-line pt-2 text-[11px] text-muted">
          <Row k="Items" v="₹340.00" />
          <Row k="GST 5%" v="₹17.00" />
        </div>
        <p className="mt-4 rounded-xl bg-brand py-2.5 text-center text-[13px] font-medium text-white">Place order  ₹357</p>
      </div>
    </PhoneFrame>
  );
}

function SplitTickets() {
  return (
    <div className="flex flex-wrap items-start justify-center gap-6">
      <PrintedTicket className="w-[200px] -rotate-1" t={{ where: "Table 6", kot: 41, station: "Main kitchen", from: "QR order", mins: "7:42 pm", lines: [[2, "Masala dosa"]] }} />
      <PrintedTicket className="mt-6 w-[200px] rotate-1" t={{ where: "Table 6", kot: 42, station: "Bar", from: "QR order", mins: "7:42 pm", lines: [[1, "Filter coffee", "large, no sugar"]] }} />
    </div>
  );
}

function KitchenCard({ table, kot, mins, items, tone }: { table: string; kot: number; mins: number; items: [number, string][]; tone: string }) {
  return (
    <div className="w-[220px] overflow-hidden rounded-[10px] bg-bg shadow-card ring-1 ring-line">
      <div className={`flex items-center justify-between px-3.5 py-2.5 text-white ${tone}`}>
        <div><p className="text-[16px] leading-tight font-semibold">{table}</p><p className="text-[11px] opacity-85">KOT {kot}</p></div>
        <p className="text-right text-[16px] leading-tight font-semibold tabular-nums">{mins}<span className="text-[11px] font-normal"> min</span></p>
      </div>
      <ul className="divide-y divide-line text-[13px]">
        {items.map(([q, n]) => <li key={n} className="flex gap-3 px-3.5 py-2"><span className="font-semibold tabular-nums">{q}</span><span className="font-medium text-heading">{n}</span></li>)}
      </ul>
      <div className="flex gap-2 border-t border-line p-2.5 text-[12px] font-medium">
        <span className="flex-1 rounded-md py-1.5 text-center ring-1 ring-line-strong">Start</span>
        <span className="flex-1 rounded-md bg-brand py-1.5 text-center text-white">Ready</span>
      </div>
    </div>
  );
}

function SlowTicket() {
  return (
    <div className="flex flex-wrap items-start justify-center gap-5">
      <KitchenCard table="Table 6" kot={41} mins={14} items={[[2, "Masala dosa"]]} tone="bg-[#b45309]" />
      <KitchenCard table="Table 9" kot={47} mins={3} items={[[1, "Rava dosa"], [2, "Medu vada"]]} tone="bg-heading" />
    </div>
  );
}

function GuestScreen() {
  return (
    <div className="flex w-full max-w-[470px] gap-6 rounded-xl bg-bg p-6 shadow-card ring-1 ring-line">
      <div className="min-w-0 flex-1 text-[12.5px]">
        <p className="text-[15px] font-semibold text-heading">Spice Route Café</p>
        <p className="text-[11px] text-muted">Table 6, bill 26-27/00184</p>
        <div className="mt-3 border-t border-line pt-2">
          <Row k="2 Masala dosa" v="₹280.00" />
          <Row k="1 Filter coffee, large" v="₹60.00" />
        </div>
        <div className="mt-1 border-t border-line pt-1.5 text-[11.5px] text-muted">
          <Row k="CGST 2.5%" v="₹8.50" />
          <Row k="SGST 2.5%" v="₹8.50" />
        </div>
        <div className="mt-1 border-t border-line pt-1.5 text-[14px]"><Row k="To pay" v="₹357.00" strong /></div>
      </div>
      <div className="flex shrink-0 flex-col items-center justify-center">
        <QR text="upi://pay?pa=spiceroute@upi&pn=Spice%20Route%20Cafe&am=357.00&cu=INR&tn=Bill%2026-27%2F00184" size={112} />
        <p className="mt-2 text-[11px] text-muted">Scan with any UPI app</p>
      </div>
    </div>
  );
}

function ShiftClose() {
  return (
    <div className="w-full max-w-[420px] rounded-xl bg-bg p-6 text-[12.5px] shadow-card ring-1 ring-line">
      <p className="text-[15px] font-semibold text-heading">Shift close, Z 41</p>
      <p className="text-[11px] text-muted">Counter 1, opened 11:02 am by Ravi, closed 11:52 pm by Asha</p>
      <div className="mt-3 border-t border-line pt-2">
        <Row k="Opening float" v="₹2,000" />
        <Row k="Cash taken" v="₹16,450" />
        <Row k="Cash expected" v="₹18,450" strong />
        <Row k="Cash counted" v="₹18,410" />
        <Row k="Short" v="₹40" tone="font-semibold text-bad" />
      </div>
      <div className="mt-2 border-t border-line pt-2">
        <Row k="Card" v="₹22,300" />
        <Row k="UPI" v="₹31,940" />
        <Row k="Refunds (1, by Asha)" v="₹180" />
        <Row k="Items removed after ordering (3)" v="₹410" />
      </div>
    </div>
  );
}

function NextMorning() {
  const tiles: [string, string, ReactNode][] = [
    ["Sales on Friday", "₹74,690", <span key="s" className="text-ok">+12.4% on last Friday</span>],
    ["Food cost", "28.6%", "of sales before tax"],
    ["Masala dosa", "₹38.20", "ingredients per plate"],
    ["Milk", "4 l left", <span key="m" className="text-warn">reorder at 5 l</span>],
  ];
  return (
    <div className="grid w-full max-w-[460px] grid-cols-2 gap-3">
      {tiles.map(([k, v, sub]) => (
        <div key={k} className="rounded-[10px] bg-bg p-4 shadow-card ring-1 ring-line">
          <p className="text-[12px] text-muted">{k}</p>
          <p className="mt-1 text-[22px] font-semibold tracking-[-0.02em] text-heading tabular-nums">{v}</p>
          <p className="mt-0.5 text-[12px] text-muted">{sub}</p>
        </div>
      ))}
    </div>
  );
}

const MOMENTS: { time: string; title: string; body: string; screen: () => ReactNode }[] = [
  { time: "7:42 pm", title: "Table 6 orders from the QR code", body: "No app to install and no waiter writing it down. The code tells us the table, and the note about sugar goes with the coffee.", screen: GuestOrder },
  { time: "7:42 pm", title: "The kitchen and the bar each get a ticket", body: "Dosas print in the main kitchen and the coffee goes to the bar, because that is where each one is made.", screen: SplitTickets },
  { time: "7:56 pm", title: "The dosa ticket turns amber", body: "Tickets count up from the moment they arrive. At ten minutes they turn amber, at twenty red, so a slow table is noticed before it complains.", screen: SlowTicket },
  { time: "8:31 pm", title: "The bill is paid by UPI", body: "The screen facing the guest shows the bill, the GST split and a UPI code for exactly ₹357.", screen: GuestScreen },
  { time: "11:52 pm", title: "The drawer is counted", body: "The close shows what should be in the drawer, what was counted, and every refund and removed item with a name against it.", screen: ShiftClose },
  { time: "Next morning", title: "You see how Friday went", body: "Sales against last Friday, what each plate costs to make, and the stock that needs ordering.", screen: NextMorning },
];

/** Pick a moment on the left; the right shows the screen as it looked then. */
export function Evening() {
  const [at, setAt] = useState(0);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  function onKey(e: KeyboardEvent) {
    const d = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const n = (at + d + MOMENTS.length) % MOMENTS.length;
    setAt(n);
    tabs.current[n]?.focus();
  }
  const Screen = MOMENTS[at].screen;
  return (
    <div className="mt-12 grid gap-8 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] lg:gap-12">
      <div role="tablist" aria-orientation="vertical" aria-label="Moments in the evening" onKeyDown={onKey} className="self-start border-l border-line">
        {MOMENTS.map((m, i) => {
          const on = i === at;
          return (
            <button key={m.title} ref={(el) => { tabs.current[i] = el; }} role="tab" id={`moment-${i}`} aria-selected={on} aria-controls="moment-panel" tabIndex={on ? 0 : -1}
              onClick={() => setAt(i)}
              className={`-ml-px block w-full border-l-2 py-3.5 pr-2 pl-5 text-left transition-colors ${on ? "border-brand" : "border-transparent hover:border-line-strong"}`}>
              <span className="flex items-baseline gap-4">
                <span className={`w-[76px] shrink-0 text-[13px] tabular-nums sm:w-[92px] ${on ? "font-medium text-brand" : "text-muted"}`}>{m.time}</span>
                <span className={`text-[16px] ${on ? "font-semibold text-heading" : "text-ink"}`}>{m.title}</span>
              </span>
              {on && <span className="mt-1.5 block pl-[108px] text-[15px] leading-relaxed text-muted max-sm:pl-0">{m.body}</span>}
            </button>
          );
        })}
      </div>
      <div id="moment-panel" role="tabpanel" aria-labelledby={`moment-${at}`} className="flex min-h-[440px] items-center justify-center overflow-hidden rounded-2xl bg-[#eef1f0] px-6 py-10 max-lg:order-first max-sm:min-h-[400px]">
        <div key={at} className="rd-fade flex w-full justify-center"><Screen /></div>
      </div>
    </div>
  );
}
