BEGIN;
CREATE TABLE identity.mfa (
  credential_id uuid PRIMARY KEY REFERENCES identity.credential(id),
  encrypted_secret bytea NOT NULL CHECK (octet_length(encrypted_secret)=48),
  last_counter bigint NOT NULL DEFAULT -1
);
CREATE TABLE identity.login_attempt (
  digest bytea PRIMARY KEY CHECK (octet_length(digest)=32),
  started_at timestamptz NOT NULL,
  attempts integer NOT NULL CHECK(attempts>0)
);
GRANT SELECT, INSERT ON identity.mfa,identity.login_attempt TO identity_service;
GRANT UPDATE(last_counter) ON identity.mfa TO identity_service;
GRANT UPDATE(started_at,attempts) ON identity.login_attempt TO identity_service;
GRANT SELECT(id,slug,status) ON authority.company TO identity_service;


GRANT UPDATE(digest) ON identity.session TO identity_service;
COMMIT;
