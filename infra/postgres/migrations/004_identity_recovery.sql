BEGIN;
ALTER TABLE identity.membership ADD COLUMN role text NOT NULL DEFAULT 'USER' CHECK (role IN ('ADMIN','USER'));
ALTER TABLE authority.platform_user ADD COLUMN role text CHECK (role IN ('SUPER_ADMIN','ADMIN'));
GRANT SELECT (role) ON authority.platform_user TO identity_service;
CREATE TABLE identity.mfa_enrollment (
  digest bytea PRIMARY KEY CHECK (octet_length(digest)=32),
  credential_id uuid NOT NULL REFERENCES identity.credential,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  pending_secret bytea CHECK (octet_length(pending_secret)=48)
);
CREATE TABLE identity.mfa_recovery (
  digest bytea PRIMARY KEY CHECK (octet_length(digest)=32),
  credential_id uuid NOT NULL REFERENCES identity.credential,
  used_at timestamptz
);
CREATE INDEX mfa_recovery_credential ON identity.mfa_recovery(credential_id);
GRANT SELECT ON identity.mfa_enrollment,identity.mfa_recovery TO identity_service;
GRANT UPDATE(used_at,pending_secret) ON identity.mfa_enrollment TO identity_service;
GRANT INSERT,DELETE ON identity.mfa_recovery TO identity_service;
GRANT UPDATE(used_at) ON identity.mfa_recovery TO identity_service;
GRANT UPDATE(encrypted_secret) ON identity.mfa TO identity_service;

CREATE OR REPLACE FUNCTION authority.current_tenant() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  WITH token AS (
    SELECT sha256(convert_to(nullif(current_setting('nex.session', true), ''), 'UTF8')) AS digest
  )
  SELECT m.tenant_id
  FROM token
  JOIN identity.session s USING(digest)
  JOIN identity.membership m ON m.id=s.membership_id AND m.user_id=s.company_user_id
  JOIN identity.company_user u ON u.id=m.user_id
  JOIN authority.company c ON c.id=m.tenant_id
  WHERE m.tenant_id::text=current_setting('nex.tenant',true)
    AND s.revoked_at IS NULL AND s.mfa_verified_at IS NOT NULL
    AND least(s.idle_expires_at,s.absolute_expires_at)>statement_timestamp()
    AND m.status='ACTIVE' AND u.status='ACTIVE' AND c.status IN ('ACTIVE','TRIAL')
  UNION ALL
  SELECT g.tenant_id FROM token JOIN authority.session_grant g USING(digest)
  WHERE g.tenant_id::text=current_setting('nex.tenant',true) AND g.active
    AND g.expires_at>statement_timestamp()
    AND NOT EXISTS (SELECT 1 FROM identity.session s WHERE s.digest=token.digest)
$$;
COMMIT;
