-- Phase 6: SMS templates (MSG91 and other DLT providers send by template id, not free text),
-- and an index so the messaging worker finds new order events quickly.
ALTER TABLE messaging_settings ADD COLUMN sms_templates jsonb NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS order_events_recent ON order_events (created_at, status);
CREATE INDEX IF NOT EXISTS reservations_recent ON reservations (updated_at) WHERE status = 'confirmed';
