-- Phase 3: taxes, discounts, service charge, bills, split payments, refunds, cash register, expenses.
-- Money is always minor units (paise, cents). Rates are basis points: 500 = 5%.

-- How a restaurant bills. One row per restaurant.
CREATE TABLE billing_settings (
  restaurant_id          uuid PRIMARY KEY REFERENCES restaurants(id) ON DELETE CASCADE,
  prices_include_tax     boolean NOT NULL DEFAULT false,
  service_charge_bp      int NOT NULL DEFAULT 0 CHECK (service_charge_bp BETWEEN 0 AND 3000),
  service_charge_types   text[] NOT NULL DEFAULT '{dine_in}',
  service_charge_taxable boolean NOT NULL DEFAULT true,
  round_total            boolean NOT NULL DEFAULT true,   -- round the bill to a whole unit
  bill_prefix            text NOT NULL DEFAULT '',
  fy_start_month         int NOT NULL DEFAULT 4 CHECK (fy_start_month BETWEEN 1 AND 12), -- bill numbers restart each financial year
  bill_header            text NOT NULL DEFAULT '',
  bill_footer            text NOT NULL DEFAULT 'Thank you, visit again.',
  require_register       boolean NOT NULL DEFAULT true,   -- cash needs an open cash register
  updated_at             timestamptz NOT NULL DEFAULT now()
);

-- A tax group is what a menu item is taxed at, e.g. "GST 5%" made of CGST 2.5% and SGST 2.5%.
CREATE TABLE tax_groups (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name          text NOT NULL,
  is_default    boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, name)
);
CREATE UNIQUE INDEX tax_groups_one_default ON tax_groups (restaurant_id) WHERE is_default;

CREATE TABLE tax_components (
  id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES tax_groups(id) ON DELETE CASCADE,
  name     text NOT NULL,
  rate_bp  int NOT NULL CHECK (rate_bp BETWEEN 0 AND 10000),
  sort     int NOT NULL DEFAULT 0
);
CREATE INDEX tax_components_group ON tax_components (group_id, sort);

ALTER TABLE menu_items ADD COLUMN tax_group_id uuid REFERENCES tax_groups(id) ON DELETE SET NULL; -- null: the default group

-- Each line keeps the taxes it was sold with, so changing a rate never rewrites past bills.
ALTER TABLE order_items ADD COLUMN taxes jsonb NOT NULL DEFAULT '[]'; -- [{"name":"CGST","rateBp":250}]

ALTER TABLE orders DROP CONSTRAINT orders_payment_status_check;
ALTER TABLE orders
  ADD CONSTRAINT orders_payment_status_check CHECK (payment_status IN ('unpaid','pending','partial','paid','refunded')),
  ADD COLUMN discount_kind     text CHECK (discount_kind IN ('percent','amount')),
  ADD COLUMN discount_value    bigint NOT NULL DEFAULT 0,  -- basis points for percent, minor units for amount
  ADD COLUMN discount_reason   text,
  ADD COLUMN discount_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN discount_amount   bigint NOT NULL DEFAULT 0,
  ADD COLUMN service_charge    bigint NOT NULL DEFAULT 0,
  ADD COLUMN tax_total         bigint NOT NULL DEFAULT 0,
  ADD COLUMN tax_inclusive     boolean NOT NULL DEFAULT false,
  ADD COLUMN rounding          bigint NOT NULL DEFAULT 0,
  ADD COLUMN paid_amount       bigint NOT NULL DEFAULT 0,  -- payments less refunds
  ADD COLUMN bill_no           text,
  ADD COLUMN billed_at         timestamptz,
  ADD COLUMN completed_at      timestamptz;
CREATE UNIQUE INDEX orders_bill_no ON orders (restaurant_id, bill_no) WHERE bill_no IS NOT NULL;
CREATE INDEX orders_billed ON orders (restaurant_id, branch_id, billed_at);

-- The tax lines on an order, recomputed while the order is open.
CREATE TABLE order_taxes (
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  name     text NOT NULL,
  rate_bp  int NOT NULL,
  base     bigint NOT NULL,
  amount   bigint NOT NULL,
  PRIMARY KEY (order_id, name, rate_bp)
);

CREATE TABLE bill_counters (
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  series        text NOT NULL,   -- the financial year, e.g. 25-26
  n             int NOT NULL,
  PRIMARY KEY (restaurant_id, series)
);

-- A cash drawer shift at a branch: opened with a float, closed with a count.
CREATE TABLE register_sessions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id  uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  branch_id      uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  number         int NOT NULL,     -- Z 41, counts up per restaurant
  opened_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  opened_at      timestamptz NOT NULL DEFAULT now(),
  opening_float  bigint NOT NULL CHECK (opening_float >= 0),
  closed_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  closed_at      timestamptz,
  expected_cash  bigint,
  counted_cash   bigint,
  close_note     text,
  UNIQUE (restaurant_id, number)
);
CREATE UNIQUE INDEX register_one_open ON register_sessions (branch_id) WHERE closed_at IS NULL;

