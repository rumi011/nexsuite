BEGIN;
CREATE TABLE authority.initial_admin_invite (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES authority.company,
  email varchar(254) NOT NULL,
  mobile varchar(20) NOT NULL,
  maker uuid NOT NULL REFERENCES authority.platform_user,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  checker uuid REFERENCES authority.platform_user CHECK(checker<>maker),
  approved_at timestamptz,
  digest bytea UNIQUE CHECK(octet_length(digest)=32),
  cancelled_by uuid REFERENCES authority.platform_user,
  cancelled_at timestamptz,
  accepted_at timestamptz,
  membership_id uuid UNIQUE REFERENCES identity.membership,
  CHECK(num_nonnulls(checker,approved_at,digest) IN (0,3)),
  CHECK((cancelled_at IS NULL)=(cancelled_by IS NULL)),
  CHECK((accepted_at IS NULL)=(membership_id IS NULL)),
  CHECK(accepted_at IS NULL OR (approved_at IS NOT NULL AND cancelled_at IS NULL))
);
CREATE INDEX initial_admin_invite_company ON authority.initial_admin_invite(company_id,expires_at DESC);
CREATE UNIQUE INDEX initial_admin_accepted_once ON authority.initial_admin_invite(company_id) WHERE accepted_at IS NOT NULL;

