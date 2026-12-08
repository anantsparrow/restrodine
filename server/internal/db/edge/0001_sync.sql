-- Only on a Restrodine for Windows computer: remember what changed here so sync can send it to the cloud.
-- Rows copied down from the cloud are written with triggers off (session_replication_role = replica), so
-- only work done on this computer lands in edge_dirty.

CREATE TABLE edge_state (
  key   text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- kind: order (the whole order: lines, taxes, payments, tickets, events), register (a cash register shift and
-- its cash movements), expense, customer (with addresses). Sign-ins made offline stay on the computer: the cloud never takes a
-- session it did not issue.
CREATE TABLE edge_dirty (
  kind  text NOT NULL,
  id    text NOT NULL,
  at    timestamptz NOT NULL DEFAULT now(),
  error text,                 -- the cloud refused it last time: shown on the sync panel
  tries int NOT NULL DEFAULT 0,
  PRIMARY KEY (kind, id)
);

-- TG_ARGV[0] = kind, TG_ARGV[1] = the column holding the id that kind is keyed by.
CREATE FUNCTION edge_mark() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    v := to_jsonb(NEW) ->> TG_ARGV[1];
    IF v IS NOT NULL THEN
      INSERT INTO edge_dirty (kind, id) VALUES (TG_ARGV[0], v) ON CONFLICT (kind, id) DO UPDATE SET at = now(), error = NULL;
    END IF;
  END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    v := to_jsonb(OLD) ->> TG_ARGV[1];
    IF v IS NOT NULL THEN
      INSERT INTO edge_dirty (kind, id) VALUES (TG_ARGV[0], v) ON CONFLICT (kind, id) DO UPDATE SET at = now(), error = NULL;
    END IF;
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER edge_orders          AFTER INSERT OR UPDATE OR DELETE ON orders          FOR EACH ROW EXECUTE FUNCTION edge_mark('order', 'id');
CREATE TRIGGER edge_order_items     AFTER INSERT OR UPDATE OR DELETE ON order_items     FOR EACH ROW EXECUTE FUNCTION edge_mark('order', 'order_id');
CREATE TRIGGER edge_order_taxes     AFTER INSERT OR UPDATE OR DELETE ON order_taxes     FOR EACH ROW EXECUTE FUNCTION edge_mark('order', 'order_id');
CREATE TRIGGER edge_order_payments  AFTER INSERT OR UPDATE OR DELETE ON order_payments  FOR EACH ROW EXECUTE FUNCTION edge_mark('order', 'order_id');
CREATE TRIGGER edge_kots            AFTER INSERT OR UPDATE OR DELETE ON kots            FOR EACH ROW EXECUTE FUNCTION edge_mark('order', 'order_id');
CREATE TRIGGER edge_order_events    AFTER INSERT                     ON order_events    FOR EACH ROW EXECUTE FUNCTION edge_mark('order', 'order_id');
CREATE TRIGGER edge_registers       AFTER INSERT OR UPDATE OR DELETE ON register_sessions FOR EACH ROW EXECUTE FUNCTION edge_mark('register', 'id');
CREATE TRIGGER edge_cash_movements  AFTER INSERT OR UPDATE OR DELETE ON cash_movements  FOR EACH ROW EXECUTE FUNCTION edge_mark('register', 'session_id');
CREATE TRIGGER edge_expenses        AFTER INSERT OR UPDATE OR DELETE ON expenses        FOR EACH ROW EXECUTE FUNCTION edge_mark('expense', 'id');
CREATE TRIGGER edge_customers       AFTER INSERT OR UPDATE           ON customers       FOR EACH ROW EXECUTE FUNCTION edge_mark('customer', 'id');
CREATE TRIGGER edge_customer_addr   AFTER INSERT OR UPDATE OR DELETE ON customer_addresses FOR EACH ROW EXECUTE FUNCTION edge_mark('customer', 'customer_id');

-- The cloud's fingerprint of each order and register shift the computer holds, to fetch only what changed.
CREATE TABLE edge_versions (
  kind text NOT NULL,
  id   text NOT NULL,
  v    text NOT NULL,
  PRIMARY KEY (kind, id)
);

