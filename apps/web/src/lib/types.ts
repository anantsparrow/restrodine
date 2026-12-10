export interface Feature { key: string; label: string; group: string; phase: number; soon?: boolean }
export interface LimitDef { key: string; label: string }
export interface Permission { key: string; label: string; group: string }

export interface Plan {
  id: string;
  slug: string;
  name: string;
  description: string;
  currency: string;
  priceMonthly: number | null;
  priceYearly: number | null;
  trialDays: number;
  features: string[];
  limits: Record<string, number>;
  isPublic: boolean;
  isDefault: boolean;
  sort: number;
  archivedAt: string | null;
  restaurants?: number;
}

export type Cycle = "monthly" | "yearly";
export const priceOf = (p: Plan, c: Cycle) => (c === "monthly" ? p.priceMonthly : p.priceYearly);

export interface Restaurant {
  id: string;
  name: string;
  slug: string;
  status: "trialing" | "active" | "past_due" | "expired" | "suspended";
  currency: string;
  country: string;
  timezone: string;
  billingCycle: Cycle | null;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  suspendedReason: string | null;
  onboarded: boolean;
  /** The restaurant's own verified domain for guest links, such as order.spiceroute.in. */
  domain?: string | null;
  /** The restaurant's logo (GET /me only). Shown in the sidebar, on bills and on guest pages. */
  logoUrl?: string | null;
  plan: { id: string; name: string; features: string[]; limits: Record<string, number> };
}

export interface Me {
  user: { id: string; email: string; name: string; isSuperadmin: boolean; isSales?: boolean; emailVerified: boolean; twoFactor: boolean; phone?: string };
  restaurant: Restaurant | null;
  role: { name: string; isOwner: boolean; permissions: string[]; maxDiscountBp?: number | null } | null;
  /** The member has a PIN for switching in on a shared till; till: this browser is a shared till. */
  hasPin?: boolean; till?: boolean;
  access?: { locked: boolean; suspended: boolean; pastDue: boolean };
  restaurants: { id: string; name: string; role: string; current: boolean }[];
}

export interface Payment {
  id: string;
  restaurantId: string;
  restaurantName: string;
  plan: string;
  cycle: Cycle;
  amount: number;
  currency: string;
  gateway: string;
  status: "pending" | "paid" | "failed" | "canceled";
  invoiceNo: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  note: string | null;
  createdAt: string;
  paidAt: string | null;
  subtotal: number;
  tax: number;
  taxRateBp: number;
  cgst: number;
  sgst: number;
  igst: number;
  placeOfSupply: string | null;
  buyerGstin: string | null;
  buyerLegalName: string | null;
}
