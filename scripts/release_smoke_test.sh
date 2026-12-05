#!/usr/bin/env bash
set -eo pipefail

candidate=
previous=
keep=false
while (($#)); do
  case "$1" in
    --candidate-image) candidate=${2:?Missing candidate image}; shift 2 ;;
    --previous-image) previous=${2:?Missing previous image}; shift 2 ;;
    --keep-resources) keep=true; shift ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

cd "$(git rev-parse --show-toplevel)"
work=$(mktemp -d)
suffix=$(printf '%s' "${work##*.}" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9-')
prefix="renewlet-smoke-${suffix:-run}"
active=
built_image=
containers=()
cleanup() {
  local status=$?
  if [[ $status != 0 && -n $active ]]; then docker logs --tail 80 "$active" >&2 || true; fi
  if "$keep"; then
    echo "Retained $work and containers with prefix $prefix" >&2
    return
  fi
  local container
  for container in "${containers[@]}"; do
    docker rm -fv "$container" >/dev/null || true
  done
  if [[ -n $built_image ]]; then docker image rm "$built_image" >/dev/null || true; fi
  # Container-init gives UID 1000 ownership of the database directory.
  rm -rf "$work" 2>/dev/null || sudo rm -rf "$work"
}
trap cleanup EXIT

if [[ -z $candidate ]]; then
  candidate="$prefix:candidate"
  built_image=$candidate
  docker build --platform linux/amd64 --build-arg "COMMIT=$(git rev-parse HEAD)" \
    --build-arg "BUILD_TIME=$(date -u +%Y-%m-%dT%H:%M:%SZ)" -t "$candidate" .
fi
if [[ -z $previous ]]; then
  tags=$(git tag --list 'castor-v*' --sort=-version:refname)
  tag=$(awk '/^castor-v[0-9]+\.[0-9]+\.[0-9]+$/ {print; exit}' <<< "$tags")
  if [[ -n $tag ]]; then
    previous="ghcr.io/castor6/renewlet:$tag"
  else
    previous=${INITIAL_UPSTREAM_BASELINE:-ghcr.io/zhiyingzzhou/renewlet:0.3.40}
  fi
fi

version=$(docker run --rm --platform linux/amd64 "$candidate" --version)
[[ -n $version && $version == "$(docker run --rm --platform linux/amd64 --entrypoint /docker-entrypoint.sh "$candidate" --version)" ]]
docker run --rm --platform linux/amd64 "$candidate" --version-json | python3 -c '
import json, os, sys
metadata = json.load(sys.stdin)
assert metadata["version"] == sys.argv[1] == os.environ.get("RELEASE_VERSION", sys.argv[1])
assert isinstance(metadata["commit"], str) and metadata["commit"]
assert metadata["commit"] == os.environ.get("RELEASE_COMMIT", metadata["commit"])
' "$version"

export PB_ENCRYPTION_KEY
PB_ENCRYPTION_KEY=$(openssl rand -hex 16)
mkdir "$work/legacy" "$work/fresh" "$work/upgrade"
start() {
  local phase=$1 data=$2 image=$3
  shift 3
  active="$prefix-$phase"
  containers+=("$active")
  local options=()
  if [[ $phase == legacy ]]; then options+=(--entrypoint /docker-entrypoint.sh); fi
  docker run -d --platform linux/amd64 --name "$active" -e PB_ENCRYPTION_KEY -e SETUP_ENABLED=true \
    -v "$work/$data:/pb_data" -p 127.0.0.1::3000 \
    "${options[@]}" "$image" "$@" >/dev/null
  url="http://$(docker port "$active" 3000/tcp)"
  for ((i=0; i<90; i++)); do
    if [[ $(curl -s --max-time 3 -o /dev/null -w '%{http_code}' "$url/api/app/ready") == 200 ]]; then return; fi
    [[ $(docker inspect -f '{{.State.Running}}' "$active") == true ]] || break
    sleep 1
  done
  echo "Readiness check failed for $phase" >&2
  return 1
}
check_status() {
  curl -fsS --max-time 5 "$url/api/app/status" | python3 -c '
import json, sys
response = json.load(sys.stdin)
assert response["ok"] is True and response["data"]["setupRequired"] is json.loads(sys.argv[1])
' "$1"
}
check_candidate() {
  docker exec "$active" /renewlet healthcheck
  check_status "$1"
  curl -fsS --max-time 5 "$url/" -o "$work/index.html"
  grep -Fq 'id="root"' "$work/index.html"
}
post() {
  curl -fsS --max-time 10 -H "Origin: $url" -H 'Content-Type: application/json' \
    --data "$2" -o "$work/response.json" -w '%{http_code}' "$url$1"
}

start legacy legacy "$candidate" serve --http=0.0.0.0:3000 --dir=/pb_data --encryptionEnv=PB_ENCRYPTION_KEY
docker exec "$active" /renewlet healthcheck
docker stop "$active" >/dev/null
start fresh fresh "$candidate"
check_candidate true
docker stop "$active" >/dev/null

start previous upgrade "$previous"
check_status true
password=$(openssl rand -hex 20)
login="{\"email\":\"smoke@example.org\",\"password\":\"$password\"}"
setup="{\"name\":\"Smoke Admin\",\"email\":\"smoke@example.org\",\"password\":\"$password\"}"
[[ $(post /api/app/setup "$setup") == 201 ]]
check_status false
docker stop --time 30 "$active" >/dev/null
[[ $(docker inspect -f '{{.State.ExitCode}}' "$active") != 137 ]]
reader=()
# SQLite WAL read-only connections still need directory write permission to create -shm files.
if [[ ! -r $work/upgrade/data.db || ! -w $work/upgrade ]]; then reader=(sudo); fi
"${reader[@]}" python3 -c '
from pathlib import Path
import sqlite3, sys
with sqlite3.connect(Path(sys.argv[1]).as_uri() + "?mode=ro", uri=True) as db:
    assert db.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
' "$work/upgrade/data.db"

start upgraded upgrade "$candidate"
check_candidate false
[[ $(post /api/app/auth/login "$login") == 200 ]]
python3 -c '
import json, sys
with open(sys.argv[1]) as stream:
    response = json.load(stream)
user = response["data"]["user"]
assert response["ok"] and response["data"]["type"] == "session"
assert user["role"] == "admin" and user["email"] == "smoke@example.org"
' "$work/response.json"
echo "Fresh install and upgrade from $previous passed."
