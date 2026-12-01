import { assert, layer } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { SqlClient } from "effect/sql"
import { describe } from "vitest"
import { currentMigration, latestMigration, runMigrations } from "../src/db/migrations.ts"
import { hasTestDatabase, TestDatabaseLive } from "./helpers/database.ts"

/** Upstream's seven tables (`postplan@0.0.6`, `src/db.js`). */
const upstreamTables = [
  "accounts",
  "api_keys",
  "draft_pages",
  "draft_versions",
  "drafts",
  "identities",
  "upload_events"
]

describe.skipIf(!hasTestDatabase)("migrations", () => {
  layer(TestDatabaseLive)((it) => {
    it.effect("create upstream's seven tables", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const rows = yield* sql<{ readonly table_name: string }>`
          SELECT table_name FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name <> 'effect_sql_migrations'
          ORDER BY table_name
        `
        assert.deepStrictEqual(rows.map((row) => row.table_name), upstreamTables)
      }))

    it.effect("carry upstream's later columns", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const rows = yield* sql<{ readonly column: string }>`
          SELECT table_name || '.' || column_name AS column FROM information_schema.columns
          WHERE table_schema = 'public'
            AND (table_name, column_name) IN (
              ('accounts', 'flags'), ('drafts', 'slug'), ('drafts', 'favorited_at'),
              ('draft_versions', 'page_count'), ('draft_versions', 'ci_actor')
            )
          ORDER BY 1
        `
        assert.deepStrictEqual(rows.map((row) => row.column), [
          "accounts.flags",
          "draft_versions.ci_actor",
          "draft_versions.page_count",
          "drafts.favorited_at",
          "drafts.slug"
        ])
      }))

    it.effect("record the latest version, and a second run applies nothing", () =>
      Effect.gen(function*() {
        assert.strictEqual(yield* currentMigration, latestMigration)
        assert.deepStrictEqual(yield* runMigrations, [])
      }))
  })
})
