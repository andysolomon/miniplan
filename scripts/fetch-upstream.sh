#!/usr/bin/env bash
set -euo pipefail

version=0.0.6
root=$(cd "$(dirname "$0")/.." && pwd)
dest="$root/.upstream"

rm -rf "$dest"
mkdir -p "$dest"
cd "$dest"
npm pack "postplan@${version}" --silent >/dev/null
tar -xzf "postplan-${version}.tgz"
rm "postplan-${version}.tgz"

echo "upstream: postplan@${version} is in .upstream/package"
