import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Redacted from "effect/Redacted"
import { HttpServerRequest } from "effect/http"
import { HttpApiMiddleware, HttpApiSecurity } from "effect/http-api"
import { SqlClient } from "effect/sql"
import { type AuthenticatedKey, findApiKeyByToken } from "../domain/api-keys.ts"
import { internal, InternalServerError, Unauthorized, UploadUnauthorized } from "./errors.ts"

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
 * The same Bearer check for Check and Upload, whose 401 tells a CLI user how
 * to get a key. It runs before the body is read, so a request without a key
 * never has its body parsed.
 */
export class UploadAuthorization extends HttpApiMiddleware.Service<UploadAuthorization, {
  provides: CurrentApiKey
}>()("miniplan/http/UploadAuthorization", {
  security: { bearer: HttpApiSecurity.bearer },
  error: [UploadUnauthorized, InternalServerError]
}) {}

/** The live key for a Bearer credential, or `undefined`. */
const authenticate = (sql: SqlClient.SqlClient, credential: Redacted.Redacted<string>) => {
  const token = Redacted.value(credential).trim()
  if (token === "") return Effect.succeed(undefined)
  return findApiKeyByToken(token).pipe(Effect.provideService(SqlClient.SqlClient, sql), internal)
}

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
        const key = yield* authenticate(sql, credential)
        if (key === undefined) return yield* Unauthorized.missingOrInvalid()
        return yield* Effect.provideService(httpEffect, CurrentApiKey, key)
      })
    })
  })
)

/**
 * Upstream's `requireUploadAuth`: with no `Authorization` header the error
 * says to sign in; with one that does not authenticate, it says the key was
 * rejected.
 */
export const UploadAuthorizationLive = Layer.effect(
  UploadAuthorization,
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    return UploadAuthorization.of({
      bearer: Effect.fn(function*(httpEffect, { credential }) {
        const key = yield* authenticate(sql, credential)
        if (key === undefined) {
          const request = yield* HttpServerRequest.HttpServerRequest
          return yield* (request.headers.authorization ? UploadUnauthorized.rejected() : UploadUnauthorized.noKey())
        }
        return yield* Effect.provideService(httpEffect, CurrentApiKey, key)
      })
    })
  })
)
