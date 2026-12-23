import * as Effect from "effect/Effect"
import { Migrator, SqlClient } from "effect/sql"
import initial from "./migrations/0001_initial.ts"
import groups from "./migrations/0002_groups.ts"
import groupDrafts from "./migrations/0003_group_drafts.ts"
import draftReadings from "./migrations/0004_draft_readings.ts"
import uploadKeys from "./migrations/0005_upload_keys.ts"

const table = "effect_sql_migrations"

const migrations = {
  "0001_initial": initial,
  "0002_groups": groups,
  "0003_group_drafts": groupDrafts,
  "0004_draft_readings": draftReadings,
  "0005_upload_keys": uploadKeys
}

export const latestMigration = 5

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
