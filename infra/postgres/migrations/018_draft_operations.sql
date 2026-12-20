BEGIN;
INSERT INTO authority.catalog_module(code,name,category,dependencies) VALUES
 ('operations','Customer operations','COMMON',ARRAY['core-administration']),
 ('hajj','Hajj','VERTICAL',ARRAY['operations']),
 ('umrah','Umrah','VERTICAL',ARRAY['operations']),
 ('tour-operations','Travel','VERTICAL',ARRAY['operations'])
ON CONFLICT (code) DO NOTHING;
INSERT INTO authority.catalog_feature(code,module,name,actions) VALUES
 ('operations.branches','operations','Company branches',ARRAY['View','Create']),
 ('operations.customers','operations','Customer and person registration',ARRAY['View','Create']),
 ('hajj.cases','hajj','Hajj cases and pre-registration',ARRAY['View','Create']),
 ('umrah.cases','umrah','Umrah registrations',ARRAY['View','Create']),
 ('tour-operations.cases','tour-operations','Travel cases',ARRAY['View','Create'])
ON CONFLICT (code) DO NOTHING;

CREATE TABLE public.service_person (
 tenant_id uuid NOT NULL REFERENCES authority.company,
 id uuid DEFAULT gen_random_uuid(),
 name varchar(150) NOT NULL CHECK (trim(name)<>''),
 dob date,
 PRIMARY KEY (tenant_id,id)
);
CREATE TABLE public.service_customer (
 tenant_id uuid NOT NULL REFERENCES authority.company,
 id uuid DEFAULT gen_random_uuid(),
 person_id uuid NOT NULL,
 kind text NOT NULL CHECK (kind IN ('Individual','Corporate')),
 name varchar(150) NOT NULL CHECK (trim(name)<>''),
 mobile varchar(20),
 email varchar(254),
 CHECK (mobile IS NOT NULL OR email IS NOT NULL),
 PRIMARY KEY (tenant_id,id),
 FOREIGN KEY (tenant_id,person_id) REFERENCES public.service_person
);
CREATE UNIQUE INDEX service_customer_individual ON public.service_customer(tenant_id,person_id) WHERE kind='Individual';
CREATE TABLE public.hajj_season (
 tenant_id uuid NOT NULL REFERENCES authority.company,
 year smallint NOT NULL CHECK (year BETWEEN 2000 AND 2100),
 starts_on date NOT NULL,
 ends_on date NOT NULL CHECK (ends_on>=starts_on),
 PRIMARY KEY (tenant_id,year)
);
CREATE TABLE public.service_case (
 tenant_id uuid NOT NULL REFERENCES authority.company,
 id uuid DEFAULT gen_random_uuid(),
 vertical text NOT NULL CHECK (vertical IN ('hajj','umrah','travel')),
 customer_id uuid NOT NULL,
 person_id uuid NOT NULL,
 branch_id uuid NOT NULL,
 owner_id uuid NOT NULL,
 requested_on date NOT NULL,
 registered_on date CHECK (registered_on>=requested_on),
 status text NOT NULL DEFAULT 'Draft' CHECK (status='Draft'),
 departure date,
 arrival date,
 hajj_year smallint,
 milestone text NOT NULL CHECK (milestone IN ('Draft','Pre-registered','Pending Documents')),
 CHECK ((registered_on IS NULL)=(milestone='Draft')),
 CHECK (milestone<>'Pre-registered' OR (vertical='hajj' AND hajj_year IS NOT NULL)),
 CHECK (milestone<>'Pending Documents' OR vertical='umrah'),
 CHECK (vertical<>'umrah' OR (departure IS NOT NULL AND arrival IS NOT NULL)),
 CHECK (departure<=arrival),
 PRIMARY KEY (tenant_id,id),
 FOREIGN KEY (tenant_id,customer_id) REFERENCES public.service_customer,
 FOREIGN KEY (tenant_id,person_id) REFERENCES public.service_person,
 FOREIGN KEY (tenant_id,branch_id) REFERENCES public.branch,
 FOREIGN KEY (tenant_id,owner_id) REFERENCES identity.membership(tenant_id,user_id),
 FOREIGN KEY (tenant_id,hajj_year) REFERENCES public.hajj_season
);
CREATE UNIQUE INDEX hajj_person_year ON public.service_case(tenant_id,person_id,hajj_year) WHERE vertical='hajj';
CREATE UNIQUE INDEX umrah_person_departure ON public.service_case(tenant_id,person_id,departure) WHERE vertical='umrah';
CREATE INDEX service_case_list ON public.service_case(tenant_id,vertical,requested_on DESC,id DESC);
CREATE TABLE public.operations_audit (
 tenant_id uuid NOT NULL REFERENCES authority.company,
 actor uuid NOT NULL REFERENCES identity.membership,
 action text NOT NULL,
 subject uuid,
 occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

DO $$
DECLARE relation text;
BEGIN
 FOREACH relation IN ARRAY ARRAY['branch','service_person','service_customer','hajj_season','service_case','operations_audit'] LOOP
   EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',relation);
   EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',relation);
   EXECUTE format('CREATE POLICY operations_scope ON public.%I USING (tenant_id=(SELECT authority.current_tenant())) WITH CHECK (tenant_id=(SELECT authority.current_tenant()))', relation);
 END LOOP;
END $$;

CREATE FUNCTION authority.operations_allowed(token bytea, member uuid, feature text, action text) RETURNS boolean
LANGUAGE sql VOLATILE SET search_path=pg_catalog AS $$
 SELECT coalesce((d->>'denial'='FORBIDDEN_ACTION' OR d->'denial'='null'::jsonb)
   AND NOT EXISTS (SELECT FROM authority.member_action_grant g WHERE g.membership_id=member AND g.feature=$3 AND g.action=$4 AND NOT g.allowed),false)
 FROM authority.session_license_action(token,split_part(feature,'.',1),feature,action) d
$$;
REVOKE ALL ON FUNCTION authority.operations_allowed(bytea,uuid,text,text) FROM PUBLIC;

CREATE FUNCTION authority.operations_command(session_token text, operation text, body jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='1200ms' AS $$
DECLARE
 token bytea := sha256(convert_to(session_token,'UTF8'));
 actor identity.membership;
 feature text;
 action text := CASE WHEN operation='LIST' THEN 'View' ELSE 'Create' END;
 area text := body->>'area';
 scope uuid; subject uuid; person uuid; owner uuid; today date; requested date; year smallint;
 name text := nullif(trim(body->>'name'),''); mobile text := nullif(trim(body->>'mobile'),'');
 email text := nullif(trim(body->>'email'),''); phrase text := coalesce(body->>'q','');
 result jsonb;
BEGIN
 SELECT m.* INTO actor FROM identity.session s JOIN identity.membership m ON m.id=s.membership_id AND m.user_id=s.company_user_id
 JOIN identity.company_user u ON u.id=m.user_id AND u.status='ACTIVE'
 WHERE s.digest=token AND s.realm='company' AND s.revoked_at IS NULL AND m.status='ACTIVE' AND m.role='ADMIN'
 AND least(s.idle_expires_at,s.absolute_expires_at)>clock_timestamp();
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 scope := actor.tenant_id;
 PERFORM set_config('nex.session',session_token,true),set_config('nex.tenant',scope::text,true);
 IF operation IN ('BRANCH','SEASON') THEN
   PERFORM pg_advisory_xact_lock(1001,lock_key) FROM authority.company WHERE id=scope;
 ELSIF operation<>'LIST' THEN
   PERFORM pg_advisory_xact_lock_shared(1001,lock_key) FROM authority.company WHERE id=scope;
 END IF;
 IF NOT EXISTS(SELECT FROM identity.membership m WHERE m.id=actor.id AND m.role='ADMIN' AND m.status='ACTIVE') THEN RAISE insufficient_privilege; END IF;
 IF operation='CAPABILITIES' THEN
   RETURN coalesce((SELECT jsonb_agg(x.area) FROM (VALUES
     ('branches','operations.branches'),('customers','operations.customers'),('hajj','hajj.cases'),
     ('umrah','umrah.cases'),('travel','tour-operations.cases')) x(area,feature)
     WHERE authority.operations_allowed(token,actor.id,x.feature,'View')),'[]'::jsonb);
 END IF;
 feature := CASE area WHEN 'branches' THEN 'operations.branches' WHEN 'customers' THEN 'operations.customers'
   WHEN 'hajj' THEN 'hajj.cases' WHEN 'umrah' THEN 'umrah.cases' WHEN 'travel' THEN 'tour-operations.cases' END;
 IF feature IS NULL OR NOT authority.operations_allowed(token,actor.id,feature,action) THEN RAISE insufficient_privilege; END IF;
 SELECT (clock_timestamp() AT TIME ZONE timezone)::date INTO today FROM authority.company WHERE id=scope;
 IF operation='LIST' THEN
   IF area='branches' THEN
     SELECT coalesce(jsonb_agg(to_jsonb(b)-'tenant_id'),'[]') INTO result FROM
       (SELECT x.id,x.name,x.code,x.address FROM public.branch x WHERE x.tenant_id=scope AND x.active
       AND strpos(lower(x.name||' '||x.code),lower(phrase))>0 ORDER BY x.name,x.id LIMIT 25 OFFSET (body->>'offset')::int) b;
   ELSIF area='customers' THEN
     SELECT coalesce(jsonb_agg(to_jsonb(c)-'tenant_id'),'[]') INTO result FROM
       (SELECT x.id,x.name,x.kind,x.person_id FROM public.service_customer x WHERE x.tenant_id=scope
       AND strpos(lower(x.name||' '||x.id::text),lower(phrase))>0 ORDER BY x.name,x.id LIMIT 25 OFFSET (body->>'offset')::int) c;
   ELSE
     SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') INTO result FROM (
       SELECT c.id,c.status,c.milestone,c.requested_on,c.registered_on,c.departure,c.arrival,c.hajj_year,p.name AS participant,k.name AS customer,b.name AS branch,m.login AS owner
       FROM public.service_case c JOIN public.service_customer k ON (k.tenant_id,k.id)=(c.tenant_id,c.customer_id)
       JOIN public.service_person p ON (p.tenant_id,p.id)=(c.tenant_id,c.person_id)
       JOIN public.branch b ON (b.tenant_id,b.id)=(c.tenant_id,c.branch_id)
       JOIN identity.membership m ON (m.tenant_id,m.user_id)=(c.tenant_id,c.owner_id)
       WHERE c.tenant_id=scope AND c.vertical=area AND strpos(lower(k.name||' '||p.name||' '||c.id::text),lower(phrase))>0
       ORDER BY c.requested_on DESC,c.id DESC LIMIT 25 OFFSET (body->>'offset')::int
     ) x;
   END IF;
   RETURN jsonb_build_object('items',result,'writable',authority.operations_allowed(token,actor.id,feature,'Create'),
     'owners',CASE WHEN area='branches' OR area IN ('hajj','umrah','travel') THEN
       (SELECT coalesce(jsonb_agg(o),'[]') FROM (SELECT m.user_id AS id,m.login AS name FROM identity.membership m
        JOIN identity.company_user u ON u.id=m.user_id AND u.status='ACTIVE'
        WHERE m.tenant_id=scope AND m.status='ACTIVE' ORDER BY m.login LIMIT 100) o) ELSE '[]'::jsonb END,
     'seasons',CASE WHEN area='hajj' THEN (SELECT coalesce(jsonb_agg(y.year),'[]') FROM
       (SELECT hs.year FROM public.hajj_season hs WHERE hs.tenant_id=scope ORDER BY hs.year DESC LIMIT 100) y) ELSE '[]'::jsonb END);
 END IF;
 owner := nullif(body->>'owner','')::uuid;
 IF owner IS NOT NULL AND NOT EXISTS(SELECT FROM identity.membership m JOIN identity.company_user u ON u.id=m.user_id AND u.status='ACTIVE'
   WHERE m.tenant_id=scope AND m.user_id=owner AND m.status='ACTIVE') THEN RAISE foreign_key_violation; END IF;
 IF operation='BRANCH' AND area='branches' THEN
   IF (SELECT count(*) FROM public.branch WHERE tenant_id=scope AND active) >=
      coalesce((SELECT (t.entitlement->>'branches')::int FROM authority.license_term t
        WHERE t.company_id=scope AND t.id=(authority.company_license_facts(scope)->>'term')::uuid),0)
     THEN RAISE unique_violation; END IF;
   INSERT INTO public.branch(tenant_id,code,name,address,manager_user_id)
     VALUES(scope,trim(body->>'code'),name,trim(body->>'address'),owner) RETURNING id INTO subject;
 ELSIF operation='CUSTOMER' AND area='customers' THEN
   IF name IS NULL OR (email IS NULL AND mobile IS NULL) OR (body->>'dob')::date>today
      OR (email IS NOT NULL AND email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$')
      OR (mobile IS NOT NULL AND mobile !~ '^[+]?[0-9 ()-]+$') THEN RAISE check_violation; END IF;
   person := nullif(body->>'person','')::uuid;
   IF body->>'kind'='Individual' AND person IS NULL THEN
     INSERT INTO public.service_person(tenant_id,name,dob) VALUES(scope,name,(body->>'dob')::date) RETURNING id INTO person;
   END IF;
   INSERT INTO public.service_customer(tenant_id,person_id,kind,name,mobile,email)
     VALUES(scope,person,body->>'kind',name,mobile,email) RETURNING id INTO subject;
 ELSIF operation='SEASON' AND area='hajj' THEN
   INSERT INTO public.hajj_season VALUES(scope,(body->>'year')::smallint,(body->>'start')::date,(body->>'end')::date);
 ELSIF operation='REGISTER' AND area IN ('hajj','umrah') AND body ? 'id' THEN
   UPDATE public.service_case c SET registered_on=today,milestone=CASE WHEN area='hajj' THEN 'Pre-registered' ELSE 'Pending Documents' END
     WHERE c.tenant_id=scope AND c.id=(body->>'id')::uuid AND c.vertical=area AND c.milestone='Draft'
       AND (area<>'hajj' OR c.hajj_year IS NOT NULL)
       AND EXISTS(SELECT FROM public.branch b WHERE (b.tenant_id,b.id)=(c.tenant_id,c.branch_id) AND b.active)
       AND EXISTS(SELECT FROM identity.membership m JOIN identity.company_user u ON u.id=m.user_id AND u.status='ACTIVE'
         WHERE (m.tenant_id,m.user_id)=(c.tenant_id,c.owner_id) AND m.status='ACTIVE')
     RETURNING c.id INTO subject;
   IF NOT FOUND THEN RAISE check_violation; END IF;
 ELSIF operation IN ('CASE','REGISTER') AND area IN ('hajj','umrah','travel') THEN
   IF owner IS NULL OR NOT EXISTS(SELECT FROM public.branch WHERE tenant_id=scope AND id=(body->>'branch')::uuid AND active)
     THEN RAISE foreign_key_violation; END IF;
   requested := (body->>'date')::date;
   IF requested IS NULL OR requested>today OR (operation='REGISTER' AND area='travel') THEN RAISE check_violation; END IF;
   IF area='hajj' THEN year := nullif(body->>'year','')::smallint; END IF;
   INSERT INTO public.service_case(tenant_id,vertical,customer_id,person_id,branch_id,owner_id,requested_on,registered_on,departure,arrival,hajj_year,milestone)
   VALUES(scope,area,(body->>'customer')::uuid,(body->>'person')::uuid,(body->>'branch')::uuid,owner,requested,CASE WHEN operation='REGISTER' THEN requested END,
     (body->>'departure')::date,(body->>'arrival')::date,year,
     CASE WHEN operation='CASE' THEN 'Draft' WHEN area='hajj' THEN 'Pre-registered' ELSE 'Pending Documents' END)
   RETURNING id INTO subject;
 ELSE RAISE check_violation;
 END IF;
 IF NOT authority.operations_allowed(token,actor.id,feature,action) THEN RAISE insufficient_privilege; END IF;
 INSERT INTO public.operations_audit(tenant_id,actor,action,subject) VALUES(scope,actor.id,area||':'||operation,subject);
 RETURN jsonb_build_object('id',subject);
END $$;
REVOKE ALL ON FUNCTION authority.operations_command(text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION authority.operations_command(text,text,jsonb) TO tenant_runtime;
COMMIT;
