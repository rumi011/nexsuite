-- Installed as migration_role in the disposable PoC database after 00B and 00C.
SET LOCAL search_path = public, authority, pg_catalog;

-- 1. Durable outbox extensions for retry, stale claim recovery, dead-letter, and idempotent worker receipts
ALTER TABLE public.outbox DROP CONSTRAINT outbox_state_check;
ALTER TABLE public.outbox
  ADD COLUMN attempts int NOT NULL DEFAULT 0,
  ADD COLUMN next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ADD COLUMN claimed_at timestamptz,
  ADD COLUMN completed_at timestamptz,
  ADD COLUMN last_error text,
  ADD COLUMN version bigint NOT NULL DEFAULT 1,
  ADD CONSTRAINT outbox_state_check CHECK (state IN ('pending', 'claimed', 'done', 'dead'));

DROP POLICY dispatcher_read ON public.outbox;
DROP POLICY dispatcher_claim ON public.outbox;
CREATE POLICY dispatcher_read ON public.outbox
  FOR SELECT TO outbox_dispatcher
  USING (state IN ('pending', 'claimed', 'dead'));
CREATE POLICY dispatcher_claim ON public.outbox
  FOR UPDATE TO outbox_dispatcher
  USING (
    (state = 'pending' AND next_attempt_at <= clock_timestamp())
    OR (state = 'claimed' AND claimed_at < clock_timestamp() - interval '5 seconds')
  )
  WITH CHECK (state IN ('pending', 'claimed', 'dead'));

REVOKE UPDATE ON public.outbox FROM outbox_dispatcher;
GRANT SELECT(tenant, event, kind, state, attempts, next_attempt_at, claimed_at, version),
  UPDATE(state, attempts, next_attempt_at, claimed_at, last_error) ON public.outbox TO outbox_dispatcher;

DROP POLICY worker_read ON public.outbox;
CREATE POLICY worker_read ON public.outbox FOR SELECT TO tenant_worker
  USING (
    tenant::text = current_setting('nex.tenant', true)
    AND event::text = current_setting('nex.event', true)
    AND state IN ('pending', 'claimed', 'done', 'dead')
  );

DROP POLICY worker_finish ON public.outbox;
CREATE POLICY worker_finish ON public.outbox
  FOR UPDATE TO tenant_worker
  USING (
    state = 'claimed'
    AND tenant::text = current_setting('nex.tenant', true)
    AND event::text = current_setting('nex.event', true)
  )
  WITH CHECK (
    state IN ('done', 'pending', 'dead')
    AND tenant::text = current_setting('nex.tenant', true)
    AND event::text = current_setting('nex.event', true)
  );
REVOKE UPDATE ON public.outbox FROM tenant_worker;
GRANT UPDATE(state, attempts, next_attempt_at, completed_at, last_error) ON public.outbox TO tenant_worker;

CREATE TABLE public.worker_receipt (
  tenant uuid NOT NULL,
  event uuid NOT NULL REFERENCES public.outbox(event),
  actor uuid,
  processed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant, event)
);
ALTER TABLE public.worker_receipt ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.worker_receipt FORCE ROW LEVEL SECURITY;
CREATE POLICY worker_receipt_worker ON public.worker_receipt
  TO tenant_worker
  USING (tenant::text = current_setting('nex.tenant', true) AND event::text = current_setting('nex.event', true))
  WITH CHECK (tenant::text = current_setting('nex.tenant', true) AND event::text = current_setting('nex.event', true));
CREATE POLICY worker_receipt_runtime ON public.worker_receipt
  FOR SELECT TO tenant_runtime
  USING (tenant = (SELECT authority.current_tenant()));
GRANT SELECT, INSERT ON public.worker_receipt TO tenant_worker;
GRANT SELECT ON public.worker_receipt TO tenant_runtime;

