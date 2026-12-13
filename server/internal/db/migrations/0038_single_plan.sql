-- Two plans from now on: "Restrodine" (every feature, ₹7,999 a year, 14-day trial for new restaurants) and
-- "Digital QR Menu" (menu only, ₹999 a year). Starter and Growth are archived.
--
-- Pro becomes Restrodine in place, so restaurants already on Pro keep their plan, status and paid-until date.
-- Restaurants on Starter or Growth move to it the same way. Nothing about anyone's period or payments changes.

-- Only one default plan may exist at a time (plans_one_default).
UPDATE plans SET is_default = false, updated_at = now() WHERE is_default;

UPDATE plans
   SET slug = 'restrodine',
       name = 'Restrodine',
       description = 'Everything to run a restaurant or cafe: billing, QR ordering, kitchen, printing, GST, stock, loyalty and reports.',
       currency = 'INR',
       price_monthly = NULL,
       price_yearly = 799900,
       trial_days = 14,
       features = ARRAY['menu', 'qr_menu', 'qr_ordering', 'online_payments', 'waiter_requests', 'theme', 'pos', 'kot',
                        'kitchen_display', 'tables', 'cash_register', 'expenses', 'reservations', 'delivery', 'customers',
                        'customer_display', 'reports', 'report_export', 'multi_branch', 'inventory', 'multi_kitchen',
                        'multi_pos', 'kiosk', 'loyalty', 'whatsapp', 'sms', 'custom_domain', 'api', 'ai_insights',
                        'feedback', 'waitlist', 'upsell', 'attendance', 'accounting_export', 'aggregators'],
       limits = '{}',
       is_public = true,
       is_default = true,
       sort = 10,
       updated_at = now()
 WHERE slug = 'pro' AND archived_at IS NULL;

-- Everyone on Starter or Growth moves to Restrodine. The plan is sold yearly only, so a monthly cycle becomes
-- yearly for the next renewal; the current paid-until date stays.
UPDATE restaurants
   SET plan_id = (SELECT id FROM plans WHERE slug = 'restrodine'),
       billing_cycle = CASE WHEN billing_cycle = 'monthly' THEN 'yearly' ELSE billing_cycle END
 WHERE plan_id IN (SELECT id FROM plans WHERE slug IN ('starter', 'growth'))
   AND EXISTS (SELECT 1 FROM plans WHERE slug = 'restrodine');

UPDATE restaurants
   SET billing_cycle = 'yearly'
 WHERE billing_cycle = 'monthly'
   AND plan_id = (SELECT id FROM plans WHERE slug = 'restrodine');

UPDATE plans
   SET archived_at = now(), is_public = false, is_default = false, updated_at = now()
 WHERE slug IN ('starter', 'growth') AND archived_at IS NULL
   AND EXISTS (SELECT 1 FROM plans WHERE slug = 'restrodine');

-- The menu-only plan goes on sale, listed first as the cheaper plan.
UPDATE plans
   SET name = 'Digital QR Menu',
       description = 'Your full menu on a QR code: categories, dishes, prices, photos, sold-out items, menu look and printed QR standees. No billing or orders.',
       price_monthly = NULL,
       price_yearly = 99900,
       is_public = true,
       sort = 0,
       updated_at = now()
 WHERE slug = 'digital-menu';
