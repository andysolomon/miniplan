#!/usr/bin/env bash
# Waits until the server's rollout is complete and /readyz answers 200: the
# database, the bucket and the migration are all good. `infra:up` runs this
# last, because Alchemy returns once the objects are applied, before the pods
# of a new cluster have pulled their images and started.
#
#   ./scripts/wait-ready.sh [seconds]   default 300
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

# After an update the old pod can still answer; wait for the new one first.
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
