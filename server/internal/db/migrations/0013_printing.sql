-- Direct printing: a small print agent on a computer at the restaurant takes jobs from here and sends
-- them to receipt and kitchen printers on the local network (ESC/POS over TCP 9100).

CREATE TABLE print_agents (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  branch_id     uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  name          text NOT NULL,
  token_hash    text NOT NULL UNIQUE,
  token_hint    text NOT NULL,            -- last 4 characters, to tell agents apart
  version       text,
  last_seen_at  timestamptz,
  last_ip       text,
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX print_agents_restaurant ON print_agents (restaurant_id);

CREATE TABLE printers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  branch_id     uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  agent_id      uuid REFERENCES print_agents(id) ON DELETE SET NULL,
  name          text NOT NULL,
  role          text NOT NULL CHECK (role IN ('receipt','kitchen')),
  address       text NOT NULL,            -- host:port on the restaurant's network, e.g. 192.168.1.50:9100
  width         int NOT NULL DEFAULT 48 CHECK (width IN (32, 42, 48)),  -- characters per line: 58 mm = 32, 80 mm = 48
  station_id    uuid REFERENCES kitchen_stations(id) ON DELETE SET NULL, -- kitchen printer for one station; null = every ticket
  auto_kot      boolean NOT NULL DEFAULT true,   -- kitchen: print each new ticket
  auto_bill     boolean NOT NULL DEFAULT false,  -- receipt: print the bill when the order is paid in full
  open_drawer   boolean NOT NULL DEFAULT true,   -- receipt: kick the cash drawer on cash payments
  copies        int NOT NULL DEFAULT 1 CHECK (copies BETWEEN 1 AND 3),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX printers_branch ON printers (restaurant_id, branch_id);

CREATE TABLE print_jobs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  printer_id    uuid NOT NULL REFERENCES printers(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('kot','bill','drawer','test')),
  ref_id        uuid,                      -- the kot or order
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','printing','done','failed')),
  attempts      int NOT NULL DEFAULT 0,
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  claimed_at    timestamptz,
  done_at       timestamptz
);
CREATE INDEX print_jobs_queue ON print_jobs (printer_id, created_at) WHERE status IN ('queued','printing');
CREATE INDEX print_jobs_recent ON print_jobs (restaurant_id, created_at DESC);

-- Wakes the agent that serves a printer (the API turns this into a nudge on its long poll).
CREATE FUNCTION rd_print_nudge(rid uuid, bid uuid) RETURNS void LANGUAGE sql AS $$
  SELECT pg_notify('rd_events', json_build_object('r', rid, 'b', bid, 'k', 'print', 'i', '')::text);
$$;

-- Every new kitchen ticket, however it was made (POS, QR, kiosk, API), goes to the kitchen printers
-- that take its station.
CREATE FUNCTION rd_print_kot() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE n int;
BEGIN
  INSERT INTO print_jobs (restaurant_id, printer_id, kind, ref_id)
  SELECT p.restaurant_id, p.id, 'kot', NEW.id FROM printers p
  WHERE p.restaurant_id = NEW.restaurant_id AND p.branch_id = NEW.branch_id AND p.role = 'kitchen' AND p.auto_kot
    AND p.agent_id IS NOT NULL AND (p.station_id IS NULL OR p.station_id = NEW.station_id);
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n > 0 THEN PERFORM rd_print_nudge(NEW.restaurant_id, NEW.branch_id); END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER kots_print AFTER INSERT ON kots FOR EACH ROW EXECUTE FUNCTION rd_print_kot();
