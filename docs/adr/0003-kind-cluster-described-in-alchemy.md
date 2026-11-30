# The kind cluster is described in Alchemy

The cluster, its registry and every Kubernetes object are declared in an Alchemy stack (`@alchemy.run/kubernetes`), copied from `andysolomon/kind-app-template`. There is no kind config file, no Helm chart and no directory of YAML manifests. kind's own docs lead with `kind create cluster --config` and `kubectl apply`, so a reader may look for those files and not find them.

We chose Alchemy because the account-level `platform` repo and the template already use it, and because bigplan can keep the same stack and swap `Kubernetes.LocalCluster` for a hosted cluster at the template's `prod` seam.

miniplan gets its own cluster instead of sharing one, following the template's rule of one cluster per app: host port 4210, node port 30210, registry port 5030.

## Consequences

- Alchemy and `@alchemy.run/kubernetes` are pinned at `2.0.0-beta.87`, a beta. Upgrades are deliberate.
- Postgres and Garage are plain `Kubernetes.Manifest` objects, because the provider's Deployment helper cannot express StatefulSets, probes or volume claims.
- A dedicated cluster costs memory on a machine that already runs four.
