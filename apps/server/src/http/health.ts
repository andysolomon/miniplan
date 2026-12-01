import * as Effect from "effect/Effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { SqlClient } from "effect/sql"
import { currentMigration, latestMigration } from "../db/migrations.ts"
import { DraftStorage } from "../storage/DraftStorage.ts"

const checkTimeout = "1500 millis"

const ok = HttpServerResponse.jsonUnsafe({ ok: true })

const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error)

const outcome = <A, E, R>(check: Effect.Effect<A, E, R>) =>
  check.pipe(
    Effect.timeout(checkTimeout),
    Effect.match({ onFailure: errorMessage, onSuccess: () => "ok" as const })
  )

export const HealthRoutes = HttpRouter.use(
  Effect.fn(function*(router) {
    const sql = yield* SqlClient.SqlClient
    const storage = yield* DraftStorage
    const selectOne = sql`SELECT 1`

    yield* router.add("GET", "/livez", ok)

    yield* router.add(
      "GET",
      "/healthz",
      Effect.gen(function*() {
        const database = yield* outcome(selectOne)
        return database === "ok"
          ? ok
          : HttpServerResponse.jsonUnsafe({ ok: false, error: database }, { status: 503 })
      })
    )

    yield* router.add(
      "GET",
      "/readyz",
      Effect.gen(function*() {
        const [database, bucket, migration] = yield* Effect.all([
          outcome(selectOne),
          outcome(storage.check),
          currentMigration.pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.timeout(checkTimeout),
            Effect.orElseSucceed(() => null)
          )
        ], { concurrency: "unbounded" })
        const ready = database === "ok" && bucket === "ok" && migration === latestMigration
        return HttpServerResponse.jsonUnsafe(
          { ok: ready, database, bucket, migration },
          { status: ready ? 200 : 503 }
        )
      })
    )
  })
)
