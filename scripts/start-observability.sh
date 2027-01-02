#!/usr/bin/env bash
# Best-effort start of the observability Collector.
# Without observability.env, or with any required variable empty, it does nothing
# and exits 0 so deploys never fail because observability is not configured.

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
COMPOSE_DIR="${OBSERVABILITY_COMPOSE_DIR:-$APP_DIR/docker/observability}"
COMPOSE_FILE="$COMPOSE_DIR/docker-compose.yml"
METRICS_COMPOSE_FILE="$COMPOSE_DIR/docker-compose.metrics.yml"
JOURNALD_COMPOSE_FILE="$COMPOSE_DIR/docker-compose.journald.yml"
COLLECTOR_CONFIG="$COMPOSE_DIR/collector.yaml"
GENERATED_FILTER="$COMPOSE_DIR/log-filter.generated.yaml"
METRICS_CONFIG="$COMPOSE_DIR/metrics.yaml"

COMPOSE_PROJECT="classroompath-observability"
STATE_VOLUME="classroompath-observability-state"
IMAGE_RESERVE_MB="${OBSERVABILITY_IMAGE_RESERVE_MB:-410}"
DISK_THRESHOLD_PERCENT="${OBSERVABILITY_DISK_THRESHOLD_PERCENT:-75}"
SETTLE_SECONDS="${OBSERVABILITY_SETTLE_SECONDS:-5}"
MAX_SECONDS="${OBSERVABILITY_START_TIMEOUT_SECONDS:-300}"

# Bound the whole start sequence. The inner invocation does the work.
if [ "${_OBSERVABILITY_START_INNER:-0}" != "1" ]; then
  set +e
  timeout --kill-after=10 "$MAX_SECONDS" env _OBSERVABILITY_START_INNER=1 bash "$0" "$@"
  rc=$?
  set -e
  if [ "$rc" -eq 124 ] || [ "$rc" -eq 137 ]; then
    log_error "Observability startup exceeded ${MAX_SECONDS}s"
  fi
  exit "$rc"
fi

read_env_value() {
  local key="$1"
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
  ' "$ENV_FILE"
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
  log_info "Observability not configured ($ENV_FILE is missing); skipping"
  exit 0
fi

missing_config=0
for key in OBSERVABILITY_OTLP_ENDPOINT OBSERVABILITY_OTLP_USER OBSERVABILITY_OTLP_TOKEN OBSERVABILITY_ENVIRONMENT; do
  raw_value="$(read_env_value "$key" | tr -d '\r')"
  value="$(strip_quotes "${raw_value:-}")"
  if [ -z "$value" ]; then
    missing_config=1
    break
  fi
  if [ "$key" = "OBSERVABILITY_ENVIRONMENT" ]; then
    observability_environment="$value"
  fi
done

if [ "$missing_config" -eq 1 ]; then
  log_info "Observability not configured (empty required variable in $ENV_FILE); skipping"
  exit 0
fi

case "${observability_environment:-}" in
  staging|production) ;;
  *)
    log_error "OBSERVABILITY_ENVIRONMENT must be staging or production"
    exit 1
    ;;
esac

metrics_enabled=0
missing_pg_vars=()
for key in OBSERVABILITY_PG_USER OBSERVABILITY_PG_PASSWORD OBSERVABILITY_PG_DATABASE; do
  raw_value="$(read_env_value "$key" | tr -d '\r')"
  value="$(strip_quotes "${raw_value:-}")"
  if [ -z "$value" ]; then
    missing_pg_vars+=("$key")
  fi
done
if [ "${#missing_pg_vars[@]}" -eq 0 ]; then
  metrics_enabled=1
elif [ "${#missing_pg_vars[@]}" -lt 3 ]; then
  log_warn "Metrics disabled: missing ${missing_pg_vars[*]} in $ENV_FILE; starting logs only"
fi

required_paths=("$COMPOSE_FILE" "$COLLECTOR_CONFIG" "$GENERATED_FILTER")
if [ "$metrics_enabled" -eq 1 ]; then
  required_paths+=("$METRICS_COMPOSE_FILE" "$METRICS_CONFIG")
fi
for required_path in "${required_paths[@]}"; do
  if [ ! -f "$required_path" ]; then
    log_error "Observability file not found: $required_path"
    exit 1
  fi
done

if ! command -v docker >/dev/null 2>&1; then
  log_error "Docker is required to start observability"
  exit 1
fi

COMPOSE_FILES=(-f "$COMPOSE_FILE")
if [ "$metrics_enabled" -eq 1 ]; then
  COMPOSE_FILES+=(-f "$METRICS_COMPOSE_FILE")
fi
if [ -S "${OBSERVABILITY_JOURNALD_SOCKET:-/run/systemd/journal/socket}" ] && [ -f "$JOURNALD_COMPOSE_FILE" ]; then
  COMPOSE_FILES+=(-f "$JOURNALD_COMPOSE_FILE")
fi

docker_compose() {
  docker compose --env-file "$ENV_FILE" \
    --project-name "$COMPOSE_PROJECT" \
    --project-directory "$COMPOSE_DIR" \
    "${COMPOSE_FILES[@]}" \
    "$@"
}

