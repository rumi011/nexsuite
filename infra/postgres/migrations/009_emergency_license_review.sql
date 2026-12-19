BEGIN;
CREATE TABLE authority.emergency_license_review (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES authority.company_license(company_id),
  maker uuid NOT NULL REFERENCES authority.platform_user,
  reason varchar(500) NOT NULL CHECK (length(trim(reason))>0),
  access_version integer NOT NULL CHECK (access_version>1),
  suspended_at timestamptz NOT NULL,
  review_due_at timestamptz NOT NULL CHECK (review_due_at=suspended_at+interval '24 hours'),
  reviewer uuid REFERENCES authority.platform_user CHECK (reviewer<>maker),
  reviewed_at timestamptz,
  confirmed boolean,
  UNIQUE(company_id,id),
  CHECK (num_nonnulls(reviewer,reviewed_at,confirmed) IN (0,3))
);
CREATE INDEX emergency_open_review ON authority.emergency_license_review(company_id,review_due_at)
  WHERE reviewed_at IS NULL;
ALTER TABLE authority.license_outbox ADD COLUMN emergency_id uuid UNIQUE;
ALTER TABLE authority.license_outbox ALTER COLUMN change_id DROP NOT NULL;
ALTER TABLE authority.license_outbox ADD CHECK (num_nonnulls(change_id,emergency_id)=1);
ALTER TABLE authority.license_outbox ADD FOREIGN KEY(company_id,emergency_id)
  REFERENCES authority.emergency_license_review(company_id,id);

CREATE FUNCTION authority.emergency_suspend(token_digest bytea, company_key uuid, request_key uuid,
  expected integer, explanation text) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='1200ms' AS $$
DECLARE actor uuid; company_lock integer; next_version integer; at_time timestamptz;
  previous authority.emergency_license_review%ROWTYPE;
BEGIN
  actor := authority.verify_onboarding_admin(token_digest);
  IF actor IS NULL THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
  SELECT lock_key INTO company_lock FROM authority.company WHERE id=company_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown company' USING ERRCODE='23514'; END IF;
  PERFORM pg_advisory_xact_lock(1001,company_lock);
  IF authority.verify_onboarding_admin(token_digest) IS DISTINCT FROM actor THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501';
  END IF;
  SELECT * INTO previous FROM authority.emergency_license_review WHERE id=request_key;
  IF FOUND THEN
    IF (previous.company_id,previous.maker,previous.reason,previous.access_version)
        IS DISTINCT FROM (company_key,actor,explanation,expected+1) THEN
      RAISE EXCEPTION 'Conflicting request' USING ERRCODE='23505';
    END IF;
    RETURN previous.access_version;
  END IF;
  PERFORM 1 FROM authority.company WHERE id=company_key AND status NOT IN ('CLOSED','SUSPENDED') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Ineligible company' USING ERRCODE='23514'; END IF;
  at_time := clock_timestamp();
  UPDATE authority.company_license SET suspended_at=at_time,access_version=access_version+1
    WHERE company_id=company_key AND suspended_at IS NULL AND access_version=expected
    RETURNING access_version INTO next_version;
  IF NOT FOUND THEN RAISE EXCEPTION 'Conflicting license version' USING ERRCODE='23505'; END IF;
  INSERT INTO authority.emergency_license_review(id,company_id,maker,reason,access_version,suspended_at,review_due_at)
    VALUES(request_key,company_key,actor,explanation,next_version,at_time,at_time+interval '24 hours');
  INSERT INTO authority.license_outbox(company_id,access_version,emergency_id) VALUES(company_key,next_version,request_key);
  RETURN next_version;
END $$;

