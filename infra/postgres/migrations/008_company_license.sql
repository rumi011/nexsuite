BEGIN;
ALTER TABLE authority.company ADD COLUMN lock_key integer GENERATED ALWAYS AS IDENTITY UNIQUE;

CREATE TABLE authority.company_license (
  company_id uuid PRIMARY KEY REFERENCES authority.company,
  id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  public_ref varchar(40) NOT NULL UNIQUE DEFAULT ('NX-' || replace(gen_random_uuid()::text,'-','')),
  access_version integer NOT NULL DEFAULT 1 CHECK (access_version >= 1),
  suspended_at timestamptz
);
CREATE TABLE authority.license_change (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES authority.company,
  expected_version integer NOT NULL CHECK (expected_version >= 0),
  kind text NOT NULL CHECK (kind IN ('TRIAL','SUSPEND','LIFT')),
  plan_version_id uuid REFERENCES authority.plan_version,
  starts_on date,
  reason varchar(500) NOT NULL CHECK (length(trim(reason)) > 0),
  maker uuid NOT NULL REFERENCES authority.platform_user,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  checker uuid REFERENCES authority.platform_user CHECK (checker <> maker),
  applied_version integer,
  approved_at timestamptz,
  UNIQUE(company_id,id),
  CHECK ((kind = 'TRIAL') = (plan_version_id IS NOT NULL AND starts_on IS NOT NULL)),
  CHECK ((checker IS NULL AND applied_version IS NULL AND approved_at IS NULL) OR
         (checker IS NOT NULL AND applied_version > expected_version AND approved_at IS NOT NULL))
);
CREATE INDEX license_change_company_history ON authority.license_change(company_id,requested_at DESC,id);

-- Each approved term owns a frozen entitlement snapshot.
CREATE TABLE authority.license_term (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES authority.company_license(company_id),
  change_id uuid NOT NULL UNIQUE,
  plan_version_id uuid NOT NULL REFERENCES authority.plan_version,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
  grace_ends_at timestamptz NOT NULL CHECK (grace_ends_at >= ends_at),
  entitlement jsonb NOT NULL,
  FOREIGN KEY(company_id,change_id) REFERENCES authority.license_change(company_id,id),
  UNIQUE(company_id,starts_at)
);
CREATE TABLE authority.license_outbox (
  company_id uuid NOT NULL REFERENCES authority.company_license(company_id),
  access_version integer NOT NULL,
  change_id uuid NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(company_id,access_version),
  FOREIGN KEY(company_id,change_id) REFERENCES authority.license_change(company_id,id)
);

CREATE FUNCTION authority.company_license_facts(company_key uuid) RETURNS jsonb
LANGUAGE sql VOLATILE SET search_path=pg_catalog AS $$
  WITH instant AS MATERIALIZED (SELECT clock_timestamp() AS now)
  SELECT jsonb_build_object(
    'reference',l.public_ref,'version',coalesce(l.access_version,0),
    'state',authority.license_state(n.now,CASE WHEN c.status='CLOSED' THEN '-infinity'::timestamptz END,
      CASE WHEN c.status='SUSPENDED' THEN '-infinity'::timestamptz ELSE l.suspended_at END,
      t.starts_at,t.ends_at,t.grace_ends_at,false,true,NULL,f.starts_at IS NOT NULL),
    'term',t.id,'endsAt',t.ends_at,'nextStart',f.starts_at)
  FROM authority.company c CROSS JOIN instant n
  LEFT JOIN authority.company_license l ON l.company_id=c.id
  LEFT JOIN LATERAL (
    SELECT id,starts_at,ends_at,grace_ends_at FROM authority.license_term
    WHERE company_id=c.id AND starts_at<=n.now ORDER BY starts_at DESC LIMIT 1
  ) t ON true
  LEFT JOIN LATERAL (
    SELECT starts_at FROM authority.license_term
    WHERE company_id=c.id AND starts_at>n.now ORDER BY starts_at LIMIT 1
  ) f ON true
  WHERE c.id=company_key
$$;

CREATE FUNCTION authority.license_command(token_digest bytea, request_key uuid, company_key uuid,
  expected integer, operation text, plan_key uuid, start_date date, explanation text) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='1200ms' AS $$
DECLARE
  actor uuid; company_row authority.company%ROWTYPE; license_row authority.company_license%ROWTYPE;
  change_row authority.license_change%ROWTYPE; plan_row authority.plan_version%ROWTYPE;
  next_version integer; start_at timestamptz; end_at timestamptz; grace_at timestamptz;
