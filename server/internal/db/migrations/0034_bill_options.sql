-- What the bill shows, chosen by the restaurant: which QR code (and what it says), and a few optional lines.
-- The same settings drive the thermal print, the browser print, the PDF and the offline apps.
ALTER TABLE billing_settings
  ADD COLUMN bill_qr            text NOT NULL DEFAULT 'order' CHECK (bill_qr IN ('none','order','review','menu','upi','custom')),
  ADD COLUMN bill_qr_label      text NOT NULL DEFAULT '',   -- empty: the usual words for that QR
  ADD COLUMN bill_qr_url        text NOT NULL DEFAULT '',   -- for 'custom'
  ADD COLUMN bill_show_cashier  boolean NOT NULL DEFAULT true,
  ADD COLUMN bill_show_guest    boolean NOT NULL DEFAULT true,
  ADD COLUMN bill_show_tax_base boolean NOT NULL DEFAULT true,
  ADD COLUMN bill_show_sac      boolean NOT NULL DEFAULT true;

-- Until now the QR came with "Pay at the table": restaurants that switched that off had no QR.
UPDATE billing_settings SET bill_qr = 'none' WHERE NOT pay_at_table;
