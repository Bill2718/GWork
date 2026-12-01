#!/usr/bin/env bash
set -euo pipefail

mode="${1:-serve}"
case "$mode" in
  serve|verify|restore) ;;
  *) echo "Usage: bash tests/workbench/run.sh [serve|verify|restore]" >&2; exit 2 ;;
esac

test_id="$(openssl rand -hex 6)"
container="gwork-workbench-$test_id"
restore_source="$container-source"
restore_target="$container-target"
if [[ "$mode" = serve && -n "${GWORK_WORKBENCH_OUTPUT:-}" ]]; then
  output="$GWORK_WORKBENCH_OUTPUT"
else
  output="$(mktemp -d "${TMPDIR:-/tmp}/gwork-workbench-$test_id.XXXXXX")"
fi
cleanup() {
  if [[ "$mode" = restore ]]; then
    docker rm -f "$restore_source" "$restore_target" >/dev/null 2>&1 || true
  else
    docker rm -f "$container" >/dev/null 2>&1 || true
  fi
  if [[ "$mode" != serve ]]; then
    rm -rf "$output"
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

start_database() {
  local name="$1" password address attempt
  password="$(openssl rand -hex 24)"
  POSTGRES_PASSWORD="$password" docker run --rm -d --name "$name" --publish 127.0.0.1::5432 \
    --label "com.gwork.workbench-test=$test_id" \
    --env POSTGRES_PASSWORD --env POSTGRES_DB=gwork_workbench \
    docker.io/library/postgres@sha256:4e6e670bb069649261c9c18031f0aded7bb249a5b6664ddec29c013a89310d50 >/dev/null
  for attempt in {1..60}; do
    if docker exec "$name" pg_isready -h 127.0.0.1 -U postgres -d gwork_workbench >/dev/null 2>&1; then
      break
    fi
    if [[ "$attempt" = 60 ]]; then
      echo "Temporary PostgreSQL did not become ready" >&2
      return 1
    fi
    sleep 1
  done
  address="$(docker port "$name" 5432/tcp)"
  database_url="postgresql://postgres:$password@$address/gwork_workbench"
}

if [[ "$mode" = restore ]]; then
  start_database "$restore_source"
  export GWORK_WORKBENCH_DATABASE_URL="$database_url"
  start_database "$restore_target"
  export GWORK_WORKBENCH_RESTORE_DATABASE_URL="$database_url"
  export GWORK_WORKBENCH_RESTORE_ID="$test_id"
else
  start_database "$container"
  export GWORK_WORKBENCH_DATABASE_URL="$database_url"
fi
export GWORK_WORKBENCH_OUTPUT="$output"
pnpm --filter @gwork/harness-adapter build
case "$mode" in
  verify) node --test --test-concurrency=1 tests/workbench/workbench.test.mjs tests/workbench/replay.test.mjs ;;
  restore) node --test tests/workbench/restore.test.mjs ;;
  serve)
    echo "合成任务成果目录 $GWORK_WORKBENCH_OUTPUT"
    node tests/workbench/server.mjs
    ;;
esac
