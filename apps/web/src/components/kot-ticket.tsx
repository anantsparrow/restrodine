import type { Kot } from "@/lib/orders";

/** How the restaurant's kitchen tickets look. Mirrors kotStyle in server/internal/api/kot_style.go. */
export interface KotStyle {
  token: "off" | "takeaway" | "all";
  header: string;
  station: boolean;
  time: boolean;
  guest: boolean;
  covers: boolean;
  sentBy: boolean;
  itemSize: "large" | "normal";
  itemCount: boolean;
  orderNote: boolean;
  restaurant: boolean;
  footer: string;
  feed: number;
}

export const DEFAULT_KOT_STYLE: KotStyle = {
  token: "off", header: "", station: true, time: true, guest: true, covers: false, sentBy: false,
  itemSize: "large", itemCount: false, orderNote: true, restaurant: true, footer: "Thank you!", feed: 2,
};

/**
 * A kitchen ticket as the thermal printer prints it, line for line (renderKOT on the server): used for the
 * browser print and as the live preview in the style editor.
 */
export function KotTicket({ kot: k, style: st, restaurant, sentBy, covers }: { kot: Kot; style: KotStyle; restaurant: string; sentBy?: string | null; covers?: number | null }) {
  const head = k.table ? `TABLE ${k.table.toUpperCase()}` : k.type === "delivery" ? "DELIVERY" : "TAKEAWAY";
  const token = st.token === "all" || (st.token === "takeaway" && !k.table);
  const count = k.items.filter((i) => !i.voided).reduce((n, i) => n + i.quantity, 0);
  return (
    <article className="w-[302px] bg-white p-3 font-mono text-[13px] leading-snug text-black ring-1 ring-line print:w-full print:p-0 print:ring-0">
      <div className="text-center">
        {st.header && <p className="font-bold">{st.header}</p>}
        {token ? (
          <div className="font-bold">
            <p>TOKEN</p>
            <p className="text-[44px] leading-none">{k.orderNumber}</p>
            <p>{head}</p>
          </div>
        ) : <p className="text-xl font-bold">{head}</p>}
        {st.station && k.station && <p className="font-bold uppercase">{k.station}</p>}
        <p>KOT {k.number} - Order #{k.orderNumber}</p>
        {st.time && <p>{new Date(k.createdAt).toLocaleString([], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })}</p>}
        {st.guest && k.customerName && <p>{k.customerName}</p>}
        {st.covers && covers ? <p>Guests: {covers}</p> : null}
        {st.sentBy && sentBy && <p>By {sentBy}</p>}
      </div>
      <div className="my-1.5 border-t-2 border-double border-black" />
      <ul className="space-y-1">
        {k.items.map((it) => it.voided ? (
          <li key={it.id} className="flex justify-between font-bold"><span>CANCEL {it.name}</span><span>x{it.quantity}</span></li>
        ) : (
          <li key={it.id}>
            <p className={`flex justify-between gap-2 font-bold ${st.itemSize === "large" ? "text-[17px] leading-tight" : ""}`}><span>{it.name}{it.variant ? ` (${it.variant})` : ""}</span><span>x{it.quantity}</span></p>
            {it.modifiers.map((m, i) => <p key={i} className="pl-3">+ {m.name}</p>)}
            {it.note && <p className="pl-3 font-bold">** {it.note}</p>}
          </li>
        ))}
      </ul>
      {st.itemCount && <p className="mt-1.5 flex justify-between border-t border-dashed border-black pt-1"><span>Items</span><span>{count}</span></p>}
      {st.orderNote && k.orderNote && <p className="mt-1.5 border-t border-dashed border-black pt-1 font-bold">NOTE: {k.orderNote}</p>}
      <div className="mt-1.5 border-t-2 border-double border-black" />
      {((st.restaurant && restaurant) || st.footer) && (
        <div className="pt-3 text-center">
          {st.restaurant && restaurant && <p className="font-bold">{restaurant}</p>}
          {st.footer && <p>{st.footer}</p>}
        </div>
      )}
      <div style={{ height: `${st.feed * 1.25}em` }} aria-hidden="true" />
    </article>
  );
}
