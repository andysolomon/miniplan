# Postgres and an S3 store inside the cluster

miniplan keeps metadata in Postgres and HTML bytes in an S3-compatible object store (Garage), both as StatefulSets on persistent volumes inside the kind cluster. A local app this small could keep everything in one SQLite file or put the HTML in Postgres. We chose the split because miniplan rehearses bigplan: each part must have a cloud counterpart (managed Postgres, an S3 or R2 bucket), and the server should move to the cloud by changing configuration only.

Garage was picked over MinIO because MinIO's image is no longer on Docker Hub, and Garage is small enough for a machine that is short on memory.

## Consequences

- The server reaches storage only through one Effect service. bigplan swaps the layer behind it, not the callers.
- Garage bootstraps itself: `garage server --single-node --default-bucket` creates the layout, the key and the bucket from environment variables, so the stack needs no init Job.
- State is disposable: deleting the cluster deletes every Draft. miniplan has no backup.
