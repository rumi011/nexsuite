CREATE FUNCTION authority.license_state(at_time timestamptz,closing timestamptz,suspending timestamptz,
 term_start timestamptz,term_end timestamptz,grace timestamptz,cancelled boolean,trial boolean,
 host_end timestamptz,has_future boolean) RETURNS text LANGUAGE sql IMMUTABLE AS $$
 SELECT CASE WHEN at_time>=closing THEN 'CLOSED' WHEN at_time>=suspending THEN 'SUSPENDED'
 WHEN term_start IS NULL OR at_time<term_start THEN CASE WHEN has_future THEN 'SCHEDULED' ELSE 'PENDING' END
 WHEN at_time>=host_end THEN 'EXPIRED'
 WHEN term_end IS NULL OR at_time<term_end THEN CASE WHEN trial THEN 'TRIAL' ELSE 'ACTIVE' END
 WHEN NOT cancelled AND at_time<grace THEN 'GRACE' ELSE 'EXPIRED' END $$;
REVOKE ALL ON FUNCTION authority.license_state(timestamptz,timestamptz,timestamptz,timestamptz,timestamptz,timestamptz,boolean,boolean,timestamptz,boolean) FROM PUBLIC;
