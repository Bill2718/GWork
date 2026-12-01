#!/usr/bin/env bash
set -euo pipefail

mode="${1:-serve}"
case "$mode" in
  serve|verify) ;;
  *) echo "Usage: bash tests/workbench/run.sh [serve|verify]" >&2; exit 2 ;;
esac

test_id="$(openssl rand -hex 6)"
container="gwork-workbench-$test_id"
if [[ "$mode" = serve && -n "${GWORK_WORKBENCH_OUTPUT:-}" ]]; then
  output="$GWORK_WORKBENCH_OUTPUT"
else
  output="$(mktemp -d)"
fi
cleanup() {
  docker rm -f "$container" >/dev/null 2>&1 || true
  if [[ "$mode" = verify ]]; then
    rm -rf "$output"
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
docker run --rm -d --name "$container" --publish 127.0.0.1::5432 \
  --env POSTGRES_PASSWORD --env POSTGRES_DB=gwork_workbench \
  docker.io/library/postgres@sha256:4e6e670bb069649261c9c18031f0aded7bb249a5b6664ddec29c013a89310d50 >/dev/null
for attempt in {1..60}; do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U postgres -d gwork_workbench >/dev/null 2>&1; then
    break
  fi
  if [[ "$attempt" = 60 ]]; then
    echo "Temporary PostgreSQL did not become ready" >&2
    exit 1
  fi
  sleep 1
done
address="$(docker port "$container" 5432/tcp)"
export GWORK_WORKBENCH_DATABASE_URL="postgresql://postgres:$POSTGRES_PASSWORD@$address/gwork_workbench"
unset POSTGRES_PASSWORD
pnpm --filter @gwork/harness-adapter build
if [[ "$mode" = verify ]]; then
  export GWORK_WORKBENCH_OUTPUT="$output"
  node --test tests/workbench/workbench.test.mjs
else
  export GWORK_WORKBENCH_OUTPUT="$output"
  echo "合成任务成果目录 $GWORK_WORKBENCH_OUTPUT"
  node tests/workbench/server.mjs
fi
