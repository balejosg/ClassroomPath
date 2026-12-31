#!/usr/bin/env bash
# One-time, idempotent provisioning of the read-only PostgreSQL monitoring role.
# Run manually on the server. Re-running it rotates the password.

set -Eeuo pipefail

log_info() { printf '[INFO] %s\n' "$*"; }
log_warn() { printf '[WARN] %s\n' "$*"; }
log_error() { printf '[ERROR] %s\n' "$*" >&2; }

SCRIPT_SOURCE="${BASH_SOURCE[0]:-}"
if [ -n "$SCRIPT_SOURCE" ]; then
  SCRIPT_DIR="$(cd "$(dirname "$SCRIPT_SOURCE")" && pwd)"
else
  SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
fi
APP_DIR="${APP_DIR:-$(cd "$SCRIPT_DIR/.." && pwd)}"
DEPLOY_ROOT="${OBSERVABILITY_DEPLOY_ROOT:-$(dirname "$APP_DIR")}"
ENV_FILE="${OBSERVABILITY_ENV_FILE:-$DEPLOY_ROOT/observability.env}"
CONFIG_ENV_FILE="${OBSERVABILITY_CONFIG_ENV_FILE:-$APP_DIR/config/.env}"
POSTGRES_CONTAINER="${POSTGRES_CONTAINER:-cp-postgres}"
ROLE_NAME="observability_monitor"
POSTGRES_PORT="5432"

cleanup_paths=()
cleanup() {
  local path
  for path in "${cleanup_paths[@]:-}"; do
    [ -n "$path" ] && rm -f "$path"
  done
}
trap cleanup EXIT

read_env_value() {
  local file="$1"
  local key="$2"
  awk -v key="$key" '
    /^[[:space:]]*#/ { next }
    /^[[:space:]]*$/ { next }
    {
      line = $0
      sub(/^[[:space:]]*export[[:space:]]+/, "", line)
      pos = index(line, "=")
      if (pos == 0) next
      name = substr(line, 1, pos - 1)
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", name)
      if (name == key) {
        value = substr(line, pos + 1)
        sub(/[[:space:]]+$/, "", value)
        print value
        exit
      }
    }
  ' "$file"
}

