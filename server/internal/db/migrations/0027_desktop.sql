-- Restrodine for Windows: each installed computer keeps its own copy of the restaurant and bills offline.
-- A computer is registered once (signed in, online); after that it talks to /desktop/* with its own token.
CREATE TABLE desktop_devices (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  code          text NOT NULL,           -- "D1": goes into offline bill numbers, so it never changes
  name          text NOT NULL,           -- the computer's name
  install_id    text NOT NULL,           -- random id made by the app when it was installed
  token_hash    text NOT NULL UNIQUE,
  app_version   text,
  last_seen_at  timestamptz,
  last_push_at  timestamptz,
  last_ip       text,
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  revoked_at    timestamptz,
  UNIQUE (restaurant_id, code),
  UNIQUE (restaurant_id, install_id)
);

-- Which computer made a bill while it was offline (NULL: made online).
ALTER TABLE orders ADD COLUMN desktop_id uuid REFERENCES desktop_devices(id) ON DELETE SET NULL;

-- Kitchen tickets a computer printed while offline arrive later through sync: don't print them again.
CREATE OR REPLACE FUNCTION rd_print_kot() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE n int;
BEGIN
  IF current_setting('restrodine.sync', true) = 'on' THEN RETURN NEW; END IF;
  INSERT INTO print_jobs (restaurant_id, printer_id, kind, ref_id)
  SELECT p.restaurant_id, p.id, 'kot', NEW.id FROM printers p
  WHERE p.restaurant_id = NEW.restaurant_id AND p.branch_id = NEW.branch_id AND p.role = 'kitchen' AND p.auto_kot
    AND p.agent_id IS NOT NULL AND (p.station_id IS NULL OR p.station_id = NEW.station_id);
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n > 0 THEN PERFORM rd_print_nudge(NEW.restaurant_id, NEW.branch_id); END IF;
  RETURN NEW;
END $$;
