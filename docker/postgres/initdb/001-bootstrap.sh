#!/usr/bin/env bash

set -euo pipefail

validate_identifier() {
  local identifier="$1"
  local label="$2"

  if [[ ! "${identifier}" =~ ^[a-zA-Z_][a-zA-Z0-9_]*$ ]]; then
    echo "Invalid ${label}: ${identifier}" >&2
    exit 1
  fi
}

role_name="${EXOMEM_DB_ROLE:?EXOMEM_DB_ROLE is required}"
primary_db="${EXOMEM_DB_NAME:?EXOMEM_DB_NAME is required}"
shadow_db="${EXOMEM_SHADOW_DB_NAME:?EXOMEM_SHADOW_DB_NAME is required}"

validate_identifier "${role_name}" "role name"
validate_identifier "${primary_db}" "primary database name"
validate_identifier "${shadow_db}" "shadow database name"

psql --username "${POSTGRES_USER}" --dbname postgres <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role_name}') THEN
    EXECUTE format('CREATE ROLE %I WITH LOGIN CREATEDB', '${role_name}');
  ELSE
    EXECUTE format('ALTER ROLE %I WITH LOGIN CREATEDB', '${role_name}');
  END IF;
END
\$\$;
SQL

# Installing vector needs a superuser. With it in template1, databases the app role creates
# later (test scratch databases) inherit it.
psql --username "${POSTGRES_USER}" --dbname template1 -c 'CREATE EXTENSION IF NOT EXISTS vector;'

createdb --username "${POSTGRES_USER}" --owner "${role_name}" "${primary_db}"
createdb --username "${POSTGRES_USER}" --owner "${role_name}" "${shadow_db}"

psql --username "${POSTGRES_USER}" --dbname "${primary_db}" -c 'CREATE EXTENSION IF NOT EXISTS vector;'
psql --username "${POSTGRES_USER}" --dbname "${shadow_db}" -c 'CREATE EXTENSION IF NOT EXISTS vector;'
