BEGIN;

ALTER TABLE public.hajj_package_version
  ADD COLUMN IF NOT EXISTS image_data bytea,
  ADD COLUMN IF NOT EXISTS image_mime text CHECK (image_mime IN ('image/jpeg', 'image/png', 'image/webp')),
  ADD COLUMN IF NOT EXISTS image_scan_status text NOT NULL DEFAULT 'NONE' CHECK (image_scan_status IN ('NONE', 'APPROVED', 'REJECTED')),
  ADD COLUMN IF NOT EXISTS meals text[] NOT NULL DEFAULT ARRAY[]::text[],
  ADD CONSTRAINT hajj_package_version_image_pair CHECK ((image_data IS NULL) = (image_mime IS NULL));

CREATE TABLE IF NOT EXISTS public.hajj_package_image_staging (
  tenant_id uuid NOT NULL REFERENCES authority.company,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  image_data bytea NOT NULL,
  image_mime text NOT NULL CHECK (image_mime IN ('image/jpeg', 'image/png', 'image/webp')),
  image_scan_status text NOT NULL CHECK (image_scan_status IN ('APPROVED', 'REJECTED')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id)
);

ALTER TABLE public.hajj_package_image_staging ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hajj_package_image_staging FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS packages_image_staging_scope ON public.hajj_package_image_staging;
CREATE POLICY packages_image_staging_scope ON public.hajj_package_image_staging
  USING (tenant_id = (SELECT authority.current_tenant()))
  WITH CHECK (tenant_id = (SELECT authority.current_tenant()));

