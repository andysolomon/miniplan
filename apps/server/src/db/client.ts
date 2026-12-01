import { PgClient } from "@effect/sql-pg"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type * as Redacted from "effect/Redacted"
import { databaseUrl } from "../config.ts"

/**
 * A short connect timeout keeps `/healthz` and `/readyz` inside the probe's
 * two-second budget while Postgres is down. The pool opens connections on
 * first use, so the server starts even when the database is not up yet.
 */
const poolOptions = {
  connectTimeout: Duration.seconds(1),
  maxConnections: 10,
  applicationName: "miniplan"
}

/** A pool for the given connection string. Tests point it at their own database. */
export const layerUrl = (url: Redacted.Redacted) => PgClient.layer({ ...poolOptions, url })

/** A pool for `DATABASE_URL`. */
export const DatabaseLive = Layer.unwrap(Effect.gen(function*() {
  return layerUrl(yield* databaseUrl)
}))
