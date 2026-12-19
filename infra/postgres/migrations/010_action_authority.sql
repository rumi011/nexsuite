BEGIN;
-- Delegation writers are deliberately not granted until 01F.
CREATE TABLE authority.member_action_grant (
  membership_id uuid NOT NULL REFERENCES identity.membership(id),
  feature varchar(60) NOT NULL REFERENCES authority.catalog_feature(code),
  action text NOT NULL,
  allowed boolean NOT NULL,
  PRIMARY KEY(membership_id,feature,action)
);

CREATE FUNCTION authority.session_license_action(token_digest bytea, module_code text, feature_code text, action_code text)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
  WITH live AS MATERIALIZED (
    SELECT m.id AS membership_id, c.status AS company_status, authority.company_license_facts(m.tenant_id) AS facts
    FROM identity.session s
    JOIN identity.membership m ON m.id=s.membership_id AND m.user_id=s.company_user_id AND m.status='ACTIVE'
    JOIN identity.company_user u ON u.id=m.user_id AND u.status='ACTIVE'
    JOIN authority.company c ON c.id=m.tenant_id
    WHERE s.digest=token_digest AND s.realm='company' AND s.revoked_at IS NULL AND s.mfa_verified_at IS NOT NULL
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
REVOKE ALL ON FUNCTION authority.session_license_action(bytea,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION authority.session_license_action(bytea,text,text,text) TO identity_service;
COMMIT;
