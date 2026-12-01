import * as Kubernetes from '@alchemy.run/kubernetes'
import type { Input } from 'alchemy'
import type { LocalCluster } from '@alchemy.run/kubernetes'
import * as Effect from 'effect/Effect'
import { createHash } from 'node:crypto'
import type { AppConfig } from './app.config.ts'
import type { Namespace } from './namespace.ts'

/** The image has no user of its own; run as the same id as the server. */
const GARAGE_UID = 1000
const S3_PORT = 3900
const RPC_PORT = 3901

export interface Garage {
  /** S3 endpoint inside the cluster. */
  readonly endpoint: string
  readonly bucket: string
  readonly region: string
}

/**
 * One Garage node on a persistent volume, with replication factor 1.
 *
 * `garage server --single-node --default-bucket` lays out the single-node
 * cluster, creates the access key from `GARAGE_DEFAULT_ACCESS_KEY` and
 * `GARAGE_DEFAULT_SECRET_KEY`, and the bucket from `GARAGE_DEFAULT_BUCKET`, on
 * every start. When they already exist it leaves them alone, so there is no
 * init Job and a restart changes nothing.
 *
 * The pod template carries a hash of `garage.toml`, so changing the file
 * rolls the pod and leaving it alone does not.
 */
export const provideGarage = (
  cluster: LocalCluster,
  namespace: Namespace,
  config: AppConfig,
  secretName: Input<string>,
) =>
  Effect.gen(function* () {
    const { garage } = config
    const name = 'garage'
    const labels = { 'app.kubernetes.io/name': name }
    const toml = garageToml(garage.region)
    const status = { exec: { command: ['/garage', 'status'] } }

    const configMap = yield* Kubernetes.Manifest('GarageConfig', {
      cluster,
      manifest: {
        apiVersion: 'v1',
        kind: 'ConfigMap',
        metadata: { name, namespace: namespace.ref, labels },
        data: { 'garage.toml': toml },
      },
    })

    yield* Kubernetes.Manifest('GarageService', {
      cluster,
      manifest: {
        apiVersion: 'v1',
        kind: 'Service',
        metadata: { name, namespace: namespace.ref, labels },
        spec: {
          clusterIP: 'None',
          selector: labels,
          ports: [{ name: 's3', port: S3_PORT, targetPort: 's3' }],
        },
      },
    })

    yield* Kubernetes.Manifest('Garage', {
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
            metadata: {
              labels,
              annotations: {
                'miniplan.dev/garage-toml': createHash('sha256').update(toml).digest('hex').slice(0, 16),
              },
            },
            spec: {
              automountServiceAccountToken: false,
              terminationGracePeriodSeconds: 30,
              securityContext: {
                runAsNonRoot: true,
                runAsUser: GARAGE_UID,
                runAsGroup: GARAGE_UID,
                fsGroup: GARAGE_UID,
                seccompProfile: { type: 'RuntimeDefault' },
              },
              containers: [
                {
                  name,
                  image: garage.image,
                  command: ['/garage', 'server', '--single-node', '--default-bucket'],
                  ports: [
                    { name: 's3', containerPort: S3_PORT },
                    { name: 'rpc', containerPort: RPC_PORT },
                  ],
                  env: [{ name: 'GARAGE_DEFAULT_BUCKET', value: garage.bucket }],
                  // GARAGE_RPC_SECRET, GARAGE_DEFAULT_ACCESS_KEY, GARAGE_DEFAULT_SECRET_KEY
                  envFrom: [{ secretRef: { name: secretName } }],
                  volumeMounts: [
                    { name: 'config', mountPath: '/etc/garage.toml', subPath: 'garage.toml', readOnly: true },
                    { name: 'data', mountPath: '/var/lib/garage' },
                  ],
                  readinessProbe: { ...status, periodSeconds: 5, timeoutSeconds: 3 },
                  livenessProbe: {
                    tcpSocket: { port: 's3' },
                    initialDelaySeconds: 10,
                    periodSeconds: 15,
                    failureThreshold: 4,
                  },
                  resources: garage.resources,
                  securityContext: {
                    allowPrivilegeEscalation: false,
                    readOnlyRootFilesystem: true,
                    capabilities: { drop: ['ALL'] },
                  },
                },
              ],
              volumes: [{ name: 'config', configMap: { name: configMap.name } }],
            },
          },
          volumeClaimTemplates: [
            {
              metadata: { name: 'data' },
              spec: {
                accessModes: ['ReadWriteOnce'],
                resources: { requests: { storage: garage.storage } },
              },
            },
          ],
        },
      },
    })

    return {
      endpoint: `http://${name}.${namespace.name}.svc.cluster.local:${S3_PORT}`,
      bucket: garage.bucket,
      region: garage.region,
    } satisfies Garage
  })

/**
 * Metadata and data share the one volume. SQLite keeps the metadata, which
 * suits one node. The RPC secret comes from `GARAGE_RPC_SECRET` in the
 * environment, so it is not in this file.
 */
function garageToml(region: string): string {
  return [
    'metadata_dir = "/var/lib/garage/meta"',
    'data_dir = "/var/lib/garage/data"',
    'db_engine = "sqlite"',
    'replication_factor = 1',
    `rpc_bind_addr = "[::]:${RPC_PORT}"`,
    `rpc_public_addr = "127.0.0.1:${RPC_PORT}"`,
    '',
    '[s3_api]',
    `s3_region = "${region}"`,
    `api_bind_addr = "[::]:${S3_PORT}"`,
    'root_domain = ".s3.garage.localhost"',
    '',
  ].join('\n')
}
