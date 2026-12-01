import { PgClient } from "@effect/sql-pg"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type * as Redacted from "effect/Redacted"
import { databaseUrl } from "../config.ts"

const poolOptions = {
  connectTimeout: Duration.seconds(1),
  maxConnections: 10,
  applicationName: "miniplan"
}

export const layerUrl = (url: Redacted.Redacted) => PgClient.layer({ ...poolOptions, url })

export const DatabaseLive = Layer.unwrap(Effect.gen(function*() {
  return layerUrl(yield* databaseUrl)
}))
