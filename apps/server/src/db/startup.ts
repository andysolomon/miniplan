import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Schedule from "effect/Schedule"
import { bootstrapApiKey } from "../config.ts"
import { ensureBootstrapApiKey } from "../domain/api-keys.ts"
import { runMigrations } from "./migrations.ts"

/**
 * What every start does to the database: apply pending migrations, then
 * insert the Bootstrap Key when `POSTPLAN_BOOTSTRAP_API_KEY` is set. Both
 * steps are idempotent, so running it again changes nothing.
 */
export const prepareDatabase = Effect.gen(function*() {
  const applied = yield* runMigrations
  yield* Effect.logInfo(
    applied.length === 0
      ? "migrations: up to date"
      : `migrations: applied ${applied.map(([id, name]) => `${id}_${name}`).join(", ")}`
  )
  const key = yield* bootstrapApiKey
  if (Option.isSome(key) && Redacted.value(key.value) !== "") {
    yield* ensureBootstrapApiKey(key.value)
    yield* Effect.logInfo("bootstrap key: in place")
  } else {
    yield* Effect.logWarning("bootstrap key: POSTPLAN_BOOTSTRAP_API_KEY is not set")
  }
})

/**
 * Runs `prepareDatabase` in the background once the server is up, retrying
 * every two seconds until Postgres answers. The server keeps answering
 * `/livez` meanwhile, and `/readyz` stays 503 until the newest migration is in.
 */
export const PrepareOnStart = Layer.effectDiscard(
  prepareDatabase.pipe(
    Effect.tapError((error) => Effect.logWarning("database preparation failed, retrying", error)),
    Effect.retry(Schedule.spaced("2 seconds")),
    Effect.forkScoped
  )
)
