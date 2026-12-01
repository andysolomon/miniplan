import * as Kubernetes from '@alchemy.run/kubernetes'
import type { LocalCluster } from '@alchemy.run/kubernetes'
import * as Effect from 'effect/Effect'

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
