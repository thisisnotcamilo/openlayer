-- Runs as the postgres superuser on every stack start (compose service db-init). Idempotent.
-- openlayer_app owns the app database, zitadel owns its own, and only electric may replicate.

SELECT 'CREATE ROLE openlayer_app LOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'openlayer_app') \gexec
ALTER ROLE openlayer_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD :'app_password';

SELECT 'CREATE ROLE zitadel LOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'zitadel') \gexec
ALTER ROLE zitadel LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD :'zitadel_password';

SELECT 'CREATE ROLE electric LOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'electric') \gexec
ALTER ROLE electric LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE REPLICATION PASSWORD :'electric_password';

SELECT 'CREATE DATABASE openlayer OWNER openlayer_app' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'openlayer') \gexec
SELECT 'CREATE DATABASE zitadel OWNER zitadel' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'zitadel') \gexec
REVOKE CONNECT ON DATABASE openlayer FROM PUBLIC;
REVOKE CONNECT ON DATABASE zitadel FROM PUBLIC;

-- Electric adds each synced table to its publication and sets REPLICA IDENTITY FULL, and both
-- require ownership of the table, so electric acts with the table owner's rights.
GRANT openlayer_app TO electric;
