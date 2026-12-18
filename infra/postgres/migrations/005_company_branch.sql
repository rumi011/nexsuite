BEGIN;
ALTER TABLE authority.company
  ADD COLUMN company_code varchar(20) UNIQUE,
  ADD COLUMN legal_name varchar(150),
  ADD COLUMN owner_name varchar(150),
  ADD COLUMN owner_phone varchar(20),
  ADD COLUMN owner_email varchar(254),
  ADD COLUMN billing_address varchar(300),
  ADD COLUMN billing_country char(2),
  ADD COLUMN initial_admin_email varchar(254),
  ADD COLUMN trade_license varchar(60),
  ADD COLUMN onboarding_date date,
  ADD COLUMN requested_verticals text[];
ALTER TABLE authority.company ADD CHECK (
  requested_verticals IS NULL OR
  (cardinality(requested_verticals) BETWEEN 1 AND 5 AND requested_verticals <@ ARRAY['HAJJ','UMRAH','TOUR','EDUCATION','STANDALONE']::text[])
);
ALTER TABLE authority.company ADD CHECK (
  company_code IS NULL OR (
    company_code ~ '^[a-z0-9][a-z0-9-]{1,18}[a-z0-9]$'
    AND char_length(name) BETWEEN 1 AND 120
    AND coalesce(length(trim(legal_name)),0)>0
    AND coalesce(length(trim(owner_name)),0)>0
    AND coalesce(length(trim(owner_phone)),0)>0
    AND coalesce(owner_email,'') LIKE '%@%.%'
    AND coalesce(initial_admin_email,'') LIKE '%@%.%'
    AND coalesce(length(trim(billing_address)),0)>0
    AND coalesce(billing_country::text,'') ~ '^[A-Z]{2}$'
    AND onboarding_date IS NOT NULL AND requested_verticals IS NOT NULL
  )
);
CREATE TABLE public.branch (
  tenant_id uuid NOT NULL REFERENCES authority.company(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  code varchar(20) NOT NULL CHECK (length(trim(code))>0),
  name varchar(100) NOT NULL CHECK (length(trim(name))>0),
  address varchar(300) NOT NULL CHECK (length(trim(address))>0),
  active boolean NOT NULL DEFAULT true,
  manager_user_id uuid,
  PRIMARY KEY(tenant_id,id),
  FOREIGN KEY(tenant_id,manager_user_id) REFERENCES identity.membership(tenant_id,user_id)
);
CREATE UNIQUE INDEX branch_code_per_company ON public.branch(tenant_id,lower(code));
CREATE UNIQUE INDEX branch_name_per_company ON public.branch(tenant_id,lower(name));
ALTER TABLE public.branch ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.branch FORCE ROW LEVEL SECURITY;

CREATE FUNCTION authority.verify_onboarding_admin(token_digest bytea) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT p.id FROM identity.session s
 JOIN identity.credential cr ON cr.id=s.credential_id
 JOIN authority.platform_user p ON p.id=cr.platform_user_id
 WHERE s.digest=token_digest AND s.realm='platform' AND p.status='ACTIVE' AND p.role='SUPER_ADMIN'
 AND s.revoked_at IS NULL AND s.mfa_verified_at IS NOT NULL
 AND least(s.idle_expires_at,s.absolute_expires_at)>statement_timestamp()
$$;
REVOKE ALL ON FUNCTION authority.verify_onboarding_admin(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION authority.verify_onboarding_admin(bytea) TO platform_service;
REVOKE SELECT, INSERT, UPDATE ON authority.company FROM platform_service;
GRANT SELECT(id,slug,name,status,base_currency,timezone,date_format,fiscal_year_start_month,created_at,updated_at) ON authority.company TO platform_service;
REVOKE UPDATE(status,name,base_currency,timezone,date_format,fiscal_year_start_month,updated_at) ON authority.company FROM platform_service;

CREATE TABLE authority.company_registry_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES authority.company(id),
  actor_id uuid NOT NULL REFERENCES authority.platform_user(id),
  action text NOT NULL CHECK(action IN ('register','configure')),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION authority.company_registry(token_digest bytea, phrase text, lifecycle text, page_index integer)
RETURNS TABLE(id uuid, code text, display_name text, state text, currency text, timezone text, date_format text, fiscal_month integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF authority.verify_onboarding_admin(token_digest) IS NULL THEN RAISE insufficient_privilege; END IF;
 IF length(phrase)>120 OR page_index<0 OR page_index>1000 THEN RAISE invalid_parameter_value; END IF;
 RETURN QUERY SELECT c.id,coalesce(c.company_code,c.slug)::text,c.name,c.status,c.base_currency::text,c.timezone,c.date_format,c.fiscal_year_start_month::integer
 FROM authority.company c WHERE (lifecycle='' OR c.status=lifecycle)
 AND (strpos(lower(c.name),lower(phrase))>0 OR strpos(lower(coalesce(c.company_code,c.slug)),lower(phrase))>0)
 ORDER BY lower(c.name),c.id LIMIT 21 OFFSET page_index*20;
END $$;
CREATE FUNCTION authority.save_pending_company(token_digest bytea, target_company uuid, details jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=authority.verify_onboarding_admin(token_digest); saved uuid;
BEGIN
 IF actor IS NULL THEN RAISE insufficient_privilege; END IF;
 IF target_company IS NULL THEN
   INSERT INTO authority.company(slug,company_code,name,legal_name,owner_name,owner_phone,owner_email,billing_address,billing_country,initial_admin_email,trade_license,onboarding_date,requested_verticals,base_currency,timezone,date_format,fiscal_year_start_month)
   VALUES(details->>'slug',details->>'code',details->>'name',details->>'legal',details->>'owner',details->>'phone',details->>'email',details->>'address',details->>'country',
   details->>'adminEmail',details->>'tradeLicense',(clock_timestamp() AT TIME ZONE (details->>'timezone'))::date,
   ARRAY(SELECT jsonb_array_elements_text(details->'verticals')),details->>'currency',details->>'timezone',details->>'dateFormat',(details->>'fiscalMonth')::integer)
   RETURNING id INTO saved;
 ELSE
   UPDATE authority.company SET base_currency=details->>'currency',timezone=details->>'timezone',date_format=details->>'dateFormat',
     fiscal_year_start_month=(details->>'fiscalMonth')::integer,updated_at=clock_timestamp()
   WHERE id=target_company AND status='PENDING' RETURNING id INTO saved;
 END IF;
 IF saved IS NULL THEN RAISE insufficient_privilege; END IF;
 INSERT INTO authority.company_registry_audit(company_id,actor_id,action) VALUES(saved,actor,CASE WHEN target_company IS NULL THEN 'register' ELSE 'configure' END);
 RETURN saved;
END $$;
REVOKE ALL ON FUNCTION authority.company_registry(bytea,text,text,integer),authority.save_pending_company(bytea,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION authority.company_registry(bytea,text,text,integer),authority.save_pending_company(bytea,uuid,jsonb) TO platform_service;
COMMIT;
