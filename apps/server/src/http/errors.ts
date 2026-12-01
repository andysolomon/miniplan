import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { formatBytes } from "../policy/html-policy.ts"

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

/** Upload and Check refuse a request without a working key with their own advice, as upstream's `requireUploadAuth` does. */
export class UploadUnauthorized
  extends Schema.Error<UploadUnauthorized>("UploadUnauthorized")(fields, { httpApiStatus: 401 })
{
  static readonly noKey = () =>
    new UploadUnauthorized({ error: "Uploads need an account. Run `postplan auth login`, then try again." })
  static readonly rejected = () =>
    new UploadUnauthorized({ error: "API key was rejected. Run `postplan auth login` for a new key." })
}

export class BadRequest extends Schema.Error<BadRequest>("BadRequest")(fields, { httpApiStatus: 400 }) {}

export class Forbidden extends Schema.Error<Forbidden>("Forbidden")(fields, { httpApiStatus: 403 }) {}

export class NotFound extends Schema.Error<NotFound>("NotFound")(fields, { httpApiStatus: 404 }) {}

export class Conflict extends Schema.Error<Conflict>("Conflict")(fields, { httpApiStatus: 409 }) {}

/** A request the server understood and will not act on, such as a Slug in the wrong format. */
export class Unprocessable extends Schema.Error<Unprocessable>("Unprocessable")(fields, { httpApiStatus: 422 }) {}

/** A body over the read limit for the caller's HTML budget, refused before it is parsed. */
export class PayloadTooLarge extends Schema.Error<PayloadTooLarge>("PayloadTooLarge")({
  ...fields,
  errors: Schema.Array(Schema.String)
}, { httpApiStatus: 413 }) {
  static readonly overLimit = (maxBytes: number) => {
    const error = `Upload is over the ${formatBytes(maxBytes)} HTML limit for this account.`
    return new PayloadTooLarge({ error, errors: [error] })
  }
}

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
