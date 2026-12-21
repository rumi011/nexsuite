BEGIN;
-- Effective trial changes retain the original entitlement and its originally
-- approved end dates; the cutover closes the former effective interval.
CREATE TABLE authority.trial_entitlement_amendment (
 change_id uuid PRIMARY KEY,
 company_id uuid NOT NULL REFERENCES authority.company,
 previous_term_id uuid NOT NULL REFERENCES authority.license_term,
 original_end timestamptz NOT NULL,
 original_grace_end timestamptz NOT NULL,
 effective_at timestamptz NOT NULL CHECK(effective_at<original_end),
 FOREIGN KEY(company_id,change_id) REFERENCES authority.license_change(company_id,id)
);

CREATE FUNCTION authority.expand_trial_entitlements(
 token_digest bytea, company_key uuid, change_key uuid, plan_key uuid, expected integer, explanation text
) RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='1200ms' AS $$
DECLARE
 actor uuid; company_row authority.company%ROWTYPE; current_term authority.license_term%ROWTYPE;
 target_plan authority.plan_version%ROWTYPE; source_plan authority.plan_version%ROWTYPE;
 previous authority.license_change%ROWTYPE; facts jsonb; instant timestamptz; local_day date; next_version integer;
BEGIN
 actor := authority.verify_onboarding_admin(token_digest);
 IF actor IS NULL THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO company_row FROM authority.company WHERE id=company_key;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(1001,company_row.lock_key);
 IF authority.verify_onboarding_admin(token_digest) IS DISTINCT FROM actor THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO previous FROM authority.license_change WHERE id=change_key;
 IF FOUND THEN
   IF (previous.company_id,previous.maker,previous.plan_version_id,previous.expected_version,previous.reason)
     IS DISTINCT FROM (company_key,actor,plan_key,expected,explanation)
     OR NOT EXISTS(SELECT FROM authority.trial_entitlement_amendment a WHERE a.change_id=change_key)
     THEN RAISE unique_violation; END IF;
   RETURN previous.applied_version;
 END IF;
 facts := authority.company_license_facts(company_key);
 IF (facts->>'version')::integer IS DISTINCT FROM expected THEN RAISE unique_violation; END IF;
 IF facts->>'state' IS DISTINCT FROM 'TRIAL' THEN RAISE check_violation; END IF;
 SELECT * INTO current_term FROM authority.license_term WHERE company_id=company_key AND id=(facts->>'term')::uuid FOR UPDATE;
 IF NOT FOUND OR current_term.billing_invoice_id IS NOT NULL THEN RAISE check_violation; END IF;
 SELECT * INTO source_plan FROM authority.plan_version WHERE id=current_term.plan_version_id;
 SELECT * INTO target_plan FROM authority.plan_version WHERE id=plan_key FOR SHARE;
 local_day := (clock_timestamp() AT TIME ZONE company_row.timezone)::date;
 IF NOT FOUND OR target_plan.id=source_plan.id OR target_plan.status<>'PUBLISHED'
   OR local_day NOT BETWEEN target_plan.effective_from AND target_plan.effective_to
   OR (target_plan.currency,target_plan.term,target_plan.user_limit,target_plan.branch_limit,target_plan.storage_mb,target_plan.portal_seats,target_plan.trial_days,target_plan.grace_days,target_plan.maintenance_included)
      IS DISTINCT FROM (source_plan.currency,source_plan.term,source_plan.user_limit,source_plan.branch_limit,source_plan.storage_mb,source_plan.portal_seats,source_plan.trial_days,source_plan.grace_days,source_plan.maintenance_included)
   OR EXISTS(SELECT FROM authority.plan_fee WHERE plan_version IN (source_plan.id,target_plan.id) AND amount<>0)
   OR NOT (current_term.entitlement->'modules' <@ to_jsonb(target_plan.modules))
   OR NOT (current_term.entitlement->'grants' <@ target_plan.grants)
   THEN RAISE check_violation; END IF;
 PERFORM authority.validate_plan_catalog(target_plan.modules,target_plan.grants);
 instant := clock_timestamp();
 IF (instant AT TIME ZONE company_row.timezone)::date<>local_day
   OR instant<=current_term.starts_at OR instant>=current_term.ends_at
   OR EXISTS(SELECT FROM authority.license_term t WHERE t.company_id=company_key AND t.id<>current_term.id
      AND tstzrange(t.starts_at,t.ends_at,'[)') && tstzrange(instant,current_term.ends_at,'[)'))
   THEN RAISE check_violation; END IF;

 next_version := expected+1;
 INSERT INTO authority.license_change(id,company_id,expected_version,kind,plan_version_id,starts_on,reason,maker,checker,applied_version,approved_at)
   VALUES(change_key,company_key,expected,'TRIAL',plan_key,local_day,explanation,actor,actor,next_version,instant);
 INSERT INTO authority.trial_entitlement_amendment(change_id,company_id,previous_term_id,original_end,original_grace_end,effective_at)
   VALUES(change_key,company_key,current_term.id,current_term.ends_at,current_term.grace_ends_at,instant);
 UPDATE authority.license_term SET ends_at=instant,grace_ends_at=instant WHERE id=current_term.id;
 INSERT INTO authority.license_term(company_id,change_id,plan_version_id,starts_at,ends_at,grace_ends_at,entitlement)
   VALUES(company_key,change_key,plan_key,instant,current_term.ends_at,current_term.grace_ends_at,
     current_term.entitlement || jsonb_build_object('modules',target_plan.modules,'grants',target_plan.grants));
 -- Match original initial-admin provisioning policy for the profile's licensed
 -- read-only summary; an explicit deny remains untouched.
 IF (target_plan.grants->'core-administration.license-summary') ? 'View' THEN
   INSERT INTO authority.member_action_grant(membership_id,feature,action,allowed)
     SELECT m.id,'core-administration.license-summary','View',true
     FROM authority.initial_admin_invite i JOIN identity.membership m ON m.id=i.membership_id AND m.tenant_id=i.company_id
     JOIN identity.company_user u ON u.id=m.user_id AND u.status='ACTIVE'
     JOIN authority.catalog_feature f ON f.code='core-administration.license-summary' AND f.module='core-administration' AND f.active
     WHERE i.company_id=company_key AND i.accepted_at IS NOT NULL AND m.status='ACTIVE' AND m.role='ADMIN'
     ON CONFLICT DO NOTHING;
 END IF;
 UPDATE authority.company_license SET access_version=next_version WHERE company_id=company_key;
 INSERT INTO authority.license_outbox(company_id,access_version,change_id) VALUES(company_key,next_version,change_key);
 RETURN next_version;
END $$;
REVOKE ALL ON FUNCTION authority.expand_trial_entitlements(bytea,uuid,uuid,uuid,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION authority.expand_trial_entitlements(bytea,uuid,uuid,uuid,integer,text) TO platform_service;
COMMIT;
