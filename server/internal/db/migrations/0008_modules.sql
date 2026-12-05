-- Phase 6: kitchen stations, inventory and recipes, POS terminals, kiosks, loyalty,
-- SMS and WhatsApp messages, custom domains.

-- A plan feature check usable from triggers.
CREATE OR REPLACE FUNCTION rd_has_feature(rid uuid, f text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM restaurants re JOIN plans p ON p.id = re.plan_id WHERE re.id = rid AND f = ANY(p.features))
$$;

-- ------------------------------------------------------------------ kitchen stations
-- Tickets split by station: the grill gets the kebabs, the bar gets the drinks.
-- An item goes to its own station, else its category's, else the main kitchen (no station).
CREATE TABLE kitchen_stations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name          text NOT NULL,
  sort          int NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, name)
);
ALTER TABLE menu_categories ADD COLUMN station_id uuid REFERENCES kitchen_stations(id) ON DELETE SET NULL;
ALTER TABLE menu_items ADD COLUMN station_id uuid REFERENCES kitchen_stations(id) ON DELETE SET NULL;
ALTER TABLE kots ADD COLUMN station_id uuid REFERENCES kitchen_stations(id) ON DELETE SET NULL;
ALTER TABLE kots ADD COLUMN station_name text;  -- kept for the printed ticket if the station is renamed or removed

-- ------------------------------------------------------------------ inventory
-- Stock items are shared by the restaurant; quantities are kept per branch.
CREATE TABLE stock_items (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name          text NOT NULL,
  unit          text NOT NULL CHECK (unit IN ('g','kg','ml','l','pc')),
  category      text NOT NULL DEFAULT '',
  reorder_level numeric(14,3) NOT NULL DEFAULT 0 CHECK (reorder_level >= 0),
  cost          numeric(18,4) NOT NULL DEFAULT 0 CHECK (cost >= 0), -- average cost of one unit, in minor units
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, name)
);

CREATE TABLE stock_levels (
  stock_item_id uuid NOT NULL REFERENCES stock_items(id) ON DELETE CASCADE,
  branch_id     uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  qty           numeric(14,3) NOT NULL DEFAULT 0,  -- can go below zero when sales outrun what was recorded
  PRIMARY KEY (stock_item_id, branch_id)
);

-- What one portion uses. variant NULL: every size; a name: that size only, on top of the every-size lines.
CREATE TABLE recipe_lines (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id       uuid NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  variant       text,
  stock_item_id uuid NOT NULL REFERENCES stock_items(id) ON DELETE CASCADE,
  qty           numeric(14,3) NOT NULL CHECK (qty > 0),
  UNIQUE NULLS NOT DISTINCT (item_id, variant, stock_item_id)
);
CREATE INDEX recipe_lines_stock ON recipe_lines (stock_item_id);

