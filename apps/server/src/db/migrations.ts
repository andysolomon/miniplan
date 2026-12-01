import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schedule from "effect/Schedule"
import { Migrator, SqlClient } from "effect/sql"
import initial from "./migrations/0001_initial.ts"

/** Effect's migration bookkeeping table. */
const table = "effect_sql_migrations"

const migrations = {
  "0001_initial": initial
}

/** The id of the newest migration. `/readyz` waits for the database to reach it. */
export const latestMigration = 1

/**
 * Applies pending migrations in one transaction under a table lock, so two
 * server pods starting together cannot both apply them.
 */
export const runMigrations = Migrator.make({})({
  loader: Migrator.fromRecord(migrations),
  table
})

/** The newest applied migration id, or `null` before the first run. */
export const currentMigration = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const [exists] = yield* sql<{ readonly found: boolean }>`
    SELECT to_regclass(${table}) IS NOT NULL AS found
  `
  if (exists?.found !== true) return null
  const [row] = yield* sql<{ readonly version: number | null }>`
    SELECT max(migration_id) AS version FROM ${sql(table)}
  `
  return row?.version ?? null
})

/**
 * Runs the migrations in the background once the server is up, retrying
 * every two seconds until Postgres answers. The server keeps answering
 * `/livez` meanwhile, and `/readyz` stays 503 until the newest migration is in.
 */
export const MigrateOnStart = Layer.effectDiscard(
  runMigrations.pipe(
    Effect.tapError((error) => Effect.logWarning("migrations failed, retrying", error)),
    Effect.retry(Schedule.spaced("2 seconds")),
    Effect.tap((applied) =>
      Effect.logInfo(
        applied.length === 0
          ? "migrations: up to date"
          : `migrations: applied ${applied.map(([id, name]) => `${id}_${name}`).join(", ")}`
      )
    ),
    Effect.forkScoped
  )
)
