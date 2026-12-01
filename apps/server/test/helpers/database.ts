import { PgClient } from "@effect/sql-pg"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Redacted from "effect/Redacted"
import { randomBytes } from "node:crypto"
import { layerUrl } from "../../src/db/client.ts"
import { runMigrations } from "../../src/db/migrations.ts"

const adminUrl = process.env.TEST_DATABASE_URL ?? ""

if (adminUrl === "" && process.env.CI !== undefined && process.env.CI !== "" && process.env.CI !== "false") {
  throw new Error("TEST_DATABASE_URL is not set. CI must provide a Postgres for the integration tests.")
}

export const hasTestDatabase = adminUrl !== ""

export const testDatabasePrefix = "miniplan_test_"

export class TestDatabase extends Context.Service<TestDatabase, {
  readonly name: string
  readonly stop: Effect.Effect<void>
}>()("miniplan/test/TestDatabase") {}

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