strip_quotes() {
  local value="$1"
  case "$value" in
    \"*\") value="${value#\"}"; value="${value%\"}" ;;
    \'*\') value="${value#\'}"; value="${value%\'}" ;;
  esac
  printf '%s' "$value"
}

if [ ! -f "$ENV_FILE" ]; then
  log_error "Observability environment file not found: $ENV_FILE"
  exit 1
fi

env_had_all_pg_vars=1
for key in OBSERVABILITY_PG_USER OBSERVABILITY_PG_PASSWORD OBSERVABILITY_PG_DATABASE; do
  raw_value="$(read_env_value "$ENV_FILE" "$key" | tr -d '\r')"
  value="$(strip_quotes "${raw_value:-}")"
  if [ -z "$value" ]; then
    env_had_all_pg_vars=0
  fi
done

verification_failure_hint() {
  if [ "$env_had_all_pg_vars" -eq 1 ]; then
    printf ' The PostgreSQL role password has changed and %s was left unchanged; repeat scripts/provision-observability-db-user.sh.' "$ENV_FILE"
  else
    printf ' The PostgreSQL role password has changed; repeat scripts/provision-observability-db-user.sh.'
  fi
}

if ! [[ "$POSTGRES_CONTAINER" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]]; then
  log_error "Invalid PostgreSQL container name"
  exit 1
fi

database="${OBSERVABILITY_PG_DATABASE:-}"
if [ -z "$database" ] && [ -f "$CONFIG_ENV_FILE" ]; then
  raw_value="$(read_env_value "$CONFIG_ENV_FILE" DB_NAME | tr -d '\r')"
  database="$(strip_quotes "${raw_value:-}")"
fi
if [ -z "$database" ]; then
  log_error "Database name not found: set OBSERVABILITY_PG_DATABASE or DB_NAME in $CONFIG_ENV_FILE"
  exit 1
fi
if ! [[ "$database" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
  log_error "Invalid database name"
  exit 1
fi

if ! command -v docker >/dev/null 2>&1; then
  log_error "Docker is required to provision the observability database role"
  exit 1
fi

if [ "$(docker inspect --format '{{.State.Running}}' "$POSTGRES_CONTAINER" 2>/dev/null || true)" != "true" ]; then
  log_error "PostgreSQL container is not running: $POSTGRES_CONTAINER"
  exit 1
fi

admin_user="$(docker exec "$POSTGRES_CONTAINER" sh -c 'printf "%s" "${POSTGRES_USER:-postgres}"' 2>/dev/null | tr -d '\r' || true)"
admin_user="${admin_user:-postgres}"
if ! [[ "$admin_user" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
  log_error "Invalid PostgreSQL administrator role name"
  exit 1
fi

container_ip="$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' "$POSTGRES_CONTAINER" | awk 'NF { print $1; exit }')"
if ! [[ "$container_ip" =~ ^[0-9A-Fa-f:.]+$ ]]; then
  log_error "Unable to read the PostgreSQL container IP address"
  exit 1
fi

password="$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"
if ! [[ "$password" =~ ^[0-9a-f]{64}$ ]]; then
  log_error "Unable to generate the observability database password"
  exit 1
fi

error_file="$(mktemp)"
cleanup_paths+=("$error_file")

create_sql="SET log_statement = 'none';
SET log_min_error_statement = 'panic';
SELECT format('CREATE ROLE ${ROLE_NAME} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 5 PASSWORD %L', '${password}')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ROLE_NAME}')
\\gexec
ALTER ROLE ${ROLE_NAME} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 5 PASSWORD '${password}';
ALTER ROLE ${ROLE_NAME} SET statement_timeout = '5s';
ALTER ROLE ${ROLE_NAME} SET lock_timeout = '1s';
ALTER ROLE ${ROLE_NAME} SET default_transaction_read_only = on;
GRANT pg_read_all_stats TO ${ROLE_NAME};"

# Session logging is disabled before any statement carrying the password is
# parsed, so the PostgreSQL log never records it. The SQL itself only travels on
# psql's standard input, never on a command line.
if ! printf '%s\n' "$create_sql" | docker exec -i "$POSTGRES_CONTAINER" \
  psql -X -q -v ON_ERROR_STOP=1 -U "$admin_user" -d "$database" >/dev/null 2>"$error_file"; then
  error_text="$(cat "$error_file")"
  error_text="${error_text//$password/[REDACTED]}"
  log_error "Failed to provision the observability database role: ${error_text}"
  exit 1
fi

verify_error_file="$(mktemp)"
cleanup_paths+=("$verify_error_file")
# shellcheck disable=SC2016
verify_script='set -eu
pf="$(mktemp)"
trap '\''rm -f "$pf"'\'' EXIT
cat >"$pf"
chmod 600 "$pf"
PGPASSFILE="$pf" psql -X -q -v ON_ERROR_STOP=1 -h "$1" -p 5432 -U observability_monitor -d "$2" -At -f - <<'\''SQL'\''
SELECT '\''stats'\'', count(*) FROM pg_stat_database;
SELECT '\''leaks'\'', count(*)
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('\''r'\'','\''p'\'','\''v'\'','\''m'\'','\''f'\'')
  AND n.nspname NOT IN ('\''pg_catalog'\'','\''information_schema'\'')
  AND n.nspname NOT LIKE '\''pg_%'\''
  AND has_table_privilege('\''observability_monitor'\'', c.oid, '\''SELECT'\'');
SQL'

if ! verify_output="$(
  printf '%s\n' "${container_ip}:${POSTGRES_PORT}:${database}:${ROLE_NAME}:${password}" |
    docker exec -i "$POSTGRES_CONTAINER" sh -c "$verify_script" sh "$container_ip" "$database" 2>"$verify_error_file"
)"; then
  error_text="$(cat "$verify_error_file")"
  error_text="${error_text//$password/[REDACTED]}"
  log_error "Failed to verify the observability database role: ${error_text}$(verification_failure_hint)"
  exit 1
fi

stats_count="$(printf '%s\n' "$verify_output" | awk -F '|' '$1 == "stats" { print $2; exit }')"
leak_count="$(printf '%s\n' "$verify_output" | awk -F '|' '$1 == "leaks" { print $2; exit }')"
if ! [[ "$stats_count" =~ ^[0-9]+$ ]] || [ "$stats_count" -lt 1 ]; then
  log_error "The observability role could not read pg_stat_database.$(verification_failure_hint)"
  exit 1
fi
if ! [[ "$leak_count" =~ ^[0-9]+$ ]]; then
  log_error "Could not verify table read privileges for the observability role.$(verification_failure_hint)"
  exit 1
fi
if [ "$leak_count" -ne 0 ]; then
  log_error "The observability role can SELECT from ${leak_count} non-system table(s).$(verification_failure_hint)"
  exit 1
fi

env_owner="$(stat -c '%u:%g' "$ENV_FILE")"
temp_env="$(mktemp "${ENV_FILE}.tmp.XXXXXX")"
cleanup_paths+=("$temp_env")
chmod 600 "$temp_env"
if [ "$(stat -c '%u:%g' "$temp_env")" != "$env_owner" ]; then
  if ! chown "$env_owner" "$temp_env"; then
    log_error "Failed to preserve the owner of $ENV_FILE"
    exit 1
  fi
fi

seen_user=0
seen_password=0
seen_database=0
while IFS= read -r line || [ -n "$line" ]; do
  trimmed="${line#"${line%%[![:space:]]*}"}"
  case "$trimmed" in
    '' | \#*)
      printf '%s\n' "$line" >>"$temp_env"
      continue
      ;;
  esac
  candidate="$trimmed"
  case "$candidate" in
    export[[:space:]]*)
      candidate="${candidate#export}"
      candidate="${candidate#"${candidate%%[![:space:]]*}"}"
      ;;
  esac
  key="${candidate%%=*}"
  if [ "$key" = "${candidate}" ]; then
    printf '%s\n' "$line" >>"$temp_env"
    continue
  fi
  key="${key#"${key%%[![:space:]]*}"}"
  key="${key%"${key##*[![:space:]]}"}"
  case "$key" in
    OBSERVABILITY_PG_USER)
      if [ "$seen_user" -eq 0 ]; then
        printf 'OBSERVABILITY_PG_USER=%s\n' "$ROLE_NAME" >>"$temp_env"
        seen_user=1
      fi
      ;;
    OBSERVABILITY_PG_PASSWORD)
      if [ "$seen_password" -eq 0 ]; then
        printf 'OBSERVABILITY_PG_PASSWORD=%s\n' "$password" >>"$temp_env"
        seen_password=1
      fi
      ;;
    OBSERVABILITY_PG_DATABASE)
      if [ "$seen_database" -eq 0 ]; then
        printf 'OBSERVABILITY_PG_DATABASE=%s\n' "$database" >>"$temp_env"
        seen_database=1
      fi
      ;;
    *)
      printf '%s\n' "$line" >>"$temp_env"
      ;;
  esac
done <"$ENV_FILE"
if [ "$seen_user" -eq 0 ]; then
  printf 'OBSERVABILITY_PG_USER=%s\n' "$ROLE_NAME" >>"$temp_env"
fi
if [ "$seen_password" -eq 0 ]; then
  printf 'OBSERVABILITY_PG_PASSWORD=%s\n' "$password" >>"$temp_env"
fi
if [ "$seen_database" -eq 0 ]; then
  printf 'OBSERVABILITY_PG_DATABASE=%s\n' "$database" >>"$temp_env"
fi
if ! mv -f "$temp_env" "$ENV_FILE"; then
  log_error "Failed to update $ENV_FILE"
  exit 1
fi

log_info "Observability database role provisioned; run scripts/start-observability.sh to restart the Collector"
