-- Phase 5: reports.

-- Minor units as a plain decimal for CSV exports: rd_money(2, 12345) = '123.45'.
CREATE OR REPLACE FUNCTION rd_money(digits int, v bigint) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN digits = 0 THEN v::text ELSE round(v::numeric / (10 ^ digits)::numeric, digits)::text END
$$;

-- Reports read bills by when they were issued.
CREATE INDEX IF NOT EXISTS orders_billed ON orders (restaurant_id, billed_at) WHERE billed_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS order_payments_created ON order_payments (created_at);
CREATE INDEX IF NOT EXISTS order_items_voided ON order_items (voided_at) WHERE voided_at IS NOT NULL;
