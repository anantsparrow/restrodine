-- GST on plan payments. amount stays the total charged; these record how it splits.
ALTER TABLE payments
  ADD COLUMN subtotal         bigint,
  ADD COLUMN tax              bigint NOT NULL DEFAULT 0,
  ADD COLUMN tax_rate_bp      int    NOT NULL DEFAULT 0,
  ADD COLUMN cgst             bigint NOT NULL DEFAULT 0,
  ADD COLUMN sgst             bigint NOT NULL DEFAULT 0,
  ADD COLUMN igst             bigint NOT NULL DEFAULT 0,
  ADD COLUMN place_of_supply  text,
  ADD COLUMN buyer_gstin      text,
  ADD COLUMN buyer_legal_name text;
UPDATE payments SET subtotal = amount WHERE subtotal IS NULL;
ALTER TABLE payments ALTER COLUMN subtotal SET NOT NULL;
