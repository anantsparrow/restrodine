-- Offline billing: the POS keeps orders and payments on the device while the internet is down and sends
-- them when it's back. Each carries the device's own reference so a retry never makes a second copy.
ALTER TABLE orders ADD COLUMN client_ref text, ADD COLUMN offline_at timestamptz;
CREATE UNIQUE INDEX orders_client_ref ON orders (restaurant_id, client_ref) WHERE client_ref IS NOT NULL;
ALTER TABLE order_payments ADD COLUMN client_ref text;
CREATE UNIQUE INDEX order_payments_client_ref ON order_payments (restaurant_id, client_ref) WHERE client_ref IS NOT NULL;
