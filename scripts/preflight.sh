#!/usr/bin/env bash
# Runs before `infra:up`. Creating a kind cluster whose host port is already
# taken fails halfway and leaves a broken cluster behind, so check first.
#
# When the cluster already exists the ports are held by its own containers,
# and the check is skipped.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck disable=SC1091
source "$root/scripts/app.env"

for tool in docker kind kubectl curl; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "preflight: ${tool} is not installed" >&2
    exit 1
  fi
done

if kind get clusters 2>/dev/null | grep -qx "$APP_NAME"; then
  exit 0
fi

taken=0
for entry in "host:${HOST_PORT}" "registry:${REGISTRY_PORT}"; do
  label=${entry%%:*}
  port=${entry##*:}
  # A successful connect means something is listening there.
  if (exec 3<>"/dev/tcp/127.0.0.1/${port}") 2>/dev/null; then
    echo "preflight: ${label} port ${port} on 127.0.0.1 is already in use" >&2
    taken=1
  fi
done

if [ "$taken" -ne 0 ]; then
  echo "preflight: free the port, or change it in infra/app.config.ts and scripts/app.env" >&2
  exit 1
fi
