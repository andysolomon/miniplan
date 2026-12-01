#!/usr/bin/env bash
set -euo pipefail

if docker info >/dev/null 2>&1; then
  exec "$@"
fi

if getent group docker | tr ',:' '\n\n' | grep -qx "$(id -un)"; then
  printf -v command '%q ' "$@"
  exec newgrp docker <<EOF_NEWGRP
$command
EOF_NEWGRP
fi

echo "Docker isn't reachable: start it, or add $(id -un) to the docker group." >&2
exit 1
