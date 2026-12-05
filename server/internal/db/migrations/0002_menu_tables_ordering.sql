-- Phase 1: menu, areas and tables, QR ordering, waiter requests, guest payments.

CREATE TABLE menu_categories (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id  uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name           text NOT NULL,
  description    text NOT NULL DEFAULT '',
  sort           int NOT NULL DEFAULT 0,
  is_active      boolean NOT NULL DEFAULT true,
  available_from time,          -- with available_to: shown only in this window (local time), e.g. breakfast
  available_to   time,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX menu_categories_restaurant ON menu_categories (restaurant_id, sort);

CREATE TABLE menu_items (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  category_id   uuid NOT NULL REFERENCES menu_categories(id) ON DELETE CASCADE,
  name          text NOT NULL,
  description   text NOT NULL DEFAULT '',
  price         bigint NOT NULL CHECK (price >= 0),  -- minor units; with variants, the variant's price is used
  image         text,                                -- media file name
  diet          text CHECK (diet IN ('veg','non_veg','egg','vegan')),
  allergens     text[] NOT NULL DEFAULT '{}',
  is_available  boolean NOT NULL DEFAULT true,       -- false: sold out today, still listed
  is_active     boolean NOT NULL DEFAULT true,       -- false: hidden from guests
  sort          int NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX menu_items_category ON menu_items (category_id, sort);
CREATE INDEX menu_items_restaurant ON menu_items (restaurant_id);

CREATE TABLE item_variants (
  id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  name    text NOT NULL,
  price   bigint NOT NULL CHECK (price >= 0),
  sort    int NOT NULL DEFAULT 0
);
CREATE INDEX item_variants_item ON item_variants (item_id, sort);

-- Add-ons ("Extra cheese", "Choose a dip"): a group with a min and max choice, attached to many items.
CREATE TABLE modifier_groups (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name          text NOT NULL,
  min_select    int NOT NULL DEFAULT 0 CHECK (min_select >= 0),
  max_select    int NOT NULL DEFAULT 1 CHECK (max_select >= 1),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (max_select >= min_select)
);

CREATE TABLE modifier_options (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id     uuid NOT NULL REFERENCES modifier_groups(id) ON DELETE CASCADE,
  name         text NOT NULL,
  price        bigint NOT NULL DEFAULT 0 CHECK (price >= 0),
  is_available boolean NOT NULL DEFAULT true,
  sort         int NOT NULL DEFAULT 0
);
CREATE INDEX modifier_options_group ON modifier_options (group_id, sort);

CREATE TABLE item_modifier_groups (
  item_id  uuid NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  group_id uuid NOT NULL REFERENCES modifier_groups(id) ON DELETE CASCADE,
  sort     int NOT NULL DEFAULT 0,
  PRIMARY KEY (item_id, group_id)
);

CREATE TABLE areas (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  branch_id     uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  name          text NOT NULL,
  sort          int NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (branch_id, name)
);

CREATE TABLE tables (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  branch_id     uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  area_id       uuid REFERENCES areas(id) ON DELETE SET NULL,
  name          text NOT NULL,
  seats         int NOT NULL DEFAULT 4 CHECK (seats BETWEEN 1 AND 100),
  qr_token      text NOT NULL UNIQUE,   -- in the table's QR link; regenerating it retires printed codes
  is_active     boolean NOT NULL DEFAULT true,
  sort          int NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (branch_id, name)
);

-- Ordering site settings, one row per restaurant.
CREATE TABLE ordering_settings (
  restaurant_id   uuid PRIMARY KEY REFERENCES restaurants(id) ON DELETE CASCADE,
  enabled         boolean NOT NULL DEFAULT true,
  pay_mode        text NOT NULL DEFAULT 'later' CHECK (pay_mode IN ('later','now','either')),
  takeaway        boolean NOT NULL DEFAULT false,  -- a counter QR that orders without a table
  accent          text NOT NULL DEFAULT '#0e7470',
  logo            text,
  cover           text,
  welcome         text NOT NULL DEFAULT '',
  ask_name        boolean NOT NULL DEFAULT true,
  ask_phone       boolean NOT NULL DEFAULT false,
  -- The restaurant's own gateway accounts for guest payments, encrypted with APP_SECRET.
  gateway         text CHECK (gateway IN ('stripe','razorpay')),
  gateway_public  text,
  gateway_secret  bytea,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE order_counters (
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  day           date NOT NULL,
  n             int NOT NULL,
  PRIMARY KEY (restaurant_id, day)
);

CREATE TABLE orders (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id   uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  branch_id       uuid NOT NULL REFERENCES branches(id),
  table_id        uuid REFERENCES tables(id) ON DELETE SET NULL,
  table_name      text,                -- kept as it was when ordered
  number          int NOT NULL,        -- shown as #12; restarts each day
  source          text NOT NULL CHECK (source IN ('qr','pos','kiosk','online')),
  type            text NOT NULL CHECK (type IN ('dine_in','takeaway','delivery')),
  status          text NOT NULL CHECK (status IN ('placed','accepted','preparing','ready','served','completed','cancelled')),
  customer_name   text,
  customer_phone  text,
  note            text,
  subtotal        bigint NOT NULL,
  total           bigint NOT NULL,
  currency        text NOT NULL,
  payment_status  text NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid','pending','paid','refunded')),
  payment_method  text,                -- online, cash, card, upi
  pay_online      boolean NOT NULL DEFAULT false, -- the guest chose to pay online before the kitchen starts
  guest_token     text NOT NULL UNIQUE, -- lets the guest who placed it follow it, nothing else
  cancel_reason   text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX orders_restaurant_open ON orders (restaurant_id, created_at DESC);
CREATE INDEX orders_status ON orders (restaurant_id, status) WHERE status NOT IN ('completed','cancelled');

CREATE TABLE order_items (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id    uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  item_id     uuid REFERENCES menu_items(id) ON DELETE SET NULL,
  name        text NOT NULL,
  variant     text,
  modifiers   jsonb NOT NULL DEFAULT '[]', -- [{"name": "Extra cheese", "price": 3000}]
  unit_price  bigint NOT NULL,             -- item or variant plus modifiers, for one
  quantity    int NOT NULL CHECK (quantity BETWEEN 1 AND 99),
  note        text,
  line_total  bigint NOT NULL
);
CREATE INDEX order_items_order ON order_items (order_id);

CREATE TABLE order_events (
  id         bigserial PRIMARY KEY,
  order_id   uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status     text NOT NULL,
  user_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE guest_payments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id        uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  restaurant_id   uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  amount          bigint NOT NULL,
  currency        text NOT NULL,
  gateway         text NOT NULL CHECK (gateway IN ('stripe','razorpay','simulator')),
  gateway_ref     text,
  gateway_payment text,
  status          text NOT NULL CHECK (status IN ('pending','paid','failed')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  paid_at         timestamptz
);
CREATE INDEX guest_payments_order ON guest_payments (order_id);

CREATE TABLE waiter_requests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  branch_id     uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  table_id      uuid REFERENCES tables(id) ON DELETE CASCADE,
  table_name    text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('waiter','bill','water')),
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open','done')),
  resolved_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  resolved_at   timestamptz
);
CREATE INDEX waiter_requests_open ON waiter_requests (restaurant_id) WHERE status = 'open';

INSERT INTO ordering_settings (restaurant_id) SELECT id FROM restaurants ON CONFLICT DO NOTHING;
