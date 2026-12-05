import type { TaxLine } from "@/components/billing";

export interface MethodTotal { method: string; payments: number; refunds: number; count: number }
export interface Movement { id: string; kind: "in" | "out"; amount: number; reason: string; by: string | null; createdAt: string }
export interface Z {
  id: string; number: number; branchId: string; branch: string; openedBy: string | null; openedAt: string; closedBy: string | null; closedAt: string | null;
  openingFloat: number; cashIn: number; cashOut: number; cashSales: number; cashRefunds: number; expectedCash: number; countedCash: number | null; variance: number | null;
  closeNote: string | null; terminal?: string | null; methods: MethodTotal[]; movements: Movement[];
  sales: {
    orders: number; dineIn: number; takeaway: number; subtotal: number; discounts: number; discountCount: number; serviceCharge: number;
    taxes: TaxLine[]; taxTotal: number; rounding: number; total: number; cancelled: number; cancelledValue: number; voids: number; voidsValue: number;
    unpaidOrders: number; unpaidValue: number;
  };
}

/** Notes and coins to count a drawer with, largest first, in minor units. */
export const DENOMINATIONS: Record<string, number[]> = {
  INR: [50000, 20000, 10000, 5000, 2000, 1000, 500, 200, 100],
  USD: [10000, 5000, 2000, 1000, 500, 100, 25, 10, 5, 1],
  EUR: [50000, 20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50, 20, 10, 5, 2, 1],
  GBP: [5000, 2000, 1000, 500, 200, 100, 50, 20, 10, 5, 2, 1],
  AED: [100000, 50000, 20000, 10000, 5000, 2000, 1000, 500, 100, 50, 25],
};
