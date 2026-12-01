#!/usr/bin/env bash
# Fetches the Postplan source that miniplan follows into .upstream/ (gitignored).
#
# The npm tarball holds the MIT-licensed server and CLI. It is the behavioural
# spec (docs/adr/0001): read .upstream/package/src before porting a feature.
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
