import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import { SqlClient } from "effect/sql"
import { cleanText, defaultApiKeyName, mintApiKey, revokeApiKey } from "../domain/api-keys.ts"
import { Authorization, AuthorizationLive, CurrentApiKey } from "./auth.ts"
import { internal, InternalServerError, NotFound } from "./errors.ts"

/** `GET /api/me`, read by `postplan whoami` and `postplan auth login`. */
const Me = Schema.Struct({
  accountId: Schema.String,
  accountName: Schema.String,
  apiKeyId: Schema.String,
  apiKeyName: Schema.String,
  flags: Schema.Array(Schema.String)
})

/**
 * Upstream reads `req.body?.name` with no other checks: the body may be
 * missing, and a name that is not a non-empty string falls back to the default.
 * The `Null` member is what lets an empty body through: HttpApi decodes an
 * empty JSON body as `null` only when a payload schema encodes to `null`.
 */
const CreateApiKeyPayload = [Schema.Struct({ name: Schema.optional(Schema.Unknown) }), Schema.Null] as const

const CreatedApiKey = Schema.Struct({
  ok: Schema.Literal(true),
  apiKey: Schema.Struct({ id: Schema.String, name: Schema.String }),
  /** The secret. It is shown here once and never stored. */
  token: Schema.String
}).pipe(HttpApiSchema.status(201))

const Ok = Schema.Struct({ ok: Schema.Literal(true) })

export class ApiKeysGroup extends HttpApiGroup.make("apiKeys")
  .add(
    HttpApiEndpoint.get("me", "/me", { success: Me }),
    HttpApiEndpoint.post("createApiKey", "/api-keys", {
      payload: CreateApiKeyPayload,
      success: CreatedApiKey,
      error: InternalServerError
    }),
    HttpApiEndpoint.post("revokeApiKey", "/api-keys/:apiKeyId/revoke", {
      params: { apiKeyId: Schema.String },
      success: Ok,
      error: [NotFound, InternalServerError]
    })
  )
  .middleware(Authorization)
  .prefix("/api")
{}

/** Postplan's JSON API, as far as miniplan has ported it. */
export class Api extends HttpApi.make("miniplan").add(ApiKeysGroup) {}

const ApiKeysHandlers = HttpApiBuilder.group(
  Api,
  "apiKeys",
  Effect.fn(function*(handlers) {
    const sql = yield* SqlClient.SqlClient
    const withSql = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
      Effect.provideService(effect, SqlClient.SqlClient, sql)

    return handlers.handleAll({
      me: Effect.fn(function*() {
        const key = yield* CurrentApiKey
        return {
          accountId: key.accountId,
          accountName: key.accountName,
          apiKeyId: key.id,
          apiKeyName: key.name,
          flags: key.flags
        }
      }),
      createApiKey: Effect.fn(function*({ payload }) {
        const key = yield* CurrentApiKey
        const name = cleanText(payload?.name) ?? defaultApiKeyName
        const minted = yield* mintApiKey(key.accountId, name).pipe(withSql, internal)
        return { ok: true as const, apiKey: { id: minted.id, name: minted.name }, token: minted.token }
      }),
      revokeApiKey: Effect.fn(function*({ params }) {
        const key = yield* CurrentApiKey
        const revoked = yield* revokeApiKey(key.accountId, params.apiKeyId).pipe(withSql, internal)
        if (!revoked) return yield* new NotFound({ error: "API key not found." })
        return { ok: true as const }
      })
    })
  })
)

/** The API's routes, with handlers and the Bearer middleware. Needs `SqlClient`. */
export const ApiRoutes = HttpApiBuilder.layer(Api).pipe(
  Layer.provide(ApiKeysHandlers),
  Layer.provide(AuthorizationLive)
)
