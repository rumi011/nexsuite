-- Checkpoint 01A: Platform & Tenant Foundation Migration
-- Executed as migration_role (non-superuser owner of application schemas).

CREATE SCHEMA IF NOT EXISTS authority;

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO tenant_runtime, tenant_worker, outbox_dispatcher;
GRANT USAGE ON SCHEMA authority TO identity_service, platform_service, billing_service, tenant_runtime, tenant_worker;

-- Platform-realm users (strictly separate from tenant business users)
CREATE TABLE IF NOT EXISTS authority.platform_user (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED', 'DISABLED')),
  mfa_enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Tenant / Company identity & lifecycle
CREATE TABLE IF NOT EXISTS authority.company (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$'),
  name text NOT NULL CHECK (length(trim(name)) > 0),
  status text NOT NULL DEFAULT 'PENDING' CHECK (
    status IN ('PENDING', 'TRIAL', 'ACTIVE', 'GRACE', 'EXPIRED', 'SUSPENDED', 'CLOSED')
  ),
  base_currency char(3) NOT NULL DEFAULT 'USD' CHECK (base_currency ~ '^[A-Z]{3}$'),
  timezone text NOT NULL DEFAULT 'Asia/Dhaka',
  date_format text NOT NULL DEFAULT 'DD-MM-YYYY' CHECK (date_format IN ('DD-MM-YYYY', 'YYYY-MM-DD', 'MM-DD-YYYY')),
  fiscal_year_start_month smallint NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Active session grants (opaque SHA-256 digest only)
CREATE TABLE IF NOT EXISTS authority.session_grant (
  digest bytea PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES authority.company(id),
  active boolean NOT NULL DEFAULT true,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_session_grant_tenant ON authority.session_grant(tenant_id) WHERE active;

GRANT SELECT ON authority.platform_user TO platform_service;
GRANT SELECT, INSERT, UPDATE(status, name, base_currency, timezone, date_format, fiscal_year_start_month, updated_at)
  ON authority.company TO platform_service;
GRANT SELECT, INSERT, UPDATE(active, expires_at) ON authority.session_grant TO identity_service;

CREATE OR REPLACE FUNCTION authority.current_tenant() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, authority AS $$
  SELECT tenant_id
  FROM authority.session_grant
  WHERE digest = sha256(convert_to(nullif(current_setting('nex.session', true), ''), 'UTF8'))
    AND active
    AND expires_at > statement_timestamp()
    AND tenant_id::text = current_setting('nex.tenant', true)
$$;
REVOKE ALL ON FUNCTION authority.current_tenant() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION authority.current_tenant() TO tenant_runtime;

-- Tenant-owned configuration table (RLS enforced)
CREATE TABLE IF NOT EXISTS public.tenant_config (
  tenant_id uuid PRIMARY KEY REFERENCES authority.company(id),
  base_currency char(3) NOT NULL DEFAULT 'USD' CHECK (base_currency ~ '^[A-Z]{3}$'),
  timezone text NOT NULL DEFAULT 'Asia/Dhaka',
  date_format text NOT NULL DEFAULT 'DD-MM-YYYY' CHECK (date_format IN ('DD-MM-YYYY', 'YYYY-MM-DD', 'MM-DD-YYYY')),
  monetary_precision smallint NOT NULL DEFAULT 2 CHECK (monetary_precision BETWEEN 0 AND 4),
  rounding_mode text NOT NULL DEFAULT 'HALF_UP' CHECK (rounding_mode = 'HALF_UP'),
  fiscal_year_start_month smallint NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE public.tenant_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_config FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_config_scope ON public.tenant_config;
CREATE POLICY tenant_config_scope ON public.tenant_config
  TO tenant_runtime
  USING (tenant_id = (SELECT authority.current_tenant()))
  WITH CHECK (tenant_id = (SELECT authority.current_tenant()));

GRANT SELECT, INSERT, UPDATE(base_currency, timezone, date_format, monetary_precision, rounding_mode, fiscal_year_start_month, updated_at)
  ON public.tenant_config TO tenant_runtime;
