#!/usr/bin/env bash

set -euo pipefail

if [[ $# -ne 0 ]]; then
  echo "Usage: $0 (no arguments expected)" >&2
  exit 1
fi

DEFAULT_DATABASE_URL="postgresql://exomem@localhost:5432/exomem"
DEFAULT_SHADOW_DATABASE_URL="postgresql://exomem@localhost:5432/exomem_shadow"
DATABASE_URL_VALUE="${DATABASE_URL:-${DEFAULT_DATABASE_URL}}"
SHADOW_DATABASE_URL_VALUE="${SHADOW_DATABASE_URL:-${DEFAULT_SHADOW_DATABASE_URL}}"
# On macOS with Homebrew PostgreSQL, postgres runs as the current user, not a system "postgres" user.
if [[ -z "${EXOMEM_POSTGRES_SUPERUSER:-${EXOMEMORY_POSTGRES_SUPERUSER:-}}" ]]; then
  if [[ "$(uname)" == "Darwin" ]] && command -v brew >/dev/null 2>&1 && brew --prefix postgresql@16 >/dev/null 2>&1; then
    SUPERUSER="$(id -un)"
  else
    SUPERUSER="postgres"
  fi
else
  SUPERUSER="${EXOMEM_POSTGRES_SUPERUSER:-${EXOMEMORY_POSTGRES_SUPERUSER}}"
fi
ROLE_PASSWORD="${EXOMEM_DB_PASSWORD:-${EXOMEMORY_DB_PASSWORD:-}}"
PRIMARY_DB_TEMPLATE="${EXOMEM_DB_TEMPLATE:-${EXOMEMORY_DB_TEMPLATE:-}}"

parse_role_from_url() {
  local url="$1"
  local without_scheme="${url#*://}"
  local authority_and_path="${without_scheme%%\?*}"
  local authority="${authority_and_path%%/*}"

  if [[ "${authority}" != *"@"* ]]; then
    return 1
  fi

  local userinfo="${authority%%@*}"
  local username="${userinfo%%:*}"
  if [[ -z "${username}" ]]; then
    return 1
  fi

  printf '%s' "${username}"
}

parse_db_name_from_url() {
  local url="$1"
  local without_query="${url%%\?*}"
  local db_name="${without_query##*/}"
  db_name="${db_name//\"/}"

  if [[ -z "${db_name}" ]]; then
    return 1
  fi

  printf '%s' "${db_name}"
}

validate_identifier() {
  local identifier="$1"
  local label="$2"

  if [[ ! "${identifier}" =~ ^[a-zA-Z_][a-zA-Z0-9_]*$ ]]; then
    echo "❌  Invalid ${label}: ${identifier}" >&2
    exit 1
  fi
}

ROLE="$(parse_role_from_url "${DATABASE_URL_VALUE}" || true)"
if [[ -z "${ROLE}" ]]; then
  ROLE="exomem"
fi

PRIMARY_DB="$(parse_db_name_from_url "${DATABASE_URL_VALUE}")"
SHADOW_DB="$(parse_db_name_from_url "${SHADOW_DATABASE_URL_VALUE}")"

validate_identifier "${ROLE}" "role"
validate_identifier "${PRIMARY_DB}" "database name"
validate_identifier "${SHADOW_DB}" "shadow database name"
if [[ -n "${PRIMARY_DB_TEMPLATE}" ]]; then
  validate_identifier "${PRIMARY_DB_TEMPLATE}" "database template name"
fi

# Ensure PostgreSQL server is running.
if ! command -v pg_isready >/dev/null 2>&1; then
  echo "❌  pg_isready not found – PostgreSQL client utilities missing from PATH" >&2
  exit 1
fi

echo "📡  Checking if PostgreSQL server is running..."
if ! pg_isready -q; then
  echo "🔌  PostgreSQL is not running. Attempting to start it..."

  if command -v brew >/dev/null 2>&1 && brew --prefix postgresql@16 >/dev/null 2>&1; then
    brew services start postgresql@16 || true
  elif command -v pg_ctlcluster >/dev/null 2>&1; then
    if (( EUID == 0 )); then
      pg_ctlcluster 16 main start || true
    else
      sudo -n pg_ctlcluster 16 main start || true
    fi
  elif command -v systemctl >/dev/null 2>&1; then
    if (( EUID == 0 )); then
      systemctl start postgresql || true
    else
      sudo -n systemctl start postgresql || true
    fi
  elif command -v service >/dev/null 2>&1; then
    if (( EUID == 0 )); then
      service postgresql start || true
    else
      sudo -n service postgresql start || true
    fi
  fi

  sleep 2

  if ! pg_isready -q; then
    echo "❌  Could not start PostgreSQL server automatically. Please start it manually and rerun this script." >&2
    exit 1
  fi

  echo "✅  PostgreSQL server started. Continuing with setup..."
else
  echo "✅  PostgreSQL server is running."
fi

if [[ "$(id -un)" == "${SUPERUSER}" ]]; then
  _PSQL=(psql)
  _CREATEDB=(createdb)
else
  if command -v sudo >/dev/null 2>&1; then
    _PSQL=(sudo -n -u "${SUPERUSER}" psql)
    _CREATEDB=(sudo -n -u "${SUPERUSER}" createdb)
  else
    echo "❌  Need to connect as role '${SUPERUSER}' but 'sudo' is not available." >&2
    exit 1
  fi
fi

# Ensure pgvector extension binaries are installed for this Postgres installation.
PG_CONFIG_BIN="$(which pg_config 2>/dev/null || true)"
if [[ -n "${PG_CONFIG_BIN}" ]]; then
  PG_SHARE_DIR="$(${PG_CONFIG_BIN} --sharedir)"
  if [[ ! -f "${PG_SHARE_DIR}/extension/vector.control" ]]; then
    echo "🔧  pgvector extension files missing for $(basename "${PG_SHARE_DIR}"). Building from source..."

    if ! command -v git >/dev/null 2>&1 || ! command -v make >/dev/null 2>&1; then
      echo "❌  git and make are required to build pgvector" >&2
      exit 1
    fi

    TEMP_DIR="$(mktemp -d)"
    trap 'rm -rf "${TEMP_DIR}"' EXIT
    git clone --depth 1 https://github.com/pgvector/pgvector.git "${TEMP_DIR}/pgvector"

    make -C "${TEMP_DIR}/pgvector" PG_CONFIG="${PG_CONFIG_BIN}"
    make -C "${TEMP_DIR}/pgvector" install PG_CONFIG="${PG_CONFIG_BIN}"
    echo "✅  pgvector installed for Postgres version $(${PG_CONFIG_BIN} --version)"
  fi
fi

create_role_sql=$(cat <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${ROLE}') THEN
    EXECUTE format('CREATE ROLE %I WITH LOGIN CREATEDB', '${ROLE}');
  ELSE
    EXECUTE format('ALTER ROLE %I WITH LOGIN CREATEDB', '${ROLE}');
  END IF;

  IF '${ROLE_PASSWORD}' <> '' THEN
    EXECUTE format('ALTER ROLE %I WITH PASSWORD %L', '${ROLE}', '${ROLE_PASSWORD}');
  END IF;
END
\$\$;
SQL
)

echo "📦  Ensuring role '${ROLE}' exists..."
"${_PSQL[@]}" -v ON_ERROR_STOP=1 -d postgres -c "${create_role_sql}"

create_db_if_missing() {
  local db_name="$1"
  local template_db="${2:-}"

  if [[ -n "${template_db}" && "${template_db}" == "${db_name}" ]]; then
    template_db=""
  fi

  echo "📦  Ensuring database '${db_name}' exists..."
  if "${_PSQL[@]}" -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='${db_name}'" | grep -q 1; then
    echo "    Database '${db_name}' already exists."
  else
    if [[ -n "${template_db}" ]]; then
      echo "    Cloning database '${db_name}' from template '${template_db}'..."
      "${_CREATEDB[@]}" -O "${ROLE}" -T "${template_db}" "${db_name}"
    else
      "${_CREATEDB[@]}" -O "${ROLE}" "${db_name}"
    fi
    echo "    Database '${db_name}' created."
  fi
}

enable_extensions() {
  local db_name="$1"
  echo "🛠   Enabling extensions in '${db_name}'..."
  "${_PSQL[@]}" -v ON_ERROR_STOP=1 -d "${db_name}" -c "CREATE EXTENSION IF NOT EXISTS vector;"
}

create_db_if_missing "${PRIMARY_DB}" "${PRIMARY_DB_TEMPLATE}"
if [[ "${SHADOW_DB}" != "${PRIMARY_DB}" ]]; then
  create_db_if_missing "${SHADOW_DB}"
fi

enable_extensions "${PRIMARY_DB}"
if [[ "${SHADOW_DB}" != "${PRIMARY_DB}" ]]; then
  enable_extensions "${SHADOW_DB}"
fi

echo "✅  Databases ready: primary='${PRIMARY_DB}', shadow='${SHADOW_DB}', role='${ROLE}'."
