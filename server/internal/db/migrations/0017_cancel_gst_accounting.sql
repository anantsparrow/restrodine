-- 1. Cancelling is a manager's call once the kitchen or the guest has seen the order.
-- orders.manage stays "take and edit orders"; orders.cancel covers cancelling a committed order, removing items the
-- kitchen already has, voiding payments and refunds, and changing a bill after it is printed. Existing Manager roles get it.
UPDATE roles SET permissions = array_append(permissions, 'orders.cancel')
 WHERE name = 'Manager' AND NOT is_owner AND 'orders.manage' = ANY(permissions) AND NOT 'orders.cancel' = ANY(permissions);

-- How many times the bill was printed: the second print onwards says DUPLICATE.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS bill_prints int NOT NULL DEFAULT 0;

-- 2. GST: who issues the bill. A branch in another state is its own GST registration with its own bill series.
ALTER TABLE restaurants
  ADD COLUMN IF NOT EXISTS legal_name text,
  ADD COLUMN IF NOT EXISTS fssai text,
  ADD COLUMN IF NOT EXISTS gst_scheme text NOT NULL DEFAULT 'regular' CHECK (gst_scheme IN ('regular','composition'));
ALTER TABLE branches
  ADD COLUMN IF NOT EXISTS gstin text,
  ADD COLUMN IF NOT EXISTS legal_name text,
  ADD COLUMN IF NOT EXISTS fssai text,
  ADD COLUMN IF NOT EXISTS bill_prefix text;
-- Snapshots on the bill, so later edits to settings never change an issued invoice.
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS seller_gstin text,
  ADD COLUMN IF NOT EXISTS gst_scheme text,
  ADD COLUMN IF NOT EXISTS customer_gstin text,
  ADD COLUMN IF NOT EXISTS customer_company text;
CREATE INDEX IF NOT EXISTS orders_gstin_billed ON orders (restaurant_id, seller_gstin, billed_at) WHERE bill_no IS NOT NULL;

-- 3. Tally: the company name and the ledger names vouchers post to.
CREATE TABLE IF NOT EXISTS accounting_settings (
  restaurant_id uuid PRIMARY KEY REFERENCES restaurants(id) ON DELETE CASCADE,
  tally_company text NOT NULL DEFAULT '',
  ledgers       jsonb NOT NULL DEFAULT '{}',
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Bills issued before this release were all under the restaurant's registration.
UPDATE orders o SET seller_gstin = re.tax_id, gst_scheme = re.gst_scheme FROM restaurants re
 WHERE re.id = o.restaurant_id AND o.bill_no IS NOT NULL AND o.seller_gstin IS NULL;
