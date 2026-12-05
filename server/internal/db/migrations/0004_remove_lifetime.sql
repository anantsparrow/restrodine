-- Plans are sold monthly or yearly only; lifetime licences are gone.
ALTER TABLE plans DROP COLUMN price_lifetime;
ALTER TABLE restaurants DROP CONSTRAINT restaurants_billing_cycle_check;
ALTER TABLE restaurants ADD CONSTRAINT restaurants_billing_cycle_check CHECK (billing_cycle IN ('monthly','yearly'));
ALTER TABLE payments DROP CONSTRAINT payments_cycle_check;
ALTER TABLE payments ADD CONSTRAINT payments_cycle_check CHECK (cycle IN ('monthly','yearly'));
