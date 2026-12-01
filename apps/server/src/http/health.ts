import * as Effect from "effect/Effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { SqlClient } from "effect/sql"
import { currentMigration, latestMigration } from "../db/migrations.ts"
import { DraftStorage } from "../storage/DraftStorage.ts"

/** Each check must finish inside the probe's two-second timeout. */
const checkTimeout = "1500 millis"

const ok = HttpServerResponse.jsonUnsafe({ ok: true })

const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error)

/** `"ok"`, or the error message, so a failing probe says what failed. */
const outcome = <A, E, R>(check: Effect.Effect<A, E, R>) =>
  check.pipe(
    Effect.timeout(checkTimeout),
    Effect.match({ onFailure: errorMessage, onSuccess: () => "ok" as const })
  )

/**
 * Three probes, three jobs:
 *
 *   /livez    no dependencies. Kubernetes startup and liveness probes hit this,
 *             so an outage of a dependency never restarts the server.
 *   /healthz  Postplan's health route: `SELECT 1`, 503 with the error message
 *             when the database does not answer, as upstream has it.
 *   /readyz   Kubernetes readiness. Reports the database, the bucket and the
 *             migration version, and is 503 until all three are good.
 */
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
