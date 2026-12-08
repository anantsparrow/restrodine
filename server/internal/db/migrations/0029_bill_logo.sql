-- The restaurant's logo (ordering_settings.logo) prints at the top of bills unless the owner turns it off.
ALTER TABLE billing_settings ADD COLUMN print_logo boolean NOT NULL DEFAULT true;
