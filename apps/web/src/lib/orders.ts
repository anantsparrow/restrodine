"use client";
import { useEffect, useRef, useState } from "react";
export interface Line {
  id: string; kotId: string | null; name: string; variant: string | null; modifiers: { name: string; price: number }[];
  unitPrice: number; quantity: number; note: string | null; lineTotal: number; voided: boolean; voidReason?: string | null;
}
export interface Order {
  covers?: number | null; complimentary?: boolean;
  id: string; branchId: string; number: number; source: string; type: string; status: string; table: string | null; tableId: string | null;
  customerName: string | null; customerPhone: string | null; note: string | null; total: number; currency: string;
  paymentStatus: string; paymentMethod: string | null; payOnline: boolean; awaitingPayment: boolean; cancelReason: string | null;
  createdAt: string; updatedAt: string; items: Line[];
  customerId: string | null; deliveryStatus: DeliveryStatus | null; deliveryAddress: string | null; deliveryLandmark: string | null; driverId: string | null; driver: string | null;
}
export type DeliveryStatus = "pending" | "assigned" | "picked_up" | "delivered" | "failed";
export const DELIVERY_STATUS: Record<DeliveryStatus, { label: string; tone: "neutral" | "ok" | "warn" | "bad" }> = {
  pending: { label: "Needs a driver", tone: "warn" }, assigned: { label: "Driver assigned", tone: "neutral" }, picked_up: { label: "Out for delivery", tone: "neutral" },
  delivered: { label: "Delivered", tone: "ok" }, failed: { label: "Not delivered", tone: "bad" },
};
export interface Kot {
  id: string; orderId: string; branchId: string; number: number; orderNumber: number; status: "new" | "preparing" | "ready" | "served" | "cancelled";
  stationId: string | null; station: string | null;
  table: string | null; type: string; source: string; customerName: string | null; orderNote: string | null;
  createdAt: string; startedAt: string | null; readyAt: string | null; items: Line[];
}
export const ORDER_STATUS: Record<string, { label: string; tone: "neutral" | "ok" | "warn" | "bad" }> = {
  placed: { label: "New", tone: "warn" }, accepted: { label: "Sent to kitchen", tone: "neutral" }, preparing: { label: "Cooking", tone: "neutral" },
  ready: { label: "Ready", tone: "ok" }, served: { label: "Served", tone: "neutral" }, completed: { label: "Closed", tone: "ok" }, cancelled: { label: "Cancelled", tone: "bad" },
};
export const KOT_STATUS: Record<string, string> = { new: "Waiting", preparing: "Cooking", ready: "Ready", served: "Served", cancelled: "Removed" };

/** Minutes since a time. */
export const minsSince = (now: number, at: string) => Math.max(0, Math.floor((now - new Date(at).getTime()) / 60_000));
export const sinceLabel = (m: number) => (m < 1 ? "just now" : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`);

/** A short two-tone chime made in the browser, so there's no sound file to load. */
export function chime() {
  try {
    const ctx = new AudioContext();
    [880, 1320].forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = f;
      o.connect(g).connect(ctx.destination);
      const t = ctx.currentTime + i * 0.18;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
      o.start(t);
      o.stop(t + 0.4);
    });
    setTimeout(() => void ctx.close(), 1000);
  } catch {
    /* sound is a nicety */
  }
}

/** One soft click when a ticket goes to the kitchen, so the cashier hears it went without looking. */
export function sentSound() {
  try {
    const ctx = new AudioContext();
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = "triangle";
    o.frequency.setValueAtTime(660, ctx.currentTime);
    o.frequency.exponentialRampToValueAtTime(990, ctx.currentTime + 0.08);
    o.connect(g).connect(ctx.destination);
    g.gain.setValueAtTime(0.0001, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.18, ctx.currentTime + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.16);
    o.start();
    o.stop(ctx.currentTime + 0.2);
    setTimeout(() => void ctx.close(), 500);
  } catch {
    /* sound is a nicety */
  }
}

/** Reloads when the server says something changed (orders, tickets, waiter calls); polls while the stream is down. */
export function useLive(onChange: () => void) {
  const [live, setLive] = useState<"connecting" | "live" | "offline">("connecting");
  const cb = useRef(onChange);
  cb.current = onChange;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const es = new EventSource("/api/events");
    es.onopen = () => setLive("live");
    es.onerror = () => setLive("offline");
    es.onmessage = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => cb.current(), 150);
    };
    const poll = setInterval(() => { if (es.readyState !== EventSource.OPEN) cb.current(); }, 20_000);
    return () => { es.close(); clearInterval(poll); if (timer) clearTimeout(timer); };
  }, []);
  return live;
}

export function useNow(every = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [every]);
  return now;
}
