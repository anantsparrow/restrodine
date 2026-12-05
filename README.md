# Restrodine

Restaurant and cafe management SaaS: QR ordering, POS, kitchen tickets, staff, billing. Built from scratch in phases.

- `server/`: Go API (`cmd/api`) and operator CLI (`cmd/restrodine`). Postgres via pgx. Migrations are embedded and run on start.
- `apps/web/`: Next.js 15 + Tailwind 4. Talks to the API through `/api` on the same origin.

## Run locally

```sh
docker compose up -d                       # Postgres :5546, Redis :6392
cd server && go build -o bin/ ./cmd/...
./bin/restrodine seed                      # Starter, Growth (14-day trial, starting plan), Pro
RESTRODINE_PASSWORD='...' ./bin/restrodine admin:create you@example.com "Your Name"
./bin/api                                  # :8890
cd ../apps/web && pnpm install && pnpm dev # :3400
```

Local logins created during development are in `.local-credentials` (not committed).

Without Stripe or Razorpay keys in `.env`, checkout uses the built-in simulator (never available when `APP_ENV=production`).
Without SMTP settings, invite and password-reset emails are printed to the API log.

## Phase 0 (done)

- Multi-tenant core: every tenant row carries `restaurant_id`; the session holds the restaurant being worked in.
- Sign-up creates the restaurant, a Main branch, Owner + Manager/Cashier/Waiter/Chef roles, and a trial on the starting plan.
- Every restaurant request is checked on the server, in order: membership, suspension, subscription, plan feature, role permission.
- Plan limits (branches, staff, menu items, tables, orders) are enforced on create, and a plan change is refused while usage is over the new plan's limits.
- Roles: a non-owner can only grant permissions they hold themselves.
- Billing: one-off payment per period (monthly, yearly, lifetime) through Stripe Checkout, Razorpay or the simulator; webhooks verified; invoices numbered RD-1001+.
- Lifecycle every minute: trial ends → expired; period lapses → past due; grace days over → expired (locked to billing).
- Platform admin: overview, restaurants (change plan/status/dates, suspend, record bank payments), plans editor, payments, settings.

## Phase 1 (done)

- Menu: categories (optionally shown only between two times, e.g. breakfast), items with photo, sizes, add-on groups (min/max choices), food type and the 14 allergens; sold-out and hidden switches; reorder.
- Photos: uploads checked by their bytes (JPG, PNG, WebP, 5 MB), stored under `MEDIA_DIR` with random names, served at `/api/media/{name}`.
- Areas and tables per branch, bulk create (T1 to T12), a QR code per table, replace a QR code to retire a printed one, A4 print sheet, plus a menu link without a table for takeaway.
- Guest site `/r/{slug}?t={table}`: menu with category tabs, search and a veg filter, item sheet, cart kept in the browser, name and phone if asked, call a waiter / bill / water, live order status page.
- Every price is worked out on the server from the live menu; the browser never sends a price. Sold-out items, missing sizes and add-on rules are checked again when the order is placed.
- Guest payments go to the restaurant's own Stripe or Razorpay account (keys encrypted with `APP_SECRET`); outside production a test payment page is used when no account is connected.
- Orders screen: New, In the kitchen, Ready, Served columns, live through Postgres LISTEN/NOTIFY and Server-Sent Events (`/api/events`), with a chime, waiter calls on top, cancel with a reason the guest sees, and marking an order paid by cash, card or UPI.

## Phase 2 (done)

- POS at `/app/pos`: floor of tables with open orders, takeaway, menu grid with sizes and add-ons, running tables (each round becomes a new kitchen ticket), remove items with a reason, take payment, close.
- Kitchen tickets (KOT): numbered per day, one per round. Order status follows its tickets.
- Kitchen display at `/app/kitchen`: live tickets, colour at 10 and 20 minutes, Start/Ready/Recall, tick off lines, sound, full screen.
- Printable 80 mm ticket at `/app/kots/{id}/print`.
- Guest orders paid online reach the kitchen only after payment (or when staff accept anyway). Optional auto-accept in Ordering settings.
- Lifetime plans removed (migration 0004); plans are monthly or yearly.

## Phase 3 (done)

- Taxes: tax groups (GST 5% = CGST + SGST, GST 18%, VAT, no tax) set per menu item, with a default group. Prices can include tax or have it added on top. Each order line keeps the taxes it was sold with.
- Bills: discount (percent or amount, with a reason, needs the `discounts.give` permission), service charge by order type, round-off, bill numbers without gaps per financial year (`26-27/00042`, optional prefix), printable bill on 80 mm or A4 (Tax Invoice when a GSTIN is set).
- Payments: split across cash, card, UPI and other, cash change, void a mistaken payment while the shift is open, refunds. An order closes only when paid in full; a paid order can't be cancelled until it is refunded.
- Cash register: open with a float, cash in and out, close with a count by notes and coins, over/short needs a note, banked amount, next float suggested. X report (shift so far) and Z report for 80 mm printers.
- Expenses with categories; cash paid from the register comes off the drawer count.
- Guests see the same taxes in the cart (`POST /public/r/{slug}/quote`) as on the bill they pay.
- Bill arithmetic is in `server/internal/api/bills.go` (`computeBill`), with unit tests in `bills_test.go`.

