-- Installed as migration_role in the disposable PoC database.
CREATE SCHEMA authority;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO tenant_runtime, tenant_worker, outbox_dispatcher;
GRANT USAGE ON SCHEMA authority TO identity_service, platform_service, billing_service, tenant_runtime;

CREATE TABLE authority.company (id uuid PRIMARY KEY);
CREATE TABLE authority.session_grant (
  digest bytea PRIMARY KEY, tenant uuid NOT NULL REFERENCES authority.company,
  active boolean NOT NULL, expires_at timestamptz NOT NULL
);
CREATE TABLE authority.subscription_reference (
  id uuid PRIMARY KEY, tenant uuid NOT NULL REFERENCES authority.company
);
GRANT SELECT ON authority.company TO platform_service;
GRANT SELECT ON authority.subscription_reference TO billing_service;
GRANT SELECT ON authority.session_grant TO identity_service;

CREATE FUNCTION authority.current_tenant() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, authority
AS $$ SELECT tenant FROM authority.session_grant
      WHERE digest = sha256(convert_to(nullif(current_setting('nex.session',true),''),'UTF8'))
        AND active AND expires_at > statement_timestamp()
        AND tenant::text = current_setting('nex.tenant',true) $$;
REVOKE ALL ON FUNCTION authority.current_tenant() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION authority.current_tenant() TO tenant_runtime;

CREATE TABLE public.seat (
 tenant uuid NOT NULL REFERENCES authority.company, id uuid NOT NULL,
 remaining integer NOT NULL CHECK (remaining >= 0), PRIMARY KEY (tenant,id)
);
CREATE TABLE public.booking (
 tenant uuid NOT NULL, id uuid NOT NULL, seat uuid NOT NULL,
 amount numeric(18,2) NOT NULL CHECK(amount > 0), PRIMARY KEY(tenant,id),
 FOREIGN KEY(tenant,seat) REFERENCES public.seat
);
CREATE TABLE public.voucher (
 tenant uuid NOT NULL, id uuid NOT NULL, PRIMARY KEY(tenant,id),
 FOREIGN KEY(tenant,id) REFERENCES public.booking
);
CREATE TABLE public.entry (
 tenant uuid NOT NULL, id uuid NOT NULL, side text NOT NULL CHECK(side IN ('debit','credit')),
 amount numeric(18,2) NOT NULL CHECK(amount > 0), PRIMARY KEY(tenant,id,side),
 FOREIGN KEY(tenant,id) REFERENCES public.voucher
);
CREATE TABLE public.outbox (
 tenant uuid NOT NULL, id uuid NOT NULL, event uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
 kind text NOT NULL DEFAULT 'booking.posted' CHECK(kind='booking.posted'),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','claimed','done')),
 PRIMARY KEY(tenant,id), FOREIGN KEY(tenant,id) REFERENCES public.booking
);
-- Each synthetic booking represents exactly one posting revision, keyed by source UUID.
ALTER TABLE public.booking ADD FOREIGN KEY(tenant,id) REFERENCES public.voucher DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE public.booking ADD FOREIGN KEY(tenant,id) REFERENCES public.outbox DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX dispatch_pending ON public.outbox(event) WHERE state='pending';

CREATE FUNCTION public.check_voucher() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM public.booking b
   JOIN public.entry d ON (d.tenant,d.id)=(b.tenant,b.id) AND d.side='debit'
   JOIN public.entry c ON (c.tenant,c.id)=(b.tenant,b.id) AND c.side='credit'
   WHERE (b.tenant,b.id)=(NEW.tenant,NEW.id) AND d.amount=b.amount AND c.amount=b.amount)
 THEN RAISE EXCEPTION 'incomplete or unbalanced posting' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER voucher_balanced AFTER INSERT ON public.voucher
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_voucher();

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['seat','booking','voucher','entry','outbox'] LOOP
 EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('CREATE POLICY runtime_scope ON public.%I TO tenant_runtime USING (tenant=(SELECT authority.current_tenant())) WITH CHECK (tenant=(SELECT authority.current_tenant()))',t);
 END LOOP;
END $$;
GRANT SELECT ON public.seat,public.booking,public.voucher,public.entry,public.outbox TO tenant_runtime;
GRANT UPDATE(remaining) ON public.seat TO tenant_runtime;
GRANT INSERT(tenant,id,seat,amount) ON public.booking TO tenant_runtime;
GRANT INSERT(tenant,id) ON public.voucher,public.outbox TO tenant_runtime;
GRANT INSERT(tenant,id,side,amount) ON public.entry TO tenant_runtime;

-- Dispatcher sees routing metadata. Only a pending row can become claimed.
GRANT SELECT(tenant,event,kind,state), UPDATE(state) ON public.outbox TO outbox_dispatcher;
CREATE POLICY dispatcher_read ON public.outbox FOR SELECT TO outbox_dispatcher USING(state IN ('pending','claimed'));
CREATE POLICY dispatcher_claim ON public.outbox FOR UPDATE TO outbox_dispatcher
 USING(state='pending') WITH CHECK(state='claimed');
GRANT SELECT(tenant,event,kind,state), UPDATE(state) ON public.outbox TO tenant_worker;
CREATE POLICY worker_read ON public.outbox FOR SELECT TO tenant_worker
 USING(tenant::text = current_setting('nex.tenant',true) AND event::text = current_setting('nex.event',true) AND state IN ('claimed','done'));
CREATE POLICY worker_finish ON public.outbox FOR UPDATE TO tenant_worker
 USING(state='claimed' AND tenant::text=current_setting('nex.tenant',true) AND event::text=current_setting('nex.event',true))
 WITH CHECK(state='done' AND tenant::text=current_setting('nex.tenant',true) AND event::text=current_setting('nex.event',true));
