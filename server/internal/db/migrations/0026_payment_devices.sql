-- In-store payment devices a restaurant connects with its own account: Pine Labs and Razorpay POS card
-- machines, Razorpay's auto-confirming UPI QR codes, and (outside production) a test machine.
CREATE TABLE payment_devices (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    branch_id     uuid REFERENCES branches(id) ON DELETE CASCADE, -- NULL: every branch (UPI QR)
    provider      text NOT NULL CHECK (provider IN ('pinelabs','razorpay_pos','razorpay_qr','test')),
    name          text NOT NULL,
    config        jsonb NOT NULL DEFAULT '{}', -- ids that aren't secret: merchant, store, client, device, key id
    secret        bytea,                       -- sealed: Pine Labs security token or Razorpay key secret
    live          boolean NOT NULL DEFAULT true, -- Pine Labs: production server; false: Pine Labs UAT
    is_active     boolean NOT NULL DEFAULT true,
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payment_devices_restaurant ON payment_devices (restaurant_id);

-- One amount sent to a device for one order, and what came of it.
CREATE TABLE device_payments (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id    uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    branch_id        uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
    order_id         uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    device_id        uuid REFERENCES payment_devices(id) ON DELETE SET NULL,
    provider         text NOT NULL,
    amount           bigint NOT NULL,
    method           text,                 -- what was asked (card, upi, any), then what was paid
    status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed','cancelled')),
    txn_number       text NOT NULL,        -- ours, sent to the provider
    ref              text,                 -- the provider's: Pine Labs PTRN, Razorpay order or QR id
    paid_ref         text,                 -- the provider's id for the money
    qr_image         text,
    message          text,
    details          jsonb,
    order_payment_id uuid REFERENCES order_payments(id) ON DELETE SET NULL,
    created_by       uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX device_payments_order ON device_payments (order_id);
CREATE INDEX device_payments_pending ON device_payments (created_at) WHERE status = 'pending';
