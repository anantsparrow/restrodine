-- How the guest menu looks after a QR scan: one of the themes in apps/web/src/lib/menu-themes.ts.
ALTER TABLE ordering_settings ADD COLUMN IF NOT EXISTS theme text NOT NULL DEFAULT 'classic';
