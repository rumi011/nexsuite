-- In the 00B PoC DB, as migration_role. btree_gist is provisioned by bootstrap.
SET LOCAL search_path=authority,pg_catalog,public;
CREATE TABLE access_control (
 tenant uuid PRIMARY KEY REFERENCES company, lock_key int GENERATED ALWAYS AS IDENTITY UNIQUE,
 version int NOT NULL DEFAULT 1, suspended timestamptz, closed timestamptz
);
CREATE TABLE contract (
 tenant uuid REFERENCES company, id uuid NOT NULL, plan_version text NOT NULL,
 perpetual boolean NOT NULL, hosting_required boolean NOT NULL, hosting_end timestamptz,
 maintenance_end timestamptz, cancel_no_grace boolean NOT NULL, PRIMARY KEY(tenant,id), CHECK(NOT hosting_required OR hosting_end IS NOT NULL)
);
CREATE TABLE snapshot (
 tenant uuid REFERENCES company, id uuid NOT NULL, grants text[] NOT NULL, seat_limit int NOT NULL CHECK(seat_limit>=0),
 PRIMARY KEY(tenant,id)
);
CREATE TABLE term (
 tenant uuid, id uuid NOT NULL, contract_id uuid NOT NULL, snapshot_id uuid NOT NULL,
 starts timestamptz NOT NULL, ends timestamptz, grace_end timestamptz, trial boolean NOT NULL DEFAULT false,
 cancel_at_end boolean NOT NULL DEFAULT false, PRIMARY KEY(tenant,id), UNIQUE(tenant,snapshot_id),
 FOREIGN KEY(tenant,contract_id) REFERENCES contract, FOREIGN KEY(tenant,snapshot_id) REFERENCES snapshot,
 CHECK(ends IS NULL OR starts<ends), CHECK(grace_end IS NULL OR grace_end>=ends AND ends IS NOT NULL),
 EXCLUDE USING gist (tenant WITH =, tstzrange(starts,ends,'[)') WITH &&)
);
CREATE FUNCTION validate_term() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,authority AS $$
BEGIN
 IF NEW.ends IS NULL AND NOT EXISTS(SELECT FROM contract WHERE tenant=NEW.tenant AND id=NEW.contract_id AND perpetual)
 THEN RAISE EXCEPTION 'perpetual right required'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER term_right BEFORE INSERT ON term FOR EACH ROW EXECUTE FUNCTION validate_term();

CREATE TABLE member_policy (
 tenant uuid REFERENCES company, actor uuid NOT NULL, session_digest bytea NOT NULL UNIQUE REFERENCES session_grant,
 role_name text NOT NULL, role_version int NOT NULL DEFAULT 1, member_version int NOT NULL DEFAULT 1,
 active boolean NOT NULL DEFAULT true, owner_access boolean NOT NULL DEFAULT false,
 branch text NOT NULL, fields text[] NOT NULL, PRIMARY KEY(tenant,actor)
);
CREATE TABLE permission (
 tenant uuid REFERENCES company, principal text NOT NULL, action text NOT NULL, allowed boolean NOT NULL,
 PRIMARY KEY(tenant,principal,action)
);
CREATE TABLE action_catalog(action text PRIMARY KEY, operation text NOT NULL);
INSERT INTO action_catalog VALUES ('travel.booking.read','READ'),('travel.booking.post','WRITE'),
 ('travel.booking.export','EXPORT'),('team.seat.reserve','WRITE'),('finance.payment.settle','SETTLE');
CREATE TABLE record_scope(tenant uuid REFERENCES company,id uuid NOT NULL,branch text NOT NULL,historical boolean NOT NULL,PRIMARY KEY(tenant,id));
CREATE TABLE exception_grant(tenant uuid,actor uuid,record uuid,action text REFERENCES action_catalog,
 starts timestamptz NOT NULL,ends timestamptz NOT NULL,maker uuid NOT NULL,checker uuid NOT NULL,
 PRIMARY KEY(tenant,actor,record,action), FOREIGN KEY(tenant,actor) REFERENCES member_policy,
 FOREIGN KEY(tenant,record) REFERENCES record_scope,CHECK(starts<ends AND maker<>checker));
