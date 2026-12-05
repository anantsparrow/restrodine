"use client";
import { useEffect, type ReactNode } from "react";
import { api } from "@/lib/client";
import type { GuestCheckout } from "@/lib/guest";
import { loadRazorpay, type RazorpayResponse } from "@/lib/razorpay";
import { IconClose } from "./icons";

/** A sheet that rises from the bottom on phones and sits centred on wider screens. */
export function Sheet({ open, onClose, title, children, footer }: { open: boolean; onClose: () => void; title?: string; children: ReactNode; footer?: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", h); document.body.style.overflow = prev; };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-[rgb(20_23_31/0.45)] sm:items-center sm:p-6" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title} className="guest-sheet flex max-h-[92dvh] w-full max-w-[520px] flex-col overflow-hidden rounded-t-2xl bg-bg shadow-pop sm:rounded-2xl">
        {title && (
          <div className="flex h-14 shrink-0 items-center justify-between border-b border-line px-5">
            <h2 className="text-base font-semibold text-heading">{title}</h2>
            <button type="button" onClick={onClose} className="-mr-2 rounded-full p-2 text-muted hover:bg-hover" aria-label="Close"><IconClose /></button>
          </div>
        )}
        <div className="flex-1 overflow-y-auto overscroll-contain">{children}</div>
        {footer && <div className="shrink-0 border-t border-line bg-bg px-5 pt-3 pb-[max(12px,env(safe-area-inset-bottom))]">{footer}</div>}
      </div>
    </div>
  );
}

export function Stepper({ value, onChange, min = 0, label }: { value: number; onChange: (v: number) => void; min?: number; label: string }) {
  return (
    <div className="inline-flex h-9 items-center rounded-full ring-1 ring-line-strong" role="group" aria-label={label}>
      <button type="button" className="flex size-9 items-center justify-center rounded-full text-lg text-heading hover:bg-hover disabled:opacity-30" disabled={value <= min} onClick={() => onChange(value - 1)} aria-label="One less">−</button>
      <span className="min-w-6 text-center text-sm font-semibold text-heading tabular-nums" aria-live="polite">{value}</span>
      <button type="button" className="flex size-9 items-center justify-center rounded-full text-lg text-heading hover:bg-hover disabled:opacity-30" disabled={value >= 99} onClick={() => onChange(value + 1)} aria-label="One more">+</button>
    </div>
  );
}

/** Button in the restaurant's own colour. */
export function AccentButton({ accent, ink, children, className = "", ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { accent: string; ink: string }) {
  return (
    <button {...rest} style={{ background: accent, color: ink }} className={`inline-flex h-12 items-center justify-center gap-2 rounded-xl px-5 text-[15px] font-semibold transition-opacity hover:opacity-90 disabled:opacity-50 ${className}`}>
      {children}
    </button>
  );
}

/**
 * Sends the guest to pay: a redirect for Stripe and the test page, or Razorpay's own sheet.
 * Resolves true when Razorpay confirms on this page.
 */
export async function startPayment(co: GuestCheckout, token: string, info: { name: string; color: string }): Promise<boolean> {
  if (co.url) {
    window.location.href = co.url;
    return false;
  }
  if (co.razorpay) {
    await loadRazorpay();
    const o = co.razorpay;
    return new Promise((resolve) => {
      const rzp = new window.Razorpay!({
        key: o.keyId, order_id: o.orderId, amount: o.amount, currency: o.currency, name: info.name, theme: { color: info.color },
        handler: async (resp: RazorpayResponse) => {
          try {
            await api(`/public/orders/${token}/razorpay`, { method: "POST", body: { orderId: resp.razorpay_order_id, razorpayPaymentId: resp.razorpay_payment_id, signature: resp.razorpay_signature } });
            resolve(true);
          } catch {
            resolve(false);
          }
        },
        modal: { ondismiss: () => resolve(false) },
      });
      rzp.open();
    });
  }
  return false;
}

export function Notice({ title, text }: { title: string; text: string }) {
  return (
    <div className="flex min-h-dvh items-center justify-center px-6 text-center">
      <div><p className="text-lg font-semibold text-heading">{title}</p><p className="mt-1 text-sm text-muted">{text}</p></div>
    </div>
  );
}
