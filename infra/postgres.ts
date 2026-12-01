import * as Kubernetes from '@alchemy.run/kubernetes'
import type { Input } from 'alchemy'
import type { LocalCluster } from '@alchemy.run/kubernetes'
import * as Effect from 'effect/Effect'
import type { AppConfig } from './app.config.ts'
import type { Namespace } from './namespace.ts'

/** The image's `postgres` user. Its data directory is owned by this id. */
const POSTGRES_UID = 999

const NAME = 'postgres'

/** The Service's DNS name inside the cluster. */
export const postgresHost = (namespace: string) => `${NAME}.${namespace}.svc.cluster.local`

export interface Postgres {
  /** In-cluster host name of the Service. */
  readonly host: string
  readonly port: number
}

/**
 * One Postgres pod on a persistent volume.
 *
 * The 18 image keeps its data in `/var/lib/postgresql/18/docker` (its
 * `PGDATA`) and declares `/var/lib/postgresql` as the volume, so the claim
 * mounts there. kind's storage class keeps the volume across pod restarts,
 * not across `infra:down`.
 *
 * The headless Service gives the pod a stable DNS name. While the pod is not
 * ready the name does not resolve, so the server fails fast and reports
 * itself not ready instead of hanging.
 */
export const providePostgres = (
  cluster: LocalCluster,
  namespace: Namespace,
  config: AppConfig,
  secretName: Input<string>,
) =>
  Effect.gen(function* () {
    const { postgres } = config
    const name = NAME
    const labels = { 'app.kubernetes.io/name': name }
    const pgIsReady = {
      exec: { command: ['pg_isready', '--host', '127.0.0.1', '--username', postgres.user, '--dbname', postgres.database] },
    }

    yield* Kubernetes.Manifest('PostgresService', {
      cluster,
      manifest: {
        apiVersion: 'v1',
        kind: 'Service',
        metadata: { name, namespace: namespace.ref, labels },
        spec: {
          clusterIP: 'None',
          selector: labels,
          ports: [{ name: 'postgres', port: 5432, targetPort: 'postgres' }],
        },
      },
    })

    yield* Kubernetes.Manifest('Postgres', {
      cluster,
      manifest: {
        apiVersion: 'apps/v1',
        kind: 'StatefulSet',
        metadata: { name, namespace: namespace.ref, labels },
        spec: {
          serviceName: name,
          replicas: 1,
          selector: { matchLabels: labels },
          template: {
            metadata: { labels },
            spec: {
              automountServiceAccountToken: false,
              terminationGracePeriodSeconds: 30,
              securityContext: {
                runAsNonRoot: true,
                runAsUser: POSTGRES_UID,
                runAsGroup: POSTGRES_UID,
                fsGroup: POSTGRES_UID,
                seccompProfile: { type: 'RuntimeDefault' },
              },
              containers: [
                {
                  name,
                  image: postgres.image,
                  ports: [{ name: 'postgres', containerPort: 5432 }],
                  env: [
                    { name: 'POSTGRES_USER', value: postgres.user },
                    { name: 'POSTGRES_DB', value: postgres.database },
                  ],
                  // POSTGRES_PASSWORD
                  envFrom: [{ secretRef: { name: secretName } }],
                  volumeMounts: [{ name: 'data', mountPath: '/var/lib/postgresql' }],
                  // Kubernetes stops containers with SIGTERM, which Postgres
                  // treats as a smart shutdown: open sessions carry on until
                  // the grace period ends. The image's own stop signal is
                  // SIGINT, a fast shutdown, so do that first; clients see the
                  // restart at once instead of 30 seconds later.
                  lifecycle: { preStop: { exec: { command: ['pg_ctl', 'stop', '--mode=fast'] } } },
                  readinessProbe: { ...pgIsReady, periodSeconds: 5, timeoutSeconds: 3 },
                  livenessProbe: {
                    ...pgIsReady,
                    initialDelaySeconds: 30,
                    periodSeconds: 15,
                    timeoutSeconds: 5,
                    failureThreshold: 4,
                  },
                  resources: postgres.resources,
                  securityContext: {
                    allowPrivilegeEscalation: false,
                    capabilities: { drop: ['ALL'] },
                  },
                },
              ],
            },
          },
          volumeClaimTemplates: [
            {
              metadata: { name: 'data' },
              spec: {
                accessModes: ['ReadWriteOnce'],
                resources: { requests: { storage: postgres.storage } },
              },
            },
          ],
        },
      },
    })

    return { host: postgresHost(namespace.name), port: 5432 } satisfies Postgres
  })
