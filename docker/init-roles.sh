#!/bin/sh
# Runs once, when the database volume is empty. The API and worker get a role of their own that can read
# and write data but cannot change tables; only the migration step uses the owner.
set -eu
: "${POSTGRES_APP_PASSWORD:?Set POSTGRES_APP_PASSWORD in .env}"
psql -v ON_ERROR_STOP=1 -v app_pw="$POSTGRES_APP_PASSWORD" -v owner="$POSTGRES_USER" -v db="$POSTGRES_DB" --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
CREATE ROLE mail2go_app LOGIN PASSWORD :'app_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 40;
CREATE EXTENSION IF NOT EXISTS citext;
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO mail2go_app;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO mail2go_app;
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner" IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO mail2go_app;
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner" IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO mail2go_app;
ALTER ROLE mail2go_app SET statement_timeout = '15s';
ALTER ROLE mail2go_app SET idle_in_transaction_session_timeout = '30s';
SQL
