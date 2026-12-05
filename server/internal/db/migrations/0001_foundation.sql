-- Phase 0: platform foundation. Every tenant table carries restaurant_id; money is stored in minor units (paise, cents).
CREATE EXTENSION IF NOT EXISTS citext;

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         citext NOT NULL UNIQUE,
  name          text NOT NULL,
  password_hash text NOT NULL,
  is_superadmin boolean NOT NULL DEFAULT false,
  disabled_at   timestamptz,
  last_login_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE plans (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug           text NOT NULL UNIQUE,
  name           text NOT NULL,
  description    text NOT NULL DEFAULT '',
  currency       text NOT NULL DEFAULT 'USD',
  price_monthly  bigint,          -- null: not sold monthly
  price_yearly   bigint,
  price_lifetime bigint,
  trial_days     int NOT NULL DEFAULT 0,
  features       text[] NOT NULL DEFAULT '{}',
  limits         jsonb NOT NULL DEFAULT '{}',  -- {"menu_items": 100}; a missing key means unlimited
  is_public      boolean NOT NULL DEFAULT true,
  is_default     boolean NOT NULL DEFAULT false, -- the plan new restaurants start their trial on
  sort           int NOT NULL DEFAULT 0,
  archived_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX plans_one_default ON plans (is_default) WHERE is_default AND archived_at IS NULL;

CREATE TABLE restaurants (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name               text NOT NULL,
  slug               text NOT NULL UNIQUE,
  owner_id           uuid NOT NULL REFERENCES users(id),
  email              text,
  phone              text,
  address            text,
  country            text NOT NULL DEFAULT 'IN',
  currency           text NOT NULL DEFAULT 'INR',
  timezone           text NOT NULL DEFAULT 'Asia/Kolkata',
  tax_id             text,         -- GSTIN, VAT number
  plan_id            uuid NOT NULL REFERENCES plans(id),
  status             text NOT NULL CHECK (status IN ('trialing','active','past_due','expired','suspended')),
  billing_cycle      text CHECK (billing_cycle IN ('monthly','yearly','lifetime')),
  trial_ends_at      timestamptz,
  current_period_end timestamptz,  -- null with lifetime
  suspended_reason   text,
  onboarded_at       timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX restaurants_status ON restaurants (status);

CREATE TABLE branches (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name          text NOT NULL,
  address       text,
  phone         text,
  is_default    boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, name)
);

CREATE TABLE roles (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name          text NOT NULL,
  permissions   text[] NOT NULL DEFAULT '{}',
  is_owner      boolean NOT NULL DEFAULT false, -- the owner role: every permission, cannot be edited or deleted
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, name)
);

CREATE TABLE memberships (
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  role_id       uuid NOT NULL REFERENCES roles(id),
  branch_ids    uuid[],         -- null: every branch
  disabled_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, restaurant_id)
);
CREATE INDEX memberships_restaurant ON memberships (restaurant_id);

CREATE TABLE invites (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  email         citext NOT NULL,
  name          text NOT NULL,
  role_id       uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  branch_ids    uuid[],
  token_hash    text NOT NULL UNIQUE,
  invited_by    uuid NOT NULL REFERENCES users(id),
  expires_at    timestamptz NOT NULL,
  accepted_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX invites_open ON invites (restaurant_id, email) WHERE accepted_at IS NULL;

CREATE TABLE sessions (
  id            text PRIMARY KEY,  -- sha256 of the cookie token
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id uuid REFERENCES restaurants(id) ON DELETE SET NULL, -- the restaurant this session is working in
  ip            text,
  user_agent    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE password_resets (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz
);

CREATE SEQUENCE invoice_seq START 1001;

CREATE TABLE payments (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id  uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  plan_id        uuid NOT NULL REFERENCES plans(id),
  cycle          text NOT NULL CHECK (cycle IN ('monthly','yearly','lifetime')),
  amount         bigint NOT NULL,
  currency       text NOT NULL,
  gateway        text NOT NULL CHECK (gateway IN ('stripe','razorpay','simulator','manual')),
  gateway_ref    text,            -- checkout session or order id
  gateway_payment text,           -- the provider's payment id once paid
  status         text NOT NULL CHECK (status IN ('pending','paid','failed','canceled')),
  invoice_no     text UNIQUE,
  period_start   timestamptz,
  period_end     timestamptz,
  created_by     uuid REFERENCES users(id),
  note           text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  paid_at        timestamptz
);
CREATE INDEX payments_restaurant ON payments (restaurant_id, created_at DESC);
CREATE UNIQUE INDEX payments_gateway_ref ON payments (gateway, gateway_ref) WHERE gateway_ref IS NOT NULL;

CREATE TABLE platform_settings (
  key   text PRIMARY KEY,
  value jsonb NOT NULL
);

CREATE TABLE audit_log (
  id            bigserial PRIMARY KEY,
  restaurant_id uuid REFERENCES restaurants(id) ON DELETE CASCADE,
  user_id       uuid REFERENCES users(id) ON DELETE SET NULL,
  action        text NOT NULL,
  detail        jsonb NOT NULL DEFAULT '{}',
  ip            text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_restaurant ON audit_log (restaurant_id, created_at DESC);