if ! collector_images="$(docker_compose config --images)"; then
  log_error "Unable to read the Collector image from Compose: the $ENV_FILE format is invalid for Docker Compose (expected KEY=VALUE lines)"
  exit 1
fi
COLLECTOR_IMAGE="$(printf '%s\n' "$collector_images" | awk 'NF { print; exit }')"
if [ -z "$COLLECTOR_IMAGE" ]; then
  log_error "Unable to read the Collector image from Compose: no image was returned for $COMPOSE_FILE"
  exit 1
fi

gateway_logs_volume="classroompath-${observability_environment}_gateway-logs"
api_logs_volume="classroompath-${observability_environment}_api-logs"
for volume_name in "$gateway_logs_volume" "$api_logs_volume"; do
  if ! docker volume inspect "$volume_name" >/dev/null 2>&1; then
    log_error "Required log volume not found: $volume_name"
    exit 1
  fi
done

# Check disk before pulling the image: deployments stop at 80%, so 75% plus the
# image must still fit. The image is about 410 MB and is not downloaded again
# when it is already present.
reserve_mb="$IMAGE_RESERVE_MB"
if docker image inspect "$COLLECTOR_IMAGE" >/dev/null 2>&1; then
  reserve_mb=0
fi
disk_line="$(df -Pk / | awk 'NR == 2 { print $2, $3; exit }')"
disk_total="$(printf '%s\n' "$disk_line" | awk '{ print $1 }')"
disk_used="$(printf '%s\n' "$disk_line" | awk '{ print $2 }')"
if ! [[ "$disk_total" =~ ^[0-9]+$ ]] || ! [[ "$disk_used" =~ ^[0-9]+$ ]] || [ "$disk_total" -le 0 ]; then
  log_error "Unable to read disk usage"
  exit 1
fi
projected_used=$((disk_used + reserve_mb * 1024))
if [ $((projected_used * 100)) -gt $((disk_total * DISK_THRESHOLD_PERCENT)) ]; then
  projected_percent=$((projected_used * 100 / disk_total))
  log_error "Not enough disk to start observability: projected usage ${projected_percent}% exceeds ${DISK_THRESHOLD_PERCENT}%"
  exit 1
fi

if ! docker image inspect "$COLLECTOR_IMAGE" >/dev/null 2>&1; then
  if ! docker pull "$COLLECTOR_IMAGE" >/dev/null; then
    log_error "Failed to pull the Collector image"
    exit 1
  fi
fi

if ! docker volume inspect "$STATE_VOLUME" >/dev/null 2>&1; then
  if ! docker volume create "$STATE_VOLUME" >/dev/null; then
    log_error "Failed to create the Collector state volume"
    exit 1
  fi
fi

# A new named volume belongs to root; the Collector runs as 10001:10001.
# Use the gateway image already on the host because the Collector image has no shell.
gateway_image="$(docker inspect --format '{{.Image}}' classroompath-gateway 2>/dev/null || true)"
if [ -z "$gateway_image" ]; then
  log_error "Gateway container image not found to prepare the Collector state volume"
  exit 1
fi
if ! docker run --rm --network none --user 0:0 \
  -v "$STATE_VOLUME:/state" \
  --entrypoint /bin/sh "$gateway_image" \
  -c 'set -e; [ "$(stat -c %u:%g /state)" = "10001:10001" ] || chown -R 10001:10001 /state' >/dev/null; then
  log_error "Failed to set ownership of the Collector state volume"
  exit 1
fi

VALIDATE_CONFIG_ARGS=(
  --config /etc/otelcol-contrib/collector.yaml
  --config /etc/otelcol-contrib/log-filter.generated.yaml
)
if [ "$metrics_enabled" -eq 1 ]; then
  VALIDATE_CONFIG_ARGS+=(--config /etc/otelcol-contrib/metrics.yaml)
fi

if ! docker_compose run --rm --no-deps -T collector validate \
  "${VALIDATE_CONFIG_ARGS[@]}" \
  --feature-gates=stanza.synchronousLogEmitter </dev/null; then
  log_error "Observability Collector configuration is invalid"
  exit 1
fi

if ! docker_compose up -d --force-recreate </dev/null >/dev/null; then
  log_error "Failed to start the observability Compose project"
  exit 1
fi

container_id="$(docker_compose ps -q collector </dev/null 2>/dev/null || true)"
if [ -z "$container_id" ]; then
  log_error "Observability Collector container was not created"
  exit 1
fi

sleep "$SETTLE_SECONDS"
container_state="$(docker inspect --format '{{.State.Status}} {{.State.Running}} {{.RestartCount}}' "$container_id" 2>/dev/null || true)"
read -r state_name state_running restart_count <<< "$container_state"
if [ "${state_name:-}" != "running" ] || [ "${state_running:-}" != "true" ] || [ "${restart_count:-}" != "0" ]; then
  log_error "Observability Collector is not healthy after startup (${container_state:-unknown})"
  exit 1
fi

log_info "Observability Collector is running"
