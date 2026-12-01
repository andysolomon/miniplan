import * as Kubernetes from '@alchemy.run/kubernetes'
import type { LocalCluster } from '@alchemy.run/kubernetes'
import * as Effect from 'effect/Effect'

/**
 * The app's namespace, in two forms.
 *
 * Alchemy applies resources in parallel and orders them only by the outputs
 * they read. An object whose `metadata.namespace` is the plain string can
 * reach the API server before the Namespace exists and fail with 404, so
 * every namespaced object uses `ref`, the Namespace resource's own output,
 * and waits for it. `name` is for DNS names and other strings.
 */
export const provideNamespace = (cluster: LocalCluster, name: string) =>
  Effect.gen(function* () {
    const namespace = yield* Kubernetes.Manifest('Namespace', {
      cluster,
      manifest: {
        apiVersion: 'v1',
        kind: 'Namespace',
        metadata: { name },
      },
    })
    return { name, ref: namespace.name }
  })

export type Namespace = Effect.Success<ReturnType<typeof provideNamespace>>
