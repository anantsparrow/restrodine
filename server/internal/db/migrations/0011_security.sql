-- Go-live security: verified email addresses and two-step sign-in (TOTP + recovery codes).

ALTER TABLE users
  ADD COLUMN email_verified_at timestamptz,
  ADD COLUMN totp_secret       bytea,        -- sealed with APP_SECRET; set once 2FA is turned on
  ADD COLUMN totp_pending      bytea,        -- sealed; a secret being set up, not active yet
  ADD COLUMN totp_enabled_at   timestamptz,
  ADD COLUMN totp_last_step    bigint;       -- last accepted 30-second step, so a code can't be used twice

-- Everyone who exists before this migration signed up before verification existed.
UPDATE users SET email_verified_at = created_at WHERE email_verified_at IS NULL;

CREATE TABLE email_verifications (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email      citext NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX email_verifications_user ON email_verifications (user_id);

CREATE TABLE recovery_codes (
  user_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  used_at   timestamptz,
  PRIMARY KEY (user_id, code_hash)
);

-- After the password is right and before the second step: a short-lived ticket for the code.
CREATE TABLE login_challenges (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  attempts   int NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
