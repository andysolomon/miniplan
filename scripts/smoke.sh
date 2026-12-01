#!/usr/bin/env bash
# Checks /livez, /healthz and /readyz against the loopback port, or against a
# URL passed as the first argument.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck disable=SC1091
source "$root/scripts/app.env"

base=${1:-http://127.0.0.1:${HOST_PORT}}
base=${base%/}

for path in /livez /healthz /readyz; do
  body=$(curl --silent --show-error --fail --max-time 10 "${base}${path}")
  case $body in
    *'"ok":true'*) ;;
    *)
      echo "smoke: ${path} was not ok: ${body}" >&2
      exit 1
      ;;
  esac
done

echo "smoke: ${base} ok"
