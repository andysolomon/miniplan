import * as Kubernetes from '@alchemy.run/kubernetes'
import type { Input } from 'alchemy'
import type { LocalCluster } from '@alchemy.run/kubernetes'
import * as Config from 'effect/Config'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Redacted from 'effect/Redacted'
import type { AppConfig } from './app.config.ts'
import type { Namespace } from './namespace.ts'
import { postgresHost } from './postgres.ts'

export interface ResolvedSecrets {
  readonly appSecretName: Input<string>
  readonly postgresSecretName: Input<string>
  readonly garageSecretName: Input<string>
  readonly tunnelSecretName: Input<string> | undefined
}

export const provideSecrets = (
  cluster: LocalCluster,
  namespace: Namespace,
  config: AppConfig,
) =>
  Effect.gen(function* () {
    const postgresPassword = yield* required('POSTGRES_PASSWORD')
    const accessKeyId = yield* required('AWS_ACCESS_KEY_ID')
    const secretAccessKey = yield* required('AWS_SECRET_ACCESS_KEY')
    const rpcSecret = yield* required('GARAGE_RPC_SECRET')
    const bootstrapApiKey = yield* required('MINIPLAN_BOOTSTRAP_API_KEY', 'POSTPLAN_BOOTSTRAP_API_KEY')

    const { user, database } = config.postgres
    const databaseUrl = Redacted.make(
      `postgres://${user}:${encodeURIComponent(Redacted.value(postgresPassword))}@${postgresHost(namespace.name)}:5432/${database}`,
    )

    const extra: Array<readonly [string, Redacted.Redacted<string>]> = []
    for (const key of config.secretKeys) {
      const value = yield* Config.option(Config.Redacted(key))
      if (Option.isNone(value)) continue
      if (Redacted.value(value.value).length === 0) continue
      extra.push([key, value.value])
    }

    const postgresSecret = yield* secret('PostgresSecret', cluster, namespace, 'postgres-env', {
      POSTGRES_PASSWORD: postgresPassword,
    })

    const garageSecret = yield* secret('GarageSecret', cluster, namespace, 'garage-env', {
      GARAGE_RPC_SECRET: rpcSecret,
      GARAGE_DEFAULT_ACCESS_KEY: accessKeyId,
      GARAGE_DEFAULT_SECRET_KEY: secretAccessKey,
    })

    const appSecret = yield* secret('AppSecret', cluster, namespace, `${config.name}-env`, {
      ...Object.fromEntries(extra),
      DATABASE_URL: databaseUrl,
      AWS_ACCESS_KEY_ID: accessKeyId,
      AWS_SECRET_ACCESS_KEY: secretAccessKey,
      MINIPLAN_BOOTSTRAP_API_KEY: bootstrapApiKey,
    })

    const names = {
      appSecretName: appSecret.name,
      postgresSecretName: postgresSecret.name,
      garageSecretName: garageSecret.name,
    }
    if (config.publish !== 'named') {
      return { ...names, tunnelSecretName: undefined } satisfies ResolvedSecrets
    }

    const token = yield* Config.Redacted('CLOUDFLARE_TUNNEL_TOKEN')
    if (Redacted.value(token).length === 0) {
      return yield* Effect.die(new Error('CLOUDFLARE_TUNNEL_TOKEN is empty'))
    }
    const tunnelSecret = yield* secret('TunnelSecret', cluster, namespace, `${config.name}-tunnel`, {
      CLOUDFLARE_TUNNEL_TOKEN: token,
    })
    return { ...names, tunnelSecretName: tunnelSecret.name } satisfies ResolvedSecrets
  })

export const required = (key: string, oldKey?: string) =>
  Effect.gen(function* () {
    for (const name of oldKey === undefined ? [key] : [key, oldKey]) {
      const value = yield* Config.option(Config.Redacted(name))
      if (Option.isSome(value) && Redacted.value(value.value).trim().length > 0) return value.value
    }
    return yield* Effect.die(
      new Error(`${key} is missing from .env. Run \`node scripts/gen-env.mjs\` (pnpm infra:up does).`),
    )
  })

const secret = (
  id: string,
  cluster: LocalCluster,
  namespace: Namespace,
  name: string,
  stringData: Record<string, Redacted.Redacted<string>>,
) =>
  Kubernetes.Manifest(id, {
    cluster,
    manifest: {
      apiVersion: 'v1',
      kind: 'Secret',
      metadata: { name, namespace: namespace.ref },
      type: 'Opaque',
      stringData,
    },
  })