-- Live worker authorization recheck at execution/delivery time (no PII returned)
CREATE FUNCTION authority.worker_authorized(
  tenant_id uuid,
  actor_id uuid,
  action_code text,
  record_id uuid
) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, authority AS $$
  WITH instant AS MATERIALIZED (SELECT clock_timestamp() AS n),
  ctx AS (
    SELECT
      a.tenant,
      a.version,
      m.actor,
      m.active AS member_active,
      m.owner_access,
      m.branch AS member_branch,
      r.branch AS record_branch,
      r.historical,
      k.operation,
      authority.license_state(
        n, a.closed, a.suspended, t.starts, t.ends, t.grace_end,
        t.cancel_at_end AND c.cancel_no_grace, t.trial,
        CASE WHEN c.hosting_required THEN c.hosting_end END,
        f.starts IS NOT NULL
      ) AS state,
      (
        k.action = ANY(s.grants)
        AND split_part(k.action, '.', 1) = ANY(s.grants)
        AND (split_part(k.action, '.', 1) || '.' || split_part(k.action, '.', 2)) = ANY(s.grants)
      ) AS licensed,
      EXISTS(
        SELECT 1 FROM authority.permission p
        WHERE p.tenant = m.tenant AND p.principal IN (m.role_name, m.actor::text)
          AND p.action = k.action AND p.allowed
      ) AND NOT EXISTS(
        SELECT 1 FROM authority.permission p
        WHERE p.tenant = m.tenant AND p.principal IN (m.role_name, m.actor::text)
          AND p.action = k.action AND NOT p.allowed
      ) AS role_allowed,
      coalesce(n >= e.starts AND n < e.ends, false) AS has_exception
    FROM instant
    JOIN authority.access_control a ON a.tenant = tenant_id
    LEFT JOIN authority.member_policy m ON m.tenant = a.tenant AND m.actor = actor_id
    LEFT JOIN LATERAL (SELECT * FROM authority.term WHERE tenant = a.tenant AND starts <= n ORDER BY starts DESC LIMIT 1) t ON true
    LEFT JOIN LATERAL (SELECT starts FROM authority.term WHERE tenant = a.tenant AND starts > n ORDER BY starts LIMIT 1) f ON true
    LEFT JOIN authority.contract c ON (c.tenant, c.id) = (t.tenant, t.contract_id)
    LEFT JOIN authority.snapshot s ON (s.tenant, s.id) = (t.tenant, t.snapshot_id)
    LEFT JOIN authority.record_scope r ON r.tenant = a.tenant AND r.id = record_id
    LEFT JOIN authority.action_catalog k ON k.action = action_code
    LEFT JOIN authority.exception_grant e ON (e.tenant, e.actor, e.record, e.action) = (a.tenant, actor_id, record_id, action_code)
  )
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM ctx) THEN jsonb_build_object('authorized', false, 'code', 'ACTION_FORBIDDEN')
    ELSE (
      SELECT jsonb_build_object(
        'authorized', (
          member_active IS TRUE
          AND state IN ('ACTIVE', 'TRIAL', 'GRACE', 'EXPIRED')
          AND state NOT IN ('CLOSED', 'SUSPENDED')
          AND licensed IS TRUE
          AND role_allowed IS TRUE
          AND operation IS NOT NULL
          AND record_branch = member_branch
          AND (
            state IN ('ACTIVE', 'TRIAL')
            OR (state = 'GRACE' AND (operation IN ('READ', 'EXPORT') OR (operation = 'SETTLE' AND has_exception)))
            OR (state = 'EXPIRED' AND owner_access IS TRUE AND historical IS TRUE AND operation IN ('READ', 'EXPORT'))
          )
        ),
        'code', CASE
          WHEN state IN ('CLOSED', 'SUSPENDED') THEN 'LICENSE_' || state
          WHEN member_active IS NOT TRUE OR role_allowed IS NOT TRUE OR operation IS NULL OR record_branch IS DISTINCT FROM member_branch THEN 'ACTION_FORBIDDEN'
          WHEN licensed IS NOT TRUE THEN 'FEATURE_NOT_LICENSED'
          WHEN state = 'GRACE' AND NOT (operation IN ('READ', 'EXPORT') OR (operation = 'SETTLE' AND has_exception)) THEN 'LICENSE_GRACE_READ_ONLY'
          WHEN state = 'EXPIRED' AND NOT (owner_access IS TRUE AND historical IS TRUE AND operation IN ('READ', 'EXPORT')) THEN 'LICENSE_EXPIRED'
          WHEN state NOT IN ('ACTIVE', 'TRIAL', 'GRACE', 'EXPIRED') THEN 'FEATURE_NOT_LICENSED'
          ELSE 'OK'
        END,
        'state', state,
        'version', version
      ) FROM ctx
    )
  END;
