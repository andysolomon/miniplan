import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Redacted from "effect/Redacted"
import { HttpServerRequest } from "effect/http"
import { HttpApiMiddleware, HttpApiSecurity } from "effect/http-api"
import { SqlClient } from "effect/sql"
import { type AuthenticatedKey, findApiKeyByToken } from "../domain/api-keys.ts"
import { cliOf, internal, InternalServerError, Unauthorized, UploadUnauthorized } from "./errors.ts"

export class CurrentApiKey extends Context.Service<CurrentApiKey, AuthenticatedKey>()("miniplan/http/CurrentApiKey") {}

export class Authorization extends HttpApiMiddleware.Service<Authorization, {
  provides: CurrentApiKey
}>()("miniplan/http/Authorization", {
  security: { bearer: HttpApiSecurity.bearer },
  error: [Unauthorized, InternalServerError]
}) {}

export class UploadAuthorization extends HttpApiMiddleware.Service<UploadAuthorization, {
  provides: CurrentApiKey
}>()("miniplan/http/UploadAuthorization", {
  security: { bearer: HttpApiSecurity.bearer },
  error: [UploadUnauthorized, InternalServerError]
}) {}

const authenticate = (sql: SqlClient.SqlClient, credential: Redacted.Redacted<string>) => {
  const token = Redacted.value(credential).trim()
  if (token === "") return Effect.succeed(undefined)
  return findApiKeyByToken(token).pipe(Effect.provideService(SqlClient.SqlClient, sql), internal)
}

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

export const UploadAuthorizationLive = Layer.effect(
  UploadAuthorization,
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    return UploadAuthorization.of({
      bearer: Effect.fn(function*(httpEffect, { credential }) {
        const key = yield* authenticate(sql, credential)
        if (key === undefined) {
          const request = yield* HttpServerRequest.HttpServerRequest
          const cli = cliOf(request.headers["user-agent"])
          return yield* (request.headers.authorization ? UploadUnauthorized.rejected(cli) : UploadUnauthorized.noKey(cli))
        }
        return yield* Effect.provideService(httpEffect, CurrentApiKey, key)
      })
    })
  })
)
