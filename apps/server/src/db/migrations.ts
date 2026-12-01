import * as Effect from "effect/Effect"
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
