import { PgClient } from "@effect/sql-pg"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Duration from "effect/Duration"
import * as Layer from "effect/Layer"
import * as Redacted from "effect/Redacted"
import * as Scheduler from "effect/Scheduler"
import { HttpRouter, HttpServer } from "effect/http"
import { AppRoutes } from "./http/app.ts"
import { layerR2, type R2BucketLike } from "./storage/DraftStorageR2.ts"

export interface HyperdriveLike {
  readonly connectionString: string
}

export interface WorkerEnv {
  readonly HYPERDRIVE?: HyperdriveLike
  readonly DATABASE_URL?: string
  readonly DRAFTS: R2BucketLike
  readonly MINIPLAN_PUBLIC_BASE_URL?: string
  readonly POSTPLAN_PUBLIC_BASE_URL?: string
  readonly MINIPLAN_SESSION_SECRET?: string
  readonly POSTPLAN_SESSION_SECRET?: string
  readonly MINIPLAN_BOOTSTRAP_API_KEY?: string
  readonly POSTPLAN_BOOTSTRAP_API_KEY?: string
  readonly MINIPLAN_KEY_PAGE?: string
  readonly SHOO_BASE_URL?: string
  readonly MAX_ACCOUNT_HTML_BYTES?: string
  readonly MAX_LARGE_HTML_BYTES?: string
  readonly MAX_PAGES_PER_UPLOAD?: string
  readonly UPLOAD_IP_RATE_LIMIT_WINDOW_MS?: string
  readonly UPLOAD_IP_RATE_LIMIT_MAX?: string
  readonly UPLOAD_RATE_LIMIT_WINDOW_MS?: string
  readonly UPLOAD_RATE_LIMIT_MAX?: string
  readonly KEY_MINT_RATE_LIMIT_WINDOW_MS?: string
  readonly KEY_MINT_RATE_LIMIT_MAX?: string
}

const SyncScheduler = Layer.succeed(Scheduler.Scheduler, new Scheduler.MixedScheduler("sync"))

const stringEnvOf = (env: WorkerEnv): Record<string, string> => {
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string") result[key] = value
  }
  return result
}

const databaseLayerOf = (env: WorkerEnv) => {
  const connectionString = env.HYPERDRIVE?.connectionString ?? env.DATABASE_URL
  if (!connectionString) {
    throw new Error("Missing HYPERDRIVE binding or DATABASE_URL environment variable.")
  }
  return PgClient.layer({
    url: Redacted.make(connectionString),
    connectTimeout: Duration.seconds(5),
    maxConnections: 1,
    minConnections: 0,
    prepare: false,
    applicationName: "miniplan"
  })
}

export const handleWorkerRequest = async (request: Request, env: WorkerEnv): Promise<Response> => {
  const appLayer = AppRoutes.pipe(
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: stringEnvOf(env) }))),
    Layer.provide([databaseLayerOf(env), layerR2(env.DRAFTS), HttpServer.layerServices]),
    Layer.provideMerge(SyncScheduler)
  )
  const app = HttpRouter.toWebHandler(appLayer)
  try {
    return await app.handler(request)
  } finally {
    await app.dispose()
  }
}

export default {
  fetch: (request: Request, env: WorkerEnv): Promise<Response> => handleWorkerRequest(request, env)
}
