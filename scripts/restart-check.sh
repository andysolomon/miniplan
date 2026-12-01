#!/usr/bin/env bash
# Proves state lives on the volumes, not in the pods, and that a database
# outage makes the server not ready without restarting it.
#
#   1. Writes a marker row to Postgres and a marker object to the bucket.
#   2. Scales Postgres to zero for longer than the liveness probe's budget
#      (3 x 10s). The server must go not ready and must not restart.
#   3. Scales Postgres back, then deletes postgres-0 and garage-0.
#   4. Waits for everything to be ready, checks the server's restart count is
#      unchanged, reads both markers back and removes them.
#
# A plain pod delete is too short to show step 2: with a fast shutdown and its
# data on the volume, Postgres is back in about a second, inside one readiness
# period.
#
# Run it against the local cluster after `pnpm infra:up`.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck disable=SC1091
source "$root/scripts/app.env"

k() { kubectl --context "$KUBE_CONTEXT" -n "$NAMESPACE" "$@"; }
psql_c() { k exec postgres-0 -- psql --username miniplan --dbname miniplan --tuples-only --no-align --command "$1"; }
step() { echo "restart-check: $*"; }
fail() { echo "restart-check: $*" >&2; exit 1; }

# The server pod has Node and the S3 SDK, and its env already points at the
# bucket, so objects are written and read from there.
s3() {
  k exec deploy/"$APP_NAME" -- node --input-type=module --eval "
    import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3'
    const client = new S3Client({ endpoint: process.env.AWS_ENDPOINT_URL, region: process.env.AWS_DEFAULT_REGION, forcePathStyle: true })
    const Bucket = process.env.AWS_S3_BUCKET_NAME
    const [op, Key, Body] = process.argv.slice(1)
    if (op === 'put') await client.send(new PutObjectCommand({ Bucket, Key, Body }))
    if (op === 'get') process.stdout.write(await (await client.send(new GetObjectCommand({ Bucket, Key }))).Body.transformToString())
    if (op === 'delete') await client.send(new DeleteObjectCommand({ Bucket, Key }))
  " "$@"
}

server() { k get pod -l "app.kubernetes.io/name=${APP_NAME}" -o jsonpath="$1"; }
server_restarts() { server '{.items[0].status.containerStatuses[0].restartCount}'; }
server_ready() { server '{.items[0].status.conditions[?(@.type=="Ready")].status}'; }

wait_stores() {
  k rollout status statefulset/postgres --timeout=180s >/dev/null
  k rollout status statefulset/garage --timeout=180s >/dev/null
  k wait --for=condition=Ready pod/postgres-0 pod/garage-0 --timeout=180s >/dev/null
}
wait_server() { k wait --for=condition=Ready pod -l "app.kubernetes.io/name=${APP_NAME}" --timeout=120s >/dev/null; }

marker="restart-check-$(date +%s)"
account="acct_${marker//-/_}"
key="restart-check/${marker}.html"

wait_stores
wait_server
restarts_before=$(server_restarts)

step "writing marker row ${account} and object ${key}"
psql_c "INSERT INTO accounts (id, name) VALUES ('${account}', '${marker}')" >/dev/null
s3 put "$key" "$marker"

step "scaling Postgres to zero"
k scale statefulset/postgres --replicas=0 >/dev/null
# Always bring Postgres back, even when a check below fails.
trap 'k scale statefulset/postgres --replicas=1 >/dev/null' EXIT
k wait --for=delete pod/postgres-0 --timeout=60s >/dev/null 2>&1 || true

not_ready=0
for _ in $(seq 1 30); do
  if [ "$(server_ready)" = "False" ]; then not_ready=1; break; fi
  sleep 1
done
[ "$not_ready" -eq 1 ] || fail "the server stayed ready with Postgres down"
step "server is not ready with Postgres down"

# Liveness fails a pod after 3 x 10s; stay down past that.
sleep 40
[ "$(server_restarts)" = "$restarts_before" ] || fail "the server restarted while Postgres was down"
step "server did not restart after 40s without Postgres"

step "scaling Postgres back to one"
k scale statefulset/postgres --replicas=1 >/dev/null
trap - EXIT
k wait --for=create pod/postgres-0 --timeout=60s >/dev/null
wait_stores
wait_server
step "server is ready again"

step "deleting postgres-0 and garage-0"
k delete pod postgres-0 garage-0 --wait=false >/dev/null
sleep 2
wait_stores
wait_server
step "both StatefulSets and the server are ready"

restarts_after=$(server_restarts)
[ "$restarts_after" = "$restarts_before" ] || fail "the server restarted (${restarts_before} -> ${restarts_after})"
step "server restarts: ${restarts_after} (unchanged)"

row=$(psql_c "SELECT name FROM accounts WHERE id = '${account}'")
object=$(s3 get "$key")
psql_c "DELETE FROM accounts WHERE id = '${account}'" >/dev/null
s3 delete "$key"

if [ "$row" != "$marker" ] || [ "$object" != "$marker" ]; then
  fail "markers did not survive (row='${row}', object='${object}')"
fi
step "marker row and marker object survived the restarts"
