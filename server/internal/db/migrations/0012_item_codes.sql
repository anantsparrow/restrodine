-- Short codes for fast keyboard billing (type "PT" or "101" on the POS and press Enter).
ALTER TABLE menu_items ADD COLUMN code text;
CREATE UNIQUE INDEX menu_items_code ON menu_items (restaurant_id, lower(code)) WHERE code IS NOT NULL;
