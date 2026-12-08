-- Restrodine for Windows prints by itself: registering a computer also makes it the restaurant's print agent,
-- and it reports the printers it can see (installed in Windows, or answering on port 9100 on the network).
ALTER TABLE print_agents
  ADD COLUMN found      jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN found_at   timestamptz,
  ADD COLUMN auto_added boolean NOT NULL DEFAULT false; -- the first printer it found was added once (never again, so a removed one stays removed)
ALTER TABLE desktop_devices ADD COLUMN print_agent_id uuid REFERENCES print_agents(id) ON DELETE SET NULL;