BEGIN
  actor := authority.verify_onboarding_admin(token_digest);
  IF actor IS NULL THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
  SELECT * INTO company_row FROM authority.company WHERE id=company_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown company' USING ERRCODE='23514'; END IF;
  PERFORM pg_advisory_xact_lock(1001,company_row.lock_key);
  IF authority.verify_onboarding_admin(token_digest) IS DISTINCT FROM actor THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501';
  END IF;
  SELECT * INTO company_row FROM authority.company WHERE id=company_key FOR SHARE;
  SELECT * INTO license_row FROM authority.company_license WHERE company_id=company_key;
  SELECT * INTO change_row FROM authority.license_change WHERE id=request_key AND company_id=company_key;
  IF operation <> 'APPROVE' THEN
    IF change_row.id IS NOT NULL THEN
      IF (change_row.maker,change_row.expected_version,change_row.kind,change_row.plan_version_id,change_row.starts_on,change_row.reason)
        IS DISTINCT FROM (actor,expected,operation,plan_key,start_date,explanation) THEN
        RAISE EXCEPTION 'Conflicting request' USING ERRCODE='23505';
      END IF;
      RETURN coalesce(change_row.applied_version,change_row.expected_version);
    END IF;
    IF company_row.status IN ('CLOSED','SUSPENDED') OR expected IS DISTINCT FROM coalesce(license_row.access_version,0) THEN
      RAISE EXCEPTION 'Stale license request' USING ERRCODE='23505';
    END IF;
    INSERT INTO authority.license_change(id,company_id,expected_version,kind,plan_version_id,starts_on,reason,maker)
      VALUES(request_key,company_key,expected,operation,plan_key,start_date,explanation,actor);
    RETURN expected;
  END IF;
  IF change_row.id IS NULL OR change_row.maker=actor THEN
    RAISE EXCEPTION 'Independent approval required' USING ERRCODE='42501';
  END IF;
  IF change_row.approved_at IS NOT NULL THEN RETURN change_row.applied_version; END IF;
  IF company_row.status IN ('CLOSED','SUSPENDED') OR change_row.expected_version <> coalesce(license_row.access_version,0) THEN
    RAISE EXCEPTION 'Stale license request' USING ERRCODE='23505';
  END IF;
  next_version := change_row.expected_version+1;
  IF change_row.kind='TRIAL' THEN
    SELECT * INTO plan_row FROM authority.plan_version WHERE id=change_row.plan_version_id FOR SHARE;
    IF NOT FOUND OR plan_row.status<>'PUBLISHED' OR plan_row.trial_days=0 OR
      change_row.starts_on NOT BETWEEN plan_row.effective_from AND plan_row.effective_to OR
      (clock_timestamp() AT TIME ZONE company_row.timezone)::date > change_row.starts_on THEN
      RAISE EXCEPTION 'Plan or start date is not eligible for trial' USING ERRCODE='23514';
    END IF;
    PERFORM authority.validate_plan_catalog(plan_row.modules,plan_row.grants);
    start_at := change_row.starts_on::timestamp AT TIME ZONE company_row.timezone;
    end_at := (change_row.starts_on+plan_row.trial_days)::timestamp AT TIME ZONE company_row.timezone;
    grace_at := (change_row.starts_on+plan_row.trial_days+plan_row.grace_days)::timestamp AT TIME ZONE company_row.timezone;
    IF EXISTS (
      SELECT 1 FROM authority.license_term WHERE company_id=company_key
        AND tstzrange(starts_at,ends_at,'[)') && tstzrange(start_at,end_at,'[)')
    ) THEN RAISE EXCEPTION 'Overlapping license term' USING ERRCODE='23505'; END IF;
    INSERT INTO authority.company_license(company_id) VALUES(company_key) ON CONFLICT DO NOTHING;
    INSERT INTO authority.license_term(company_id,change_id,plan_version_id,starts_at,ends_at,grace_ends_at,entitlement)
      VALUES(company_key,request_key,plan_row.id,start_at,end_at,grace_at,
        jsonb_build_object('modules',plan_row.modules,'grants',plan_row.grants,'users',plan_row.user_limit,
          'branches',plan_row.branch_limit,'storageMb',plan_row.storage_mb,'portalSeats',plan_row.portal_seats));
  ELSIF license_row.id IS NULL OR ((change_row.kind='LIFT') <> (license_row.suspended_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'Invalid suspension transition' USING ERRCODE='23514';
  ELSE
    UPDATE authority.company_license SET suspended_at=CASE WHEN change_row.kind='SUSPEND' THEN clock_timestamp() END
      WHERE company_id=company_key;
  END IF;
  UPDATE authority.company_license SET access_version=next_version WHERE company_id=company_key;
  UPDATE authority.license_change SET checker=actor,applied_version=next_version,approved_at=clock_timestamp()
    WHERE id=request_key;
  INSERT INTO authority.license_outbox(company_id,access_version,change_id) VALUES(company_key,next_version,request_key);
  RETURN next_version;
END $$;

CREATE FUNCTION authority.license_overview(token_digest bytea, company_key uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;
BEGIN
  actor := authority.verify_onboarding_admin(token_digest);
  IF actor IS NULL THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object(
    'facts',authority.company_license_facts(company_key),
    'changes',coalesce((SELECT jsonb_agg(q) FROM (
      SELECT id,kind,starts_on,reason,requested_at,approved_at,applied_version,maker<>actor AS independent
      FROM authority.license_change WHERE company_id=company_key ORDER BY requested_at DESC,id DESC LIMIT 50
    ) q),'[]'::jsonb));
END $$;
CREATE FUNCTION authority.session_license_facts(token_digest bytea) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT authority.company_license_facts(m.tenant_id) - 'reference'
  FROM identity.session s
  JOIN identity.membership m ON m.id=s.membership_id AND m.user_id=s.company_user_id
  JOIN identity.company_user u ON u.id=m.user_id
  WHERE s.digest=token_digest AND s.realm='company' AND s.revoked_at IS NULL
    AND s.mfa_verified_at IS NOT NULL AND s.idle_expires_at>clock_timestamp()
    AND s.absolute_expires_at>clock_timestamp() AND m.status='ACTIVE' AND u.status='ACTIVE'
$$;
REVOKE ALL ON FUNCTION authority.company_license_facts(uuid),
  authority.license_command(bytea,uuid,uuid,integer,text,uuid,date,text),authority.license_overview(bytea,uuid),
  authority.session_license_facts(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION authority.license_command(bytea,uuid,uuid,integer,text,uuid,date,text),
  authority.license_overview(bytea,uuid) TO platform_service;
GRANT EXECUTE ON FUNCTION authority.session_license_facts(bytea) TO identity_service;
COMMIT;
