-- Digital menu only: a hidden plan the platform admin gives by hand to restaurants that keep their own
-- billing software. They edit their menu, style it and print QR standees; guests can only look.
--
-- qr_menu is the new feature behind the menu's look (logo, cover, theme, colour) and its QR code. Every plan
-- that already takes phone orders gets it too, so nothing changes for anyone on those plans.
UPDATE plans SET features = array_append(features, 'qr_menu'), updated_at = now()
 WHERE 'qr_ordering' = ANY(features) AND NOT 'qr_menu' = ANY(features);

INSERT INTO plans (slug, name, description, currency, price_monthly, price_yearly, trial_days, features, limits, is_public, is_default, sort)
VALUES ('digital-menu', 'Digital menu', 'QR menu only: menu editing, menu look, QR standees and printed menus. No orders or billing.',
        'INR', NULL, 99900, 0, ARRAY['menu', 'qr_menu', 'theme'], '{"branches": 1, "staff": 2}', false, false, 90)
ON CONFLICT (slug) DO NOTHING;
