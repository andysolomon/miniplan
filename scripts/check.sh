#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

pnpm lint
pnpm typecheck

if [ -z "${TEST_DATABASE_URL:-}" ]; then
  name=${MINIPLAN_TEST_DB_NAME:-miniplan-test-db}
  if ! docker inspect "$name" >/dev/null 2>&1; then
    trap './scripts/test-db.sh stop' EXIT
  fi
  TEST_DATABASE_URL=$(./scripts/test-db.sh)
  export TEST_DATABASE_URL
fi

pnpm test
echo "check: lint, typecheck and every test passed, the Postgres-backed ones included"
