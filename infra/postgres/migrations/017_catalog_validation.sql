BEGIN;

CREATE OR REPLACE FUNCTION authority.validate_plan_catalog(modules text[], grants jsonb) RETURNS void
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
BEGIN
   IF cardinality(modules)<>(SELECT count(DISTINCT m) FROM unnest(modules)m) THEN
     RAISE check_violation USING CONSTRAINT = 'plan_modules_duplicate';
   END IF;
   IF NOT EXISTS(SELECT FROM authority.catalog_module m WHERE m.code=ANY(modules) AND m.category IN ('VERTICAL','COMMON')) THEN
     RAISE check_violation USING CONSTRAINT = 'plan_modules_requires_service';
   END IF;
   IF EXISTS(SELECT FROM unnest(modules) x WHERE NOT EXISTS(SELECT FROM authority.catalog_module m WHERE m.code=x AND m.active)) THEN
     RAISE check_violation USING CONSTRAINT = 'plan_modules_inactive';
   END IF;
   IF EXISTS(SELECT FROM authority.catalog_module m WHERE m.mandatory AND NOT (m.code=ANY(modules))) THEN
     RAISE check_violation USING CONSTRAINT = 'plan_modules_mandatory';
   END IF;
   IF EXISTS(SELECT FROM authority.catalog_module m WHERE m.code=ANY(modules) AND NOT (m.dependencies <@ modules)) THEN
     RAISE check_violation USING CONSTRAINT = 'plan_modules_dependencies';
   END IF;
   IF NOT EXISTS(SELECT FROM jsonb_each(grants)) THEN
     RAISE check_violation USING CONSTRAINT = 'plan_grants_required';
   END IF;
   IF EXISTS (
       SELECT FROM jsonb_each(grants) g LEFT JOIN authority.catalog_feature f ON f.code=g.key
       WHERE f.code IS NULL OR NOT f.active OR NOT(f.module=ANY(modules))
        OR jsonb_typeof(g.value)<>'array'
        OR NOT (ARRAY(SELECT jsonb_array_elements_text(g.value)) <@ f.actions)
        OR jsonb_array_length(g.value)=0
        OR EXISTS(SELECT FROM unnest(f.dependencies) dep WHERE NOT grants ? dep)
      ) THEN
     RAISE check_violation USING CONSTRAINT = 'plan_grants_invalid';
   END IF;
   IF EXISTS(SELECT FROM authority.catalog_feature f WHERE f.mandatory AND NOT grants ? f.code) THEN
     RAISE check_violation USING CONSTRAINT = 'plan_grants_mandatory';
   END IF;
END $$;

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
   THEN RAISE check_violation USING CONSTRAINT = 'plan_fee_term_required'; END IF;
   INSERT INTO authority.plan_version(plan_id,version,term,currency,user_limit,branch_limit,storage_mb,trial_days,grace_days,portal_seats,maintenance_included,effective_from,effective_to,modules,grants,maker)
   VALUES(plan_key,new_version,data->>'term',data->>'currency',(data->>'userLimit')::int,(data->>'branchLimit')::int,(data->>'storageMb')::int,
      (data->>'trialDays')::int,(data->>'graceDays')::int,(data->>'portalSeats')::int,(data->>'maintenanceIncluded')::boolean,
      (data->>'effectiveFrom')::date,(data->>'effectiveTo')::date,modules,grants,actor) RETURNING id::text INTO result;
   FOR fee IN SELECT * FROM jsonb_array_elements(data->'fees') LOOP
     IF fee->>'kind'='SUBSCRIPTION' AND (data->>'term'='ONE_TIME' OR fee->>'frequency'<>data->>'term') THEN RAISE check_violation USING CONSTRAINT = 'plan_fee_frequency'; END IF;
     IF fee->>'kind'='ADD_ON' AND NOT EXISTS(SELECT FROM authority.catalog_module m WHERE m.code=fee->>'addOnCode' AND m.active AND m.category='OPTIONAL' AND m.dependencies <@ modules) THEN RAISE check_violation USING CONSTRAINT = 'plan_fee_addon_module'; END IF;
     IF fee->>'kind'='ADD_ON' AND ((fee->>'addOnFrom')::date<(data->>'effectiveFrom')::date OR (fee->>'addOnTo')::date>(data->>'effectiveTo')::date) THEN RAISE check_violation USING CONSTRAINT = 'plan_fee_addon_period'; END IF;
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

COMMIT;
