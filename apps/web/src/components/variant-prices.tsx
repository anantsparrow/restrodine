import { money } from "@/lib/format";
import type { Variant } from "@/lib/menu";

/** Every size with its price ("M ₹190  L ₹290  XL ₹390"), so nobody has to open a dish to see the 4-piece or the XL rate. */
export function VariantPrices({ variants, currency, className = "" }: { variants: Variant[]; currency: string; className?: string }) {
  return (
    <span className={`flex flex-wrap gap-x-2.5 gap-y-0.5 tabular-nums ${className}`}>
      {variants.map((v) => <span key={v.id} className="whitespace-nowrap"><span className="opacity-70">{v.name}</span> {money(v.price, currency)}</span>)}
    </span>
  );
}
