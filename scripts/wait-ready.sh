#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck disable=SC1091
source "$root/scripts/app.env"

limit=${1:-300}
url="http://127.0.0.1:${HOST_PORT}/readyz"

fail() {
  echo "wait-ready: $1" >&2
  kubectl --context "$KUBE_CONTEXT" -n "$NAMESPACE" get pods >&2 || true
  exit 1
}

kubectl --context "$KUBE_CONTEXT" -n "$NAMESPACE" rollout status "deployment/${APP_NAME}" --timeout="${limit}s" >/dev/null ||
  fail "the ${APP_NAME} rollout did not finish in ${limit}s"

for _ in $(seq 1 "$limit"); do
  if curl --silent --fail --max-time 5 --output /dev/null "$url"; then
    echo "ready: ${url} answers 200"
    exit 0
  fi
  sleep 1
done

fail "${url} was not ready after ${limit}s"
