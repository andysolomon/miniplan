import * as Kubernetes from '@alchemy.run/kubernetes'
import type { LocalCluster } from '@alchemy.run/kubernetes'
import * as Effect from 'effect/Effect'
import type { AppConfig } from './app.config.ts'
import { firstSet } from './env.ts'
import type { Namespace } from './namespace.ts'
import type { Garage } from './garage.ts'
import type { ResolvedSecrets } from './secrets.ts'

const APP_UID = 1000

export interface Workload {
  readonly imageUri: unknown
  readonly serviceName: string
  readonly deploymentName: string
}

export const provideWorkload = (
  cluster: LocalCluster,
  namespace: Namespace,
  config: AppConfig,
  secrets: ResolvedSecrets,
  garage: Garage,
) =>
  Effect.gen(function* () {
    const image = yield* Kubernetes.Deployment('Image', {
      cluster,
      name: `${config.name}-image`,
      namespace: namespace.ref,
      context: '..',
      port: config.appPort,
      replicas: 0,
      serviceType: 'ClusterIP',
      resources: config.resources,
      podTemplate: {
        spec: {
          automountServiceAccountToken: false,
          terminationGracePeriodSeconds: 30,
          securityContext: podSecurity(),
        },
      },
    })

    const labels = { 'app.kubernetes.io/name': config.name }
    yield* Kubernetes.Manifest('App', {
      cluster,
      manifest: {
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        metadata: { name: config.name, namespace: namespace.ref, labels },
        spec: {
          replicas: config.replicas,
          strategy: rollout(config),
          selector: { matchLabels: labels },
          template: {
            metadata: { labels },
            spec: {
              serviceAccountName: image.serviceAccountName,
              automountServiceAccountToken: false,
              terminationGracePeriodSeconds: 30,
              securityContext: podSecurity(),
              containers: [
                {
                  name: config.name,
                  image: image.imageUri,
                  imagePullPolicy: 'IfNotPresent',
                  ports: [{ name: 'http', containerPort: config.appPort }],
                  env: containerEnv(config, garage),
                  envFrom: [{ secretRef: { name: secrets.appSecretName } }],
                  resources: config.resources,
                  securityContext: {
                    allowPrivilegeEscalation: false,
                    capabilities: { drop: ['ALL'] },
                    runAsNonRoot: true,
                    runAsUser: APP_UID,
                    runAsGroup: APP_UID,
                    seccompProfile: { type: 'RuntimeDefault' },
                  },
                  startupProbe: probe('/livez', config.appPort, {
                    periodSeconds: 2,
                    failureThreshold: 30,
                  }),
                  readinessProbe: probe('/readyz', config.appPort, { periodSeconds: 5 }),
                  livenessProbe: probe('/livez', config.appPort, {
                    periodSeconds: 10,
                    failureThreshold: 3,
                  }),
                },
              ],
            },
          },
        },
      },
    })

    return {
      imageUri: image.imageUri,
      serviceName: config.name,
      deploymentName: config.name,
    }
  })

function podSecurity(): Record<string, unknown> {
  return {
    runAsNonRoot: true,
    runAsUser: APP_UID,
    runAsGroup: APP_UID,
    fsGroup: APP_UID,
    seccompProfile: { type: 'RuntimeDefault' },
  }
}

function rollout(config: AppConfig): Record<string, unknown> {
  if (config.strategy === 'Recreate') return { type: 'Recreate' }
  return { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } }
}

function publicBaseUrl(config: AppConfig): string | undefined {
  const configured = firstSet('MINIPLAN_PUBLIC_BASE_URL', 'POSTPLAN_PUBLIC_BASE_URL')
  if (configured) return configured
  return config.publish === 'none' ? `http://127.0.0.1:${config.hostPort}` : undefined
}

function containerEnv(config: AppConfig, garage: Garage): Array<{ name: string; value: string }> {
  const values = new Map<string, string>([
    ['HOST', '0.0.0.0'],
    ['PORT', String(config.appPort)],
    ['AWS_ENDPOINT_URL', garage.endpoint],
    ['AWS_S3_BUCKET_NAME', garage.bucket],
    ['AWS_DEFAULT_REGION', garage.region],
    ...(publicBaseUrl(config) === undefined
      ? []
      : [['MINIPLAN_PUBLIC_BASE_URL', publicBaseUrl(config)!] as const]),
    ...(config.keyPage && config.publish === 'none' ? [['MINIPLAN_KEY_PAGE', 'open'] as const] : []),
    ...Object.entries(config.env),
  ])
  return [...values].map(([name, value]) => ({ name, value }))
}

function probe(
  path: string,
  port: number,
  timing: { periodSeconds: number; failureThreshold?: number },
): Record<string, unknown> {
  return {
    httpGet: { path, port },
    timeoutSeconds: 2,
    periodSeconds: timing.periodSeconds,
    ...(timing.failureThreshold === undefined ? {} : { failureThreshold: timing.failureThreshold }),
  }
}
