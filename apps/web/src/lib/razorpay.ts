export interface RazorpayOrder { keyId: string; orderId: string; amount: number; currency: string }
export interface RazorpayResponse { razorpay_payment_id: string; razorpay_order_id: string; razorpay_signature: string }

declare global {
  interface Window { Razorpay?: new (o: Record<string, unknown>) => { open: () => void } }
}

export function loadRazorpay(): Promise<void> {
  return new Promise((resolve, reject) => {
    if (window.Razorpay) return resolve();
    const s = document.createElement("script");
    s.src = "https://checkout.razorpay.com/v1/checkout.js";
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Razorpay couldn't load. Check your connection."));
    document.body.appendChild(s);
  });
}
