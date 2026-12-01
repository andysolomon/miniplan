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

/**
 * Secret names as resource outputs, so a pod that mounts one is applied only
 * after the Secret exists.
 */
export interface ResolvedSecrets {
  /** `DATABASE_URL`, the S3 key pair, the Bootstrap Key and any opted-in `secretKeys`, for the server. */
  readonly appSecretName: Input<string>
  /** `POSTGRES_PASSWORD`, for the Postgres pod. */
  readonly postgresSecretName: Input<string>
  /** The RPC secret and the default key pair, for the Garage pod. */
  readonly garageSecretName: Input<string>
  /** Set only for `publish: "named"`. */
  readonly tunnelSecretName: Input<string> | undefined
}

/**
 * Credentials come from the gitignored `.env` (written by
 * `scripts/gen-env.mjs`) and reach pods only through these Secrets, mounted
 * with `envFrom`. Values are `Redacted`: the applier unwraps them on the wire,
 * and state, logs and errors keep the placeholder.
 *
 * Each workload gets its own Secret holding only what it needs. The server's
 * `DATABASE_URL` is built here from the Postgres password and Service name.
 *
 * A named tunnel reads `CLOUDFLARE_TUNNEL_TOKEN` into its own Secret, which
 * is not mounted into the app.
 */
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
    const bootstrapApiKey = yield* required('POSTPLAN_BOOTSTRAP_API_KEY')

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
      POSTPLAN_BOOTSTRAP_API_KEY: bootstrapApiKey,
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

/** A key the stack cannot run without. The error names the key, never the value. */
const required = (key: string) =>
  Config.Redacted(key).pipe(
    Config.option,
    Effect.flatMap((value) =>
      Option.isSome(value) && Redacted.value(value.value).length > 0
        ? Effect.succeed(value.value)
        : Effect.die(new Error(`${key} is missing from .env. Run \`node scripts/gen-env.mjs\` (pnpm infra:up does).`)),
    ),
  )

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