## Phase 4 (done)

- Customers: every order or booking with a phone number links to a customer (phone digits, unique per restaurant). Search, tags, notes, birthday and anniversary, consent for offers, order history, favourite dishes, saved delivery addresses, CSV export (formula-safe), and erase on request (personal data removed from the customer, their orders and bookings; figures kept).
- POS: type a phone number to find a regular; add or change the guest on an open order.
- Reservations: day list and table timeline, bookings by phone, in person or walk-in, confirm/seat/complete/no-show/cancel, and a database rule that stops two live bookings on one table at the same time. Online booking page (`/r/{slug}/book`) with slots from opening hours, notice period, days ahead, party sizes, a cap on guests arriving at once and free tables; the guest gets a page to check or cancel.
- Delivery: delivery orders from the POS or the guest menu link (fee, free-over amount, minimum order, optional tax on the fee), drivers, a dispatch board (needs a driver, assigned, out, delivered or not delivered with a reason), cash on delivery, late orders flagged, guest tracking with delivery steps, address and driver on the printed bill.
- Customer display (`/display`): the screen facing the guest follows the order open in the POS, with a UPI QR for the amount due (UPI ID in Taxes and bills).
- New permission `delivery.manage` (Manager and Cashier by default).

## Phase 5 (done)

- Reports (`/app/reports`): any date range up to a year, one branch or all, compared with the period before. Net sales, bills, average bill, discounts, expenses; sales by day and by hour; how the money adds up (items, discounts, service, delivery, tax, rounding, refunds, removed items, cancelled orders); branches side by side; top items, categories, order types, payment methods, staff, order sources, discounts by reason; tax collected by rate with taxable value; new and returning customers. Sales count by bill date; staff limited to some branches only see theirs.
- CSV exports (plan feature `report_export`): bills, daily sales, item sales, tax summary, payments. Amounts in the currency's decimals, formula-safe, every export audited.
- Home shows today live: sales against the same day last week (people with `reports.view` only), open orders, kitchen queue with the oldest ticket, bookings, deliveries waiting for a driver.

## Phase 6 (done)

Each module is a plan feature; a restaurant only sees the ones its plan includes.

- Kitchen stations (`multi_kitchen`): dishes or whole categories go to a station (bar, tandoor, grill). An order prints one ticket per station, and each kitchen screen can show one station or all.
- Inventory and recipes (`inventory`): stock items in g, kg, ml, l or pieces; purchases (weighted average cost), waste (with a reason), counts and transfers; recipes per dish and size with food cost. Stock moves in the database (triggers), so every way an order is placed, voided or cancelled is covered: used when it goes to the kitchen, returned when voided before cooking.
- Tills (`multi_pos`): several tills at one branch, each with its own cash drawer and shift close. A device picks its till on the POS or Register page (remembered on that device); payments and refunds record the till.
- Self-order kiosk (`kiosk`): open `/kiosk/{token}` on a tablet. Guests pick eat here or take away, order, and get a number; they pay at the counter, or on screen when online payments are set up. It clears itself when a guest walks away. Managed under Devices, where a lost tablet's link can be replaced.
- Loyalty points (`loyalty`): guests on an order earn points when it completes and can pay with them on a later bill, within a minimum and a share of the bill. Refunds take back the points the refunded money earned; voiding a points payment gives them back. Owners can add or take away points by hand with a reason.
- Messages to guests (`sms`, `whatsapp`): order ready, out for delivery, booking confirmed, through the restaurant's own Twilio, MSG91 or WhatsApp Cloud API account. Keys are sealed with AES-256-GCM. A worker reads the order and booking history and sends each message exactly once, retries network failures, and stops on setup errors. Capped at 2,000 a day per restaurant. For testing, `RD_TWILIO_BASE`, `RD_MSG91_BASE` and `RD_WHATSAPP_BASE` point the providers at a stand-in outside production.
- Custom domain (`custom_domain`): the restaurant adds a subdomain, a TXT record proves ownership and a CNAME points it at `CUSTOM_DOMAIN_TARGET`. Once verified, the web app serves the menu at `/` and bookings at `/book` on that host, and table QR codes use it. Set `APP_HOSTS` (comma-separated) to Restrodine's own hostnames in production. TLS for these hosts is issued on demand by the web server, which should ask `GET /public/domains/allowed?domain=` first (Caddy `on_demand_tls ask`).

## Next

Phase 7: REST API and webhooks (done), AI insights. Phase 8: hardening and offline mode.
