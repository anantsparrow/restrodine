-- How kitchen tickets and guests' bills look, chosen by the restaurant: the KOT style editor (token, lines
-- shown, item size, header and footer) and the bill design page (token, rate column, add-ons, savings and
-- more). Empty means the standard ticket and bill (see kotStyle and billStyle in api/print_styles.go).
-- What a bill must show by law is not in here: it is always printed.
ALTER TABLE billing_settings
  ADD COLUMN kot_style  jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN bill_style jsonb NOT NULL DEFAULT '{}'::jsonb;
