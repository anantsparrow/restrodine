-- PayU joins the ways a restaurant can pay for its plan.
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_gateway_check;
ALTER TABLE payments ADD CONSTRAINT payments_gateway_check CHECK (gateway IN ('stripe','razorpay','payu','simulator','manual'));