CREATE OR REPLACE FUNCTION authority.hajj_packages_command(session_token text, operation text, body jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='1200ms' AS $$
DECLARE
 token bytea := sha256(convert_to(session_token,'UTF8')); actor identity.membership;
 scope uuid; target uuid := (body->>'id')::uuid; case_key uuid := (body->>'caseId')::uuid;
 feature constant text := 'hajj.packages'; action text;
 package_row public.hajj_package; current_version public.hajj_package_version;
 case_row public.service_case; room public.hajj_package_room; season public.hajj_season;
 entries jsonb; result jsonb; row_data jsonb; private_costs boolean;
 next_version integer; used integer; instant timestamptz; selected_year smallint; today date;
 travel_from date := (body->>'travelFrom')::date; travel_to date := (body->>'travelTo')::date;
 planned integer := (body->>'planned')::integer; cap integer := (body->>'capacity')::integer;
 calculated_cost numeric(18,2); currency_code char(3); upgrade boolean := coalesce((body->>'upgrade')::boolean,false);
 img_action text := coalesce(body->>'imageAction','NONE');
 img_data bytea; img_mime text; img_scan text := 'NONE';
 requested_version integer := (body->>'version')::integer;
BEGIN
 SELECT m.* INTO actor FROM identity.session s
 JOIN identity.membership m ON m.id=s.membership_id AND m.user_id=s.company_user_id AND m.status='ACTIVE' AND m.role='ADMIN'
 JOIN identity.company_user u ON u.id=m.user_id AND u.status='ACTIVE'
 WHERE s.digest=token AND s.realm='company' AND s.revoked_at IS NULL AND least(s.idle_expires_at,s.absolute_expires_at)>clock_timestamp();
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 scope:=actor.tenant_id;
 PERFORM set_config('nex.session',session_token,true),set_config('nex.tenant',scope::text,true);
 IF operation='CAPABILITIES' THEN RETURN to_jsonb(authority.operations_allowed(token,actor.id,feature,'View')); END IF;
 action := CASE operation WHEN 'LIST' THEN 'View' WHEN 'DETAIL' THEN 'View' WHEN 'IMAGE' THEN 'View'
   WHEN 'STAGE_IMAGE' THEN 'Create'
   WHEN 'CREATE' THEN 'Create' WHEN 'REVISE' THEN 'Edit Draft' WHEN 'ACTIVATE' THEN 'Approve'
   WHEN 'CLOSE' THEN 'Cancel' WHEN 'HOLD' THEN 'Submit' END;
 IF action IS NULL THEN RAISE insufficient_privilege; END IF;
 IF action<>'View' THEN PERFORM pg_advisory_xact_lock(1001,lock_key) FROM authority.company WHERE id=scope; END IF;
 IF NOT EXISTS(SELECT FROM identity.membership m WHERE m.id=actor.id AND m.role='ADMIN' AND m.status='ACTIVE')
   OR NOT authority.operations_allowed(token,actor.id,feature,'View')
   OR NOT authority.operations_allowed(token,actor.id,feature,action) THEN RAISE insufficient_privilege; END IF;
 private_costs := authority.operations_allowed(token,actor.id,'hajj.package-costs','View');
 instant:=clock_timestamp();
 SELECT (instant AT TIME ZONE c.timezone)::date INTO today FROM authority.company c WHERE c.id=scope;
 IF operation='LIST' THEN
   SELECT coalesce(jsonb_agg(to_jsonb(x)||jsonb_build_object('starting',x.starting::text)),'[]') INTO entries FROM (
     SELECT * FROM (
       SELECT p.id,p.season_year AS year,v.version,v.name,v.tier,v.duration,v.currency,v.capacity,p.created_at,
         greatest(v.capacity-h.used,0) AS available,r.starting,
         (v.image_scan_status='APPROVED' AND v.image_data IS NOT NULL) AS has_image,
         CASE WHEN p.closed_at IS NOT NULL THEN 'Closed' WHEN p.active_version IS NULL THEN 'Draft'
           WHEN h.used>=v.capacity THEN 'Fully booked' ELSE 'Active' END AS status
       FROM public.hajj_package p
       JOIN public.hajj_package_version v ON (v.tenant_id,v.package_id,v.version)=(p.tenant_id,p.id,coalesce(p.active_version,1))
       CROSS JOIN LATERAL(SELECT count(*)::int AS used FROM public.hajj_package_hold h WHERE (h.tenant_id,h.package_id)=(p.tenant_id,p.id) AND h.expires_at>instant) h
       CROSS JOIN LATERAL(SELECT min(r.per_person) AS starting FROM public.hajj_package_room r WHERE (r.tenant_id,r.package_id,r.version)=(v.tenant_id,v.package_id,v.version)) r
       WHERE p.tenant_id=scope AND (body->>'year' IS NULL OR p.season_year=(body->>'year')::smallint)
       AND strpos(lower(v.name),lower(coalesce(body->>'q','')))>0
     ) card WHERE body->>'status' IS NULL OR card.status=body->>'status'
     ORDER BY CASE WHEN body->>'sort'='name' THEN lower(card.name) END,
       CASE WHEN body->>'sort'='price' THEN card.starting END,card.created_at DESC,card.id
     LIMIT 13 OFFSET coalesce((body->>'offset')::int,0)
   ) x;
   RETURN jsonb_build_object('items',entries-12,'hasNext',jsonb_array_length(entries)>12,
     'canCreate',private_costs AND authority.operations_allowed(token,actor.id,feature,'Create'),
     'seasons',(SELECT coalesce(jsonb_agg(y),'[]') FROM (SELECT s.year,s.starts_on,s.ends_on FROM public.hajj_season s WHERE s.tenant_id=scope ORDER BY s.year DESC LIMIT 100) y));
 END IF;
 IF operation='STAGE_IMAGE' THEN
   INSERT INTO public.hajj_package_image_staging(tenant_id,image_data,image_mime,image_scan_status)
     VALUES(scope,decode(body->>'imageBase64','base64'),body->>'imageMime',coalesce(body->>'imageScanStatus','REJECTED'))
     RETURNING id INTO target;
   RETURN jsonb_build_object('imageId',target);
 END IF;
 IF operation<>'CREATE' THEN
   SELECT * INTO package_row FROM public.hajj_package p WHERE p.tenant_id=scope AND p.id=target;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
   SELECT * INTO current_version FROM public.hajj_package_version v WHERE v.tenant_id=scope AND v.package_id=target
     AND v.version=coalesce(requested_version,package_row.active_version,1);
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
   SELECT count(*)::integer INTO used FROM public.hajj_package_hold h WHERE h.tenant_id=scope AND h.package_id=target AND h.expires_at>instant;
 END IF;
 IF operation='IMAGE' THEN
   IF current_version.image_scan_status='APPROVED' AND current_version.image_data IS NOT NULL THEN
     RETURN jsonb_build_object('mime',current_version.image_mime,'data',encode(current_version.image_data,'base64'));
   END IF;
   RETURN NULL;
 END IF;
 IF operation='DETAIL' THEN
   SELECT coalesce(jsonb_agg(r),'[]') INTO entries FROM (
     SELECT line,label,per_person::text,upgrade_label,upgrade_price::text
     FROM public.hajj_package_room WHERE tenant_id=scope AND package_id=target AND version=current_version.version ORDER BY line
   ) r;
   result:=jsonb_build_object('id',target,'year',package_row.season_year,'version',current_version.version,
     'name',current_version.name,'tier',current_version.tier,'duration',current_version.duration,'currency',current_version.currency,
     'capacity',current_version.capacity,'available',greatest(current_version.capacity-used,0),'rooms',entries,
     'hasImage',(current_version.image_scan_status='APPROVED' AND current_version.image_data IS NOT NULL),
     'status',CASE WHEN package_row.closed_at IS NOT NULL THEN 'Closed' WHEN package_row.active_version IS NULL THEN 'Draft'
       WHEN used>=current_version.capacity THEN 'Fully booked' ELSE 'Active' END,
     'travel_from',current_version.travel_from,'travel_to',current_version.travel_to,'shifting',current_version.shifting,
     'itinerary',current_version.itinerary,'makkah',current_version.makkah,'madinah',current_version.madinah,
     'aziziyah',current_version.aziziyah,'inclusions',current_version.inclusions,'exclusions',current_version.exclusions,'terms',current_version.terms,
     'meals',to_jsonb(current_version.meals),
     'canActivate',package_row.active_version IS NULL AND package_row.closed_at IS NULL AND authority.operations_allowed(token,actor.id,feature,'Approve'),
     'canClose',package_row.active_version IS NOT NULL AND package_row.closed_at IS NULL AND authority.operations_allowed(token,actor.id,feature,'Cancel'),
     'canRevise',private_costs AND package_row.active_version IS NOT NULL AND package_row.closed_at IS NULL
       AND authority.operations_allowed(token,actor.id,feature,'Edit Draft') AND authority.operations_allowed(token,actor.id,feature,'Approve'));
   IF private_costs THEN
     result:=result||jsonb_build_object('costPerPerson',current_version.cost_per_person::text,
       'margins',(SELECT coalesce(jsonb_object_agg(r.line::text,(r.per_person-current_version.cost_per_person)::text),'{}') FROM public.hajj_package_room r WHERE (r.tenant_id,r.package_id,r.version)=(scope,target,current_version.version)),'planned',current_version.planned_pilgrims,
       'costs',(SELECT coalesce(jsonb_agg(c),'[]') FROM (SELECT label,basis,quantity::text,unit_cost::text FROM public.hajj_package_cost
         WHERE tenant_id=scope AND package_id=target AND version=current_version.version ORDER BY line) c));
   END IF;
   IF package_row.closed_at IS NULL AND package_row.active_version IS NOT NULL AND current_version.capacity>used AND current_version.travel_to>=today
     AND authority.operations_allowed(token,actor.id,feature,'Submit') AND authority.operations_allowed(token,actor.id,'hajj.cases','Create') THEN
     result:=result||jsonb_build_object('cases',(SELECT coalesce(jsonb_agg(c),'[]') FROM (
       SELECT c.id,p.name FROM public.service_case c JOIN public.service_person p ON (p.tenant_id,p.id)=(c.tenant_id,c.person_id)
       WHERE c.tenant_id=scope AND c.vertical='hajj' AND c.hajj_year=package_row.season_year AND c.milestone='Pre-registered'
         AND NOT EXISTS(SELECT FROM public.hajj_package_hold h WHERE (h.tenant_id,h.case_id)=(c.tenant_id,c.id) AND h.expires_at>instant)
       AND strpos(lower(p.name||' '||c.id::text),lower(coalesce(body->>'caseSearch','')))>0
       ORDER BY p.name,c.id LIMIT 25
     ) c));
   END IF;
   IF authority.operations_allowed(token,actor.id,'hajj.cases','View') THEN
     result:=result||jsonb_build_object('holds',(SELECT coalesce(jsonb_agg(x),'[]') FROM (SELECT h.id,h.case_id,h.version,h.room_label,h.price::text,h.currency,h.expires_at FROM public.hajj_package_hold h WHERE h.tenant_id=scope AND h.package_id=target ORDER BY h.held_at DESC,h.id LIMIT 25) x));
   END IF;
   RETURN result;
 END IF;
 IF operation IN ('CREATE','REVISE') THEN
   IF NOT private_costs THEN RAISE insufficient_privilege; END IF;
   IF operation='REVISE' AND (package_row.closed_at IS NOT NULL OR package_row.active_version IS NULL
       OR current_version.version IS DISTINCT FROM (body->>'version')::integer
       OR NOT authority.operations_allowed(token,actor.id,feature,'Approve')) THEN RAISE unique_violation; END IF;
   selected_year:=CASE WHEN operation='CREATE' THEN (body->>'year')::smallint ELSE package_row.season_year END;
   SELECT * INTO season FROM public.hajj_season WHERE tenant_id=scope AND year=selected_year;
   IF NOT FOUND OR travel_from<season.starts_on OR travel_to>season.ends_on OR cap<coalesce(used,0)
     OR jsonb_array_length(body->'rooms')<1 OR jsonb_array_length(body->'costs')<1
     OR (planned IS NULL AND EXISTS(SELECT FROM jsonb_array_elements(body->'costs') x WHERE x->>'basis'='GROUP'))
     THEN RAISE check_violation; END IF;
   SELECT round(sum((x->>'quantity')::numeric*(x->>'unitCost')::numeric /
     CASE WHEN x->>'basis'='GROUP' THEN planned ELSE 1 END),2)
     INTO calculated_cost FROM jsonb_array_elements(body->'costs') x;
   IF img_action='UPLOAD' THEN
     IF body->>'imageId' IS NOT NULL THEN
       SELECT s.image_data,s.image_mime,s.image_scan_status INTO img_data,img_mime,img_scan
         FROM public.hajj_package_image_staging s
         WHERE s.tenant_id=scope AND s.id=(body->>'imageId')::uuid;
       IF NOT FOUND THEN RAISE check_violation; END IF;
       DELETE FROM public.hajj_package_image_staging s WHERE s.tenant_id=scope AND s.id=(body->>'imageId')::uuid;
     ELSE
       img_data:=decode(body->>'imageBase64','base64');
       img_mime:=body->>'imageMime';
       img_scan:=coalesce(body->>'imageScanStatus','REJECTED');
     END IF;
   ELSIF img_action='KEEP' AND operation='REVISE' THEN
     img_data:=current_version.image_data;
     img_mime:=current_version.image_mime;
     img_scan:=current_version.image_scan_status;
   ELSE
     img_data:=NULL;
     img_mime:=NULL;
     img_scan:='NONE';
   END IF;
   IF operation='CREATE' THEN
     INSERT INTO public.hajj_package(tenant_id,season_year) VALUES(scope,selected_year) RETURNING id INTO target;
     next_version:=1;
     SELECT base_currency INTO currency_code FROM authority.company WHERE id=scope;
   ELSE
     next_version:=current_version.version+1;
     currency_code:=current_version.currency;
   END IF;
   INSERT INTO public.hajj_package_version(tenant_id,package_id,version,name,tier,shifting,travel_from,travel_to,duration,
     capacity,currency,itinerary,makkah,madinah,aziziyah,inclusions,exclusions,terms,planned_pilgrims,cost_per_person,published_at,
     image_data,image_mime,image_scan_status,meals)
     VALUES(scope,target,next_version,body->>'name',body->>'tier',(body->>'shifting')::boolean,travel_from,travel_to,
       (body->>'duration')::int,cap,currency_code,body->>'itinerary',body->>'makkah',body->>'madinah',body->>'aziziyah',
       body->>'inclusions',body->>'exclusions',body->>'terms',planned,calculated_cost,instant,
       img_data,img_mime,img_scan,
       coalesce(ARRAY(SELECT jsonb_array_elements_text(body->'meals')),ARRAY[]::text[]));
   INSERT INTO public.hajj_package_room(tenant_id,package_id,version,line,label,per_person,upgrade_label,upgrade_price)
     SELECT scope,target,next_version,n,x->>'label',(x->>'price')::numeric,x->>'upgradeLabel',(x->>'upgradePrice')::numeric
     FROM jsonb_array_elements(body->'rooms') WITH ORDINALITY AS items(x,n);
   INSERT INTO public.hajj_package_cost(tenant_id,package_id,version,line,label,basis,quantity,unit_cost)
     SELECT scope,target,next_version,n,x->>'label',x->>'basis',(x->>'quantity')::numeric,(x->>'unitCost')::numeric
     FROM jsonb_array_elements(body->'costs') WITH ORDINALITY AS items(x,n);
   UPDATE public.hajj_package SET active_version=next_version WHERE tenant_id=scope AND id=target;
 ELSIF operation='ACTIVATE' THEN
   IF package_row.closed_at IS NOT NULL OR package_row.active_version IS NOT NULL OR current_version.travel_to<today OR current_version.image_scan_status='REJECTED' THEN RAISE check_violation; END IF;
   UPDATE public.hajj_package_version SET published_at=instant WHERE tenant_id=scope AND package_id=target AND version=1;
   UPDATE public.hajj_package SET active_version=1 WHERE tenant_id=scope AND id=target;
 ELSIF operation='CLOSE' THEN
   IF package_row.closed_at IS NOT NULL OR package_row.active_version IS NULL THEN RAISE check_violation; END IF;
   UPDATE public.hajj_package SET closed_at=instant WHERE tenant_id=scope AND id=target;
 ELSIF operation='HOLD' THEN
   IF NOT authority.operations_allowed(token,actor.id,'hajj.cases','Create') THEN RAISE insufficient_privilege; END IF;
   IF package_row.closed_at IS NOT NULL OR package_row.active_version IS NULL OR used>=current_version.capacity OR current_version.travel_to<today
     OR current_version.version IS DISTINCT FROM (body->>'version')::integer
     OR EXISTS(SELECT FROM public.hajj_package_hold h WHERE h.tenant_id=scope AND h.case_id=case_key AND h.expires_at>instant)
     THEN RAISE unique_violation; END IF;
   SELECT * INTO case_row FROM public.service_case c WHERE c.tenant_id=scope AND c.id=case_key AND c.vertical='hajj'
     AND c.hajj_year=package_row.season_year AND c.milestone='Pre-registered';
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
   SELECT * INTO room FROM public.hajj_package_room r WHERE r.tenant_id=scope AND r.package_id=target
     AND r.version=current_version.version AND r.line=(body->>'room')::smallint;
   IF NOT FOUND OR (upgrade AND room.upgrade_price IS NULL) THEN RAISE check_violation; END IF;
   INSERT INTO public.hajj_package_hold(tenant_id,case_id,package_id,version,room_line,room_label,price,upgrade_label,currency,held_at,expires_at)
     VALUES(scope,case_key,target,current_version.version,room.line,room.label,
       room.per_person+CASE WHEN upgrade THEN room.upgrade_price ELSE 0 END,CASE WHEN upgrade THEN room.upgrade_label END,
       current_version.currency,instant,instant+interval '24 hours');
 END IF;
 IF NOT authority.operations_allowed(token,actor.id,feature,action) THEN RAISE insufficient_privilege; END IF;
 INSERT INTO public.operations_audit(tenant_id,actor,action,subject) VALUES(scope,actor.id,'hajj-packages:'||operation,target);
 RETURN jsonb_build_object('id',target);
END $$;

REVOKE ALL ON FUNCTION authority.hajj_packages_command(text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION authority.hajj_packages_command(text,text,jsonb) TO tenant_runtime;

COMMIT;
