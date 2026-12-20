BEGIN;
CREATE TABLE authority.company_user_invite (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES authority.company,
 email varchar(254) NOT NULL, mobile varchar(20) NOT NULL, login varchar(100) NOT NULL,
 maker uuid NOT NULL REFERENCES identity.membership, digest bytea NOT NULL UNIQUE CHECK(octet_length(digest)=32),
 expires_at timestamptz NOT NULL, cancelled_at timestamptz, accepted_at timestamptz,
 CHECK(cancelled_at IS NULL OR accepted_at IS NULL)
);
CREATE INDEX company_user_invite_company ON authority.company_user_invite(company_id,expires_at);
CREATE TABLE authority.company_user_change (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES authority.company,
 target uuid NOT NULL REFERENCES identity.membership, maker uuid NOT NULL REFERENCES identity.membership,
 expected bigint NOT NULL, role text NOT NULL CHECK(role IN ('USER','ADMIN')), grants jsonb NOT NULL,
 at timestamptz NOT NULL DEFAULT clock_timestamp(), applied_at timestamptz,
 checker uuid REFERENCES authority.platform_user
);
CREATE INDEX company_user_change_company ON authority.company_user_change(company_id,at DESC);
CREATE TABLE authority.company_user_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, company_id uuid NOT NULL REFERENCES authority.company,
 actor uuid NOT NULL, subject uuid NOT NULL, action text NOT NULL,
 before_state jsonb, after_state jsonb, at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION authority.company_seat_status(target uuid, excluded uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE sql VOLATILE SET search_path=pg_catalog AS $$
 WITH facts AS MATERIALIZED (SELECT authority.company_license_facts(target) AS value)
 SELECT jsonb_build_object('state',value->>'state','limit',(t.entitlement->>'users')::int,
   'used',(SELECT count(*) FROM identity.membership WHERE tenant_id=target AND status='ACTIVE'),
   'reserved',
    (SELECT count(*) FROM authority.initial_admin_invite WHERE company_id=target AND accepted_at IS NULL AND cancelled_at IS NULL AND expires_at>clock_timestamp()) +
    (SELECT count(*) FROM authority.company_user_invite WHERE company_id=target AND id IS DISTINCT FROM excluded
      AND accepted_at IS NULL AND cancelled_at IS NULL AND expires_at>clock_timestamp()))
 FROM facts LEFT JOIN authority.license_term t ON t.company_id=target AND t.id=(value->>'term')::uuid
   AND t.entitlement->'modules' ? 'core-administration'
$$;

-- Existing initial-admin reservation and future team provisioning share one counter.
CREATE OR REPLACE FUNCTION authority.initial_admin_seats(target uuid,reservation uuid,at_time timestamptz) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog AS $$
DECLARE seats jsonb; current_hold integer;
BEGIN
 seats := authority.company_seat_status(target);
 IF seats->>'state' NOT IN ('ACTIVE','TRIAL') OR seats->>'limit' IS NULL THEN
   RAISE EXCEPTION 'Live license required' USING ERRCODE='23514';
 END IF;
 SELECT count(*) INTO current_hold FROM authority.initial_admin_invite WHERE id=reservation AND company_id=target
   AND expires_at>at_time AND cancelled_at IS NULL AND accepted_at IS NULL;
 IF (seats->>'used')::int+(seats->>'reserved')::int-current_hold >= (seats->>'limit')::int THEN
   RAISE EXCEPTION 'Licensed seats exhausted' USING ERRCODE='23505';
 END IF;
 IF EXISTS(SELECT 1 FROM identity.membership WHERE tenant_id=target AND role='ADMIN' AND status<>'REVOKED')
   OR EXISTS(SELECT 1 FROM authority.initial_admin_invite WHERE company_id=target AND accepted_at IS NOT NULL) THEN
   RAISE EXCEPTION 'Initial administrator already exists' USING ERRCODE='23505';
 END IF;
END $$;

CREATE FUNCTION authority.team_admin(token bytea) RETURNS identity.membership
LANGUAGE sql VOLATILE SET search_path=pg_catalog AS $$
 SELECT m FROM identity.session s
 JOIN identity.membership m ON m.id=s.membership_id AND m.user_id=s.company_user_id AND m.status='ACTIVE' AND m.role='ADMIN'
 JOIN identity.company_user u ON u.id=m.user_id AND u.status='ACTIVE'
 JOIN authority.company c ON c.id=m.tenant_id AND c.status IN ('ACTIVE','TRIAL')
 WHERE s.digest=token AND s.realm='company' AND s.revoked_at IS NULL
   AND least(s.idle_expires_at,s.absolute_expires_at)>clock_timestamp()
$$;
CREATE FUNCTION authority.team_grants(target uuid, maker uuid) RETURNS TABLE(feature text,action text,module text)
LANGUAGE sql VOLATILE SET search_path=pg_catalog AS $$
 SELECT f.code::text,g.action,f.module::text
 FROM authority.license_term t
 JOIN authority.member_action_grant g ON g.membership_id=maker AND g.allowed
 JOIN authority.catalog_feature f ON f.code=g.feature AND f.active AND g.action=ANY(f.actions)
 JOIN authority.catalog_module m ON m.code=f.module AND m.active
 WHERE t.company_id=target AND t.id=(authority.company_license_facts(target)->>'term')::uuid
   AND t.entitlement->'modules' ? f.module AND (t.entitlement->'grants'->f.code) ? g.action
   AND t.entitlement->'modules' ?& m.dependencies AND t.entitlement->'grants' ?& f.dependencies
$$;

CREATE FUNCTION authority.team_command(token bytea,operation text,body jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='1200ms' AS $$
DECLARE actor identity.membership; subject identity.membership; invite authority.company_user_invite%ROWTYPE;
 company_key uuid; object_key uuid; admin_key uuid; seats jsonb; before_state jsonb; new_grants jsonb;
 change authority.company_user_change%ROWTYPE; maker identity.membership; instant timestamptz;
BEGIN
 IF operation='APPROVE' THEN
   admin_key := authority.verify_onboarding_admin(token);
   IF admin_key IS NULL THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
   company_key := (body->>'company')::uuid;
 ELSE
   actor := authority.team_admin(token);
   company_key := actor.tenant_id;
   IF actor.id IS NULL THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
 END IF;
 PERFORM pg_advisory_xact_lock(1001,lock_key) FROM authority.company WHERE id=company_key;
 IF operation='APPROVE' THEN
   IF authority.verify_onboarding_admin(token) IS DISTINCT FROM admin_key THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
 ELSE
   actor := authority.team_admin(token);
   IF actor.id IS NULL OR actor.tenant_id IS DISTINCT FROM company_key THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
 END IF;
 seats := authority.company_seat_status(company_key);
 IF seats->>'state' NOT IN ('ACTIVE','TRIAL') OR seats->>'limit' IS NULL THEN
   RAISE EXCEPTION 'Live license required' USING ERRCODE='42501';
 END IF;
 instant := clock_timestamp();
 object_key := (body->>'id')::uuid;
 IF operation='INVITE' THEN
   IF (seats->>'used')::int+(seats->>'reserved')::int >= (seats->>'limit')::int
     OR EXISTS(SELECT 1 FROM identity.membership WHERE tenant_id=company_key AND login=body->>'login')
     OR EXISTS(SELECT 1 FROM authority.company_user_invite WHERE company_id=company_key
       AND (email=body->>'email' OR login=body->>'login') AND expires_at>instant AND cancelled_at IS NULL AND accepted_at IS NULL)
     OR EXISTS(SELECT 1 FROM identity.company_user WHERE lower(email)=body->>'email')
     OR EXISTS(SELECT 1 FROM authority.platform_user WHERE lower(email)=body->>'email') THEN
     RAISE EXCEPTION 'Seat or account conflict' USING ERRCODE='23505';
   END IF;
   INSERT INTO authority.company_user_invite(company_id,email,mobile,login,maker,digest,expires_at)
     VALUES(company_key,body->>'email',body->>'mobile',body->>'login',actor.id,decode(body->>'digest','hex'),instant+interval '24 hours')
     RETURNING id INTO object_key;
 ELSIF operation='CANCEL' THEN
   UPDATE authority.company_user_invite SET cancelled_at=instant WHERE id=object_key AND company_id=company_key
     AND cancelled_at IS NULL AND accepted_at IS NULL AND expires_at>instant;
   IF NOT FOUND THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
 ELSE
   IF operation='APPROVE' THEN
     SELECT * INTO change FROM authority.company_user_change WHERE id=object_key AND company_id=company_key AND applied_at IS NULL;
     IF NOT FOUND THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
     SELECT * INTO maker FROM identity.membership m WHERE m.id=change.maker AND m.tenant_id=company_key AND m.role='ADMIN' AND m.status='ACTIVE'
       AND EXISTS(SELECT 1 FROM identity.company_user u WHERE u.id=m.user_id AND u.status='ACTIVE');
     IF NOT FOUND THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
     IF EXISTS(SELECT 1 FROM identity.company_user u JOIN authority.platform_user p ON lower(p.email)=lower(u.email)
       WHERE u.id=maker.user_id AND p.id=admin_key) THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
   END IF;
   SELECT * INTO subject FROM identity.membership WHERE tenant_id=company_key
     AND id=CASE WHEN operation='APPROVE' THEN change.target ELSE object_key END;
   IF NOT FOUND OR subject.id=actor.id THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
   before_state := jsonb_build_object('role',subject.role,'status',subject.status,
     'grants',(SELECT coalesce(jsonb_agg(jsonb_build_object('feature',g.feature,'action',g.action)),'[]')
       FROM authority.member_action_grant g WHERE g.membership_id=subject.id AND g.allowed));
   IF operation='DISABLE' AND subject.status='ACTIVE' THEN
     UPDATE identity.membership SET status='SUSPENDED',version=version+1 WHERE id=subject.id;
     UPDATE identity.session SET revoked_at=instant WHERE membership_id=subject.id AND revoked_at IS NULL;
     UPDATE authority.company_user_invite i SET cancelled_at=instant
       WHERE i.company_id=company_key AND i.maker=subject.id AND i.cancelled_at IS NULL AND i.accepted_at IS NULL;
   ELSIF operation='RESTORE' AND subject.status='SUSPENDED' AND subject.role='USER'
     AND NOT EXISTS(SELECT 1 FROM authority.member_action_grant WHERE membership_id=subject.id AND allowed) THEN
     IF (seats->>'used')::int+(seats->>'reserved')::int >= (seats->>'limit')::int THEN
       RAISE EXCEPTION 'Seat limit' USING ERRCODE='23505';
     END IF;
     UPDATE identity.membership SET status='ACTIVE',version=version+1 WHERE id=subject.id;
   ELSIF operation='REQUEST' OR operation='APPROVE' THEN
     new_grants := CASE WHEN operation='APPROVE' THEN change.grants ELSE body->'grants' END;
     IF subject.status NOT IN ('ACTIVE','SUSPENDED') OR EXISTS(
       SELECT 1 FROM jsonb_array_elements(new_grants) x
       WHERE NOT EXISTS(SELECT 1 FROM authority.team_grants(company_key,coalesce(maker.id,actor.id)) g
         WHERE g.feature=x->>'feature' AND g.action=x->>'action')
       OR EXISTS(SELECT 1 FROM authority.member_action_grant g WHERE g.membership_id=subject.id
         AND g.feature=x->>'feature' AND g.action=x->>'action' AND NOT g.allowed)
     ) THEN RAISE EXCEPTION 'Access exceeds live entitlement or delegation' USING ERRCODE='42501'; END IF;
     IF operation='REQUEST' THEN
       INSERT INTO authority.company_user_change(company_id,target,maker,expected,role,grants)
         VALUES(company_key,subject.id,actor.id,subject.version,body->>'role',new_grants) RETURNING id INTO object_key;
     ELSE
       IF change.expected<>subject.version OR (subject.role='ADMIN' AND subject.status='ACTIVE' AND change.role<>'ADMIN'
         AND NOT EXISTS(SELECT 1 FROM identity.membership m JOIN identity.company_user u ON u.id=m.user_id AND u.status='ACTIVE'
           WHERE m.tenant_id=company_key AND m.id<>subject.id AND m.role='ADMIN' AND m.status='ACTIVE')) THEN
         RAISE EXCEPTION 'Stale change or last administrator' USING ERRCODE='23505';
       END IF;
       IF subject.status='SUSPENDED' AND (seats->>'used')::int+(seats->>'reserved')::int >= (seats->>'limit')::int THEN
         RAISE EXCEPTION 'Seat limit' USING ERRCODE='23505';
       END IF;
       UPDATE identity.membership SET role=change.role,status='ACTIVE',version=version+1 WHERE id=subject.id;
       DELETE FROM authority.member_action_grant WHERE membership_id=subject.id AND allowed;
       INSERT INTO authority.member_action_grant(membership_id,feature,action,allowed)
         SELECT DISTINCT subject.id,x->>'feature',x->>'action',true FROM jsonb_array_elements(new_grants) x;
       UPDATE authority.company_user_change SET applied_at=instant,checker=admin_key WHERE id=object_key;
       UPDATE identity.session SET revoked_at=instant WHERE membership_id=subject.id AND revoked_at IS NULL;
     END IF;
   ELSE
     RAISE EXCEPTION 'Invalid membership change' USING ERRCODE='23514';
   END IF;
 END IF;
 INSERT INTO authority.company_user_audit(company_id,actor,subject,action,before_state,after_state)
   VALUES(company_key,coalesce(admin_key,actor.id),coalesce(subject.id,object_key),operation,before_state,
     CASE WHEN operation IN ('REQUEST','APPROVE') THEN jsonb_build_object('request',object_key,'role',coalesce(change.role,body->>'role'),'grants',new_grants)
     WHEN operation='DISABLE' THEN jsonb_build_object('status','SUSPENDED')
     WHEN operation='RESTORE' THEN jsonb_build_object('status','ACTIVE') END);
 RETURN object_key;
END $$;

CREATE FUNCTION authority.team_accept(token bytea,encoded_password text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='1200ms' AS $$
DECLARE i authority.company_user_invite%ROWTYPE; seats jsonb; account uuid; member uuid;
BEGIN
 SELECT * INTO i FROM authority.company_user_invite WHERE digest=token;
 IF NOT FOUND THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(1001,lock_key) FROM authority.company WHERE id=i.company_id;
 PERFORM pg_advisory_xact_lock(1002,hashtext(i.email));
 SELECT * INTO i FROM authority.company_user_invite WHERE digest=token;
 IF i.accepted_at IS NOT NULL OR i.cancelled_at IS NOT NULL OR i.expires_at<=clock_timestamp()
   OR NOT EXISTS(SELECT 1 FROM identity.membership m JOIN identity.company_user u ON u.id=m.user_id AND u.status='ACTIVE'
     WHERE m.id=i.maker AND m.tenant_id=i.company_id AND m.role='ADMIN' AND m.status='ACTIVE')
   OR EXISTS(SELECT 1 FROM identity.company_user WHERE lower(email)=i.email)
   OR EXISTS(SELECT 1 FROM authority.platform_user WHERE lower(email)=i.email) THEN
   RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501';
 END IF;
 seats := authority.company_seat_status(i.company_id,i.id);
 IF seats->>'state' NOT IN ('ACTIVE','TRIAL') OR seats->>'limit' IS NULL
   OR (seats->>'used')::int+(seats->>'reserved')::int >= (seats->>'limit')::int THEN
   RAISE EXCEPTION 'Live licensed seat required' USING ERRCODE='42501';
 END IF;
 INSERT INTO identity.company_user(email,mobile,status) VALUES(i.email,i.mobile,'ACTIVE') RETURNING id INTO account;
 INSERT INTO identity.credential(company_user_id,password_hash) VALUES(account,encoded_password);
 INSERT INTO identity.membership(tenant_id,user_id,login,status,role)
   VALUES(i.company_id,account,i.login,'ACTIVE','USER') RETURNING id INTO member;
 UPDATE authority.company_user_invite SET accepted_at=clock_timestamp() WHERE id=i.id;
 INSERT INTO authority.company_user_audit(company_id,actor,subject,action,after_state)
   VALUES(i.company_id,member,member,'ACCEPT',jsonb_build_object('invitation',i.id,'role','USER'));
END $$;

CREATE FUNCTION authority.team_overview(token bytea,platform_company uuid,search text,offset_rows integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor identity.membership; target uuid; seats jsonb;
BEGIN
 IF platform_company IS NOT NULL THEN
   IF authority.verify_onboarding_admin(token) IS NULL THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
   RETURN jsonb_build_object('seats',authority.company_seat_status(platform_company),
     'changes',coalesce((SELECT jsonb_agg(q) FROM (
       SELECT c.id,c.target,c.role,c.grants,c.at FROM authority.company_user_change c
       WHERE c.company_id=platform_company AND c.applied_at IS NULL ORDER BY c.at DESC,c.id LIMIT 25
     ) q),'[]'));
 END IF;
 actor := authority.team_admin(token);
 target := actor.tenant_id;
 seats := authority.company_seat_status(target);
 IF actor.id IS NULL OR seats->>'state' NOT IN ('ACTIVE','TRIAL','GRACE') OR seats->>'limit' IS NULL THEN
   RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501';
 END IF;
 RETURN jsonb_build_object('seats',seats,
   'allowed',coalesce((SELECT jsonb_agg(g) FROM authority.team_grants(target,actor.id) g),'[]'),
   'invites',coalesce((SELECT jsonb_agg(q) FROM (
     SELECT id,email,expires_at FROM authority.company_user_invite WHERE company_id=target AND accepted_at IS NULL
       AND cancelled_at IS NULL AND expires_at>clock_timestamp() ORDER BY expires_at DESC,id LIMIT 25
   ) q),'[]'),
   'users',coalesce((SELECT jsonb_agg(q) FROM (
     SELECT m.id,m.login,m.role,m.status,u.email,m.id=actor.id AS self,
       coalesce((SELECT jsonb_agg(jsonb_build_object('feature',g.feature,'action',g.action))
         FROM authority.member_action_grant g WHERE g.membership_id=m.id AND g.allowed),'[]') AS grants
     FROM identity.membership m JOIN identity.company_user u ON u.id=m.user_id
     WHERE m.tenant_id=target AND (strpos(lower(u.email),search)>0 OR strpos(m.login,search)>0 OR search='')
     ORDER BY m.login,m.id LIMIT 25 OFFSET offset_rows
   ) q),'[]'));
END $$;

REVOKE ALL ON FUNCTION authority.company_seat_status(uuid,uuid),authority.team_admin(bytea),
 authority.team_grants(uuid,uuid),authority.team_command(bytea,text,jsonb),
 authority.team_accept(bytea,text),authority.team_overview(bytea,uuid,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION authority.team_command(bytea,text,jsonb),authority.team_accept(bytea,text),
 authority.team_overview(bytea,uuid,text,integer) TO identity_service;
COMMIT;
