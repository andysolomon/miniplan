#!/usr/bin/env bash
# Starts a throwaway postgres:18.7 on a spare loopback port and prints a
# TEST_DATABASE_URL for it. Integration tests create and drop one database per
# test file through that URL. During first start the image runs a temporary
# server on a socket only, so readiness is checked over TCP.
#
#   export TEST_DATABASE_URL=$(./scripts/test-db.sh)
#   pnpm test
#   ./scripts/test-db.sh stop
set -euo pipefail

name=miniplan-test-db

if [ "${1:-}" = "stop" ]; then
  docker rm -f "$name" >/dev/null 2>&1 || true
  exit 0
fi

if ! docker inspect "$name" >/dev/null 2>&1; then
  # An empty host port lets Docker pick a free one on loopback.
  docker run --detach --rm --name "$name" \
    --publish 127.0.0.1::5432 \
    --env POSTGRES_USER=miniplan \
    --env POSTGRES_PASSWORD=miniplan \
    --env POSTGRES_DB=miniplan \
    --tmpfs /var/lib/postgresql \
    postgres:18.7 >/dev/null
fi

for _ in $(seq 1 60); do
  if docker exec "$name" pg_isready --quiet --host 127.0.0.1 --username miniplan --dbname miniplan 2>/dev/null; then
    port=$(docker port "$name" 5432/tcp | head -n 1 | sed 's/.*://')
    echo "postgres://miniplan:miniplan@127.0.0.1:${port}/miniplan"
    exit 0
  fi
  sleep 1
done

echo "test-db: postgres did not become ready" >&2
exit 1
