BEGIN;
ALTER TABLE authority.license_outbox ADD COLUMN delivered_at timestamptz;
ALTER TABLE authority.license_outbox ADD COLUMN next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp();
CREATE INDEX license_outbox_pending ON authority.license_outbox(next_attempt_at,company_id,access_version)
  WHERE delivered_at IS NULL;

CREATE FUNCTION authority.pending_license_events()
RETURNS TABLE(company_id uuid,access_version integer)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
  WITH due AS (
    SELECT o.company_id,o.access_version FROM authority.license_outbox o
    WHERE o.delivered_at IS NULL AND o.next_attempt_at<=clock_timestamp()
    ORDER BY o.next_attempt_at,o.company_id,o.access_version LIMIT 50 FOR UPDATE SKIP LOCKED
  )
  UPDATE authority.license_outbox o SET next_attempt_at=clock_timestamp()+interval '30 seconds'
  FROM due WHERE (o.company_id,o.access_version)=(due.company_id,due.access_version)
  RETURNING o.company_id,o.access_version
$$;
CREATE FUNCTION authority.deliver_license_event(company_key uuid,event_version integer) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
  UPDATE authority.license_outbox SET delivered_at=clock_timestamp()
  WHERE company_id=company_key AND access_version=event_version AND delivered_at IS NULL
$$;
CREATE FUNCTION authority.session_license_event(token_digest bytea) RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT coalesce((SELECT o.access_version FROM authority.license_outbox o
    WHERE o.company_id=m.tenant_id AND o.delivered_at IS NOT NULL ORDER BY o.access_version DESC LIMIT 1),0)
  FROM identity.session s
  JOIN identity.membership m ON m.id=s.membership_id AND m.user_id=s.company_user_id AND m.status='ACTIVE'
  JOIN identity.company_user u ON u.id=m.user_id AND u.status='ACTIVE'
  WHERE s.digest=token_digest AND s.realm='company' AND s.revoked_at IS NULL AND s.mfa_verified_at IS NOT NULL
    AND least(s.absolute_expires_at,s.idle_expires_at)>clock_timestamp()
$$;
REVOKE ALL ON FUNCTION authority.pending_license_events(),authority.deliver_license_event(uuid,integer),
  authority.session_license_event(bytea) FROM PUBLIC;
GRANT USAGE ON SCHEMA authority TO outbox_dispatcher;
GRANT EXECUTE ON FUNCTION authority.pending_license_events() TO outbox_dispatcher;
GRANT EXECUTE ON FUNCTION authority.deliver_license_event(uuid,integer) TO tenant_worker;
GRANT EXECUTE ON FUNCTION authority.session_license_event(bytea) TO identity_service;

CREATE OR REPLACE FUNCTION authority.session_license_facts(token_digest bytea) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT (live.facts-'reference') || CASE WHEN t.id IS NULL THEN '{}'::jsonb
    ELSE jsonb_build_object('graceEndsAt',t.grace_ends_at) END
  FROM identity.session s
  JOIN identity.membership m ON m.id=s.membership_id AND m.user_id=s.company_user_id
  JOIN identity.company_user u ON u.id=m.user_id
  CROSS JOIN LATERAL (SELECT authority.company_license_facts(m.tenant_id) AS facts) live
  LEFT JOIN authority.license_term t ON t.id=(live.facts->>'term')::uuid
  WHERE s.digest=token_digest AND s.realm='company' AND s.revoked_at IS NULL
    AND s.mfa_verified_at IS NOT NULL AND s.idle_expires_at>clock_timestamp()
    AND s.absolute_expires_at>clock_timestamp() AND m.status='ACTIVE' AND u.status='ACTIVE'
$$;
COMMIT;
