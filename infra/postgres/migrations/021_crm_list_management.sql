BEGIN;
ALTER TABLE public.sales_lead DROP CONSTRAINT sales_lead_status_check,
 ADD CHECK(status IN ('New','Contacted','Qualified','Lost','Converted')),
 ADD COLUMN deleted_at timestamptz;
ALTER TABLE public.traveller_profile ADD COLUMN deleted_at timestamptz;
UPDATE authority.catalog_feature SET actions=array_append(actions,'Delete Draft')
 WHERE code IN ('operations.leads','operations.travellers') AND NOT ('Delete Draft'=ANY(actions));
CREATE OR REPLACE FUNCTION authority.crm_command(session_token text, operation text, body jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='1200ms' AS $$
DECLARE
 token bytea := sha256(convert_to(session_token,'UTF8')); actor identity.membership;
 scope uuid; subject uuid := (body->>'id')::uuid; linked uuid := (body->>'lead')::uuid;
 owner_key uuid; current_lead public.sales_lead; existing_lead public.sales_lead;
 area text := body->>'area'; feature text; action text;
 full_name text := nullif(trim(body->>'name'),''); phone text := nullif(trim(body->>'mobile'),'');
 address_email text := nullif(lower(trim(body->>'email')),''); phrase text := lower(coalesce(body->>'q',''));
 born date := (body->>'dob')::date; today date; next_status text := body->>'status';
 contact_travels boolean := coalesce((body->>'contactTravels')::boolean,false);
 matches jsonb; result jsonb; normalized_phone text; source_name text := body->>'source';
BEGIN
 SELECT m.* INTO actor FROM identity.session s
 JOIN identity.membership m ON m.id=s.membership_id AND m.user_id=s.company_user_id AND m.status='ACTIVE' AND m.role='ADMIN'
 JOIN identity.company_user u ON u.id=m.user_id AND u.status='ACTIVE'
 WHERE s.digest=token AND s.realm='company' AND s.revoked_at IS NULL
   AND least(s.idle_expires_at,s.absolute_expires_at)>clock_timestamp();
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 scope := actor.tenant_id;
 PERFORM set_config('nex.session',session_token,true),set_config('nex.tenant',scope::text,true);
 IF operation='CAPABILITIES' THEN
   RETURN coalesce((SELECT jsonb_agg(x.area) FROM (VALUES ('leads','operations.leads'),('travellers','operations.travellers')) x(area,feature)
     WHERE authority.operations_allowed(token,actor.id,x.feature,'View')),'[]'::jsonb);
 END IF;
 feature := CASE area WHEN 'leads' THEN 'operations.leads' WHEN 'travellers' THEN 'operations.travellers' END;
 action := CASE operation WHEN 'LIST' THEN 'View' WHEN 'CREATE' THEN 'Create' WHEN 'EDIT' THEN 'Edit Draft' WHEN 'STATUS' THEN 'Edit Draft' WHEN 'DELETE' THEN 'Delete Draft' END;
 IF feature IS NULL OR action IS NULL THEN RAISE insufficient_privilege; END IF;
 IF operation<>'LIST' THEN
   PERFORM pg_advisory_xact_lock(1001,lock_key) FROM authority.company WHERE id=scope;
 END IF;
 IF NOT EXISTS(SELECT FROM identity.membership m WHERE m.id=actor.id AND m.role='ADMIN' AND m.status='ACTIVE')
   OR NOT authority.operations_allowed(token,actor.id,feature,action)
   OR NOT authority.operations_allowed(token,actor.id,feature,'View') THEN RAISE insufficient_privilege; END IF;
 IF operation='LIST' THEN
   IF area='leads' THEN
     SELECT coalesce(jsonb_agg(to_jsonb(r)-'tenant_id'),'[]') INTO result FROM (
       SELECT l.*,m.login AS owner, NOT (l.status='Converted' OR EXISTS(SELECT FROM public.lead_traveller lt WHERE (lt.tenant_id,lt.lead_id)=(l.tenant_id,l.id))) AS deletable,
         EXISTS(SELECT FROM public.lead_traveller lt WHERE (lt.tenant_id,lt.lead_id)=(l.tenant_id,l.id)) AS has_travellers FROM public.sales_lead l JOIN identity.membership m ON (m.tenant_id,m.user_id)=(l.tenant_id,l.owner_id)
       WHERE l.tenant_id=scope AND l.deleted_at IS NULL
       AND (body->>'status' IS NULL OR l.status=body->>'status')
       AND (body->>'service' IS NULL OR l.service=body->>'service')
       AND (body->>'owner' IS NULL OR l.owner_id=(body->>'owner')::uuid)
       AND strpos(lower(concat_ws(' ',l.name,l.email,l.mobile,l.id::text)),phrase)>0
       ORDER BY CASE WHEN body->>'sort'='name' THEN lower(l.name) END,
        CASE WHEN body->>'sort'='oldest' THEN l.created_at END,
        CASE WHEN coalesce(body->>'sort','recent')='recent' THEN l.created_at END DESC,l.id LIMIT 26 OFFSET (body->>'offset')::int
     ) r;
   ELSE
     SELECT coalesce(jsonb_agg(to_jsonb(r)),'[]') INTO result FROM (
       SELECT p.id,p.name,p.dob,t.mobile,t.email,t.nationality, NOT (EXISTS(SELECT FROM public.lead_traveller lt WHERE (lt.tenant_id,lt.person_id)=(t.tenant_id,t.person_id)) OR EXISTS(SELECT FROM public.service_customer c WHERE (c.tenant_id,c.person_id)=(t.tenant_id,t.person_id)) OR EXISTS(SELECT FROM public.service_case c WHERE (c.tenant_id,c.person_id)=(t.tenant_id,t.person_id))) AS deletable,
         CASE WHEN authority.operations_allowed(token,actor.id,'operations.leads','View') THEN (
            SELECT coalesce(jsonb_agg(z),'[]') FROM (
              SELECT l.id,l.name,l.mobile,l.email FROM public.lead_traveller lt JOIN public.sales_lead l ON (l.tenant_id,l.id)=(lt.tenant_id,lt.lead_id)
              WHERE lt.tenant_id=scope AND lt.person_id=p.id ORDER BY l.created_at DESC LIMIT 25
            ) z
         ) ELSE '[]'::jsonb END AS leads
       FROM public.traveller_profile t JOIN public.service_person p ON (p.tenant_id,p.id)=(t.tenant_id,t.person_id)
       WHERE t.tenant_id=scope AND t.deleted_at IS NULL
       AND (body->>'contact' IS NULL OR (body->>'contact'='email' AND t.email IS NOT NULL) OR (body->>'contact'='mobile' AND t.mobile IS NOT NULL))
       AND (body->>'linked' IS NULL OR (body->>'linked'='yes')=EXISTS(SELECT FROM public.lead_traveller lt WHERE (lt.tenant_id,lt.person_id)=(t.tenant_id,t.person_id)))
       AND strpos(lower(concat_ws(' ',p.name,t.email,t.mobile,p.id::text)),phrase)>0
       ORDER BY CASE WHEN body->>'sort'='name-desc' THEN lower(p.name) END DESC,lower(p.name),p.id LIMIT 26 OFFSET (body->>'offset')::int
     ) r;
   END IF;
   RETURN jsonb_build_object('items',result-25,'hasNext',jsonb_array_length(result)>25,
     'canDelete',authority.operations_allowed(token,actor.id,feature,'Delete Draft'),'canCreate',authority.operations_allowed(token,actor.id,feature,'Create'),
     'canEdit',authority.operations_allowed(token,actor.id,feature,'Edit Draft'),
     'canLink',authority.operations_allowed(token,actor.id,'operations.travellers','View') AND authority.operations_allowed(token,actor.id,'operations.travellers','Create'),
     'owners',CASE WHEN area='leads' THEN (SELECT coalesce(jsonb_agg(o),'[]') FROM (
       SELECT m.user_id AS id,m.login AS name FROM identity.membership m JOIN identity.company_user u ON u.id=m.user_id AND u.status='ACTIVE'
       WHERE m.tenant_id=scope AND m.status='ACTIVE' ORDER BY m.login LIMIT 100
     ) o) ELSE '[]'::jsonb END);
 END IF;

 IF operation='DELETE' THEN
   IF area='leads' THEN
     UPDATE public.sales_lead l SET deleted_at=clock_timestamp() WHERE l.tenant_id=scope AND l.id=subject AND l.deleted_at IS NULL
       AND NOT (l.status='Converted' OR EXISTS(SELECT FROM public.lead_traveller lt WHERE (lt.tenant_id,lt.lead_id)=(l.tenant_id,l.id)));
   ELSE
     UPDATE public.traveller_profile t SET deleted_at=clock_timestamp() WHERE t.tenant_id=scope AND t.person_id=subject AND t.deleted_at IS NULL
       AND NOT (EXISTS(SELECT FROM public.lead_traveller lt WHERE (lt.tenant_id,lt.person_id)=(t.tenant_id,t.person_id)) OR EXISTS(SELECT FROM public.service_customer c WHERE (c.tenant_id,c.person_id)=(t.tenant_id,t.person_id)) OR EXISTS(SELECT FROM public.service_case c WHERE (c.tenant_id,c.person_id)=(t.tenant_id,t.person_id)));
   END IF;
   IF NOT FOUND THEN RAISE EXCEPTION 'Linked or unavailable record' USING ERRCODE='23514',CONSTRAINT='crm_preserve_linked'; END IF;
 END IF;
 IF area='leads' AND (operation='STATUS' OR (operation='EDIT' AND next_status IS NOT NULL)) THEN
   SELECT * INTO existing_lead FROM public.sales_lead l WHERE l.tenant_id=scope AND l.id=subject AND l.deleted_at IS NULL;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
   IF next_status IS DISTINCT FROM existing_lead.status THEN
   IF NOT ((existing_lead.status='New' AND next_status IN ('Contacted','Lost'))
     OR (existing_lead.status='Contacted' AND next_status IN ('Qualified','Lost'))
     OR (existing_lead.status='Qualified' AND next_status IN ('Lost','Converted'))
     OR (existing_lead.status='Lost' AND next_status='Contacted'))
     OR ((next_status='Lost' OR existing_lead.status='Lost') AND nullif(trim(body->>'reason'),'') IS NULL)
     THEN RAISE check_violation; END IF;
   IF next_status='Converted' AND NOT EXISTS(SELECT FROM public.lead_traveller lt JOIN public.traveller_profile t ON (t.tenant_id,t.person_id)=(lt.tenant_id,lt.person_id) AND t.deleted_at IS NULL WHERE lt.tenant_id=scope AND lt.lead_id=subject) THEN
     RAISE EXCEPTION 'Link a Traveller before conversion' USING ERRCODE='23514',CONSTRAINT='crm_conversion_requires_traveller'; END IF;
   UPDATE public.sales_lead l SET status=next_status,reason=nullif(trim(body->>'reason'),'') WHERE l.tenant_id=scope AND l.id=subject;
   END IF;
 ELSIF area='travellers' AND operation='CREATE' AND linked IS NOT NULL THEN
   IF NOT authority.operations_allowed(token,actor.id,'operations.leads','View') THEN RAISE insufficient_privilege; END IF;
   SELECT * INTO current_lead FROM public.sales_lead l WHERE l.tenant_id=scope AND l.id=linked AND l.deleted_at IS NULL AND l.status IN ('Qualified','Converted');
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
   IF contact_travels THEN full_name:=current_lead.name; phone:=current_lead.mobile; address_email:=current_lead.email; END IF;
 END IF;
 IF operation IN ('CREATE','EDIT') THEN
   SELECT (clock_timestamp() AT TIME ZONE timezone)::date INTO today FROM authority.company WHERE id=scope;
   IF full_name IS NULL OR (phone IS NULL AND address_email IS NULL) OR born>today
      OR (address_email IS NOT NULL AND address_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$')
      OR (phone IS NOT NULL AND phone !~ '^[+]?[0-9 ()-]+$') THEN RAISE check_violation; END IF;
   normalized_phone:=nullif(regexp_replace(phone,'[^0-9]','','g'),'');
   IF area='leads' THEN
     owner_key:=coalesce((body->>'owner')::uuid,actor.user_id);
     IF NOT EXISTS(SELECT FROM identity.membership m JOIN identity.company_user u ON u.id=m.user_id AND u.status='ACTIVE'
       WHERE m.tenant_id=scope AND m.user_id=owner_key AND m.status='ACTIVE') THEN RAISE foreign_key_violation; END IF;
     IF operation='CREATE' THEN
       SELECT coalesce(jsonb_agg(x),'[]') INTO matches FROM (
         SELECT l.id,l.name,'Lead' AS kind FROM public.sales_lead l WHERE l.tenant_id=scope AND l.deleted_at IS NULL AND
           (lower(l.email)=address_email OR regexp_replace(l.mobile,'[^0-9]','','g')=normalized_phone)
         UNION ALL
         SELECT c.id,c.name,'Customer' FROM public.service_customer c WHERE c.tenant_id=scope AND
           (lower(c.email)=address_email OR regexp_replace(c.mobile,'[^0-9]','','g')=normalized_phone) LIMIT 25
       ) x;
       IF jsonb_array_length(matches)>0 AND nullif(trim(body->>'reason'),'') IS NULL THEN RETURN jsonb_build_object('matches',matches); END IF;
       INSERT INTO public.sales_lead(tenant_id,name,mobile,email,service,requirement,travellers,source,owner_id,notes,reason)
         VALUES(scope,full_name,phone,address_email,body->>'service',trim(body->>'requirement'),(body->>'travellers')::int,source_name,owner_key,body->>'notes',body->>'reason')
         RETURNING id INTO subject;
     ELSE
       UPDATE public.sales_lead l SET name=full_name,mobile=phone,email=address_email,service=body->>'service',requirement=trim(body->>'requirement'),
         travellers=(body->>'travellers')::int,source=source_name,owner_id=owner_key,notes=body->>'notes'
         WHERE l.tenant_id=scope AND l.id=subject AND l.deleted_at IS NULL;
       IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
     END IF;
   ELSIF area='travellers' THEN
     IF operation='CREATE' THEN
       SELECT coalesce(jsonb_agg(x),'[]') INTO matches FROM (
         SELECT p.id,p.name,CASE WHEN t.person_id IS NULL THEN 'Person' ELSE 'Traveller' END AS kind
         FROM public.service_person p LEFT JOIN public.traveller_profile t ON (t.tenant_id,t.person_id)=(p.tenant_id,p.id)
         WHERE p.tenant_id=scope AND lower(p.name)=lower(full_name) AND (
           lower(t.email)=address_email OR regexp_replace(t.mobile,'[^0-9]','','g')=normalized_phone OR EXISTS(
             SELECT FROM public.service_customer c WHERE c.tenant_id=scope AND c.person_id=p.id AND
             (lower(c.email)=address_email OR regexp_replace(c.mobile,'[^0-9]','','g')=normalized_phone)
           )
         ) ORDER BY p.id LIMIT 25
       ) x;
       IF subject IS NOT NULL AND NOT matches @> jsonb_build_array(jsonb_build_object('id',subject)) THEN RAISE insufficient_privilege; END IF;
       IF subject IS NULL AND jsonb_array_length(matches)>0 THEN RETURN jsonb_build_object('matches',matches); END IF;
       IF subject IS NULL THEN
         INSERT INTO public.service_person(tenant_id,name,dob) VALUES(scope,full_name,born) RETURNING id INTO subject;
       END IF;
       INSERT INTO public.traveller_profile(tenant_id,person_id,mobile,email,nationality)
         VALUES(scope,subject,phone,address_email,body->>'nationality') ON CONFLICT (tenant_id,person_id) DO UPDATE SET deleted_at=NULL, mobile=excluded.mobile,email=excluded.email,nationality=excluded.nationality WHERE public.traveller_profile.deleted_at IS NOT NULL;
       IF linked IS NOT NULL THEN
         INSERT INTO public.lead_traveller VALUES(scope,linked,subject,contact_travels) ON CONFLICT(tenant_id,lead_id,person_id) DO NOTHING;
       END IF;
     ELSE
       UPDATE public.traveller_profile t SET mobile=phone,email=address_email,nationality=body->>'nationality'
         WHERE t.tenant_id=scope AND t.person_id=subject AND t.deleted_at IS NULL;
       IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
       UPDATE public.service_person p SET name=full_name,dob=born WHERE p.tenant_id=scope AND p.id=subject;
     END IF;
   END IF;
 ELSIF operation<>'DELETE' AND (operation<>'STATUS' OR area<>'leads') THEN RAISE check_violation;
 END IF;
 IF NOT authority.operations_allowed(token,actor.id,feature,action) THEN RAISE insufficient_privilege; END IF;
 INSERT INTO public.operations_audit(tenant_id,actor,action,subject) VALUES(scope,actor.id,area||':'||operation,subject);
 RETURN jsonb_build_object('id',subject);
END $$;

COMMIT;
