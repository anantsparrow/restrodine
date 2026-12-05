-- Jain dishes (no onion, garlic or root vegetables) and a packaging charge per dish for takeaway and delivery.
ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS jain boolean NOT NULL DEFAULT false;
ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS packaging bigint NOT NULL DEFAULT 0 CHECK (packaging >= 0);

-- Guests at the table, complimentary (on the house) orders, packaging on the bill, and the coupon used.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS covers int CHECK (covers IS NULL OR covers BETWEEN 1 AND 500);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS complimentary boolean NOT NULL DEFAULT false;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS comp_reason text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS packaging bigint NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS coupon_id uuid;
-- A guest's second round accepted into the order already open at their table: their link follows it there.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS merged_into uuid REFERENCES orders(id) ON DELETE SET NULL;

-- The biggest discount a role may give, in basis points of the bill. Null: no limit.
ALTER TABLE roles ADD COLUMN IF NOT EXISTS max_discount_bp int CHECK (max_discount_bp IS NULL OR max_discount_bp BETWEEN 0 AND 10000);

CREATE TABLE IF NOT EXISTS coupons (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  code          text NOT NULL,                       -- stored upper case
  kind          text NOT NULL CHECK (kind IN ('percent','amount')),
  value         bigint NOT NULL CHECK (value > 0),   -- basis points or minor units
  max_discount  bigint CHECK (max_discount IS NULL OR max_discount > 0),
  min_order     bigint NOT NULL DEFAULT 0 CHECK (min_order >= 0),
  starts_on     date,
  ends_on       date,
  max_uses      int CHECK (max_uses IS NULL OR max_uses > 0),
  guests        boolean NOT NULL DEFAULT true,       -- guests can type it when ordering from their phone
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, code)
);
ALTER TABLE orders ADD CONSTRAINT orders_coupon_fk FOREIGN KEY (coupon_id) REFERENCES coupons(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS orders_coupon ON orders (coupon_id) WHERE coupon_id IS NOT NULL;

-- Staff PINs for switching user on a shared tablet, and the tablets set up for it.
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS pin_hash text;
CREATE TABLE IF NOT EXISTS till_devices (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  token_hash    text NOT NULL UNIQUE,
  name          text NOT NULL,
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz
);
