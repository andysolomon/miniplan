import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

/**
 * Every API error has upstream's body, `{"ok":false,"error":"..."}`, and its
 * status on the class. The CLI prints `error` as it is.
 */
const fields = {
  ok: Schema.Literal(false).pipe(Schema.withConstructorDefault(Effect.succeed(false as const))),
  error: Schema.String
}

export class Unauthorized extends Schema.Error<Unauthorized>("Unauthorized")(fields, { httpApiStatus: 401 }) {
  static readonly missingOrInvalid = () => new Unauthorized({ error: "Missing or invalid API key." })
}

export class NotFound extends Schema.Error<NotFound>("NotFound")(fields, { httpApiStatus: 404 }) {}

export class InternalServerError
  extends Schema.Error<InternalServerError>("InternalServerError")(fields, { httpApiStatus: 500 })
{}

/**
 * Logs an unexpected failure and answers upstream's 500, which never shows
 * the cause to the caller.
 */
export const internal = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.tapError((error) => Effect.logError("request failed", error)),
    Effect.mapError(() => new InternalServerError({ error: "Internal server error." }))
  )