CREATE TABLE platform_actor(digest bytea PRIMARY KEY,id uuid NOT NULL UNIQUE,capability text CHECK(capability IN ('maker','checker')));
CREATE TABLE change_request(id uuid PRIMARY KEY,tenant uuid REFERENCES company,expected int NOT NULL,
 maker uuid NOT NULL REFERENCES platform_actor(id),reason text NOT NULL CHECK(length(trim(reason))>0),
 body jsonb NOT NULL,checker uuid REFERENCES platform_actor(id),CHECK(maker<>checker));
CREATE TABLE change_audit(request uuid PRIMARY KEY REFERENCES change_request,tenant uuid NOT NULL,version int NOT NULL,prior jsonb NOT NULL,applied jsonb NOT NULL);
CREATE TABLE change_outbox(request uuid PRIMARY KEY REFERENCES change_request,tenant uuid NOT NULL,version int NOT NULL,UNIQUE(tenant,version));
CREATE FUNCTION license_state(at_time timestamptz,closing timestamptz,suspending timestamptz,
 term_start timestamptz,term_end timestamptz,grace timestamptz,cancelled boolean,trial boolean,
 host_end timestamptz,has_future boolean) RETURNS text LANGUAGE sql IMMUTABLE AS $$
 SELECT CASE WHEN at_time>=closing THEN 'CLOSED' WHEN at_time>=suspending THEN 'SUSPENDED'
 WHEN term_start IS NULL OR at_time<term_start THEN CASE WHEN has_future THEN 'SCHEDULED' ELSE 'PENDING' END
 WHEN at_time>=host_end THEN 'EXPIRED'
 WHEN term_end IS NULL OR at_time<term_end THEN CASE WHEN trial THEN 'TRIAL' ELSE 'ACTIVE' END
 WHEN NOT cancelled AND at_time<grace THEN 'GRACE' ELSE 'EXPIRED' END $$;
