-- Restrodine's own WhatsApp Business number (Meta Cloud API), set up once by the platform admin. Restaurants
-- can send their guest messages, bills and sales reports through it without a Meta account of their own.
CREATE TABLE platform_whatsapp (
  id              boolean PRIMARY KEY DEFAULT true CHECK (id),  -- one row
  enabled         boolean NOT NULL DEFAULT false,
  app_id          text,
  business_id     text,
  waba_id         text,          -- WhatsApp Business Account ID
  phone_number_id text,          -- the sending number's ID (not the number itself)
  display_phone   text,          -- +91 89368 87760, shown to restaurants
  token           text,          -- system user access token, sealed with the app secret
  checked_at      timestamptz,
  check_error     text,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE messaging_settings
  -- WhatsApp through Restrodine's number, or the restaurant's own Meta account.
  ADD COLUMN wa_via        text NOT NULL DEFAULT 'restrodine' CHECK (wa_via IN ('restrodine','own')),
  -- Sales reports on WhatsApp to the owner's numbers.
  ADD COLUMN report_freqs  text[] NOT NULL DEFAULT '{}',
  ADD COLUMN report_phones text[] NOT NULL DEFAULT '{}',
  ADD COLUMN report_hour   int NOT NULL DEFAULT 9 CHECK (report_hour BETWEEN 0 AND 23),
  -- Bills are sent only for bills made after this was switched on (bills made offline sync in late).
  ADD COLUMN bills_since   timestamptz;

-- Restaurants that already set up their own WhatsApp account keep it.
UPDATE messaging_settings SET wa_via = 'own' WHERE wa_phone_id IS NOT NULL;

-- One row per report sent, so a report never goes twice.
CREATE TABLE report_runs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  freq          text NOT NULL CHECK (freq IN ('daily','weekly','monthly')),
  period_start  date NOT NULL,
  period_end    date NOT NULL,   -- the day after the last day covered
  token         text NOT NULL UNIQUE, -- in the PDF's link, which WhatsApp fetches to attach it
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, freq, period_start)
);

-- A report goes to several numbers, so "once" is per recipient too. The URL button's part (a bill's link).
DROP INDEX message_outbox_once;
CREATE UNIQUE INDEX message_outbox_once ON message_outbox (ref_id, event, channel, to_phone) WHERE ref_id IS NOT NULL;
ALTER TABLE message_outbox ADD COLUMN button text, ADD COLUMN document text; -- document: a PDF link to attach
