-- Staff without an email address (most waiters): the owner or a manager creates their sign-in with a phone number
-- and a password, and can set a new password for them later. Email stays required in the table so the Windows
-- apps already installed keep working: such accounts get an internal address on the reserved .invalid domain,
-- which never receives mail and is never shown.
ALTER TABLE users
  ADD COLUMN phone      text,          -- +<country code><number>; signs in with this
  ADD COLUMN managed_by uuid;          -- the restaurant that created this sign-in and may reset its password
CREATE UNIQUE INDEX users_phone_key ON users (phone) WHERE phone IS NOT NULL;
