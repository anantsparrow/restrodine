-- Phase 7: API keys and webhooks for the restaurant's own systems.

-- An API key works as the staff member who made it, narrowed to its scopes. Only a hash is kept.
CREATE TABLE api_keys (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          text NOT NULL,
  prefix        text NOT NULL,          -- first characters, to recognise the key in lists
  key_hash      text NOT NULL UNIQUE,   -- sha256 of the whole key
  scopes        text[] NOT NULL,
  last_used_at  timestamptz,
  last_used_ip  text,
  expires_at    timestamptz,
  revoked_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX api_keys_restaurant ON api_keys (restaurant_id, created_at DESC);

-- A repeated POST with the same Idempotency-Key returns the first answer instead of acting twice.
CREATE TABLE api_idempotency (
  key_id     uuid NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
  idem_key   text NOT NULL,
  method     text NOT NULL,
  path       text NOT NULL,
  status     int NOT NULL,
  body       bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (key_id, idem_key)
);
CREATE INDEX api_idempotency_age ON api_idempotency (created_at);

CREATE TABLE webhooks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id   uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  url             text NOT NULL,
  description     text,
  events          text[] NOT NULL,
  secret          text NOT NULL,        -- sealed with the server key; signs every delivery
  active          boolean NOT NULL DEFAULT true,
  disabled_reason text,
  fail_streak     int NOT NULL DEFAULT 0,
  created_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX webhooks_restaurant ON webhooks (restaurant_id);

CREATE TABLE webhook_deliveries (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  webhook_id   uuid NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  event        text NOT NULL,
  source_key   text NOT NULL,           -- what caused it, so each happening is sent once
  payload      jsonb NOT NULL,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','delivered','failed')),
  attempts     int NOT NULL DEFAULT 0,
  next_at      timestamptz NOT NULL DEFAULT now(),
  response     int,                     -- last HTTP status
  error        text,
  duration_ms  int,
  created_at   timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz,
  UNIQUE (webhook_id, source_key)
);
CREATE INDEX webhook_deliveries_due ON webhook_deliveries (next_at) WHERE status IN ('pending','sending');
CREATE INDEX webhook_deliveries_recent ON webhook_deliveries (webhook_id, created_at DESC);


CREATE INDEX reservations_updated ON reservations (restaurant_id, updated_at);

-- Orders and bookings that came in through the API.
ALTER TABLE orders DROP CONSTRAINT orders_source_check;
ALTER TABLE orders ADD CONSTRAINT orders_source_check CHECK (source IN ('qr','pos','kiosk','online','api'));
ALTER TABLE reservations DROP CONSTRAINT reservations_source_check;
ALTER TABLE reservations ADD CONSTRAINT reservations_source_check CHECK (source IN ('staff','online','phone','walk_in','api'));