$$;
REVOKE ALL ON FUNCTION authority.worker_authorized(uuid, uuid, text, uuid) FROM PUBLIC;
GRANT USAGE ON SCHEMA authority TO tenant_worker;
GRANT EXECUTE ON FUNCTION authority.worker_authorized(uuid, uuid, text, uuid) TO tenant_worker;

-- 2. Encrypted identity records (AES-256-GCM + tenant-scoped HMAC-SHA-256 blind index)
CREATE TABLE public.identity_record (
  tenant uuid NOT NULL REFERENCES authority.company,
  id uuid NOT NULL,
  doc_type text NOT NULL CHECK (doc_type IN ('passport', 'nid')),
  issuing_country text NOT NULL DEFAULT '',
  ciphertext bytea NOT NULL,
  nonce bytea NOT NULL CHECK (octet_length(nonce) = 12),
  auth_tag bytea NOT NULL CHECK (octet_length(auth_tag) = 16),
  key_version int NOT NULL CHECK (key_version >= 1),
  wrapped_dek bytea NOT NULL,
  blind_index bytea NOT NULL CHECK (octet_length(blind_index) = 32),
  index_version int NOT NULL DEFAULT 1 CHECK (index_version >= 1),
  PRIMARY KEY (tenant, id),
  UNIQUE (tenant, doc_type, issuing_country, blind_index, index_version)
);
ALTER TABLE public.identity_record ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.identity_record FORCE ROW LEVEL SECURITY;
CREATE POLICY identity_runtime_scope ON public.identity_record
  TO tenant_runtime
  USING (tenant = (SELECT authority.current_tenant()))
  WITH CHECK (tenant = (SELECT authority.current_tenant()));
GRANT SELECT, INSERT, UPDATE(ciphertext, nonce, auth_tag, key_version, wrapped_dek, blind_index, index_version)
  ON public.identity_record TO tenant_runtime;

-- 3. Private object store metadata (tenant-prefixed keys)
CREATE TABLE public.private_object (
  tenant uuid NOT NULL REFERENCES authority.company,
  id uuid NOT NULL,
  object_key text NOT NULL CHECK (object_key LIKE 'tenants/' || tenant::text || '/%'),
  content_type text NOT NULL,
  byte_size int NOT NULL CHECK (byte_size > 0),
  sha256 text NOT NULL,
  uploaded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant, id),
  UNIQUE (tenant, object_key)
);
ALTER TABLE public.private_object ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.private_object FORCE ROW LEVEL SECURITY;
CREATE POLICY private_object_scope ON public.private_object
  TO tenant_runtime
  USING (tenant = (SELECT authority.current_tenant()))
  WITH CHECK (tenant = (SELECT authority.current_tenant()));
GRANT SELECT, INSERT ON public.private_object TO tenant_runtime;

-- 4. Custom domain & white-label branding registry
CREATE TABLE authority.tenant_domain (
  host text PRIMARY KEY,
  tenant uuid NOT NULL REFERENCES authority.company,
  verified boolean NOT NULL DEFAULT false,
  tls_active boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT false
);
CREATE TABLE authority.tenant_branding (
  tenant uuid PRIMARY KEY REFERENCES authority.company,
  display_name text NOT NULL,
  primary_color text NOT NULL CHECK (primary_color ~ '^#[0-9a-fA-F]{6}$'),
  white_label_enabled boolean NOT NULL DEFAULT false,
  show_nexsuite_credit boolean NOT NULL DEFAULT true
);
CREATE FUNCTION authority.resolve_host(host_name text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, authority AS $$
  SELECT jsonb_build_object(
    'tenant', d.tenant,
    'host', d.host,
    'displayName', CASE WHEN b.white_label_enabled THEN b.display_name ELSE 'NexSuite' END,
    'primaryColor', CASE WHEN b.white_label_enabled THEN b.primary_color ELSE '#0F172A' END,
    'showNexsuiteCredit', CASE WHEN b.white_label_enabled THEN b.show_nexsuite_credit ELSE true END
  )
  FROM authority.tenant_domain d
  LEFT JOIN authority.tenant_branding b ON b.tenant = d.tenant
  WHERE d.host = lower(trim(host_name))
    AND d.verified AND d.tls_active AND d.active
$$;
REVOKE ALL ON FUNCTION authority.resolve_host(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION authority.resolve_host(text) TO tenant_runtime, platform_service;
