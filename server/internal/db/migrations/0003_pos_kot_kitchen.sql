-- Phase 2: staff POS orders, kitchen order tickets (KOT), kitchen display.

-- A KOT is one batch of items sent to the kitchen. An order gets a new KOT each time more items are added.
CREATE TABLE kots (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  branch_id     uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  order_id      uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  number        int NOT NULL,          -- KOT 14; restarts each day
  status        text NOT NULL DEFAULT 'new' CHECK (status IN ('new','preparing','ready','served','cancelled')),
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  started_at    timestamptz,
  ready_at      timestamptz
);
CREATE INDEX kots_order ON kots (order_id);
CREATE INDEX kots_active ON kots (restaurant_id, branch_id, created_at) WHERE status IN ('new','preparing','ready');

CREATE TABLE kot_counters (
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  day           date NOT NULL,
  n             int NOT NULL,
  PRIMARY KEY (restaurant_id, day)
);

ALTER TABLE order_items
  ADD COLUMN kot_id      uuid REFERENCES kots(id) ON DELETE SET NULL,  -- null: not sent to the kitchen yet
  ADD COLUMN voided_at   timestamptz,
  ADD COLUMN void_reason text,
  ADD COLUMN voided_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN sort        int NOT NULL DEFAULT 0,
  ADD COLUMN created_at  timestamptz NOT NULL DEFAULT now();
CREATE INDEX order_items_kot ON order_items (kot_id);

ALTER TABLE orders
  ADD COLUMN created_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN awaiting_payment boolean NOT NULL DEFAULT false; -- the guest chose to pay online; the kitchen waits for it
CREATE INDEX orders_table_open ON orders (table_id) WHERE status NOT IN ('completed','cancelled');

-- Guest orders go straight to the kitchen without a member of staff accepting them.
ALTER TABLE ordering_settings ADD COLUMN auto_accept boolean NOT NULL DEFAULT false;

-- Orders already accepted before KOTs existed get one ticket each, so the kitchen display shows them.
WITH k AS (
  INSERT INTO kots (restaurant_id, branch_id, order_id, number, status, created_at)
  SELECT restaurant_id, branch_id, id, number,
         CASE status WHEN 'accepted' THEN 'new' WHEN 'preparing' THEN 'preparing' WHEN 'ready' THEN 'ready' ELSE 'served' END, created_at
  FROM orders WHERE status IN ('accepted','preparing','ready','served','completed')
  RETURNING id, order_id
)
UPDATE order_items oi SET kot_id = k.id FROM k WHERE oi.order_id = k.order_id;

-- Continue each day's ticket numbering after the tickets made above.
INSERT INTO kot_counters (restaurant_id, day, n)
SELECT k.restaurant_id, (k.created_at AT TIME ZONE re.timezone)::date, max(k.number)
FROM kots k JOIN restaurants re ON re.id = k.restaurant_id
GROUP BY 1, 2
ON CONFLICT (restaurant_id, day) DO UPDATE SET n = greatest(kot_counters.n, EXCLUDED.n);
