-- Apply after 001 using migration_role. Identity records are private to identity_service.
BEGIN;
CREATE SCHEMA identity;
REVOKE ALL ON SCHEMA identity FROM PUBLIC;
GRANT USAGE ON SCHEMA identity TO identity_service;
GRANT SELECT (id, email, status, mfa_enabled) ON authority.platform_user TO identity_service;

CREATE TABLE identity.company_user (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid,
  email varchar(254) NOT NULL,
  mobile varchar(20) NOT NULL,
  status text NOT NULL CHECK (status IN ('INVITED','ACTIVE','LOCKED','SUSPENDED','INACTIVE')),
  CHECK (length(trim(email)) > 0 AND length(trim(mobile)) > 0)
);

CREATE TABLE identity.membership (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES authority.company(id),
  user_id uuid NOT NULL REFERENCES identity.company_user(id),
  login varchar(100) NOT NULL CHECK (login = lower(trim(login)) AND login <> ''),
  status text NOT NULL CHECK (status IN ('INVITED','ACTIVE','SUSPENDED','REVOKED')),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (tenant_id, user_id),
  UNIQUE (tenant_id, login),
  UNIQUE (id, user_id)
);

CREATE TABLE identity.credential (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_user_id uuid UNIQUE REFERENCES authority.platform_user(id),
  company_user_id uuid UNIQUE REFERENCES identity.company_user(id),
  realm text GENERATED ALWAYS AS (CASE WHEN platform_user_id IS NULL THEN 'company' ELSE 'platform' END) STORED,
  password_hash text NOT NULL CHECK (password_hash LIKE '$argon2id$%'),
  CHECK (num_nonnulls(platform_user_id, company_user_id) = 1),
  UNIQUE (id, realm),
  UNIQUE (id, company_user_id)
);

CREATE TABLE identity.session (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  credential_id uuid NOT NULL REFERENCES identity.credential(id),
  company_user_id uuid,
  realm text GENERATED ALWAYS AS (CASE WHEN company_user_id IS NULL THEN 'platform' ELSE 'company' END) STORED,
  membership_id uuid,
  digest bytea NOT NULL UNIQUE CHECK (octet_length(digest) = 32),
  idle_expires_at timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  mfa_verified_at timestamptz,
  FOREIGN KEY (credential_id, realm) REFERENCES identity.credential(id, realm),
  FOREIGN KEY (credential_id, company_user_id) REFERENCES identity.credential(id, company_user_id),
  FOREIGN KEY (membership_id, company_user_id) REFERENCES identity.membership(id, user_id),
  CHECK (membership_id IS NULL OR company_user_id IS NOT NULL),
  CHECK (idle_expires_at <= absolute_expires_at)
);
CREATE INDEX session_by_credential ON identity.session(credential_id);
CREATE INDEX session_by_membership ON identity.session(membership_id) WHERE membership_id IS NOT NULL;

CREATE TABLE identity.refresh_token (
  digest bytea PRIMARY KEY CHECK (octet_length(digest) = 32),
  session_id uuid NOT NULL REFERENCES identity.session(id),
  issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  used_at timestamptz,
  CHECK (used_at IS NULL OR used_at >= issued_at)
);
CREATE UNIQUE INDEX refresh_one_unused ON identity.refresh_token(session_id) WHERE used_at IS NULL;

CREATE TABLE identity.password_reset (
  digest bytea PRIMARY KEY CHECK (octet_length(digest) = 32),
  credential_id uuid NOT NULL REFERENCES identity.credential(id),
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);
CREATE INDEX reset_by_credential ON identity.password_reset(credential_id);

CREATE TABLE identity.auth_event (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  credential_id uuid REFERENCES identity.credential(id),
  membership_id uuid REFERENCES identity.membership(id),
  action text NOT NULL CHECK (action IN ('login','logout','session_issue','session_revoke',
    'password_change','password_reset','mfa_enroll','mfa_revoke','mfa_reset','membership_change')),
  succeeded boolean NOT NULL
);

GRANT SELECT, INSERT ON identity.company_user, identity.membership, identity.credential,
  identity.session, identity.refresh_token, identity.password_reset TO identity_service;
GRANT UPDATE (status) ON identity.company_user TO identity_service;
GRANT UPDATE (status, version) ON identity.membership TO identity_service;
GRANT UPDATE (password_hash) ON identity.credential TO identity_service;
GRANT UPDATE (idle_expires_at, revoked_at) ON identity.session TO identity_service;
GRANT UPDATE (used_at) ON identity.refresh_token, identity.password_reset TO identity_service;
GRANT INSERT ON identity.auth_event TO identity_service;
COMMIT;
