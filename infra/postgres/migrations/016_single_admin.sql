BEGIN;
-- Preserve existing requests and historical actors. Direct operations still
-- record the actual actor in the legacy confirmation columns.
DO $$
DECLARE item record;
BEGIN
  FOR item IN SELECT conrelid::regclass AS relation, conname FROM pg_constraint
    WHERE (conrelid IN ('authority.plan_version'::regclass,'authority.license_change'::regclass,
      'authority.subscription_funding'::regclass,'authority.initial_admin_invite'::regclass)
      AND pg_get_constraintdef(oid) = 'CHECK ((checker <> maker))')
      OR (conrelid='authority.emergency_license_review'::regclass
        AND pg_get_constraintdef(oid)='CHECK ((reviewer <> maker))')
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I',item.relation,item.conname);
  END LOOP;
END $$;
ALTER TABLE authority.license_change ADD COLUMN dismissed_at timestamptz,
  ADD COLUMN dismissed_by uuid REFERENCES authority.platform_user;
ALTER TABLE authority.company_user_change ADD COLUMN dismissed_at timestamptz,
  ADD COLUMN dismissed_by uuid REFERENCES authority.platform_user;


CREATE OR REPLACE FUNCTION authority.catalog_command(token_digest bytea, operation text, data jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid; p authority.plan_version; plan_key uuid; result text; deps text[]; modules text[]; fee jsonb;
 grants jsonb; new_version int; active_flag boolean; mandatory_flag boolean;
BEGIN
 actor:=authority.verify_onboarding_admin(token_digest);
 IF actor IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(1047,1);
 actor:=authority.verify_onboarding_admin(token_digest);
 IF actor IS NULL THEN RAISE insufficient_privilege; END IF;
 IF operation IN ('module','feature') THEN
   deps:=ARRAY(SELECT jsonb_array_elements_text(data->'dependencies'));
   active_flag:=coalesce((data->>'active')::boolean,true);
   mandatory_flag:=coalesce((data->>'mandatory')::boolean,false);
   IF operation='module' THEN
     IF EXISTS(SELECT FROM unnest(deps) d WHERE NOT EXISTS(SELECT FROM authority.catalog_module m WHERE m.code=d AND m.active)) THEN RAISE check_violation; END IF;
     INSERT INTO authority.catalog_module VALUES(data->>'code',data->>'name',data->>'category',deps,mandatory_flag,active_flag);
   ELSE
     IF NOT EXISTS(SELECT FROM authority.catalog_module m WHERE m.code=data->>'module' AND m.active AND (NOT mandatory_flag OR m.mandatory)) OR
       EXISTS(SELECT FROM unnest(deps) d WHERE NOT EXISTS(SELECT FROM authority.catalog_feature f WHERE f.code=d AND f.active)) THEN RAISE check_violation; END IF;
     INSERT INTO authority.catalog_feature VALUES(data->>'code',data->>'module',data->>'name',
       ARRAY(SELECT jsonb_array_elements_text(data->'actions')),deps,mandatory_flag,active_flag);
   END IF;
   result:=data->>'code';
 ELSIF operation='draft' THEN
   IF data->>'planId' IS NULL THEN
     INSERT INTO authority.plan(name) VALUES(data->>'name') RETURNING id INTO plan_key;
   ELSE
     SELECT id INTO STRICT plan_key FROM authority.plan WHERE id=(data->>'planId')::uuid;
   END IF;
   SELECT coalesce(max(version),0)+1 INTO new_version FROM authority.plan_version WHERE plan_id=plan_key;
   modules:=ARRAY(SELECT jsonb_array_elements_text(data->'modules'));
   grants:=data->'grants';
   PERFORM authority.validate_plan_catalog(modules,grants);
   IF NOT EXISTS(SELECT FROM jsonb_array_elements(data->'fees') f WHERE
      (data->>'term'='ONE_TIME' AND f->>'kind'='LICENSE') OR
      (data->>'term' IN ('MONTHLY','YEARLY') AND f->>'kind'='SUBSCRIPTION' AND f->>'frequency'=data->>'term'))
   THEN RAISE check_violation; END IF;
   INSERT INTO authority.plan_version(plan_id,version,term,currency,user_limit,branch_limit,storage_mb,trial_days,grace_days,portal_seats,maintenance_included,effective_from,effective_to,modules,grants,maker)
   VALUES(plan_key,new_version,data->>'term',data->>'currency',(data->>'userLimit')::int,(data->>'branchLimit')::int,(data->>'storageMb')::int,
      (data->>'trialDays')::int,(data->>'graceDays')::int,(data->>'portalSeats')::int,(data->>'maintenanceIncluded')::boolean,
      (data->>'effectiveFrom')::date,(data->>'effectiveTo')::date,modules,grants,actor) RETURNING id::text INTO result;
   FOR fee IN SELECT * FROM jsonb_array_elements(data->'fees') LOOP
     IF fee->>'kind'='SUBSCRIPTION' AND (data->>'term'='ONE_TIME' OR fee->>'frequency'<>data->>'term') THEN RAISE check_violation; END IF;
     IF fee->>'kind'='ADD_ON' AND NOT EXISTS(SELECT FROM authority.catalog_module m WHERE m.code=fee->>'addOnCode' AND m.active AND m.category='OPTIONAL' AND m.dependencies <@ modules) THEN RAISE check_violation; END IF;
     IF fee->>'kind'='ADD_ON' AND ((fee->>'addOnFrom')::date<(data->>'effectiveFrom')::date OR (fee->>'addOnTo')::date>(data->>'effectiveTo')::date) THEN RAISE check_violation; END IF;
     INSERT INTO authority.plan_fee(plan_version,kind,frequency,amount,tax_rate,tax_treatment,add_on_code,add_on_limit,add_on_from,add_on_to)
     VALUES(result::uuid,fee->>'kind',fee->>'frequency',(fee->>'amount')::numeric,(fee->>'taxRate')::numeric,fee->>'taxTreatment',fee->>'addOnCode',(fee->>'addOnLimit')::integer,(fee->>'addOnFrom')::date,(fee->>'addOnTo')::date);
   END LOOP;
 ELSE
   SELECT * INTO STRICT p FROM authority.plan_version WHERE id=(data->>'id')::uuid FOR UPDATE;
   result:=p.id::text;
   IF operation='publish' AND p.status IN ('DRAFT','APPROVED') THEN
     PERFORM authority.validate_plan_catalog(p.modules,p.grants);
     IF EXISTS(SELECT FROM authority.plan_version v WHERE v.plan_id=p.plan_id AND v.status IN ('PUBLISHED','RETIRED')
       AND daterange(v.effective_from,v.effective_to,'[]') && daterange(p.effective_from,p.effective_to,'[]')) THEN RAISE unique_violation; END IF;
     UPDATE authority.plan_version SET status='PUBLISHED',checker=coalesce(p.checker,actor) WHERE id=p.id;
   ELSIF operation='retire' AND p.status='PUBLISHED' THEN
     UPDATE authority.plan_version SET status='RETIRED' WHERE id=p.id;
   ELSE RAISE insufficient_privilege;
   END IF;
 END IF;
 INSERT INTO authority.catalog_audit(actor,action,subject) VALUES(actor,operation,result);
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION authority.apply_license_command(token_digest bytea, request_key uuid, company_key uuid,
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
  IF change_row.id IS NULL OR change_row.dismissed_at IS NOT NULL THEN
    RAISE EXCEPTION 'Pending license request not found' USING ERRCODE='42501';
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

CREATE OR REPLACE FUNCTION authority.license_overview(token_digest bytea, company_key uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;
BEGIN
  actor := authority.verify_onboarding_admin(token_digest);
  IF actor IS NULL THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object(
    'facts',authority.company_license_facts(company_key),
    'changes',coalesce((SELECT jsonb_agg(q) FROM (
      SELECT id,kind,starts_on,reason,requested_at,approved_at,applied_version,dismissed_at
      FROM authority.license_change WHERE company_id=company_key ORDER BY requested_at DESC,id DESC LIMIT 50
    ) q),'[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION authority.license_command(token_digest bytea, request_key uuid, company_key uuid,
  expected integer, operation text, plan_key uuid, start_date date, explanation text) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='1200ms' AS $$
DECLARE actor uuid;
BEGIN
  actor := authority.verify_onboarding_admin(token_digest);
  IF actor IS NULL THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501';
  END IF;
  IF operation='DISMISS' THEN
    PERFORM pg_advisory_xact_lock(1001,lock_key) FROM authority.company WHERE id=company_key;
    IF authority.verify_onboarding_admin(token_digest) IS DISTINCT FROM actor THEN
      RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501';
    END IF;
    UPDATE authority.license_change SET dismissed_at=clock_timestamp(),dismissed_by=actor
      WHERE id=request_key AND company_id=company_key AND approved_at IS NULL AND dismissed_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'Pending license request not found' USING ERRCODE='42501'; END IF;
    RETURN coalesce((SELECT access_version FROM authority.company_license WHERE company_id=company_key),0);
  END IF;
  IF operation IN ('TRIAL','SUSPEND','LIFT') THEN
    PERFORM authority.apply_license_command(token_digest,request_key,company_key,expected,operation,plan_key,start_date,explanation);
    operation := 'APPROVE';
  END IF;
  IF operation='APPROVE' AND EXISTS(
    SELECT 1 FROM authority.license_change WHERE id=request_key AND company_id=company_key AND kind='LIFT'
  ) THEN
    PERFORM pg_advisory_xact_lock(1001,lock_key) FROM authority.company WHERE id=company_key;
    IF EXISTS(SELECT 1 FROM authority.emergency_license_review WHERE company_id=company_key AND reviewed_at IS NULL) THEN
      RAISE EXCEPTION 'Pending historical emergency review' USING ERRCODE='23514';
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

CREATE OR REPLACE FUNCTION authority.subscription_billing_command(token_digest bytea, company_key uuid, operation text, body jsonb)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='1200ms' AS $$
DECLARE
  actor uuid; c authority.company%ROWTYPE; contract authority.billing_contract%ROWTYPE;
  plan authority.plan_version%ROWTYPE; invoice authority.subscription_invoice%ROWTYPE;
  funding authority.subscription_funding%ROWTYPE;
  current_version int; key uuid; invoice_key uuid; today date; start_date date; end_date date; month_base date;
  starts timestamptz; ends timestamptz; grace timestamptz; prior_end timestamptz; has_prior boolean;
  gross numeric; covered numeric; amount numeric; evidence_date date; lines jsonb; applied uuid;
BEGIN
  actor := authority.verify_onboarding_admin(token_digest);
  IF actor IS NULL THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
  SELECT * INTO c FROM authority.company WHERE id=company_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown company' USING ERRCODE='23514'; END IF;
  PERFORM pg_advisory_xact_lock(1001,c.lock_key);
  IF authority.verify_onboarding_admin(token_digest) IS DISTINCT FROM actor THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501';
  END IF;
  SELECT * INTO c FROM authority.company WHERE id=company_key FOR UPDATE;
  SELECT * INTO contract FROM authority.billing_contract WHERE company_id=company_key;
  today := (clock_timestamp() AT TIME ZONE coalesce(contract.timezone,c.timezone))::date;
  current_version := coalesce((SELECT access_version FROM authority.company_license WHERE company_id=company_key),0);
  key := (body->>'id')::uuid;
  invoice_key := CASE WHEN operation='ISSUE' THEN key ELSE (body->>'invoice')::uuid END;
  SELECT * INTO invoice FROM authority.subscription_invoice WHERE company_id=company_key AND id=invoice_key;

  IF operation='ISSUE' THEN
    start_date := (body->>'start')::date;
    IF invoice.id IS NOT NULL THEN
      IF invoice.maker=actor AND invoice.starts_on=start_date AND
          (body->>'plan' IS NULL OR contract.plan_id=(body->>'plan')::uuid) THEN RETURN invoice.id; END IF;
      RAISE EXCEPTION 'Conflicting invoice request' USING ERRCODE='23505';
    END IF;
    IF c.status='CLOSED' OR start_date<today THEN RAISE EXCEPTION 'Ineligible invoice period' USING ERRCODE='23514'; END IF;
    SELECT ends_at INTO prior_end FROM authority.license_term WHERE company_id=company_key
      AND billing_invoice_id IS NOT NULL ORDER BY starts_at DESC LIMIT 1;
    has_prior := FOUND;
    IF contract.id IS NULL THEN
      SELECT * INTO plan FROM authority.plan_version WHERE id=(body->>'plan')::uuid FOR SHARE;
      IF NOT FOUND OR plan.status<>'PUBLISHED' OR start_date NOT BETWEEN plan.effective_from AND plan.effective_to THEN
        RAISE EXCEPTION 'Select a published plan effective on the start date' USING ERRCODE='23514';
      END IF;
      INSERT INTO authority.billing_contract(company_id,plan_id,timezone,anchor)
        VALUES(company_key,plan.id,c.timezone,start_date) RETURNING * INTO contract;
    ELSE
      SELECT * INTO plan FROM authority.plan_version WHERE id=contract.plan_id;
      IF body->>'plan' IS NOT NULL AND plan.id<>(body->>'plan')::uuid THEN
        RAISE EXCEPTION 'Renewal must retain the contracted plan' USING ERRCODE='23514';
      END IF;
    END IF;
    IF EXISTS(SELECT 1 FROM authority.subscription_invoice WHERE company_id=company_key AND change_id IS NULL) THEN
      RAISE EXCEPTION 'An invoice is already open' USING ERRCODE='23505';
    END IF;
    IF has_prior AND (prior_end IS NULL OR (prior_end>=clock_timestamp() AND
      start_date<>(prior_end AT TIME ZONE contract.timezone)::date)) THEN
      RAISE EXCEPTION 'Renew from the current paid term end' USING ERRCODE='23514';
    END IF;
    -- Independent hosting and maintenance grants must not be inferred from a base subscription.
    IF EXISTS(SELECT 1 FROM authority.plan_fee WHERE plan_version=plan.id AND kind IN ('HOSTING','MAINTENANCE','ADD_ON')) THEN
      RAISE EXCEPTION 'Separate service and add-on fees are not supported by this base invoice' USING ERRCODE='23514';
    END IF;
    IF EXISTS(SELECT 1 FROM authority.plan_fee WHERE plan_version=plan.id AND kind='SUBSCRIPTION' AND frequency<>plan.term) THEN
      RAISE EXCEPTION 'Subscription fee frequency must match the contracted term' USING ERRCODE='23514';
    END IF;
    PERFORM authority.validate_plan_catalog(plan.modules,plan.grants);
    IF plan.term<>'ONE_TIME' THEN
      month_base := (date_trunc('month',start_date::timestamp)+CASE WHEN plan.term='MONTHLY' THEN interval '1 month' ELSE interval '1 year' END)::date;
      end_date := month_base + least(extract(day FROM contract.anchor)::int,
        extract(day FROM (month_base+interval '1 month'-interval '1 day'))::int)-1;
    END IF;
    starts := start_date::timestamp AT TIME ZONE contract.timezone;
    ends := end_date::timestamp AT TIME ZONE contract.timezone;
    IF EXISTS(SELECT 1 FROM authority.license_term t WHERE t.company_id=company_key
      AND tstzrange(t.starts_at,t.ends_at,'[)') && tstzrange(starts,ends,'[)')) THEN
      RAISE EXCEPTION 'Invoice term overlaps an approved term' USING ERRCODE='23505';
    END IF;
    IF NOT EXISTS(SELECT 1 FROM authority.plan_fee WHERE plan_version=plan.id AND
      ((plan.term='ONE_TIME' AND kind='LICENSE') OR (plan.term<>'ONE_TIME' AND kind='SUBSCRIPTION' AND frequency=plan.term))) THEN
      RAISE EXCEPTION 'Missing fee for the contracted billing period' USING ERRCODE='23514';
    END IF;
    SELECT sum(f.total),jsonb_agg(jsonb_build_object('kind',f.kind,'fee',f.amount::text,'tax',f.tax::text,'total',f.total::text) ORDER BY f.line)
    INTO gross,lines FROM (
      SELECT q.*,CASE WHEN q.tax_treatment='EXCLUSIVE' THEN q.amount+q.tax ELSE q.amount END AS total FROM (
        SELECT p.*,round(CASE WHEN p.tax_treatment='EXCLUSIVE' THEN p.amount*p.tax_rate/100
          ELSE p.amount*p.tax_rate/(100+p.tax_rate) END,2) AS tax
        FROM authority.plan_fee p WHERE plan_version=plan.id AND (
          (p.kind='SUBSCRIPTION' AND p.frequency=plan.term) OR
          (NOT has_prior AND p.kind IN ('INSTALLATION','LICENSE')))
      ) q
    ) f;
    INSERT INTO authority.subscription_invoice(id,company_id,contract_id,starts_on,ends_on,issued_on,due_on,currency,lines,total,maker)
      VALUES(key,company_key,contract.id,start_date,end_date,today,greatest(today,start_date),plan.currency,lines,gross,actor);
    INSERT INTO authority.subscription_billing_audit(company_id,invoice_id,subject,action,actor)
      VALUES(company_key,key,key,operation,actor);
    RETURN key;
  END IF;

  IF invoice.id IS NULL THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
  SELECT coalesce(sum(allocated),0) INTO covered FROM authority.subscription_funding
    WHERE company_id=company_key AND invoice_id=invoice.id AND verified_at IS NOT NULL;
  IF operation='RECORD' THEN
    amount := (body->>'amount')::numeric;
    evidence_date := (body->>'date')::date;
    IF evidence_date>today OR invoice.change_id IS NOT NULL THEN RAISE EXCEPTION 'Ineligible funding' USING ERRCODE='23514'; END IF;
    SELECT * INTO funding FROM authority.subscription_funding
      WHERE company_id=company_key AND invoice_id=invoice.id AND id=key;
    IF FOUND THEN
      IF (funding.maker,funding.kind,funding.channel,funding.reference,funding.payer,funding.evidence_on,funding.amount)
       IS NOT DISTINCT FROM (actor,body->>'kind',body->>'channel',body->>'reference',body->>'payer',evidence_date,amount) THEN RETURN key; END IF;
      RAISE EXCEPTION 'Conflicting funding request' USING ERRCODE='23505';
    END IF;
    INSERT INTO authority.subscription_funding(id,company_id,invoice_id,kind,channel,reference,payer,evidence_on,amount,maker)
      VALUES(key,company_key,invoice.id,body->>'kind',body->>'channel',body->>'reference',body->>'payer',evidence_date,amount,actor);
  ELSIF operation='VERIFY' THEN
    SELECT * INTO funding FROM authority.subscription_funding WHERE company_id=company_key AND invoice_id=invoice.id AND id=key;
    IF NOT FOUND THEN RAISE EXCEPTION 'Funding evidence not found' USING ERRCODE='42501'; END IF;
    IF funding.verified_at IS NOT NULL THEN RETURN key; END IF;
    IF invoice.change_id IS NOT NULL THEN RAISE EXCEPTION 'Invoice already activated' USING ERRCODE='23514'; END IF;
    UPDATE authority.subscription_funding SET checker=actor,verified_at=clock_timestamp(),
      allocated=least(funding.amount,greatest(0,invoice.total-covered)) WHERE id=key;
  ELSIF operation='APPROVE' THEN
    IF invoice.change_id IS NOT NULL THEN RETURN invoice.id; END IF;
    IF covered<invoice.total OR c.status IN ('CLOSED','SUSPENDED') OR EXISTS(
      SELECT FROM authority.company_license WHERE company_id=company_key AND suspended_at IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'Invoice funding or authority changed' USING ERRCODE='23514';
    END IF;
    SELECT * INTO plan FROM authority.plan_version WHERE id=contract.plan_id;
    PERFORM authority.validate_plan_catalog(plan.modules,plan.grants);
    starts := invoice.starts_on::timestamp AT TIME ZONE contract.timezone;
    ends := invoice.ends_on::timestamp AT TIME ZONE contract.timezone;
    grace := (invoice.ends_on+plan.grace_days)::timestamp AT TIME ZONE contract.timezone;
    IF today>invoice.starts_on OR EXISTS(SELECT 1 FROM authority.license_term t WHERE t.company_id=company_key
      AND tstzrange(t.starts_at,t.ends_at,'[)') && tstzrange(starts,ends,'[)')) THEN
      RAISE EXCEPTION 'Approved term overlaps or would be backdated' USING ERRCODE='23514';
    END IF;
    INSERT INTO authority.company_license(company_id) VALUES(company_key) ON CONFLICT DO NOTHING;
    INSERT INTO authority.license_change(company_id,id,expected_version,kind,plan_version_id,starts_on,reason,maker,checker,applied_version,approved_at)
      VALUES(company_key,gen_random_uuid(),current_version,'PAID',plan.id,invoice.starts_on,
        'Funded subscription invoice '||invoice.number,coalesce(invoice.approval_maker,actor),actor,current_version+1,clock_timestamp()) RETURNING id INTO applied;
    INSERT INTO authority.license_term(company_id,change_id,plan_version_id,starts_at,ends_at,grace_ends_at,entitlement,billing_invoice_id)
      VALUES(company_key,applied,plan.id,starts,ends,grace,
        jsonb_build_object('modules',plan.modules,'grants',plan.grants,'users',plan.user_limit,
          'branches',plan.branch_limit,'storageMb',plan.storage_mb,'portalSeats',plan.portal_seats),invoice.id);
    UPDATE authority.subscription_invoice SET change_id=applied WHERE id=invoice.id;
    UPDATE authority.company_license SET access_version=current_version+1 WHERE company_id=company_key;
    UPDATE authority.company SET status='ACTIVE',updated_at=clock_timestamp()
      WHERE id=company_key AND status IN ('PENDING','TRIAL','GRACE','EXPIRED');
    INSERT INTO authority.license_outbox(company_id,access_version,change_id) VALUES(company_key,current_version+1,applied);
    key := invoice.id;
  ELSE
    RAISE EXCEPTION 'Unknown billing operation' USING ERRCODE='23514';
  END IF;
  INSERT INTO authority.subscription_billing_audit(company_id,invoice_id,subject,action,actor)
    VALUES(company_key,invoice.id,key,operation,actor) ON CONFLICT DO NOTHING;
  RETURN key;
END $$;

CREATE OR REPLACE FUNCTION authority.initial_admin_command(session_digest bytea,target uuid,operation text,reservation uuid,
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
    IF token_digest IS NULL THEN RAISE EXCEPTION 'Invitation token required' USING ERRCODE='23514'; END IF;
    INSERT INTO authority.initial_admin_invite(company_id,email,mobile,maker,expires_at,checker,approved_at,digest)
      VALUES(target,lower(c.initial_admin_email),phone,actor,instant+interval '24 hours',actor,instant,token_digest) RETURNING id INTO reservation;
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

CREATE OR REPLACE FUNCTION authority.team_command(token bytea,operation text,body jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='1200ms' AS $$
DECLARE actor identity.membership; subject identity.membership; invite authority.company_user_invite%ROWTYPE;
 company_key uuid; object_key uuid; admin_key uuid; seats jsonb; before_state jsonb; new_grants jsonb;
 change authority.company_user_change%ROWTYPE; maker identity.membership; instant timestamptz;
BEGIN
 IF operation IN ('APPROVE','DISMISS') THEN
   admin_key := authority.verify_onboarding_admin(token);
   IF admin_key IS NULL THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
   company_key := (body->>'company')::uuid;
 ELSE
   actor := authority.team_admin(token);
   company_key := actor.tenant_id;
   IF actor.id IS NULL THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
 END IF;
 PERFORM pg_advisory_xact_lock(1001,lock_key) FROM authority.company WHERE id=company_key;
 IF operation IN ('APPROVE','DISMISS') THEN
   IF authority.verify_onboarding_admin(token) IS DISTINCT FROM admin_key THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
 ELSE
   actor := authority.team_admin(token);
   IF actor.id IS NULL OR actor.tenant_id IS DISTINCT FROM company_key THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
 END IF;
 IF operation='DISMISS' THEN
   UPDATE authority.company_user_change SET dismissed_at=clock_timestamp(),dismissed_by=admin_key
     WHERE id=(body->>'id')::uuid AND company_id=company_key AND applied_at IS NULL AND dismissed_at IS NULL
     RETURNING id INTO object_key;
   IF NOT FOUND THEN RAISE EXCEPTION 'Pending access request not found' USING ERRCODE='42501'; END IF;
   INSERT INTO authority.company_user_audit(company_id,actor,subject,action)
     VALUES(company_key,admin_key,object_key,operation);
   RETURN object_key;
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
     SELECT * INTO change FROM authority.company_user_change WHERE id=object_key AND company_id=company_key AND applied_at IS NULL AND dismissed_at IS NULL;
     IF NOT FOUND THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
     SELECT * INTO maker FROM identity.membership m WHERE m.id=change.maker AND m.tenant_id=company_key AND m.role='ADMIN' AND m.status='ACTIVE'
       AND EXISTS(SELECT 1 FROM identity.company_user u WHERE u.id=m.user_id AND u.status='ACTIVE');
     IF NOT FOUND THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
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
   ELSIF operation IN ('APPROVE','APPLY') THEN
     new_grants := CASE WHEN operation='APPROVE' THEN change.grants ELSE body->'grants' END;
     IF subject.status NOT IN ('ACTIVE','SUSPENDED') OR EXISTS(
       SELECT 1 FROM jsonb_array_elements(new_grants) x
       WHERE NOT EXISTS(SELECT 1 FROM authority.team_grants(company_key,coalesce(maker.id,actor.id)) g
         WHERE g.feature=x->>'feature' AND g.action=x->>'action')
       OR EXISTS(SELECT 1 FROM authority.member_action_grant g WHERE g.membership_id=subject.id
         AND g.feature=x->>'feature' AND g.action=x->>'action' AND NOT g.allowed)
     ) THEN RAISE EXCEPTION 'Access exceeds live entitlement or delegation' USING ERRCODE='42501'; END IF;
     IF operation='APPLY' THEN
       INSERT INTO authority.company_user_change(company_id,target,maker,expected,role,grants)
         VALUES(company_key,subject.id,actor.id,subject.version,body->>'role',new_grants) RETURNING * INTO change;
       object_key := change.id;
     END IF;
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
   ELSE
     RAISE EXCEPTION 'Invalid membership change' USING ERRCODE='23514';
   END IF;
 END IF;
 INSERT INTO authority.company_user_audit(company_id,actor,subject,action,before_state,after_state)
   VALUES(company_key,coalesce(admin_key,actor.id),coalesce(subject.id,object_key),operation,before_state,
     CASE WHEN operation IN ('APPROVE','APPLY') THEN jsonb_build_object('request',object_key,'role',coalesce(change.role,body->>'role'),'grants',new_grants)
     WHEN operation='DISABLE' THEN jsonb_build_object('status','SUSPENDED')
     WHEN operation='RESTORE' THEN jsonb_build_object('status','ACTIVE') END);
 RETURN object_key;
END $$;

CREATE OR REPLACE FUNCTION authority.team_overview(token bytea,platform_company uuid,search text,offset_rows integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor identity.membership; target uuid; seats jsonb;
BEGIN
 IF platform_company IS NOT NULL THEN
   IF authority.verify_onboarding_admin(token) IS NULL THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
   RETURN jsonb_build_object('seats',authority.company_seat_status(platform_company),
     'changes',coalesce((SELECT jsonb_agg(q) FROM (
       SELECT c.id,c.target,c.role,c.grants,c.at FROM authority.company_user_change c
       WHERE c.company_id=platform_company AND c.applied_at IS NULL AND dismissed_at IS NULL ORDER BY c.at DESC,c.id LIMIT 25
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

CREATE OR REPLACE FUNCTION authority.review_emergency(token_digest bytea, company_key uuid, request_key uuid, decision boolean)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='1200ms' AS $$
DECLARE actor uuid; review authority.emergency_license_review%ROWTYPE;
BEGIN
  actor := authority.verify_onboarding_admin(token_digest);
  IF actor IS NULL THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
  SELECT * INTO review FROM authority.emergency_license_review
    WHERE id=request_key AND company_id=company_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Historical emergency review not found' USING ERRCODE='42501'; END IF;
  IF review.reviewed_at IS NOT NULL THEN
    IF review.reviewer=actor AND review.confirmed=decision THEN RETURN; END IF;
    RAISE EXCEPTION 'Already reviewed' USING ERRCODE='23505';
  END IF;
  UPDATE authority.emergency_license_review SET reviewer=actor,reviewed_at=clock_timestamp(),confirmed=decision
    WHERE id=request_key;
END $$;

COMMIT;
