BEGIN;
CREATE TABLE authority.billing_contract (
  company_id uuid PRIMARY KEY REFERENCES authority.company(id),
  id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  plan_id uuid NOT NULL REFERENCES authority.plan_version(id),
  timezone text NOT NULL,
  anchor date NOT NULL,
  UNIQUE(company_id,id)
);
CREATE TABLE authority.subscription_invoice (
  id uuid PRIMARY KEY,
  number bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  company_id uuid NOT NULL,
  contract_id uuid NOT NULL,
  starts_on date NOT NULL,
  ends_on date CHECK(ends_on>starts_on),
  issued_on date NOT NULL,
  due_on date NOT NULL CHECK(due_on>=issued_on),
  currency char(3) NOT NULL,
  lines jsonb NOT NULL,
  total numeric(18,2) NOT NULL CHECK(total>0),
  maker uuid NOT NULL REFERENCES authority.platform_user,
  approval_maker uuid REFERENCES authority.platform_user,
  requested_version integer CHECK(requested_version>=0),
  change_id uuid UNIQUE,
  UNIQUE(company_id,starts_on),
  UNIQUE(company_id,id),
  FOREIGN KEY(company_id,contract_id) REFERENCES authority.billing_contract(company_id,id),
  FOREIGN KEY(company_id,change_id) REFERENCES authority.license_change(company_id,id),
  CHECK((approval_maker IS NULL)=(requested_version IS NULL))
);
CREATE TABLE authority.subscription_funding (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  invoice_id uuid NOT NULL,
  kind text NOT NULL CHECK(kind IN ('RECEIPT','CREDIT')),
  channel text NOT NULL CHECK(channel IN ('CASH','BANK','MFS','CHEQUE','GATEWAY','APPROVED_CREDIT')),
  reference varchar(100) NOT NULL CHECK(length(trim(reference))>0),
  payer varchar(150) NOT NULL CHECK(length(trim(payer))>0),
  evidence_on date NOT NULL,
  amount numeric(18,2) NOT NULL CHECK(amount>0),
  maker uuid NOT NULL REFERENCES authority.platform_user,
  checker uuid REFERENCES authority.platform_user CHECK(checker<>maker),
  verified_at timestamptz,
  allocated numeric(18,2) CHECK(allocated>=0 AND allocated<=amount),
  UNIQUE(channel,reference),
  FOREIGN KEY(company_id,invoice_id) REFERENCES authority.subscription_invoice(company_id,id),
  CHECK((kind='CREDIT')=(channel='APPROVED_CREDIT')),
  CHECK(num_nonnulls(checker,verified_at,allocated) IN (0,3))
);
CREATE INDEX subscription_funding_invoice ON authority.subscription_funding(company_id,invoice_id);
CREATE TABLE authority.subscription_billing_audit (
  company_id uuid NOT NULL REFERENCES authority.company,
  invoice_id uuid NOT NULL REFERENCES authority.subscription_invoice,
  subject uuid NOT NULL,
  action text NOT NULL,
  actor uuid NOT NULL REFERENCES authority.platform_user,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(action,subject)
);

ALTER TABLE authority.license_change DROP CONSTRAINT license_change_kind_check;
ALTER TABLE authority.license_change DROP CONSTRAINT license_change_check1;
ALTER TABLE authority.license_change ADD CHECK(kind IN ('TRIAL','SUSPEND','LIFT','PAID'));
ALTER TABLE authority.license_change ADD CHECK((kind IN ('TRIAL','PAID'))=(plan_version_id IS NOT NULL AND starts_on IS NOT NULL));
ALTER TABLE authority.license_change ADD CHECK(kind<>'PAID' OR applied_version IS NOT NULL);
ALTER TABLE authority.license_term ALTER COLUMN ends_at DROP NOT NULL;
ALTER TABLE authority.license_term ALTER COLUMN grace_ends_at DROP NOT NULL;
ALTER TABLE authority.license_term ADD COLUMN billing_invoice_id uuid UNIQUE;
ALTER TABLE authority.license_term ADD FOREIGN KEY(company_id,billing_invoice_id) REFERENCES authority.subscription_invoice(company_id,id);
ALTER TABLE authority.license_term ADD CHECK(
  (ends_at IS NOT NULL AND grace_ends_at IS NOT NULL) OR
  (ends_at IS NULL AND grace_ends_at IS NULL AND billing_invoice_id IS NOT NULL)
);

