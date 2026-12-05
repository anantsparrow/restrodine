-- One row per billing email sent, so each reminder goes out once even with several API servers.
CREATE TABLE billing_notices (
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  kind          text NOT NULL,
  ref           text NOT NULL,
  sent_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (restaurant_id, kind, ref)
);
