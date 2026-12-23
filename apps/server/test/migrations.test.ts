import { assert, layer } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { SqlClient } from "effect/sql"
import { describe } from "vitest"
import initial from "../src/db/migrations/0001_initial.ts"
import { currentMigration, latestMigration, runMigrations } from "../src/db/migrations.ts"
import { hasTestDatabase, TestDatabaseLive } from "./helpers/database.ts"

const groupTables = ["draft_readings", "group_drafts", "group_invites", "group_members", "groups", "web_sessions"]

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
    it.effect("create upstream's seven tables and the five for Groups", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const rows = yield* sql<{ readonly table_name: string }>`
          SELECT table_name FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name <> 'effect_sql_migrations'
          ORDER BY table_name
        `
        assert.deepStrictEqual(rows.map((row) => row.table_name), [...upstreamTables, ...groupTables].sort())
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

    it.effect("the later migrations keep the Drafts of a database that stopped at the first one", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        yield* sql.unsafe("DROP SCHEMA public CASCADE")
        yield* sql.unsafe("CREATE SCHEMA public")
        yield* sql.unsafe(`CREATE TABLE effect_sql_migrations (
          migration_id INTEGER PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), name TEXT NOT NULL
        )`)
        yield* initial
        yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (1, 'initial')`
        yield* sql`INSERT INTO accounts (id, name) VALUES ('acct_old', 'Old')`
        yield* sql`INSERT INTO drafts (id, account_id, title) VALUES ('abc123def456', 'acct_old', 'Kept')`

        const applied = yield* runMigrations
        assert.deepStrictEqual(applied.map(([id]) => id), [2, 3, 4, 5])
        assert.deepStrictEqual(yield* sql`SELECT id, title FROM drafts`, [{ id: "abc123def456", title: "Kept" }])
        assert.strictEqual(yield* currentMigration, 5)
      }))
  })
})
