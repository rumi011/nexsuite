BEGIN;
REVOKE EXECUTE ON FUNCTION authority.emergency_suspend(bytea,uuid,uuid,integer,text) FROM identity_service;
GRANT SELECT (name) ON authority.company TO identity_service;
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
    AND s.revoked_at IS NULL
    AND least(s.idle_expires_at,s.absolute_expires_at)>statement_timestamp()
    AND m.status='ACTIVE' AND u.status='ACTIVE' AND c.status IN ('ACTIVE','TRIAL')
  UNION ALL
  SELECT g.tenant_id FROM token JOIN authority.session_grant g USING(digest)
  WHERE g.tenant_id::text=current_setting('nex.tenant',true) AND g.active
    AND g.expires_at>statement_timestamp()
    AND NOT EXISTS (SELECT 1 FROM identity.session s WHERE s.digest=token.digest)
$$;
CREATE OR REPLACE FUNCTION authority.verify_onboarding_admin(token_digest bytea) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT p.id FROM identity.session s
 JOIN identity.credential cr ON cr.id=s.credential_id
 JOIN authority.platform_user p ON p.id=cr.platform_user_id
 WHERE s.digest=token_digest AND s.realm='platform' AND p.status='ACTIVE' AND p.role='SUPER_ADMIN'
 AND s.revoked_at IS NULL
 AND least(s.idle_expires_at,s.absolute_expires_at)>statement_timestamp()
$$;
CREATE OR REPLACE FUNCTION authority.session_license_action(token_digest bytea, module_code text, feature_code text, action_code text)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
  WITH live AS MATERIALIZED (
    SELECT m.id AS membership_id, c.status AS company_status, authority.company_license_facts(m.tenant_id) AS facts
    FROM identity.session s
    JOIN identity.membership m ON m.id=s.membership_id AND m.user_id=s.company_user_id AND m.status='ACTIVE'
    JOIN identity.company_user u ON u.id=m.user_id AND u.status='ACTIVE'
    JOIN authority.company c ON c.id=m.tenant_id
    WHERE s.digest=token_digest AND s.realm='company' AND s.revoked_at IS NULL
      AND least(s.idle_expires_at,s.absolute_expires_at)>clock_timestamp()
  )
  SELECT jsonb_build_object(
    'denial',CASE
      WHEN l.facts->>'state' IN ('SUSPENDED','CLOSED','EXPIRED') THEN 'LICENSE_'||(l.facts->>'state')
      WHEN l.company_status NOT IN ('ACTIVE','TRIAL') OR l.facts->>'state' NOT IN ('TRIAL','ACTIVE','GRACE')
        THEN 'FEATURE_NOT_LICENSED'
      WHEN l.facts->>'state'='GRACE' AND action_code NOT IN ('View','Export') THEN 'LICENSE_GRACE_READ_ONLY'
      WHEN f.code IS NULL OR cm.code IS NULL OR t.id IS NULL OR NOT coalesce(
        action_code=ANY(f.actions) AND
        t.entitlement->'modules' ? module_code AND
        (t.entitlement->'grants'->feature_code) ? action_code AND
        t.entitlement->'modules' ?& cm.dependencies AND
        t.entitlement->'grants' ?& f.dependencies,false)
        THEN 'FEATURE_NOT_LICENSED'
      WHEN g.allowed IS DISTINCT FROM true THEN 'FORBIDDEN_ACTION'
    END,
    'facts',l.facts-'reference')
  FROM live l
  LEFT JOIN authority.license_term t ON t.id=(l.facts->>'term')::uuid
  LEFT JOIN authority.catalog_feature f ON f.code=feature_code AND f.module=module_code AND f.active
  LEFT JOIN authority.catalog_module cm ON cm.code=module_code AND cm.active
  LEFT JOIN authority.member_action_grant g ON g.membership_id=l.membership_id AND g.feature=f.code AND g.action=action_code
$$;
CREATE OR REPLACE FUNCTION authority.session_license_event(token_digest bytea) RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT coalesce((SELECT o.access_version FROM authority.license_outbox o
    WHERE o.company_id=m.tenant_id AND o.delivered_at IS NOT NULL ORDER BY o.access_version DESC LIMIT 1),0)
  FROM identity.session s
  JOIN identity.membership m ON m.id=s.membership_id AND m.user_id=s.company_user_id AND m.status='ACTIVE'
  JOIN identity.company_user u ON u.id=m.user_id AND u.status='ACTIVE'
  WHERE s.digest=token_digest AND s.realm='company' AND s.revoked_at IS NULL
    AND least(s.absolute_expires_at,s.idle_expires_at)>clock_timestamp()
$$;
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
    AND s.idle_expires_at>clock_timestamp()
    AND s.absolute_expires_at>clock_timestamp() AND m.status='ACTIVE' AND u.status='ACTIVE'
$$;
COMMIT;