CREATE OR REPLACE FUNCTION authority.company_license_facts(company_key uuid) RETURNS jsonb
LANGUAGE sql VOLATILE SET search_path=pg_catalog AS $$
  WITH instant AS MATERIALIZED (SELECT clock_timestamp() AS now)
  SELECT jsonb_build_object(
    'reference',l.public_ref,'version',coalesce(l.access_version,0),
    'state',authority.license_state(n.now,CASE WHEN c.status='CLOSED' THEN '-infinity'::timestamptz END,
      CASE WHEN c.status='SUSPENDED' THEN '-infinity'::timestamptz ELSE l.suspended_at END,
      t.starts_at,t.ends_at,t.grace_ends_at,false,t.billing_invoice_id IS NULL,NULL,f.starts_at IS NOT NULL),
    'term',t.id,'endsAt',t.ends_at,'nextStart',f.starts_at)
  FROM authority.company c CROSS JOIN instant n
  LEFT JOIN authority.company_license l ON l.company_id=c.id
  LEFT JOIN LATERAL (
    SELECT id,starts_at,ends_at,grace_ends_at,billing_invoice_id FROM authority.license_term
    WHERE company_id=c.id AND starts_at<=n.now ORDER BY starts_at DESC LIMIT 1
  ) t ON true
  LEFT JOIN LATERAL (
    SELECT starts_at FROM authority.license_term
    WHERE company_id=c.id AND starts_at>n.now ORDER BY starts_at LIMIT 1
  ) f ON true WHERE c.id=company_key
$$;

CREATE FUNCTION authority.subscription_billing_command(token_digest bytea, company_key uuid, operation text, body jsonb)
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
    IF NOT FOUND OR funding.maker=actor THEN RAISE EXCEPTION 'Independent verifier required' USING ERRCODE='42501'; END IF;
    IF funding.verified_at IS NOT NULL THEN RETURN key; END IF;
    IF invoice.change_id IS NOT NULL THEN RAISE EXCEPTION 'Invoice already activated' USING ERRCODE='23514'; END IF;
    UPDATE authority.subscription_funding SET checker=actor,verified_at=clock_timestamp(),
      allocated=least(funding.amount,greatest(0,invoice.total-covered)) WHERE id=key;
  ELSIF operation='REQUEST' THEN
    IF invoice.change_id IS NOT NULL THEN RETURN invoice.id; END IF;
    IF covered<invoice.total THEN RAISE EXCEPTION 'Verified funding must cover the invoice' USING ERRCODE='23514'; END IF;
    IF invoice.approval_maker IS NOT NULL AND invoice.approval_maker<>actor THEN
      RAISE EXCEPTION 'Existing activation maker' USING ERRCODE='42501';
    END IF;
    UPDATE authority.subscription_invoice SET approval_maker=actor,requested_version=current_version WHERE id=invoice.id;
    key := invoice.id;
  ELSIF operation='APPROVE' THEN
    IF invoice.approval_maker IS NULL OR invoice.approval_maker=actor THEN
      RAISE EXCEPTION 'Independent license approver required' USING ERRCODE='42501';
    END IF;
    IF invoice.change_id IS NOT NULL THEN RETURN invoice.id; END IF;
    IF covered<invoice.total OR invoice.requested_version<>current_version OR c.status IN ('CLOSED','SUSPENDED') THEN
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
        'Funded subscription invoice '||invoice.number,invoice.approval_maker,actor,current_version+1,clock_timestamp()) RETURNING id INTO applied;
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

CREATE FUNCTION authority.subscription_billing_overview(token_digest bytea, company_key uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;
BEGIN
  actor := authority.verify_onboarding_admin(token_digest);
  IF actor IS NULL THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object(
    'license',authority.company_license_facts(company_key),
    'contract',(SELECT jsonb_build_object('plan',plan_id,'anchor',anchor) FROM authority.billing_contract WHERE company_id=company_key),
    'invoices',coalesce((SELECT jsonb_agg(q) FROM (
      SELECT i.id,i.number,i.starts_on,i.ends_on,i.currency,i.lines,i.total::text,
        i.change_id IS NOT NULL AS applied,i.approval_maker IS NOT NULL AS requested,
        i.approval_maker<>actor AS independent,
        (i.total-coalesce(a.covered,0))::text AS outstanding,coalesce(a.evidence,'[]'::jsonb) AS evidence
      FROM authority.subscription_invoice i
      LEFT JOIN LATERAL (
        SELECT sum(f.allocated) AS covered, jsonb_agg(jsonb_build_object(
          'id',f.id,'kind',f.kind,'reference',f.reference,'amount',f.amount::text,'payer',f.payer,
          'date',f.evidence_on,'channel',f.channel,'verified',f.verified_at IS NOT NULL,
          'independent',f.maker<>actor,'unallocated',(f.amount-f.allocated)::text
        ) ORDER BY f.evidence_on,f.id) AS evidence
        FROM authority.subscription_funding f WHERE (f.company_id,f.invoice_id)=(company_key,i.id)
      ) a ON true WHERE i.company_id=company_key ORDER BY i.number DESC LIMIT 25
    ) q),'[]'::jsonb));
END $$;

REVOKE ALL ON FUNCTION authority.subscription_billing_command(bytea,uuid,text,jsonb),
  authority.subscription_billing_overview(bytea,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION authority.subscription_billing_command(bytea,uuid,text,jsonb),
  authority.subscription_billing_overview(bytea,uuid) TO billing_service;
COMMIT;
