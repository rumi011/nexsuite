SET LOCAL search_path=authority,pg_catalog,public;
CREATE UNIQUE INDEX payment_once ON change_request(tenant,(body->>'payment')) WHERE body ? 'payment';
CREATE FUNCTION propose(token text,rid uuid,company_id uuid,expected_version int,why text,payload jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,authority AS $$
DECLARE actor_id uuid;
BEGIN
 SELECT id INTO STRICT actor_id FROM platform_actor WHERE digest=sha256(convert_to(token,'UTF8')) AND capability='maker';
 IF NOT(payload->>'kind'=ANY(ARRAY['renew','suspend','lift','close','cancel','membership','role','scope','exception'])) OR payload->>'kind' IS NULL THEN RAISE EXCEPTION 'unknown change'; END IF;
 INSERT INTO change_request(id,tenant,expected,maker,reason,body) VALUES(rid,company_id,expected_version,actor_id,why,payload) ON CONFLICT(id) DO NOTHING;
 IF NOT EXISTS(SELECT FROM change_request WHERE id=rid AND (tenant,expected,maker,reason,body)=(company_id,expected_version,actor_id,why,payload)) THEN RAISE EXCEPTION 'conflicting replay'; END IF;
END $$;
CREATE FUNCTION approve(token text,rid uuid) RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,authority AS $$
DECLARE q change_request; actor_id uuid; a access_control; grants text[]; snap uuid; old_fact jsonb;
BEGIN
 SELECT id INTO STRICT actor_id FROM platform_actor WHERE digest=sha256(convert_to(token,'UTF8')) AND capability='checker';
 SELECT * INTO STRICT q FROM change_request WHERE id=rid;
 PERFORM pg_advisory_xact_lock(1001,lock_key) FROM access_control WHERE tenant=q.tenant;
 SELECT * INTO STRICT q FROM change_request WHERE id=rid;
 SELECT * INTO STRICT a FROM access_control WHERE tenant=q.tenant;
 IF q.maker=actor_id THEN RAISE EXCEPTION 'self approval'; END IF;
 IF q.checker IS NOT NULL THEN RETURN (SELECT version FROM change_audit WHERE request=rid); END IF;
 IF q.expected<>a.version THEN RAISE EXCEPTION 'stale version'; END IF;
 old_fact=to_jsonb(a);
 CASE q.body->>'kind'
 WHEN 'suspend' THEN UPDATE access_control SET suspended=clock_timestamp() WHERE tenant=q.tenant;
 WHEN 'lift' THEN UPDATE access_control SET suspended=NULL WHERE tenant=q.tenant;
 WHEN 'close' THEN UPDATE access_control SET closed=clock_timestamp() WHERE tenant=q.tenant;
 WHEN 'cancel' THEN UPDATE term SET cancel_at_end=true WHERE tenant=q.tenant AND id=(q.body->>'term')::uuid;
 WHEN 'membership' THEN UPDATE member_policy SET active=(q.body->>'active')::boolean,member_version=member_version+1 WHERE tenant=q.tenant AND actor=(q.body->>'actor')::uuid;
 WHEN 'scope' THEN UPDATE record_scope SET branch=q.body->>'branch' WHERE tenant=q.tenant AND id=(q.body->>'record')::uuid;
 WHEN 'role' THEN
 IF NOT EXISTS(SELECT FROM action_catalog WHERE action=q.body->>'action') THEN RAISE EXCEPTION 'unknown action'; END IF;
 INSERT INTO permission VALUES(q.tenant,q.body->>'principal',q.body->>'action',(q.body->>'allow')::boolean)
 ON CONFLICT(tenant,principal,action) DO UPDATE SET allowed=excluded.allowed;
 UPDATE member_policy SET role_version=role_version+1 WHERE tenant=q.tenant AND (role_name=q.body->>'principal' OR actor::text=q.body->>'principal');
 WHEN 'renew' THEN
 SELECT array_agg(value) INTO grants FROM jsonb_array_elements_text(q.body->'grants');
 IF EXISTS(SELECT FROM unnest(grants) v WHERE
 NOT EXISTS(SELECT FROM action_catalog WHERE v IN(action,split_part(action,'.',1),split_part(action,'.',1)||'.'||split_part(action,'.',2)))
 OR (position('.' in v)>0 AND NOT split_part(v,'.',1)=ANY(grants))
 OR (array_length(string_to_array(v,'.'),1)=3 AND NOT (split_part(v,'.',1)||'.'||split_part(v,'.',2))=ANY(grants)))
 THEN RAISE EXCEPTION 'invalid entitlement dependencies'; END IF;
 snap=gen_random_uuid();
 INSERT INTO snapshot VALUES(q.tenant,snap,grants,(q.body->>'limit')::int);
 INSERT INTO term(tenant,id,contract_id,snapshot_id,starts,ends,grace_end,trial) VALUES(q.tenant,rid,(q.body->>'contract')::uuid,snap,(q.body->>'starts')::timestamptz,(q.body->>'ends')::timestamptz,(q.body->>'grace')::timestamptz,coalesce((q.body->>'trial')::boolean,false));
 WHEN 'exception' THEN
 IF q.body->>'action'<>'finance.payment.settle' THEN RAISE EXCEPTION 'invalid exception'; END IF;
 INSERT INTO exception_grant VALUES(q.tenant,(q.body->>'actor')::uuid,(q.body->>'record')::uuid,q.body->>'action',(q.body->>'starts')::timestamptz,(q.body->>'ends')::timestamptz,q.maker,actor_id);
 END CASE;
 IF NOT FOUND THEN RAISE EXCEPTION 'missing change subject'; END IF;
 UPDATE access_control SET version=version+1 WHERE tenant=q.tenant RETURNING * INTO a;
 UPDATE change_request SET checker=actor_id WHERE id=rid;
 INSERT INTO change_audit VALUES(rid,q.tenant,a.version,old_fact,to_jsonb(a)||jsonb_build_object('change',q.body));
 INSERT INTO change_outbox VALUES(rid,q.tenant,a.version);
 RETURN a.version;
END $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA authority FROM PUBLIC;
GRANT EXECUTE ON FUNCTION current_tenant(),facts(text,uuid),compiled(uuid),lock_write(),read_authority(text,uuid,text,uuid,boolean) TO tenant_runtime;
GRANT EXECUTE ON FUNCTION propose(text,uuid,uuid,int,text,jsonb),approve(text,uuid) TO platform_service;
GRANT SELECT ON change_audit,change_outbox TO platform_service;

CREATE TABLE public.quota_usage(tenant uuid PRIMARY KEY REFERENCES company,used int NOT NULL DEFAULT 0 CHECK(used>=0),reserved int NOT NULL DEFAULT 0 CHECK(reserved>=0));
CREATE TABLE public.reservation(tenant uuid REFERENCES company,id uuid NOT NULL,actor uuid NOT NULL,quantity int NOT NULL CHECK(quantity>0),ends timestamptz NOT NULL,state text NOT NULL CHECK(state IN('reserved','used','released','expired')),PRIMARY KEY(tenant,id));
CREATE INDEX reservation_expiry ON public.reservation(tenant,ends) WHERE state='reserved';
DO $$ DECLARE t text; BEGIN FOREACH t IN ARRAY ARRAY['quota_usage','reservation'] LOOP
 EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('CREATE POLICY scoped ON public.%I TO tenant_runtime USING(tenant=(SELECT authority.current_tenant())) WITH CHECK(tenant=(SELECT authority.current_tenant()))',t);
 END LOOP; END $$;
GRANT SELECT,UPDATE(used,reserved) ON public.quota_usage TO tenant_runtime;
GRANT SELECT,INSERT(tenant,id,actor,quantity,ends,state),UPDATE(state) ON public.reservation TO tenant_runtime;
