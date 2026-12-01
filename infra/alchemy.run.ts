/**
 * miniplan, in its own kind cluster:
 *
 *   kind cluster (+ local image registry, loopback NodePort)
 *     └─ namespace
 *          ├─ Secrets (from the gitignored .env)
 *          ├─ Postgres StatefulSet + volume
 *          ├─ Garage StatefulSet + volume (makes its own key and bucket)
 *          ├─ image Deployment (scaled to zero; builds and pushes the image)
 *          ├─ serving Deployment / Service
 *          └─ optional cloudflared tunnel
 *
 *   pnpm infra:up      create or update everything
 *   pnpm infra:plan    show what would change
 *   pnpm infra:down    tear it all down, cluster included
 *   pnpm url           print the local address, and the quick-tunnel address
 *
 * Change the app in app.config.ts. The modules next to this file are the
 * pieces: cluster, namespace, secrets, postgres, garage, workload, exposure.
 */
import * as Kubernetes from '@alchemy.run/kubernetes'
import * as Alchemy from 'alchemy'
import * as Effect from 'effect/Effect'
import { appConfig } from './app.config.ts'
import { provideCluster } from './cluster.ts'
import { loadLocalEnv, stageFromArgv } from './env.ts'
import { provideExposure } from './exposure.ts'
import { provideGarage } from './garage.ts'
import { provideNamespace } from './namespace.ts'
import { providePostgres } from './postgres.ts'
import { provideSecrets } from './secrets.ts'
import { provideWorkload } from './workload.ts'

if (stageFromArgv() !== 'prod') loadLocalEnv()

export default Alchemy.Stack(
  appConfig.stackName,
  {
    providers: Kubernetes.providers(),
    state: Alchemy.localState(),
    secrets: ({ stage }) => (stage === 'prod' ? [] : [Alchemy.Secrets.DotEnv()]),
  },
  Effect.gen(function* () {
    const cluster = yield* provideCluster(appConfig)
    const namespace = yield* provideNamespace(cluster, appConfig.name)

    const secrets = yield* provideSecrets(cluster, namespace, appConfig)
    yield* providePostgres(cluster, namespace, appConfig, secrets.postgresSecretName)
    const garage = yield* provideGarage(cluster, namespace, appConfig, secrets.garageSecretName)
    const workload = yield* provideWorkload(cluster, namespace, appConfig, secrets, garage)
    yield* provideExposure(cluster, namespace, appConfig, workload, secrets)

    return {
      local: `http://127.0.0.1:${appConfig.hostPort}`,
      publish: appConfig.publish,
      kubeContext: cluster.context,
      namespace: appConfig.name,
      image: workload.imageUri,
    }
  }),
)