-- Call only after taking the company-wide license and quota lock.
CREATE FUNCTION authority.initial_admin_seats(target uuid, reservation uuid, at_time timestamptz) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog AS $$
DECLARE facts jsonb; capacity integer; occupied bigint;
BEGIN
  facts := authority.company_license_facts(target);
  SELECT (t.entitlement->>'users')::integer INTO capacity FROM authority.license_term t
    WHERE t.company_id=target AND t.id=(facts->>'term')::uuid
      AND t.starts_at<=at_time AND (t.ends_at IS NULL OR t.ends_at>at_time)
      AND t.entitlement->'modules' ? 'core-administration';
  IF facts->>'state' NOT IN ('ACTIVE','TRIAL') OR capacity IS NULL THEN
    RAISE EXCEPTION 'Live license required' USING ERRCODE='23514';
  END IF;
  SELECT (SELECT count(*) FROM identity.membership WHERE tenant_id=target AND status='ACTIVE') +
    (SELECT count(*) FROM authority.initial_admin_invite WHERE company_id=target
      AND id IS DISTINCT FROM reservation AND accepted_at IS NULL AND cancelled_at IS NULL AND expires_at>at_time)
  INTO occupied;
  IF occupied>=capacity THEN RAISE EXCEPTION 'Licensed seats exhausted' USING ERRCODE='23505'; END IF;
  IF EXISTS(SELECT 1 FROM identity.membership WHERE tenant_id=target AND role='ADMIN' AND status<>'REVOKED')
    OR EXISTS(SELECT 1 FROM authority.initial_admin_invite WHERE company_id=target AND accepted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Initial administrator already exists' USING ERRCODE='23505';
  END IF;
END $$;

CREATE FUNCTION authority.initial_admin_command(session_digest bytea,target uuid,operation text,reservation uuid,
  phone text,token_digest bytea) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='1200ms' AS $$
DECLARE actor uuid; c authority.company%ROWTYPE; invitation authority.initial_admin_invite%ROWTYPE;
  instant timestamptz;
BEGIN
  actor := authority.verify_onboarding_admin(session_digest);
  IF actor IS NULL THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
  SELECT lock_key INTO c.lock_key FROM authority.company WHERE id=target;
  IF NOT FOUND THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(1001,c.lock_key);
  IF authority.verify_onboarding_admin(session_digest) IS DISTINCT FROM actor THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501';
  END IF;
  SELECT * INTO c FROM authority.company WHERE id=target FOR UPDATE;
  instant := clock_timestamp();
  IF operation='RESERVE' THEN
    PERFORM authority.initial_admin_seats(target,NULL,instant);
    IF c.initial_admin_email IS NULL OR c.status NOT IN ('PENDING','ACTIVE','TRIAL') THEN
      RAISE EXCEPTION 'Company registration required' USING ERRCODE='23514';
    END IF;
    IF EXISTS(SELECT 1 FROM authority.initial_admin_invite WHERE company_id=target
      AND accepted_at IS NULL AND cancelled_at IS NULL AND expires_at>instant) THEN
      RAISE EXCEPTION 'Initial administrator already reserved' USING ERRCODE='23505';
    END IF;
    IF EXISTS(SELECT 1 FROM identity.company_user WHERE lower(email)=lower(c.initial_admin_email))
      OR EXISTS(SELECT 1 FROM authority.platform_user WHERE lower(email)=lower(c.initial_admin_email)) THEN
      RAISE EXCEPTION 'Existing account requires separate onboarding' USING ERRCODE='23505';
    END IF;
    INSERT INTO authority.initial_admin_invite(company_id,email,mobile,maker,expires_at)
      VALUES(target,lower(c.initial_admin_email),phone,actor,instant+interval '24 hours') RETURNING id INTO reservation;
    RETURN reservation;
  END IF;
  SELECT * INTO invitation FROM authority.initial_admin_invite WHERE company_id=target AND id=reservation;
  IF NOT FOUND THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
  IF invitation.accepted_at IS NOT NULL OR invitation.cancelled_at IS NOT NULL OR invitation.expires_at<=instant THEN
    RAISE EXCEPTION 'Invitation is not pending' USING ERRCODE='23514';
  END IF;
  IF operation='CANCEL' THEN
    UPDATE authority.initial_admin_invite SET cancelled_by=actor,cancelled_at=instant WHERE id=reservation;
  ELSIF operation='APPROVE' THEN
    IF invitation.maker=actor THEN RAISE EXCEPTION 'Independent approver required' USING ERRCODE='42501'; END IF;
    IF invitation.approved_at IS NOT NULL OR token_digest IS NULL THEN
      RAISE EXCEPTION 'Invitation already issued' USING ERRCODE='23505';
    END IF;
    PERFORM authority.initial_admin_seats(target,reservation,instant);
    UPDATE authority.initial_admin_invite SET checker=actor,approved_at=instant,digest=token_digest WHERE id=reservation;
  ELSE
    RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501';
  END IF;
  RETURN reservation;
END $$;

CREATE FUNCTION authority.initial_admin_accept(token_digest bytea, encoded_password text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='1200ms' AS $$
DECLARE invitation authority.initial_admin_invite%ROWTYPE; c authority.company%ROWTYPE;
  instant timestamptz; new_user uuid; member uuid;
BEGIN
  SELECT * INTO invitation FROM authority.initial_admin_invite WHERE digest=token_digest;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invalid invitation' USING ERRCODE='42501'; END IF;
  SELECT lock_key INTO c.lock_key FROM authority.company WHERE id=invitation.company_id;
  PERFORM pg_advisory_xact_lock(1001,c.lock_key);
  SELECT * INTO c FROM authority.company WHERE id=invitation.company_id FOR UPDATE;
  SELECT * INTO invitation FROM authority.initial_admin_invite WHERE digest=token_digest;
  instant := clock_timestamp();
  IF invitation.accepted_at IS NOT NULL OR invitation.cancelled_at IS NOT NULL OR invitation.expires_at<=instant
    OR c.status NOT IN ('PENDING','ACTIVE','TRIAL') OR lower(c.initial_admin_email) IS DISTINCT FROM invitation.email THEN
    RAISE EXCEPTION 'Invalid invitation' USING ERRCODE='42501';
  END IF;
  PERFORM pg_advisory_xact_lock(1002,hashtext(invitation.email));
  IF EXISTS(SELECT 1 FROM identity.company_user WHERE lower(email)=invitation.email)
    OR EXISTS(SELECT 1 FROM authority.platform_user WHERE lower(email)=invitation.email) THEN
    RAISE EXCEPTION 'Existing account requires separate onboarding' USING ERRCODE='23505';
  END IF;
  instant := clock_timestamp();
  IF invitation.expires_at<=instant THEN RAISE EXCEPTION 'Invalid invitation' USING ERRCODE='42501'; END IF;
  PERFORM authority.initial_admin_seats(c.id,invitation.id,instant);
  INSERT INTO identity.company_user(email,mobile,status) VALUES(invitation.email,invitation.mobile,'ACTIVE') RETURNING id INTO new_user;
  INSERT INTO identity.credential(company_user_id,password_hash) VALUES(new_user,encoded_password);
  INSERT INTO identity.membership(tenant_id,user_id,login,status,role)
    VALUES(c.id,new_user,'initial-admin','ACTIVE','ADMIN') RETURNING id INTO member;
  INSERT INTO authority.member_action_grant(membership_id,feature,action,allowed)
    SELECT member,f.code,'View',true FROM authority.catalog_feature f
    JOIN authority.license_term t ON t.id=(authority.company_license_facts(c.id)->>'term')::uuid AND t.company_id=c.id
    WHERE f.code='core-administration.license-summary' AND f.module='core-administration' AND f.active
      AND 'View'=ANY(f.actions) AND (t.entitlement->'grants'->f.code) ? 'View';
  UPDATE authority.initial_admin_invite SET accepted_at=instant,membership_id=member WHERE id=invitation.id;
  UPDATE authority.company SET status='ACTIVE',updated_at=instant WHERE id=c.id AND status='PENDING';
  INSERT INTO identity.auth_event(membership_id,action,succeeded) VALUES(member,'membership_change',true);
END $$;

CREATE FUNCTION authority.initial_admin_overview(session_digest bytea,target uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;
BEGIN
  actor := authority.verify_onboarding_admin(session_digest);
  IF actor IS NULL THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('license',authority.company_license_facts(target),
    'email',(SELECT initial_admin_email FROM authority.company WHERE id=target),
    'invites',coalesce((SELECT jsonb_agg(r) FROM (
      SELECT id,expires_at,maker<>actor AS independent,
        CASE WHEN accepted_at IS NOT NULL THEN 'Accepted' WHEN cancelled_at IS NOT NULL THEN 'Cancelled'
          WHEN expires_at<=clock_timestamp() THEN 'Expired' WHEN approved_at IS NULL THEN 'Reserved'
          ELSE 'Invited' END AS status
      FROM authority.initial_admin_invite WHERE company_id=target ORDER BY created_at DESC,id LIMIT 10
    ) r),'[]'::jsonb));
END $$;

REVOKE ALL ON FUNCTION authority.initial_admin_command(bytea,uuid,text,uuid,text,bytea),
  authority.initial_admin_accept(bytea,text),authority.initial_admin_overview(bytea,uuid),
  authority.initial_admin_seats(uuid,uuid,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION authority.initial_admin_command(bytea,uuid,text,uuid,text,bytea),
  authority.initial_admin_overview(bytea,uuid) TO platform_service;
GRANT EXECUTE ON FUNCTION authority.initial_admin_accept(bytea,text) TO identity_service;
COMMIT;
