DO $$
DECLARE
  db_name text := current_database();
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY[
    'observable_auth',
    'observable_auth_role',
    'observable_control',
    'observable_control_role',
    'observable_alerting',
    'observable_alerting_role',
    'observable_catalog',
    'observable_catalog_role',
    'observable_health',
    'observable_health_role',
    'observable_response',
    'observable_response_role',
    'observable_assist',
    'observable_assist_role'
  ] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', db_name, role_name);
    END IF;
  END LOOP;
END
$$;
