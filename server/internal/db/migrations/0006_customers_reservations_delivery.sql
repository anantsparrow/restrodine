-- Phase 4: customer database, reservations, delivery and drivers, customer display.

-- A guest the restaurant knows, found by phone number. Orders and bookings link to them.
CREATE TABLE customers (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id  uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name           text,
  phone          text,            -- digits only, with country code when known
  email          text,
  birthday       date,
  anniversary    date,
  notes          text,
  tags           text[] NOT NULL DEFAULT '{}',
  marketing_ok   boolean NOT NULL DEFAULT false,
  erased_at      timestamptz,     -- personal data removed on request; orders keep their figures
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX customers_phone ON customers (restaurant_id, phone) WHERE phone IS NOT NULL;
CREATE INDEX customers_name ON customers (restaurant_id, lower(name));

CREATE TABLE customer_addresses (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  label       text NOT NULL DEFAULT 'Home',
  address     text NOT NULL,
  landmark    text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  last_used   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX customer_addresses_customer ON customer_addresses (customer_id, last_used DESC);

ALTER TABLE orders ADD COLUMN customer_id uuid REFERENCES customers(id) ON DELETE SET NULL;
CREATE INDEX orders_customer ON orders (customer_id, created_at DESC);

-- Delivery
CREATE TABLE drivers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  branch_id     uuid REFERENCES branches(id) ON DELETE SET NULL, -- null: any branch
  name          text NOT NULL,
  phone         text NOT NULL,
  vehicle       text,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX drivers_restaurant ON drivers (restaurant_id);

CREATE TABLE delivery_settings (
  restaurant_id   uuid PRIMARY KEY REFERENCES restaurants(id) ON DELETE CASCADE,
  enabled         boolean NOT NULL DEFAULT false,  -- guests can ask for delivery from the menu link
  fee             bigint NOT NULL DEFAULT 0 CHECK (fee >= 0),
  free_above      bigint CHECK (free_above >= 0),  -- no fee when items reach this
  min_order       bigint NOT NULL DEFAULT 0 CHECK (min_order >= 0),
  fee_taxable     boolean NOT NULL DEFAULT false,
  area_note       text NOT NULL DEFAULT '',        -- "We deliver within 5 km"
  eta_minutes     int NOT NULL DEFAULT 45 CHECK (eta_minutes BETWEEN 5 AND 240),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
INSERT INTO delivery_settings (restaurant_id) SELECT id FROM restaurants ON CONFLICT DO NOTHING;

ALTER TABLE orders
  ADD COLUMN delivery_fee      bigint NOT NULL DEFAULT 0,
  ADD COLUMN delivery_address  text,
  ADD COLUMN delivery_landmark text,
  ADD COLUMN delivery_status   text CHECK (delivery_status IN ('pending','assigned','picked_up','delivered','failed')),
  ADD COLUMN driver_id         uuid REFERENCES drivers(id) ON DELETE SET NULL,
  ADD COLUMN dispatched_at     timestamptz,
  ADD COLUMN delivered_at      timestamptz,
  ADD COLUMN delivery_note     text;
CREATE INDEX orders_delivery ON orders (restaurant_id, branch_id, delivery_status) WHERE delivery_status IS NOT NULL;

-- Reservations
CREATE TABLE reservation_settings (
  restaurant_id    uuid PRIMARY KEY REFERENCES restaurants(id) ON DELETE CASCADE,
  online           boolean NOT NULL DEFAULT false,  -- guests can book from the website
  auto_confirm     boolean NOT NULL DEFAULT true,
  slot_minutes     int NOT NULL DEFAULT 30 CHECK (slot_minutes IN (15, 30, 60)),
  duration_minutes int NOT NULL DEFAULT 90 CHECK (duration_minutes BETWEEN 30 AND 360),
  min_party        int NOT NULL DEFAULT 1 CHECK (min_party >= 1),
  max_party        int NOT NULL DEFAULT 10 CHECK (max_party >= 1),
  lead_minutes     int NOT NULL DEFAULT 60 CHECK (lead_minutes >= 0),       -- earliest a guest can book from now
  days_ahead       int NOT NULL DEFAULT 30 CHECK (days_ahead BETWEEN 1 AND 365),
  max_covers_slot  int,                                                    -- guests arriving in one slot; null: tables decide
  hours            jsonb NOT NULL DEFAULT '{"1":[["12:00","15:00"],["19:00","23:00"]],"2":[["12:00","15:00"],["19:00","23:00"]],"3":[["12:00","15:00"],["19:00","23:00"]],"4":[["12:00","15:00"],["19:00","23:00"]],"5":[["12:00","15:00"],["19:00","23:30"]],"6":[["12:00","23:30"]],"0":[["12:00","23:00"]]}',
  note             text NOT NULL DEFAULT '',
  updated_at       timestamptz NOT NULL DEFAULT now()
);
INSERT INTO reservation_settings (restaurant_id) SELECT id FROM restaurants ON CONFLICT DO NOTHING;

CREATE TABLE reservations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  branch_id     uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  customer_id   uuid REFERENCES customers(id) ON DELETE SET NULL,
  name          text NOT NULL,
  phone         text NOT NULL,
  email         text,
  party_size    int NOT NULL CHECK (party_size BETWEEN 1 AND 200),
  starts_at     timestamptz NOT NULL,
  ends_at       timestamptz NOT NULL,
  table_id      uuid REFERENCES tables(id) ON DELETE SET NULL,
  status        text NOT NULL CHECK (status IN ('requested','confirmed','seated','completed','cancelled','no_show')),
  source        text NOT NULL CHECK (source IN ('staff','online','phone','walk_in')),
  occasion      text,
  notes         text,
  guest_token   text NOT NULL UNIQUE,
  cancel_reason text,
  order_id      uuid REFERENCES orders(id) ON DELETE SET NULL,
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX reservations_day ON reservations (restaurant_id, branch_id, starts_at);
CREATE INDEX reservations_table ON reservations (table_id, starts_at) WHERE status IN ('requested','confirmed','seated');

-- A table can't hold two live bookings at once.
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE reservations ADD CONSTRAINT reservations_no_overlap EXCLUDE USING gist (
  table_id WITH =, tstzrange(starts_at, ends_at) WITH &&
) WHERE (table_id IS NOT NULL AND status IN ('requested','confirmed','seated'));

-- The UPI id shown as a QR on the customer display.
ALTER TABLE billing_settings ADD COLUMN upi_id text;

-- Customers from orders already taken, by phone.
INSERT INTO customers (restaurant_id, name, phone, created_at)
SELECT DISTINCT ON (o.restaurant_id, regexp_replace(o.customer_phone, '\D', '', 'g'))
  o.restaurant_id, o.customer_name, regexp_replace(o.customer_phone, '\D', '', 'g'), o.created_at
FROM orders o WHERE length(regexp_replace(coalesce(o.customer_phone,''), '\D', '', 'g')) >= 6
ORDER BY o.restaurant_id, regexp_replace(o.customer_phone, '\D', '', 'g'), o.created_at
ON CONFLICT DO NOTHING;
UPDATE orders o SET customer_id = c.id FROM customers c
WHERE c.restaurant_id = o.restaurant_id AND c.phone = regexp_replace(o.customer_phone, '\D', '', 'g') AND o.customer_id IS NULL;

CREATE OR REPLACE FUNCTION rd_seed_phase4(rid uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO delivery_settings (restaurant_id) VALUES (rid) ON CONFLICT DO NOTHING;
  INSERT INTO reservation_settings (restaurant_id) VALUES (rid) ON CONFLICT DO NOTHING;
$$;

UPDATE roles SET permissions = array_append(permissions, 'delivery.manage') WHERE name IN ('Manager','Cashier') AND NOT is_owner AND NOT 'delivery.manage' = ANY(permissions);

ALTER TABLE order_events ADD COLUMN note text;

-- Which order the screen facing the guest shows, per branch.
CREATE TABLE customer_displays (
  branch_id  uuid PRIMARY KEY REFERENCES branches(id) ON DELETE CASCADE,
  order_id   uuid REFERENCES orders(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
