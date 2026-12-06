#!/bin/sh
set -eu

# Runs only when PostgreSQL initializes this run's isolated empty volume.
# psql quotes identifier/value variables; role names/passwords never become shell SQL.
if [ "$LOAD_COMPOSE_USER" = messenger_load_admin ]; then
  echo 'Load application role must differ from the internal bootstrap administrator.' >&2
  exit 1
fi
psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --no-psqlrc --set ON_ERROR_STOP=1 \
  --set load_user="$LOAD_COMPOSE_USER" --set load_password="$LOAD_COMPOSE_PASSWORD" \
  --set load_database="$POSTGRES_DB" <<'SQL'
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', :'load_user', :'load_password') \gexec
ALTER DATABASE :"load_database" OWNER TO :"load_user";
REVOKE ALL ON DATABASE :"load_database" FROM PUBLIC;
REVOKE CONNECT ON DATABASE postgres FROM PUBLIC;
REVOKE CONNECT ON DATABASE template1 FROM PUBLIC;
SQL
