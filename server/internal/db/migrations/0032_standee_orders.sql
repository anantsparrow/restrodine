-- Restaurants order printed QR standees from Restrodine, free. Each piece carries one of the restaurant's own
-- permanent codes (qr_codes.own), so what we print keeps working whatever changes later.
CREATE SEQUENCE standee_order_seq START 1001;

CREATE TABLE standee_orders (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number        bigint NOT NULL DEFAULT nextval('standee_order_seq') UNIQUE, -- shown as SO-1001
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  product       text NOT NULL CHECK (product IN ('tent','acrylic','block','sticker')),
  finish        text NOT NULL CHECK (finish IN ('black','white','brand')),
  accent        text NOT NULL,   -- the restaurant's colour when ordered (used by the brand finish)
  headline      text NOT NULL,
  subline       text NOT NULL DEFAULT '',
  -- [{"kind":"menu"|"table","tableId":..,"label":"T4","code":"K7M2QXP","qty":1}]
  items         jsonb NOT NULL,
  pieces        int NOT NULL,
  contact_name  text NOT NULL,
  phone         text NOT NULL,
  address       text NOT NULL,   -- street lines, as typed
  city          text NOT NULL,
  state         text NOT NULL DEFAULT '',
  pincode       text NOT NULL,
  notes         text NOT NULL DEFAULT '',
  status        text NOT NULL DEFAULT 'received' CHECK (status IN ('received','printing','shipped','delivered','cancelled')),
  tracking      text NOT NULL DEFAULT '',  -- courier and tracking number, once shipped
  admin_note    text NOT NULL DEFAULT '',
  created_by    uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  status_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX standee_orders_restaurant ON standee_orders (restaurant_id, created_at DESC);
CREATE INDEX standee_orders_open ON standee_orders (status, created_at) WHERE status IN ('received','printing','shipped');