-- Both current-term and next-transition lookups use this ordered tenant index.
CREATE INDEX term_tenant_starts ON term(tenant,starts);
CREATE FUNCTION facts(action_code text,record_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,authority AS $$
BEGIN
 RETURN (WITH instant AS MATERIALIZED (SELECT clock_timestamp() AS n)
 SELECT jsonb_build_object('tenant',a.tenant,'actor',m.actor,'active',m.active,'owner',m.owner_access,
 'state',license_state(n,a.closed,a.suspended,t.starts,t.ends,t.grace_end,t.cancel_at_end AND c.cancel_no_grace,t.trial,
 CASE WHEN c.hosting_required THEN c.hosting_end END,f.starts IS NOT NULL),
 'licensed', k.action=ANY(s.grants) AND split_part(k.action,'.',1)=ANY(s.grants) AND (split_part(k.action,'.',1)||'.'||split_part(k.action,'.',2))=ANY(s.grants), 'snapshot',t.snapshot_id,'limit',s.seat_limit,'version',a.version,'roleVersion',m.role_version,
 'memberVersion',m.member_version,'branch',m.branch,'fields',m.fields,'recordBranch',r.branch,
 'historical',r.historical,'operation',k.operation,'exception',coalesce(n>=e.starts AND n<e.ends,false),
 'deadline',floor(extract(epoch FROM least(n+interval '30 seconds',g.expires_at,f.starts,
 CASE WHEN t.ends>n THEN t.ends END, CASE WHEN t.grace_end>n THEN t.grace_end END,
 CASE WHEN c.hosting_required AND c.hosting_end>n THEN c.hosting_end END,
 CASE WHEN a.closed>n THEN a.closed END,CASE WHEN a.suspended>n THEN a.suspended END,
 CASE WHEN e.starts>n THEN e.starts END,CASE WHEN e.ends>n THEN e.ends END))*1000))
 FROM instant JOIN access_control a ON a.tenant=(SELECT current_tenant())
 JOIN member_policy m ON m.tenant=a.tenant AND m.session_digest=sha256(convert_to(current_setting('nex.session',true),'UTF8'))
 JOIN session_grant g ON g.digest=m.session_digest AND g.active AND n<g.expires_at
 LEFT JOIN LATERAL(SELECT * FROM term WHERE tenant=a.tenant AND starts<=n ORDER BY starts DESC LIMIT 1)t ON true
 LEFT JOIN LATERAL(SELECT starts FROM term WHERE tenant=a.tenant AND starts>n ORDER BY starts LIMIT 1)f ON true
 LEFT JOIN contract c ON (c.tenant,c.id)=(t.tenant,t.contract_id)
 LEFT JOIN snapshot s ON (s.tenant,s.id)=(t.tenant,t.snapshot_id)
 LEFT JOIN record_scope r ON r.tenant=a.tenant AND r.id=record_id
 LEFT JOIN action_catalog k ON k.action=action_code
 LEFT JOIN exception_grant e ON (e.tenant,e.actor,e.record,e.action)=(a.tenant,m.actor,record_id,action_code)
);
END $$;
CREATE FUNCTION compiled(snapshot_key uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,authority AS $$
 SELECT coalesce(jsonb_agg(k.action ORDER BY k.action),'[]'::jsonb)
 FROM member_policy m JOIN snapshot s ON s.tenant=m.tenant AND s.id=snapshot_key
 JOIN action_catalog k ON k.action=ANY(s.grants) AND split_part(k.action,'.',1)=ANY(s.grants)
 AND (split_part(k.action,'.',1)||'.'||split_part(k.action,'.',2))=ANY(s.grants)
 WHERE m.tenant=current_tenant() AND m.session_digest=sha256(convert_to(current_setting('nex.session',true),'UTF8')) AND m.active
 AND EXISTS(SELECT FROM permission p WHERE p.tenant=m.tenant AND p.principal IN(m.role_name,m.actor::text) AND p.action=k.action AND p.allowed)
 AND NOT EXISTS(SELECT FROM permission p WHERE p.tenant=m.tenant AND p.principal IN(m.role_name,m.actor::text) AND p.action=k.action AND NOT p.allowed)
 $$;
CREATE FUNCTION lock_write() RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,authority AS $$
 SELECT pg_advisory_xact_lock_shared(1001,lock_key) FROM access_control WHERE tenant=current_tenant()
 $$;

-- Read-only guard entry point. Both settings are restored at function exit.
CREATE FUNCTION read_authority(session_token text, company_id uuid, action_code text, record_id uuid, compile_grants boolean)
RETURNS TABLE(f jsonb, grants jsonb)
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET lock_timeout='2s'
SET search_path=pg_catalog,authority AS $$
DECLARE previous_session text := current_setting('nex.session',true);
        previous_tenant text := current_setting('nex.tenant',true);
BEGIN
 PERFORM set_config('nex.session',session_token,true),set_config('nex.tenant',company_id::text,true);
 -- Serialize compilation with versioned policy changes, then read fresh facts.
 -- Redis I/O takes place after this implicit transaction has ended.
 IF compile_grants THEN PERFORM authority.lock_write(); END IF;
 RETURN QUERY WITH live AS MATERIALIZED (SELECT authority.facts(action_code,record_id) AS value)
 SELECT value, CASE WHEN compile_grants AND value IS NOT NULL
                    THEN authority.compiled((value->>'snapshot')::uuid) END FROM live;
 PERFORM set_config('nex.session',coalesce(previous_session,''),true),set_config('nex.tenant',coalesce(previous_tenant,''),true);
END $$;