CREATE FUNCTION authority.review_emergency(token_digest bytea, company_key uuid, request_key uuid, decision boolean)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='1200ms' AS $$
DECLARE actor uuid; review authority.emergency_license_review%ROWTYPE;
BEGIN
  actor := authority.verify_onboarding_admin(token_digest);
  IF actor IS NULL THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
  SELECT * INTO review FROM authority.emergency_license_review
    WHERE id=request_key AND company_id=company_key FOR UPDATE;
  IF NOT FOUND OR review.maker=actor THEN RAISE EXCEPTION 'Independent review required' USING ERRCODE='42501'; END IF;
  IF review.reviewed_at IS NOT NULL THEN
    IF review.reviewer=actor AND review.confirmed=decision THEN RETURN; END IF;
    RAISE EXCEPTION 'Already reviewed' USING ERRCODE='23505';
  END IF;
  UPDATE authority.emergency_license_review SET reviewer=actor,reviewed_at=clock_timestamp(),confirmed=decision
    WHERE id=request_key;
END $$;

CREATE FUNCTION authority.emergency_reviews(token_digest bytea, company_key uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;
BEGIN
  actor := authority.verify_onboarding_admin(token_digest);
  IF actor IS NULL THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
  RETURN coalesce((SELECT jsonb_agg(q) FROM (
    SELECT id,reason,review_due_at,reviewed_at,confirmed,maker<>actor AS independent,
      coalesce(reviewed_at,clock_timestamp())>=review_due_at AS overdue
    FROM authority.emergency_license_review WHERE company_id=company_key
    ORDER BY suspended_at DESC,id LIMIT 50
  ) q),'[]'::jsonb);
END $$;

ALTER FUNCTION authority.license_command(bytea,uuid,uuid,integer,text,uuid,date,text) RENAME TO apply_license_command;
REVOKE EXECUTE ON FUNCTION authority.apply_license_command(bytea,uuid,uuid,integer,text,uuid,date,text) FROM platform_service;
CREATE FUNCTION authority.license_command(token_digest bytea, request_key uuid, company_key uuid,
  expected integer, operation text, plan_key uuid, start_date date, explanation text) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='1200ms' AS $$
BEGIN
  IF authority.verify_onboarding_admin(token_digest) IS NULL THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501';
  END IF;
  IF operation='APPROVE' AND EXISTS(
    SELECT 1 FROM authority.license_change WHERE id=request_key AND company_id=company_key AND kind='LIFT'
  ) THEN
    PERFORM pg_advisory_xact_lock(1001,lock_key) FROM authority.company WHERE id=company_key;
    IF EXISTS(SELECT 1 FROM authority.emergency_license_review WHERE company_id=company_key AND reviewed_at IS NULL) THEN
      RAISE EXCEPTION 'Pending independent emergency review' USING ERRCODE='23514';
    END IF;
    IF EXISTS(
      SELECT 1 FROM authority.emergency_license_review e
      JOIN authority.company_license l ON l.company_id=e.company_id AND l.suspended_at=e.suspended_at
      WHERE e.company_id=company_key
    ) AND NOT EXISTS(
      SELECT 1 FROM authority.license_term t
      WHERE t.company_id=company_key AND t.starts_at<=clock_timestamp() AND t.ends_at>clock_timestamp()
    ) THEN
      RAISE EXCEPTION 'An active term is required to lift emergency suspension' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN authority.apply_license_command(token_digest,request_key,company_key,expected,operation,plan_key,start_date,explanation);
END $$;
REVOKE ALL ON FUNCTION authority.license_command(bytea,uuid,uuid,integer,text,uuid,date,text),
  authority.emergency_suspend(bytea,uuid,uuid,integer,text),authority.review_emergency(bytea,uuid,uuid,boolean),
  authority.emergency_reviews(bytea,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION authority.emergency_suspend(bytea,uuid,uuid,integer,text) TO identity_service;
GRANT EXECUTE ON FUNCTION authority.verify_onboarding_admin(bytea) TO identity_service;
GRANT EXECUTE ON FUNCTION authority.license_command(bytea,uuid,uuid,integer,text,uuid,date,text),
  authority.review_emergency(bytea,uuid,uuid,boolean),authority.emergency_reviews(bytea,uuid) TO platform_service;
COMMIT;