CREATE TABLE stock_movements (
  id            bigserial PRIMARY KEY,
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  branch_id     uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  stock_item_id uuid NOT NULL REFERENCES stock_items(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('purchase','sale','return','waste','count','transfer_in','transfer_out')),
  qty           numeric(14,3) NOT NULL,         -- signed: + into stock, - out of stock
  unit_cost     numeric(18,4) NOT NULL DEFAULT 0,
  order_id      uuid REFERENCES orders(id) ON DELETE SET NULL,
  order_item_id uuid REFERENCES order_items(id) ON DELETE SET NULL,
  supplier      text,
  reference     text,
  note          text,
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_movements_item ON stock_movements (stock_item_id, created_at DESC);
CREATE INDEX stock_movements_day ON stock_movements (restaurant_id, created_at);
CREATE INDEX stock_movements_order_item ON stock_movements (order_item_id) WHERE order_item_id IS NOT NULL;

ALTER TABLE order_items ADD COLUMN stock_done boolean NOT NULL DEFAULT false;

-- Takes stock for an order's lines once they are committed (accepted, sent to the kitchen).
CREATE OR REPLACE FUNCTION rd_consume_stock(oid uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE o record;
BEGIN
  SELECT id, restaurant_id, branch_id INTO o FROM orders WHERE id = oid AND status NOT IN ('placed','cancelled');
  IF NOT FOUND OR NOT rd_has_feature(o.restaurant_id, 'inventory') THEN RETURN; END IF;
  WITH todo AS (
    UPDATE order_items SET stock_done = true
    WHERE order_id = oid AND voided_at IS NULL AND NOT stock_done
    RETURNING id, item_id, variant, quantity
  ), used AS (
    SELECT t.id AS order_item_id, rl.stock_item_id, sum(rl.qty * t.quantity) AS qty
    FROM todo t JOIN recipe_lines rl ON rl.item_id = t.item_id AND (rl.variant IS NULL OR rl.variant = t.variant)
    GROUP BY t.id, rl.stock_item_id
  ), mv AS (
    INSERT INTO stock_movements (restaurant_id, branch_id, stock_item_id, kind, qty, unit_cost, order_id, order_item_id)
    SELECT o.restaurant_id, o.branch_id, u.stock_item_id, 'sale', -u.qty, si.cost, oid, u.order_item_id
    FROM used u JOIN stock_items si ON si.id = u.stock_item_id
    RETURNING stock_item_id, qty
  )
  INSERT INTO stock_levels (stock_item_id, branch_id, qty)
  SELECT stock_item_id, o.branch_id, sum(qty) FROM mv GROUP BY stock_item_id
  ON CONFLICT (stock_item_id, branch_id) DO UPDATE SET qty = stock_levels.qty + EXCLUDED.qty;
END $$;

-- Puts stock back for lines removed before the kitchen started on them (no ticket, or a ticket still new).
-- Once cooking started the food is used, so nothing comes back.
CREATE OR REPLACE FUNCTION rd_return_stock(oid uuid, iid uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE o record;
BEGIN
  SELECT id, restaurant_id, branch_id INTO o FROM orders WHERE id = oid;
  IF NOT FOUND THEN RETURN; END IF;
  WITH back AS (
    UPDATE order_items i SET stock_done = false
    WHERE i.order_id = oid AND (iid IS NULL OR i.id = iid) AND i.stock_done
      AND (i.kot_id IS NULL OR EXISTS (SELECT 1 FROM kots k WHERE k.id = i.kot_id AND k.status = 'new'))
    RETURNING i.id
  ), mv AS (
    INSERT INTO stock_movements (restaurant_id, branch_id, stock_item_id, kind, qty, unit_cost, order_id, order_item_id)
    SELECT m.restaurant_id, m.branch_id, m.stock_item_id, 'return', -m.qty, m.unit_cost, oid, m.order_item_id
    FROM stock_movements m JOIN back b ON b.id = m.order_item_id
    WHERE m.kind = 'sale'
      AND NOT EXISTS (SELECT 1 FROM stock_movements r WHERE r.order_item_id = m.order_item_id AND r.kind = 'return' AND r.stock_item_id = m.stock_item_id AND r.id > m.id)
    RETURNING stock_item_id, qty
  )
  INSERT INTO stock_levels (stock_item_id, branch_id, qty)
  SELECT stock_item_id, o.branch_id, sum(qty) FROM mv GROUP BY stock_item_id
  ON CONFLICT (stock_item_id, branch_id) DO UPDATE SET qty = stock_levels.qty + EXCLUDED.qty;
END $$;

-- ------------------------------------------------------------------ loyalty
CREATE TABLE loyalty_settings (
  restaurant_id uuid PRIMARY KEY REFERENCES restaurants(id) ON DELETE CASCADE,
  enabled       boolean NOT NULL DEFAULT false,
  earn_spend    bigint NOT NULL DEFAULT 10000 CHECK (earn_spend > 0),   -- every this much spent (minor units)...
  earn_points   int NOT NULL DEFAULT 1 CHECK (earn_points BETWEEN 1 AND 10000), -- ...earns this many points
  point_value   bigint NOT NULL DEFAULT 100 CHECK (point_value > 0),    -- one point is worth this much off a bill
  min_redeem    int NOT NULL DEFAULT 50 CHECK (min_redeem >= 1),
  max_redeem_bp int NOT NULL DEFAULT 5000 CHECK (max_redeem_bp BETWEEN 100 AND 10000), -- at most this share of a bill
  updated_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE customers ADD COLUMN points int NOT NULL DEFAULT 0;

CREATE TABLE loyalty_ledger (
  id            bigserial PRIMARY KEY,
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  customer_id   uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  order_id      uuid REFERENCES orders(id) ON DELETE SET NULL,
  payment_id    uuid REFERENCES order_payments(id) ON DELETE SET NULL,
  kind          text NOT NULL CHECK (kind IN ('earn','redeem','adjust','reverse')),
  points        int NOT NULL,
  note          text,
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX loyalty_ledger_customer ON loyalty_ledger (customer_id, created_at DESC);
CREATE UNIQUE INDEX loyalty_earn_once ON loyalty_ledger (order_id) WHERE kind = 'earn';

ALTER TABLE order_payments DROP CONSTRAINT order_payments_method_check;
ALTER TABLE order_payments ADD CONSTRAINT order_payments_method_check CHECK (method IN ('cash','card','upi','online','other','points'));

-- Points for a completed order: on what was paid in money, not on points.
CREATE OR REPLACE FUNCTION rd_loyalty_earn(oid uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE o record; ls record; paid bigint; pts int;
BEGIN
  SELECT id, restaurant_id, customer_id INTO o FROM orders WHERE id = oid AND customer_id IS NOT NULL;
  IF NOT FOUND OR NOT rd_has_feature(o.restaurant_id, 'loyalty') THEN RETURN; END IF;
  SELECT * INTO ls FROM loyalty_settings WHERE restaurant_id = o.restaurant_id AND enabled;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT coalesce(sum(amount), 0) INTO paid FROM order_payments WHERE order_id = oid AND voided_at IS NULL AND method <> 'points';
  pts := (paid / ls.earn_spend)::int * ls.earn_points;
  IF pts <= 0 THEN RETURN; END IF;
  INSERT INTO loyalty_ledger (restaurant_id, customer_id, order_id, kind, points)
  VALUES (o.restaurant_id, o.customer_id, oid, 'earn', pts) ON CONFLICT DO NOTHING;
  IF FOUND THEN UPDATE customers SET points = points + pts WHERE id = o.customer_id; END IF;
END $$;

-- ------------------------------------------------------------------ triggers that keep stock and points in step
CREATE OR REPLACE FUNCTION rd_order_status_hook() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'cancelled' THEN
    PERFORM rd_return_stock(NEW.id, NULL);
  ELSIF OLD.status = 'placed' AND NEW.status <> 'placed' THEN
    PERFORM rd_consume_stock(NEW.id);
  END IF;
  IF NEW.status = 'completed' THEN
    PERFORM rd_consume_stock(NEW.id);
    PERFORM rd_loyalty_earn(NEW.id);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER orders_status_hook AFTER UPDATE OF status ON orders
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION rd_order_status_hook();

CREATE OR REPLACE FUNCTION rd_item_added_hook() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM rd_consume_stock(NEW.order_id);
  RETURN NULL;
END $$;
CREATE TRIGGER order_items_added AFTER INSERT ON order_items FOR EACH ROW EXECUTE FUNCTION rd_item_added_hook();

CREATE OR REPLACE FUNCTION rd_item_voided_hook() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM rd_return_stock(NEW.order_id, NEW.id);
  RETURN NULL;
END $$;
CREATE TRIGGER order_items_voided AFTER UPDATE OF voided_at ON order_items
  FOR EACH ROW WHEN (OLD.voided_at IS NULL AND NEW.voided_at IS NOT NULL) EXECUTE FUNCTION rd_item_voided_hook();

-- ------------------------------------------------------------------ POS terminals
CREATE TABLE pos_terminals (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  branch_id     uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  name          text NOT NULL,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (branch_id, name)
);
-- Each terminal keeps its own cash drawer. NULL terminal: the branch's single register, as before.
ALTER TABLE register_sessions ADD COLUMN terminal_id uuid REFERENCES pos_terminals(id) ON DELETE RESTRICT;
DROP INDEX register_one_open;
CREATE UNIQUE INDEX register_one_open ON register_sessions (branch_id, coalesce(terminal_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE closed_at IS NULL;
ALTER TABLE order_payments ADD COLUMN terminal_id uuid REFERENCES pos_terminals(id) ON DELETE SET NULL;

-- ------------------------------------------------------------------ kiosks
CREATE TABLE kiosks (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id  uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  branch_id      uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  name           text NOT NULL,
  token          text NOT NULL UNIQUE,
  dine_in        boolean NOT NULL DEFAULT true,   -- offer "Eat here" as well as "Take away"
  pay_online     boolean NOT NULL DEFAULT false,  -- false: every order is paid at the counter
  is_active      boolean NOT NULL DEFAULT true,
  last_seen_at   timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, name)
);
ALTER TABLE orders ADD COLUMN kiosk_id uuid REFERENCES kiosks(id) ON DELETE SET NULL;

-- ------------------------------------------------------------------ SMS and WhatsApp
CREATE TABLE messaging_settings (
  restaurant_id   uuid PRIMARY KEY REFERENCES restaurants(id) ON DELETE CASCADE,
  sms_enabled     boolean NOT NULL DEFAULT false,
  sms_provider    text CHECK (sms_provider IN ('twilio','msg91')),
  sms_account     text,          -- Twilio account SID / MSG91 auth key id (not secret)
  sms_secret      text,          -- sealed with the app secret
  sms_sender      text,          -- Twilio "from" number / MSG91 sender id
  wa_enabled      boolean NOT NULL DEFAULT false,
  wa_phone_id     text,          -- WhatsApp Cloud API phone number id
  wa_token        text,          -- sealed
  wa_templates    jsonb NOT NULL DEFAULT '{}', -- {"order_ready": {"name": "...", "lang": "en"}}
  events          text[] NOT NULL DEFAULT '{order_ready,booking_confirmed,out_for_delivery}',
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE message_outbox (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  channel       text NOT NULL CHECK (channel IN ('sms','whatsapp')),
  to_phone      text NOT NULL,   -- E.164
  event         text NOT NULL,
  params        text[] NOT NULL DEFAULT '{}',
  body          text NOT NULL,
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','failed')),
  attempts      int NOT NULL DEFAULT 0,
  error         text,
  provider_id   text,
  ref_id        uuid,            -- the order or booking it is about
  next_try_at   timestamptz NOT NULL DEFAULT now(),
  created_at    timestamptz NOT NULL DEFAULT now(),
  sent_at       timestamptz
);
CREATE INDEX message_outbox_due ON message_outbox (next_try_at) WHERE status = 'queued';
CREATE INDEX message_outbox_restaurant ON message_outbox (restaurant_id, created_at DESC);
CREATE UNIQUE INDEX message_outbox_once ON message_outbox (ref_id, event, channel) WHERE ref_id IS NOT NULL;

-- ------------------------------------------------------------------ custom domains
CREATE TABLE custom_domains (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  hostname      text NOT NULL UNIQUE,
  token         text NOT NULL,
  verified_at   timestamptz,
  checked_at    timestamptz,
  last_error    text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX custom_domains_restaurant ON custom_domains (restaurant_id);

-- ------------------------------------------------------------------ permissions
UPDATE roles SET permissions = array_append(permissions, 'inventory.manage')
  WHERE name = 'Manager' AND NOT is_owner AND NOT 'inventory.manage' = ANY(permissions);
UPDATE roles SET permissions = array_append(permissions, 'inventory.view')
  WHERE name IN ('Manager','Chef') AND NOT is_owner AND NOT 'inventory.view' = ANY(permissions);

-- A refund on a completed order takes back the points that money earned (never more than were earned).
CREATE OR REPLACE FUNCTION rd_loyalty_refund(oid uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE o record; ls record; earned int; taken int; refunded bigint; due int;
BEGIN
  SELECT id, restaurant_id, customer_id INTO o FROM orders WHERE id = oid AND customer_id IS NOT NULL;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT coalesce(sum(points),0) INTO earned FROM loyalty_ledger WHERE order_id = oid AND kind = 'earn';
  IF earned <= 0 THEN RETURN; END IF;
  SELECT * INTO ls FROM loyalty_settings WHERE restaurant_id = o.restaurant_id;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT coalesce(-sum(points),0) INTO taken FROM loyalty_ledger WHERE order_id = oid AND kind = 'reverse' AND payment_id IS NULL;
  SELECT coalesce(-sum(amount),0) INTO refunded FROM order_payments WHERE order_id = oid AND kind = 'refund' AND voided_at IS NULL;
  due := least(earned, ceil(refunded::numeric / ls.earn_spend)::int * ls.earn_points) - taken;
  IF due <= 0 THEN RETURN; END IF;
  INSERT INTO loyalty_ledger (restaurant_id, customer_id, order_id, kind, points, note)
  VALUES (o.restaurant_id, o.customer_id, oid, 'reverse', -due, 'Refund');
  UPDATE customers SET points = points - due WHERE id = o.customer_id;
END $$;
