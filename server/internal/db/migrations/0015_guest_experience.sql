-- Pay at table, guest feedback, waitlist and dish pairings.

-- Printed bills carry a QR code: the guest opens their bill on their phone, pays it online or by UPI,
-- and rates the visit.
ALTER TABLE billing_settings ADD COLUMN pay_at_table boolean NOT NULL DEFAULT true,
  ADD COLUMN auto_close boolean NOT NULL DEFAULT true; -- a table order paid in full online is closed and the table freed

CREATE TABLE feedback_settings (
  restaurant_id     uuid PRIMARY KEY REFERENCES restaurants(id) ON DELETE CASCADE,
  enabled           boolean NOT NULL DEFAULT true,
  google_review_url text,
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE feedback (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  branch_id     uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  order_id      uuid NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  rating        smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  food          smallint CHECK (food BETWEEN 1 AND 5),
  service       smallint CHECK (service BETWEEN 1 AND 5),
  comment       text,
  name          text,
  phone         text,
  went_to_google boolean NOT NULL DEFAULT false,
  resolved_at   timestamptz,
  resolved_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  reply_note    text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX feedback_recent ON feedback (restaurant_id, created_at DESC);

CREATE TABLE waitlist_settings (
  restaurant_id uuid PRIMARY KEY REFERENCES restaurants(id) ON DELETE CASCADE,
  self_join     boolean NOT NULL DEFAULT false, -- guests add themselves from a QR code at the door
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE waitlist (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  branch_id     uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  token         text NOT NULL UNIQUE,
  name          text NOT NULL,
  phone         text,
  party_size    int NOT NULL CHECK (party_size BETWEEN 1 AND 50),
  note          text,
  quoted_mins   int CHECK (quoted_mins BETWEEN 0 AND 300),
  status        text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','called','seated','left','cancelled')),
  source        text NOT NULL DEFAULT 'staff' CHECK (source IN ('staff','guest')),
  table_id      uuid REFERENCES tables(id) ON DELETE SET NULL,
  called_at     timestamptz,
  done_at       timestamptz,
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX waitlist_open ON waitlist (restaurant_id, branch_id, created_at) WHERE status IN ('waiting','called');
CREATE INDEX waitlist_called ON waitlist (called_at) WHERE status = 'called';

-- "Goes well with": dishes to suggest when one is in the basket. Set by hand; the rest come from what
-- guests order together.
CREATE TABLE menu_pairings (
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  item_id       uuid NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  pair_id       uuid NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  sort          int NOT NULL DEFAULT 0,
  PRIMARY KEY (item_id, pair_id),
  CHECK (item_id <> pair_id)
);
ALTER TABLE ordering_settings ADD COLUMN upsell boolean NOT NULL DEFAULT true;

-- Messages: a waiting party is told their table is ready.
ALTER TABLE messaging_settings ALTER COLUMN events SET DEFAULT '{order_ready,booking_confirmed,out_for_delivery,table_ready}';

-- New plan features: feedback and suggestions on every plan, the rest from Growth, aggregators on Pro.
UPDATE plans SET features = ARRAY(SELECT DISTINCT unnest(features || '{feedback,upsell}'::text[])) WHERE slug IN ('starter','growth','pro');
UPDATE plans SET features = ARRAY(SELECT DISTINCT unnest(features || '{waitlist,attendance,accounting_export}'::text[])) WHERE slug IN ('growth','pro');
UPDATE plans SET features = ARRAY(SELECT DISTINCT unnest(features || '{aggregators}'::text[])) WHERE slug = 'pro';
-- Managers can plan shifts.
UPDATE roles SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || '{shifts.manage}'::text[])) WHERE name = 'Manager';
UPDATE messaging_settings SET events = array_append(events, 'table_ready') WHERE NOT 'table_ready' = ANY(events);
