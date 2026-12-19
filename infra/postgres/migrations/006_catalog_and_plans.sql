BEGIN;
CREATE TABLE authority.catalog_module (
 code varchar(30) PRIMARY KEY CHECK(code~'^[a-z][a-z0-9_-]{0,29}$'),
 name varchar(100) NOT NULL CHECK(length(trim(name))>0),
 category text NOT NULL CHECK(category IN ('CORE','COMMON','VERTICAL','OPTIONAL','PLATFORM')),
 dependencies text[] NOT NULL DEFAULT '{}',
 mandatory boolean NOT NULL DEFAULT false,
 active boolean NOT NULL DEFAULT true,
 CHECK(NOT mandatory OR (active AND category='CORE'))
);
CREATE TABLE authority.catalog_feature (
 code varchar(60) PRIMARY KEY CHECK(code~'^[a-z][a-z0-9_.-]{0,59}$'),
 module varchar(30) NOT NULL REFERENCES authority.catalog_module,
 name varchar(120) NOT NULL CHECK(length(trim(name))>0),
 actions text[] NOT NULL CHECK(cardinality(actions)>0 AND actions <@ ARRAY['View','Create','Edit Draft','Delete Draft','Submit','Approve','Reject','Post','Cancel','Reverse','Print','Export','Import','Download','Admin']),
 dependencies text[] NOT NULL DEFAULT '{}',
 mandatory boolean NOT NULL DEFAULT false,
 active boolean NOT NULL DEFAULT true,
 CHECK(NOT mandatory OR active)
);
INSERT INTO authority.catalog_module(code,name,category,mandatory) VALUES
 ('core-security','Security','CORE',true),
 ('core-administration','Administration','CORE',true),
 ('core-accounting-link','Accounting linkage','CORE',true),
 ('core-report-scope','Report access scope','CORE',true);
CREATE TABLE authority.plan (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 name varchar(100) NOT NULL CHECK(length(trim(name))>0)
);
CREATE UNIQUE INDEX plan_name_unique ON authority.plan(lower(name));
CREATE TABLE authority.plan_version (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 plan_id uuid NOT NULL REFERENCES authority.plan,
 version int NOT NULL CHECK(version>=1),
 term text NOT NULL CHECK(term IN ('ONE_TIME','MONTHLY','YEARLY')),
 currency char(3) NOT NULL CHECK(currency~'^[A-Z]{3}$'),
 user_limit int NOT NULL CHECK(user_limit>=1),
 branch_limit int NOT NULL CHECK(branch_limit>=1),
 storage_mb int NOT NULL CHECK(storage_mb>=100),
 trial_days int NOT NULL CHECK(trial_days BETWEEN 0 AND 90),
 grace_days int NOT NULL CHECK(grace_days BETWEEN 0 AND 30),
 portal_seats int CHECK(portal_seats>=0),
 maintenance_included boolean NOT NULL,
 effective_from date NOT NULL,
 effective_to date NOT NULL CHECK(effective_to>=effective_from),
 modules text[] NOT NULL CHECK(cardinality(modules)>0),
 grants jsonb NOT NULL CHECK(jsonb_typeof(grants)='object'),
 status text NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','APPROVED','PUBLISHED','RETIRED')),
 maker uuid NOT NULL REFERENCES authority.platform_user,
 checker uuid REFERENCES authority.platform_user CHECK(checker<>maker),
 UNIQUE(plan_id,version)
);
CREATE TABLE authority.plan_fee (
 plan_version uuid NOT NULL REFERENCES authority.plan_version,
 line int GENERATED ALWAYS AS IDENTITY,
 kind text NOT NULL CHECK(kind IN ('LICENSE','SUBSCRIPTION','INSTALLATION','HOSTING','MAINTENANCE','ADD_ON')),
 frequency text NOT NULL CHECK(frequency IN ('ONE_TIME','MONTHLY','YEARLY')),
 amount numeric(18,2) NOT NULL CHECK(amount>=0),
 tax_rate numeric(5,2) NOT NULL CHECK(tax_rate BETWEEN 0 AND 100),
 tax_treatment text NOT NULL CHECK(tax_treatment IN ('INCLUSIVE','EXCLUSIVE')),
 add_on_code varchar(30) REFERENCES authority.catalog_module,
 add_on_limit int CHECK(add_on_limit>=0),
 add_on_from date,
 add_on_to date,
 CHECK((kind='ADD_ON')=(add_on_code IS NOT NULL)),
 CHECK((kind='ADD_ON' AND add_on_limit IS NOT NULL AND add_on_from IS NOT NULL AND add_on_to IS NOT NULL AND add_on_to>=add_on_from)
    OR (kind<>'ADD_ON' AND add_on_limit IS NULL AND add_on_from IS NULL AND add_on_to IS NULL)),
 CHECK(CASE WHEN kind IN ('LICENSE','INSTALLATION') THEN frequency='ONE_TIME'
            WHEN kind='MAINTENANCE' THEN frequency='YEARLY'
            WHEN kind IN ('HOSTING','SUBSCRIPTION') THEN frequency IN ('MONTHLY','YEARLY')
            ELSE true END),
 PRIMARY KEY(plan_version,line)
);
CREATE TABLE authority.catalog_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 actor uuid NOT NULL REFERENCES authority.platform_user,
 action text NOT NULL,
 subject text NOT NULL,
 at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION authority.catalog_snapshot(token_digest bytea) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF authority.verify_onboarding_admin(token_digest) IS NULL THEN RAISE insufficient_privilege; END IF;
 RETURN jsonb_build_object(
  'modules',coalesce((SELECT jsonb_agg(to_jsonb(m) ORDER BY code) FROM (SELECT * FROM authority.catalog_module ORDER BY code LIMIT 201)m),'[]'),
  'features',coalesce((SELECT jsonb_agg(to_jsonb(f) ORDER BY code) FROM (SELECT * FROM authority.catalog_feature ORDER BY code LIMIT 501)f),'[]'),
  'plans',coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY name,version DESC) FROM (
    SELECT v.*, a.name, coalesce((SELECT jsonb_agg(to_jsonb(f)||jsonb_build_object('amount',f.amount::text,'tax_rate',f.tax_rate::text) ORDER BY line) FROM authority.plan_fee f WHERE f.plan_version=v.id),'[]') fees
    FROM authority.plan_version v JOIN authority.plan a ON a.id=v.plan_id ORDER BY a.name,v.version DESC LIMIT 101
  )p),'[]')
 );
