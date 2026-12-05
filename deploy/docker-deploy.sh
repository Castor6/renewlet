#!/usr/bin/env bash
# 一键 Docker 部署引导脚本。
# 触发时机：用户在空目录手动执行；依赖 Docker Compose v2，以及 curl/wget 与 openssl 或 /dev/urandom。
# 可覆盖变量：RENEWLET_RAW_BASE、RENEWLET_COMPOSE_FILE、RENEWLET_ENV_FILE、RENEWLET_DATA_DIR。
set -euo pipefail

RAW_BASE="${RENEWLET_RAW_BASE:-https://raw.githubusercontent.com/Castor6/renewlet/main/deploy}"
COMPOSE_FILE="${RENEWLET_COMPOSE_FILE:-docker-compose.yml}"
ENV_FILE="${RENEWLET_ENV_FILE:-.env}"
DATA_DIR="${RENEWLET_DATA_DIR:-data}"

log() {
  printf '%s\n' "$*"
}

fail() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

download() {
  local url="$1"
  local target="$2"

  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$url" -o "$target"
    return
  fi

  if command -v wget >/dev/null 2>&1; then
    wget -qO "$target" "$url"
    return
  fi

  fail "curl or wget is required to download Renewlet deployment files"
}

require_docker_compose() {
  if ! command -v docker >/dev/null 2>&1; then
    fail "Docker is not installed. Install Docker first, then rerun this script"
  fi

  if ! docker compose version >/dev/null 2>&1; then
    fail "Docker Compose v2 is not available. Install the Docker Compose plugin, then rerun this script"
  fi
}

random_pb_encryption_key() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 16
    return
  fi

  if [ -r /dev/urandom ]; then
    if command -v od >/dev/null 2>&1; then
      od -An -N16 -tx1 /dev/urandom | tr -d ' \n'
      printf '\n'
      return
    fi
  fi

  fail "openssl or /dev/urandom is required to generate PB_ENCRYPTION_KEY"
}

random_cron_secret() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -base64 32
    return
  fi

  if [ -r /dev/urandom ]; then
    if command -v od >/dev/null 2>&1; then
      od -An -N32 -tx1 /dev/urandom | tr -d ' \n'
      printf '\n'
      return
    fi
  fi

  fail "openssl or /dev/urandom is required to generate CRON_SECRET"
}

env_value_length() {
  # LC_ALL=C 按字节计数；PB_ENCRYPTION_KEY 是 32 字符 ASCII secret，不能受本地 locale 影响。
  printf '%s' "$1" | LC_ALL=C wc -c | tr -d '[:space:]'
}

ensure_env_value() {
  local key="$1"
  local value="$2"
  local current_value=""
  local temp_file=""
  local line=""
  local replaced="0"

  if grep -Eq "^${key}=" "$ENV_FILE"; then
    current_value=$(grep -E "^${key}=" "$ENV_FILE" | tail -n 1 | cut -d= -f2-)
    current_value=$(printf '%s' "$current_value" | sed -E "s/^['\"]//; s/['\"]$//")

    if [ -z "$current_value" ]; then
      # Rewrite with shell builtins and an atomic 0600 temp file so secrets never appear in process argv.
      temp_file="$(umask 077 && mktemp "${ENV_FILE}.tmp.XXXXXX")"
      while IFS= read -r line || [ -n "$line" ]; do
        case "$line" in
          "${key}="*)
            printf '%s="%s"\n' "$key" "$value" >>"$temp_file"
            replaced="1"
            ;;
          *)
            printf '%s\n' "$line" >>"$temp_file"
            ;;
        esac
      done <"$ENV_FILE"
      if [ "$replaced" = "0" ]; then
        printf '%s="%s"\n' "$key" "$value" >>"$temp_file"
      fi
      chmod 600 "$temp_file" 2>/dev/null || true
      mv "$temp_file" "$ENV_FILE"
      log "Generated ${key}"
    else
      # Never overwrite an existing non-empty secret.
      log "Keeping existing ${key}"
    fi
  else
    printf '%s="%s"\n' "$key" "$value" >>"$ENV_FILE"
    log "Added ${key}"
  fi
}

validate_pb_encryption_key() {
  local current_value=""
  local current_length

  if ! grep -Eq "^PB_ENCRYPTION_KEY=" "$ENV_FILE"; then
    return
  fi

  current_value=$(grep -E "^PB_ENCRYPTION_KEY=" "$ENV_FILE" | tail -n 1 | cut -d= -f2-)
  current_value=$(printf '%s' "$current_value" | sed -E "s/^['\"]//; s/['\"]$//")

  if [ -z "$current_value" ]; then
    return
  fi

  current_length=$(env_value_length "$current_value")
  if [ "$current_length" != "32" ]; then
    fail "PB_ENCRYPTION_KEY must be exactly 32 characters; got ${current_length}. Generate one with: openssl rand -hex 16. If this deployment already has encrypted data, restore the original valid 32-character key instead of rotating it."
  fi
}

ensure_pb_encryption_key() {
  validate_pb_encryption_key
  ensure_env_value "PB_ENCRYPTION_KEY" "$(random_pb_encryption_key)"
  validate_pb_encryption_key
}

detect_access_url() {
  local port="3000"

  if grep -Eq '^PORT=' "$ENV_FILE"; then
    port=$(grep -E '^PORT=' "$ENV_FILE" | tail -n 1 | sed -E 's/^PORT="?([^"]*)"?$/\1/')
  fi

  printf 'http://localhost:%s/setup' "$port"
}

main() {
  require_docker_compose

  log "Preparing Renewlet Docker deployment in $(pwd)"

  if [ ! -f "$COMPOSE_FILE" ]; then
    download "${RAW_BASE}/docker-compose.yml" "$COMPOSE_FILE"
    log "Downloaded ${COMPOSE_FILE}"
  else
    log "Keeping existing ${COMPOSE_FILE}"
  fi

  if [ ! -f "$ENV_FILE" ]; then
    download "${RAW_BASE}/env.example" "$ENV_FILE"
    log "Downloaded ${ENV_FILE}"
  else
    log "Keeping existing ${ENV_FILE}"
  fi

  mkdir -p "$DATA_DIR"
  # 权限调整尽力而为：部分 NAS/Windows 文件系统不支持 chmod，部署不应因此失败。
  chmod 700 "$DATA_DIR" 2>/dev/null || true
  chmod 600 "$ENV_FILE" 2>/dev/null || true

  ensure_pb_encryption_key
  ensure_env_value "CRON_SECRET" "$(random_cron_secret)"

  log ""
  log "Renewlet deployment files are ready."
  log ""
  log "Start:"
  log "  docker compose up -d"
  log ""
  log "Open:"
  log "  $(detect_access_url)"
  log ""
  log "Common commands:"
  log "  docker compose logs -f"
  log "  docker compose pull && docker compose up -d"
  log "  docker compose down"
}

main "$@"
