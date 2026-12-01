import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Redacted from "effect/Redacted"
import { HttpApiMiddleware, HttpApiSecurity } from "effect/http-api"
import { SqlClient } from "effect/sql"
import { type AuthenticatedKey, findApiKeyByToken } from "../domain/api-keys.ts"
import { internal, InternalServerError, Unauthorized } from "./errors.ts"

/** The API Key, and through it the Account, that the current request acts for. */
export class CurrentApiKey extends Context.Service<CurrentApiKey, AuthenticatedKey>()("miniplan/http/CurrentApiKey") {}

/** `Authorization: Bearer <API Key>` on every route of a group that uses it. */
export class Authorization extends HttpApiMiddleware.Service<Authorization, {
  provides: CurrentApiKey
}>()("miniplan/http/Authorization", {
  security: { bearer: HttpApiSecurity.bearer },
  error: [Unauthorized, InternalServerError]
}) {}

/**
 * No header, an unknown key and a revoked key all get the same 401, as
 * upstream's `requireAuth` answers.
 */
export const AuthorizationLive = Layer.effect(
  Authorization,
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    return Authorization.of({
      bearer: Effect.fn(function*(httpEffect, { credential }) {
        const token = Redacted.value(credential).trim()
        if (token === "") return yield* Unauthorized.missingOrInvalid()
        const key = yield* findApiKeyByToken(token).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          internal
        )
        if (key === undefined) return yield* Unauthorized.missingOrInvalid()
        return yield* Effect.provideService(httpEffect, CurrentApiKey, key)
      })
    })
  })
)
