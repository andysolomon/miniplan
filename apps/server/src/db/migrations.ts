import * as Effect from "effect/Effect"
import { Migrator, SqlClient } from "effect/sql"
import initial from "./migrations/0001_initial.ts"
import groups from "./migrations/0002_groups.ts"

const table = "effect_sql_migrations"

const migrations = {
  "0001_initial": initial,
  "0002_groups": groups
}

export const latestMigration = 2

export const runMigrations = Migrator.make({})({
  loader: Migrator.fromRecord(migrations),
  table
})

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
