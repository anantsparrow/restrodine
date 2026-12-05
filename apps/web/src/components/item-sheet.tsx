"use client";
import { useState } from "react";
import { AccentButton, Sheet, Stepper } from "./guest";
import { DietMark } from "./menu-bits";
import { money } from "@/lib/format";
import type { CartLine } from "@/lib/guest";
import { ALLERGEN_LABEL, type Group, type MenuItem, groupRule } from "@/lib/menu";

/** One dish: size, add-ons and a note for the kitchen. Used by the QR menu and the kiosk. */
export function ItemSheet({ item, groups, currency, accent, ink, canOrder, onClose, onAdd }: { item: MenuItem; groups: Group[]; currency: string; accent: string; ink: string; canOrder: boolean; onClose: () => void; onAdd: (l: Omit<CartLine, "key">) => void }) {
  const myGroups = item.groupIds.map((id) => groups.find((g) => g.id === id)).filter((g): g is Group => !!g && g.options.length > 0);
  const [variant, setVariant] = useState(item.variants[0]?.id ?? "");
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [qty, setQty] = useState(1);
  const [note, setNote] = useState("");
  const [tried, setTried] = useState(false);
  const v = item.variants.find((x) => x.id === variant);
  const base = v ? v.price : item.price;
  const opts = myGroups.flatMap((g) => g.options.filter((o) => picked[g.id]?.includes(o.id)));
  const unit = base + opts.reduce((s, o) => s + o.price, 0);
  const missing = myGroups.filter((g) => (picked[g.id]?.length ?? 0) < g.min);

  function toggle(g: Group, id: string) {
    const cur = picked[g.id] ?? [];
    if (g.max === 1) return setPicked({ ...picked, [g.id]: cur[0] === id && g.min === 0 ? [] : [id] });
    if (cur.includes(id)) return setPicked({ ...picked, [g.id]: cur.filter((x) => x !== id) });
    if (cur.length >= g.max) return;
    setPicked({ ...picked, [g.id]: [...cur, id] });
  }
  function add() {
    setTried(true);
    if (missing.length) {
      document.getElementById(`grp-${missing[0].id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    onAdd({ itemId: item.id, variantId: variant, options: opts.map((o) => o.id), quantity: qty, note, name: item.name, detail: [v?.name, ...opts.map((o) => o.name)].filter(Boolean).join(", "), unit });
  }

  return (
    <Sheet open onClose={onClose} footer={canOrder ? (
      <div className="flex items-center gap-3">
        <Stepper value={qty} onChange={setQty} min={1} label="Quantity" />
        <AccentButton accent={accent} ink={ink} className="flex-1" onClick={add}>Add · {money(unit * qty, currency)}</AccentButton>
      </div>
    ) : undefined}>
      {item.imageUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={item.imageUrl} alt="" className="aspect-[16/10] w-full object-cover" />
      )}
      <div className="relative px-5 pt-5 pb-6">
        <button type="button" onClick={onClose} aria-label="Close" className={`absolute right-4 flex size-9 items-center justify-center rounded-full bg-bg text-xl text-heading shadow-card ring-1 ring-line ${item.imageUrl ? "-top-12" : "top-4"}`}>×</button>
        <DietMark diet={item.diet} />
        <h2 className="mt-1.5 pr-10 text-xl font-semibold text-heading">{item.name}</h2>
        <p className="mt-1 text-[15px] text-heading tabular-nums">{money(base, currency)}</p>
        {item.description && <p className="mt-2 text-sm text-muted">{item.description}</p>}
        {item.allergens.length > 0 && <p className="mt-3 text-[13px] text-ink"><span className="font-medium">Contains:</span> {item.allergens.map((a) => ALLERGEN_LABEL[a] ?? a).join(", ")}</p>}

        {item.variants.length > 0 && (
          <fieldset className="mt-6">
            <legend className="flex w-full items-center justify-between"><span className="text-[15px] font-semibold text-heading">Size</span><span className="text-[12px] text-muted">Pick 1</span></legend>
            <div className="mt-2 divide-y divide-line">
              {item.variants.map((x) => (
                <label key={x.id} className="flex cursor-pointer items-center gap-3 py-3">
                  <input type="radio" name="variant" checked={variant === x.id} onChange={() => setVariant(x.id)} className="size-[18px]" style={{ accentColor: accent }} />
                  <span className="flex-1 text-[15px] text-heading">{x.name}</span>
                  <span className="text-sm text-muted tabular-nums">{money(x.price, currency)}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}

        {myGroups.map((g) => {
          const cur = picked[g.id] ?? [];
          const bad = tried && cur.length < g.min;
          return (
            <fieldset key={g.id} id={`grp-${g.id}`} className="mt-6">
              <legend className="flex w-full items-center justify-between">
                <span className="text-[15px] font-semibold text-heading">{g.name}</span>
                <span className={`rounded px-1.5 py-0.5 text-[12px] ${bad ? "bg-bad-soft font-medium text-bad" : g.min ? "bg-subtle text-ink" : "text-muted"}`}>{g.min ? "Required · " : ""}{groupRule(g)}</span>
              </legend>
              <div className="mt-2 divide-y divide-line">
                {g.options.map((o) => {
                  const on = cur.includes(o.id);
                  const full = !on && g.max > 1 && cur.length >= g.max;
                  return (
                    <label key={o.id} className={`flex items-center gap-3 py-3 ${o.isAvailable && !full ? "cursor-pointer" : "opacity-50"}`}>
                      <input type={g.max === 1 ? "radio" : "checkbox"} name={`g-${g.id}`} checked={on} disabled={!o.isAvailable || full} onChange={() => toggle(g, o.id)} onClick={() => g.max === 1 && on && g.min === 0 && toggle(g, o.id)} className="size-[18px]" style={{ accentColor: accent }} />
                      <span className="flex-1 text-[15px] text-heading">{o.name}{!o.isAvailable && <span className="ml-2 text-[12px] text-bad">Sold out</span>}</span>
                      <span className="text-sm text-muted tabular-nums">{o.price ? `+${money(o.price, currency)}` : ""}</span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          );
        })}

        {canOrder && (
          <label className="mt-6 block">
            <span className="text-[15px] font-semibold text-heading">Anything for the kitchen?</span>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} rows={2} placeholder="Less spicy, no onion…" className="mt-2 w-full rounded-xl bg-subtle px-3 py-2.5 text-[15px] ring-1 ring-line outline-none placeholder:text-faint focus:ring-2 focus:ring-[color:var(--accent)]" />
          </label>
        )}
      </div>
    </Sheet>
  );
}

