-- Standee QR codes: printed in bulk before anyone knows which restaurant they're for. Each code is a short
-- permanent link (restrodine.net/q/CODE). A salesperson links it to a restaurant, or one of its tables, on
-- the spot. Codes are never deleted, so a printed standee can always be traced and relinked.

-- Sales staff work for the platform: they create digital-menu restaurants and link standees, nothing else.
ALTER TABLE users ADD COLUMN is_sales boolean NOT NULL DEFAULT false;

CREATE TABLE qr_batches (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  size        int NOT NULL,
  note        text NOT NULL DEFAULT '',
  -- The salesperson carrying this batch; only they (or an admin) may link its codes. NULL: anyone in sales.
  assigned_to uuid REFERENCES users(id),
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE qr_codes (
  code          text PRIMARY KEY,             -- 7 characters, upper case, no look-alikes (0/O, 1/I/L)
  batch_id      uuid REFERENCES qr_batches(id), -- NULL for a restaurant's own codes (own below)
  -- own: made for the restaurant by the app (its menu, table, waitlist and booking QR codes in Print studio),
  -- not taken from printed stock. purpose says where an own code goes.
  own           boolean NOT NULL DEFAULT false,
  purpose       text NOT NULL DEFAULT 'menu' CHECK (purpose IN ('menu','table','wait','book')),
  restaurant_id uuid REFERENCES restaurants(id) ON DELETE SET NULL,
  table_id      uuid REFERENCES tables(id) ON DELETE SET NULL,
  linked_by     uuid REFERENCES users(id),
  linked_at     timestamptz,
  disabled_at   timestamptz,                  -- lost or damaged: scans show "no longer in use"
  scans         bigint NOT NULL DEFAULT 0,
  last_scan_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX qr_codes_batch ON qr_codes (batch_id);
CREATE INDEX qr_codes_restaurant ON qr_codes (restaurant_id) WHERE restaurant_id IS NOT NULL;
-- One live own code per restaurant, purpose and table.
CREATE UNIQUE INDEX qr_codes_own ON qr_codes (restaurant_id, purpose, coalesce(table_id, '00000000-0000-0000-0000-000000000000'::uuid))
  WHERE own AND disabled_at IS NULL;

-- Scans per code per day, for "your menu was scanned 1,240 times this month".
CREATE TABLE qr_scan_days (
  code text NOT NULL REFERENCES qr_codes(code),
  day  date NOT NULL,
  n    int NOT NULL DEFAULT 0,
  PRIMARY KEY (code, day)
);
