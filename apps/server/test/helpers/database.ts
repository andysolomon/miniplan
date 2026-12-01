import { PgClient } from "@effect/sql-pg"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Redacted from "effect/Redacted"
import { randomBytes } from "node:crypto"
import { layerUrl } from "../../src/db/client.ts"
import { runMigrations } from "../../src/db/migrations.ts"

const adminUrl = process.env.TEST_DATABASE_URL ?? ""

// Integration tests skip on a laptop without a database, and fail in CI, so a
// missing service container can never turn the suite green by skipping it.
if (adminUrl === "" && process.env.CI !== undefined && process.env.CI !== "" && process.env.CI !== "false") {
  throw new Error("TEST_DATABASE_URL is not set. CI must provide a Postgres for the integration tests.")
}

/** False when the integration tests should skip: no `TEST_DATABASE_URL`, outside CI. */
export const hasTestDatabase = adminUrl !== ""

/** Every throwaway database starts with this, so a leftover is easy to spot. */
export const testDatabasePrefix = "miniplan_test_"

/** The throwaway database behind the current test file. */
export class TestDatabase extends Context.Service<TestDatabase, {
  readonly name: string
  /** Drops the database while the server's pool is still pointed at it. */
  readonly stop: Effect.Effect<void>
}>()("miniplan/test/TestDatabase") {}

/**
 * One database per test file: created through `TEST_DATABASE_URL`, migrated,
 * handed to the file as `SqlClient`, and dropped when the file's layer closes.
 */
export const TestDatabaseLive = Layer.unwrap(
  Effect.gen(function*() {
    const admin = yield* PgClient.PgClient
    const name = testDatabasePrefix + randomBytes(6).toString("hex")
    const drop = admin`DROP DATABASE IF EXISTS ${admin(name)} WITH (FORCE)`.pipe(Effect.asVoid, Effect.orDie)

    yield* admin`CREATE DATABASE ${admin(name)}`
    yield* Effect.addFinalizer(() => drop)

    const url = new URL(adminUrl)
    url.pathname = `/${name}`
    const client = layerUrl(Redacted.make(url.toString()))

    return Layer.effectDiscard(runMigrations).pipe(
      Layer.provideMerge(client),
      Layer.merge(Layer.succeed(TestDatabase, TestDatabase.of({ name, stop: drop })))
    )
  })
).pipe(Layer.provide(PgClient.layer({ url: Redacted.make(adminUrl) })))
