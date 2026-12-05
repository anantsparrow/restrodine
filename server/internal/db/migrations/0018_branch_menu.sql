-- A branch's own take on the shared menu: a dish it doesn't serve, a dish it has run out of today, and its own prices.
-- No row means the branch follows the menu as it is.
CREATE TABLE IF NOT EXISTS menu_item_branches (
  item_id        uuid NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  branch_id      uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  restaurant_id  uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  hidden         boolean NOT NULL DEFAULT false,
  sold_out       boolean NOT NULL DEFAULT false,
  price          bigint CHECK (price IS NULL OR price >= 0),  -- null: the menu price
  variant_prices jsonb NOT NULL DEFAULT '{}',                  -- {"<variant id>": price}
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (item_id, branch_id)
);
CREATE INDEX IF NOT EXISTS menu_item_branches_branch ON menu_item_branches (branch_id);
