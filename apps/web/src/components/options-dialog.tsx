"use client";
import { useState } from "react";
import { Button, Dialog, Field, Input } from "./ui";
import { money } from "@/lib/format";
import { type Group, type MenuItem, groupRule } from "@/lib/menu";

/** A dish as chosen at the till: size, add-ons, quantity and a kitchen note. */
export interface PickedLine { itemId: string; variantId: string; options: string[]; quantity: number; note: string; name: string; detail: string; unit: number }

/** Size, add-ons and a note for one dish. Used by the POS and the captain app. */
export function OptionsDialog({ item, groups, currency, onClose, onAdd }: { item: MenuItem; groups: Group[]; currency: string; onClose: () => void; onAdd: (l: PickedLine) => void }) {
  const mine = item.groupIds.map((id) => groups.find((g) => g.id === id)).filter((g): g is Group => !!g && g.options.length > 0);
  const [variant, setVariant] = useState(item.variants[0]?.id ?? "");
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [qty, setQty] = useState(1);
  const [note, setNote] = useState("");
  const v = item.variants.find((x) => x.id === variant);
  const opts = mine.flatMap((g) => g.options.filter((o) => picked[g.id]?.includes(o.id)));
  const unit = (v ? v.price : item.price) + opts.reduce((s, o) => s + o.price, 0);
  const missing = mine.find((g) => (picked[g.id]?.length ?? 0) < g.min);
  function toggle(g: Group, id: string) {
    const cur = picked[g.id] ?? [];
    if (g.max === 1) return setPicked({ ...picked, [g.id]: cur[0] === id && g.min === 0 ? [] : [id] });
    if (cur.includes(id)) return setPicked({ ...picked, [g.id]: cur.filter((x) => x !== id) });
    if (cur.length < g.max) setPicked({ ...picked, [g.id]: [...cur, id] });
  }
  const add = () => onAdd({ itemId: item.id, variantId: variant, options: opts.map((o) => o.id), quantity: qty, note, name: item.name, detail: [v?.name, ...opts.map((o) => o.name)].filter(Boolean).join(", "), unit });
  return (
    <Dialog open onClose={onClose} title={item.name} width={520} footer={<>
      <div className="mr-auto flex items-center rounded-md ring-1 ring-line-strong">
        <button type="button" className="h-8 w-8 text-muted hover:text-heading" onClick={() => setQty(Math.max(1, qty - 1))} aria-label="One less">−</button>
        <span className="w-6 text-center text-sm font-semibold tabular-nums">{qty}</span>
        <button type="button" className="h-8 w-8 text-muted hover:text-heading" onClick={() => setQty(Math.min(99, qty + 1))} aria-label="One more">+</button>
      </div>
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" disabled={!!missing} title={missing ? `Choose ${missing.name}` : undefined} onClick={add}>Add · {money(unit * qty, currency)}</Button>
    </>}>
      <div className="space-y-5">
        {item.variants.length > 0 && (
          <fieldset>
            <legend className="mb-2 text-[13px] font-semibold text-heading">Size</legend>
            <div className="grid grid-cols-2 gap-2">
              {item.variants.map((x) => (
                <button key={x.id} type="button" aria-pressed={variant === x.id} onClick={() => setVariant(x.id)} className={`flex items-center justify-between rounded-md px-3 py-2.5 text-sm ring-1 ring-inset ${variant === x.id ? "bg-brand-soft font-medium ring-brand" : "ring-line-strong hover:bg-subtle"}`}>
                  <span>{x.name}</span><span className="tabular-nums text-muted">{money(x.price, currency)}</span>
                </button>
              ))}
            </div>
          </fieldset>
        )}
        {mine.map((g) => (
          <fieldset key={g.id}>
            <legend className="mb-2 flex w-full justify-between text-[13px]"><span className="font-semibold text-heading">{g.name}</span><span className="text-muted">{g.min ? "Required · " : ""}{groupRule(g)}</span></legend>
            <div className="grid grid-cols-2 gap-2">
              {g.options.map((op) => {
                const on = picked[g.id]?.includes(op.id) ?? false;
                return (
                  <button key={op.id} type="button" disabled={!op.isAvailable} aria-pressed={on} onClick={() => toggle(g, op.id)} className={`flex items-center justify-between rounded-md px-3 py-2.5 text-sm ring-1 ring-inset disabled:opacity-40 ${on ? "bg-brand-soft font-medium ring-brand" : "ring-line-strong hover:bg-subtle"}`}>
                    <span>{op.name}</span><span className="tabular-nums text-muted">{op.price ? `+${money(op.price, currency)}` : ""}</span>
                  </button>
                );
              })}
            </div>
          </fieldset>
        ))}
        <Field id="opt-note" label="Note for the kitchen"><Input id="opt-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Less spicy" maxLength={200} /></Field>
      </div>
    </Dialog>
  );
}