END $$;

CREATE FUNCTION authority.validate_plan_catalog(modules text[], grants jsonb) RETURNS void
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
BEGIN
   IF cardinality(modules)<>(SELECT count(DISTINCT m) FROM unnest(modules)m)
      OR NOT EXISTS(SELECT FROM authority.catalog_module m WHERE m.code=ANY(modules) AND m.category IN ('VERTICAL','COMMON'))
      OR EXISTS(SELECT FROM unnest(modules) x WHERE NOT EXISTS(SELECT FROM authority.catalog_module m WHERE m.code=x AND m.active))
      OR EXISTS(SELECT FROM authority.catalog_module m WHERE m.mandatory AND NOT (m.code=ANY(modules)))
      OR EXISTS(SELECT FROM authority.catalog_module m WHERE m.code=ANY(modules) AND NOT (m.dependencies <@ modules))
      OR NOT EXISTS(SELECT FROM jsonb_each(grants))
      OR EXISTS (
       SELECT FROM jsonb_each(grants) g LEFT JOIN authority.catalog_feature f ON f.code=g.key
       WHERE f.code IS NULL OR NOT f.active OR NOT(f.module=ANY(modules))
        OR jsonb_typeof(g.value)<>'array'
        OR NOT (ARRAY(SELECT jsonb_array_elements_text(g.value)) <@ f.actions)
        OR jsonb_array_length(g.value)=0
        OR EXISTS(SELECT FROM unnest(f.dependencies) dep WHERE NOT grants ? dep)
      )
      OR EXISTS(SELECT FROM authority.catalog_feature f WHERE f.mandatory AND NOT grants ? f.code)
   THEN RAISE check_violation; END IF;
END $$;
REVOKE ALL ON FUNCTION authority.validate_plan_catalog(text[],jsonb) FROM PUBLIC;

CREATE FUNCTION authority.catalog_command(token_digest bytea, operation text, data jsonb) RETURNS text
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
   IF operation='approve' AND p.status='DRAFT' AND p.maker<>actor THEN
     PERFORM authority.validate_plan_catalog(p.modules,p.grants);
     UPDATE authority.plan_version SET status='APPROVED',checker=actor WHERE id=p.id;
   ELSIF operation='publish' AND p.status='APPROVED' AND p.checker=actor THEN
     PERFORM authority.validate_plan_catalog(p.modules,p.grants);
     IF EXISTS(SELECT FROM authority.plan_version v WHERE v.plan_id=p.plan_id AND v.status IN ('PUBLISHED','RETIRED')
       AND daterange(v.effective_from,v.effective_to,'[]') && daterange(p.effective_from,p.effective_to,'[]')) THEN RAISE unique_violation; END IF;
     UPDATE authority.plan_version SET status='PUBLISHED' WHERE id=p.id;
   ELSIF operation='retire' AND p.status='PUBLISHED' AND p.checker=actor THEN
     UPDATE authority.plan_version SET status='RETIRED' WHERE id=p.id;
   ELSE RAISE insufficient_privilege;
   END IF;
 END IF;
 INSERT INTO authority.catalog_audit(actor,action,subject) VALUES(actor,operation,result);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION authority.catalog_snapshot(bytea),authority.catalog_command(bytea,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION authority.catalog_snapshot(bytea),authority.catalog_command(bytea,text,jsonb) TO platform_service;
COMMIT;
