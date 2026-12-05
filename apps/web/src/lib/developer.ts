export interface Scope { key: string; label: string; allowed: boolean }
export interface HookEvent { key: string; label: string }
export interface ApiKey { id: string; name: string; prefix: string; scopes: string[]; createdBy: string; lastUsedAt: string | null; lastUsedIp: string | null; expiresAt: string | null; createdAt: string }
export interface Webhook {
  id: string; url: string; description: string | null; events: string[]; active: boolean; disabledReason: string | null; failStreak: number; createdAt: string;
  delivered24: number; failing: number; lastAt: string | null; lastResponse: number | null; lastStatus: string | null;
}
export interface Delivery { id: string; event: string; status: "pending" | "sending" | "delivered" | "failed"; attempts: number; nextAt: string | null; response: number | null; error: string | null; durationMs: number | null; createdAt: string; deliveredAt: string | null; payload: unknown }
export interface DeveloperData { keys: ApiKey[]; webhooks: Webhook[]; scopes: Scope[]; events: HookEvent[]; apiUrl: string }

/** What the REST API offers, in the order a developer usually needs it. */
export const ENDPOINTS: { method: "GET" | "POST" | "PATCH"; path: string; scope: string; note: string }[] = [
  { method: "GET", path: "/v1/branches", scope: "orders:read", note: "Branches, for branchId" },
  { method: "GET", path: "/v1/menu", scope: "menu:read", note: "Categories, dishes, sizes and options" },
  { method: "PATCH", path: "/v1/menu/items/{id}", scope: "menu:write", note: "{ isAvailable } marks a dish sold out" },
  { method: "GET", path: "/v1/orders", scope: "orders:read", note: "Open orders; ?view=day&date=YYYY-MM-DD for a whole day" },
  { method: "GET", path: "/v1/orders/{id}", scope: "orders:read", note: "One order with its lines and bill" },
  { method: "POST", path: "/v1/orders", scope: "orders:write", note: "Place an order; goes to the kitchen" },
  { method: "POST", path: "/v1/orders/{id}/status", scope: "orders:write", note: "{ status, reason }" },
  { method: "GET", path: "/v1/customers", scope: "customers:read", note: "?q= searches name and phone; ?page=" },
  { method: "GET", path: "/v1/customers/{id}", scope: "customers:read", note: "With visits and spend" },
  { method: "GET", path: "/v1/reservations", scope: "reservations:read", note: "?date=YYYY-MM-DD&branchId=" },
  { method: "POST", path: "/v1/reservations", scope: "reservations:write", note: "Make a booking" },
  { method: "POST", path: "/v1/reservations/{id}/status", scope: "reservations:write", note: "Confirm, seat, cancel" },
  { method: "GET", path: "/v1/reports/summary", scope: "reports:read", note: "?from=&to= (YYYY-MM-DD), compared with the period before" },
  { method: "GET", path: "/v1/inventory", scope: "inventory:read", note: "Stock levels by branch" },
];

export const SIGNATURE_SNIPPET = `// Node.js: check a delivery came from Restrodine
import crypto from "node:crypto";

function verify(rawBody, header, secret) {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  const age = Math.abs(Date.now() / 1000 - Number(parts.t));
  if (age > 300) return false; // older than five minutes
  const expected = crypto.createHmac("sha256", secret)
    .update(parts.t + "." + rawBody).digest("hex");
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(parts.v1 ?? ""));
}

// verify(body, req.headers["restrodine-signature"], process.env.RESTRODINE_SECRET)`;
