-- When guests can order from their phones: weekday (0 = Sunday) → [open, close] pairs. Empty: whenever ordering is on.
ALTER TABLE ordering_settings ADD COLUMN IF NOT EXISTS hours jsonb NOT NULL DEFAULT '{}';
