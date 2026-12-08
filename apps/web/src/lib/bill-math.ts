/**
 * The bill arithmetic from server/internal/api/bills.go (computeBill), line for line, so a bill made on the
 * POS while offline shows the same total the server will record. Amounts are integers in minor units.
 * Keep the two in step: any change there must be made here.
 */
export interface TaxRate { name: string; rateBp: number }
export interface OfflineBilling {
  pricesIncludeTax: boolean;
  serviceChargeBp: number;
  serviceChargeTypes: string[];
  serviceChargeTaxable: boolean;
  roundTotal: boolean;
  taxGroups: Record<string, TaxRate[]>;
  defaultTaxGroup: string | null;
  header: string;
  footer: string;
  /** Printed above the name on offline slips; null when bills don't show the logo. */
  logoUrl?: string | null;
}
export interface BillLine { gross: number; taxes: TaxRate[] }
export interface BillMath { subtotal: number; discount: number; service: number; delivery: number; packaging: number; taxTotal: number; rounding: number; total: number; taxes: { name: string; rateBp: number; base: number; amount: number }[] }

/** Divides and rounds half away from zero, like divRound in Go. */
export function divRound(a: number, b: number): number {
  if (b === 0) return 0;
  if (a < 0 !== b < 0) return -Math.floor((-a * 2 + b) / (2 * b));
  return Math.floor((a * 2 + b) / (2 * b));
}
const trunc = (a: number, b: number) => Math.trunc(a / b); // Go integer division

export function computeBill(lines: BillLine[], discountKind: "" | "percent" | "amount", discountValue: number, serviceBp: number, serviceTaxes: TaxRate[], inclusive: boolean, round: boolean, fee = 0, feeTaxes: TaxRate[] = [], pack = 0, packTaxes: TaxRate[] = []): BillMath {
  const m: BillMath = { subtotal: 0, discount: 0, service: 0, delivery: 0, packaging: 0, taxTotal: 0, rounding: 0, total: 0, taxes: [] };
  for (const l of lines) m.subtotal += l.gross;
  if (discountKind === "percent") m.discount = divRound(m.subtotal * discountValue, 10000);
  else if (discountKind === "amount") m.discount = discountValue;
  m.discount = Math.max(0, Math.min(m.discount, m.subtotal));

  const after = new Array<number>(lines.length);
  let given = 0;
  let largest = -1;
  lines.forEach((l, i) => {
    const d = m.subtotal > 0 ? trunc(m.discount * l.gross, m.subtotal) : 0;
    after[i] = l.gross - d;
    given += d;
    if (largest < 0 || l.gross > lines[largest].gross) largest = i;
  });
  if (largest >= 0) after[largest] -= m.discount - given;

  const order: string[] = [];
  const base = new Map<string, number>();
  const amount = new Map<string, number>();
  const key = (t: TaxRate) => `${t.name}\u0000${t.rateBp}`;
  const add = (t: TaxRate, b: number, a: number) => {
    const k = key(t);
    if (!base.has(k)) order.push(k);
    base.set(k, (base.get(k) ?? 0) + b);
    amount.set(k, (amount.get(k) ?? 0) + a);
  };
  let preTax = 0;
  lines.forEach((l, i) => {
    const a = after[i];
    const total = l.taxes.reduce((s, t) => s + t.rateBp, 0);
    if (inclusive) {
      const net = divRound(a * 10000, 10000 + total);
      preTax += net;
      const tax = a - net;
      let shared = 0;
      l.taxes.forEach((t, j) => {
        let part = total > 0 ? trunc(tax * t.rateBp, total) : 0;
        if (j === l.taxes.length - 1) part = tax - shared;
        shared += part;
        add(t, net, part);
      });
    } else {
      preTax += a;
      for (const t of l.taxes) add(t, a, 0);
    }
  });
  if (!inclusive) {
    for (const k of order) amount.set(k, divRound(base.get(k)! * Number(k.split("\u0000")[1]), 10000));
  }
  m.service = divRound(preTax * serviceBp, 10000);
  let serviceTax = 0;
  if (m.service > 0) {
    for (const t of serviceTaxes) {
      const part = divRound(m.service * t.rateBp, 10000);
      add(t, m.service, part);
      serviceTax += part;
    }
  }
  m.delivery = Math.max(0, fee);
  if (m.delivery > 0) {
    for (const t of feeTaxes) {
      const part = divRound(m.delivery * t.rateBp, 10000);
      add(t, m.delivery, part);
      serviceTax += part;
    }
  }
  m.packaging = Math.max(0, pack);
  if (m.packaging > 0) {
    for (const t of packTaxes) {
      const part = divRound(m.packaging * t.rateBp, 10000);
      add(t, m.packaging, part);
      serviceTax += part;
    }
  }
  for (const k of order) {
    const [name, rate] = k.split("\u0000");
    const rateBp = Number(rate);
    if (rateBp === 0 && amount.get(k) === 0) continue;
    m.taxes.push({ name, rateBp, base: base.get(k)!, amount: amount.get(k)! });
    m.taxTotal += amount.get(k)!;
  }
  const raw = inclusive
    ? m.subtotal - m.discount + m.service + m.delivery + m.packaging + serviceTax
    : m.subtotal - m.discount + m.service + m.delivery + m.packaging + m.taxTotal;
  if (round) m.rounding = divRound(raw, 100) * 100 - raw;
  m.total = raw + m.rounding;
  return m;
}

/** An offline order's bill: each line taxed at its item's group (or the default), service charge by order type. */
export function offlineBill(b: OfflineBilling, type: string, lines: { gross: number; taxGroupId: string | null | undefined; packaging?: number }[]): BillMath {
  const ratesFor = (g: string | null | undefined) => b.taxGroups[g ?? ""] ?? (b.defaultTaxGroup ? b.taxGroups[b.defaultTaxGroup] ?? [] : []);
  const bl = lines.map((l) => ({ gross: l.gross, taxes: ratesFor(l.taxGroupId) }));
  const serviceBp = b.serviceChargeTypes.includes(type) ? b.serviceChargeBp : 0;
  const serviceTaxes = serviceBp > 0 && b.serviceChargeTaxable ? ratesFor(null) : [];
  // Packaging only for food that leaves, taxed at the default group like the server does.
  const pack = type === "takeaway" || type === "delivery" ? lines.reduce((s, l) => s + (l.packaging ?? 0), 0) : 0;
  return computeBill(bl, "", 0, serviceBp, serviceTaxes, b.pricesIncludeTax, b.roundTotal, 0, [], pack, pack > 0 ? ratesFor(null) : []);
}
