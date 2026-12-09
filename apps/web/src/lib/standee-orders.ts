import type { Finish, Product } from "@/components/standee-mockups";

export type OrderStatus = "received" | "printing" | "shipped" | "delivered" | "cancelled";
export interface StandeeOrder {
  id: string; number: number; restaurant: string; restaurantId: string; product: Product; finish: Finish; accent: string; headline: string; subline: string;
  items: { kind: "menu" | "table"; tableId?: string; label: string; code: string; link: string; qty: number }[]; pieces: number;
  contactName: string; phone: string; address: string; city: string; state: string; pincode: string; notes: string;
  status: OrderStatus; tracking: string; adminNote?: string; createdAt: string; statusAt: string;
}
export const ORDER_STATUS: Record<OrderStatus, string> = { received: "Received", printing: "Printing", shipped: "On the way", delivered: "Delivered", cancelled: "Cancelled" };
export const statusTone = (s: OrderStatus) => (s === "delivered" ? "ok" : s === "cancelled" ? "neutral" : s === "received" ? "warn" : "brand") as "ok" | "neutral" | "warn" | "brand";