-- Money taken or given back on an order. Refunds are negative.
CREATE TABLE order_payments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  branch_id     uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  order_id      uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  session_id    uuid REFERENCES register_sessions(id) ON DELETE SET NULL,
  kind          text NOT NULL CHECK (kind IN ('payment','refund')),
  method        text NOT NULL CHECK (method IN ('cash','card','upi','online','other')),
  amount        bigint NOT NULL,  -- positive for payments, negative for refunds
  tendered      bigint,           -- cash handed over; change = tendered - amount
  reference     text,
  reason        text,
  voided_at     timestamptz,
  voided_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  void_reason   text,
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX order_payments_order ON order_payments (order_id);
CREATE INDEX order_payments_session ON order_payments (session_id);
CREATE INDEX order_payments_day ON order_payments (restaurant_id, branch_id, created_at);

CREATE TABLE cash_movements (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES register_sessions(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('in','out')),
  amount     bigint NOT NULL CHECK (amount > 0),
  reason     text NOT NULL,
  expense_id uuid,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX cash_movements_session ON cash_movements (session_id);

CREATE TABLE expense_categories (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name          text NOT NULL,
  UNIQUE (restaurant_id, name)
);

CREATE TABLE expenses (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  branch_id     uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  category_id   uuid REFERENCES expense_categories(id) ON DELETE SET NULL,
  spent_on      date NOT NULL,
  amount        bigint NOT NULL CHECK (amount > 0),
  vendor        text,
  note          text,
  paid_with     text NOT NULL CHECK (paid_with IN ('register','cash','card','bank','upi','other')),
  movement_id   uuid REFERENCES cash_movements(id) ON DELETE SET NULL,
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz
);
CREATE INDEX expenses_day ON expenses (restaurant_id, spent_on) WHERE deleted_at IS NULL;

-- Defaults for a restaurant, by country. Called here for existing restaurants and at signup.
CREATE FUNCTION rd_seed_billing(rid uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  c text;
  g uuid;
BEGIN
  SELECT country INTO c FROM restaurants WHERE id = rid;
  INSERT INTO billing_settings (restaurant_id, prices_include_tax, fy_start_month)
  VALUES (rid, c NOT IN ('IN','US','CA'), CASE c WHEN 'IN' THEN 4 WHEN 'GB' THEN 4 WHEN 'AU' THEN 7 ELSE 1 END)
  ON CONFLICT DO NOTHING;
  IF EXISTS (SELECT 1 FROM tax_groups WHERE restaurant_id = rid) THEN RETURN; END IF;
  IF c = 'IN' THEN
    INSERT INTO tax_groups (restaurant_id, name, is_default) VALUES (rid, 'GST 5%', true) RETURNING id INTO g;
    INSERT INTO tax_components (group_id, name, rate_bp, sort) VALUES (g, 'CGST', 250, 0), (g, 'SGST', 250, 1);
    INSERT INTO tax_groups (restaurant_id, name) VALUES (rid, 'GST 18%') RETURNING id INTO g;
    INSERT INTO tax_components (group_id, name, rate_bp, sort) VALUES (g, 'CGST', 900, 0), (g, 'SGST', 900, 1);
    INSERT INTO tax_groups (restaurant_id, name) VALUES (rid, 'No tax');
  ELSE
    INSERT INTO tax_groups (restaurant_id, name, is_default) VALUES (rid, 'No tax', true);
  END IF;
  INSERT INTO expense_categories (restaurant_id, name)
  SELECT rid, n FROM unnest(ARRAY['Groceries','Vegetables','Meat and fish','Dairy','Gas and fuel','Repairs','Salaries','Rent','Utilities','Other']) n
  ON CONFLICT DO NOTHING;
END $$;

SELECT rd_seed_billing(id) FROM restaurants;

-- Past orders: nothing changes on the bill, but the paid amount is known.
UPDATE orders SET paid_amount = total, completed_at = CASE WHEN status = 'completed' THEN updated_at END WHERE payment_status = 'paid';
UPDATE orders SET completed_at = updated_at WHERE status = 'completed' AND completed_at IS NULL;
INSERT INTO order_payments (restaurant_id, branch_id, order_id, kind, method, amount, created_at)
SELECT restaurant_id, branch_id, id, 'payment', coalesce(payment_method, 'other'), total, updated_at FROM orders WHERE payment_status = 'paid';

-- Managers may give discounts; owners can grant it to other roles.
UPDATE roles SET permissions = array_append(permissions, 'discounts.give') WHERE name = 'Manager' AND NOT is_owner AND NOT 'discounts.give' = ANY(permissions);
