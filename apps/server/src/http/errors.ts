import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { formatBytes } from "../policy/html-policy.ts"

const fields = {
  ok: Schema.Literal(false).pipe(Schema.withConstructorDefault(Effect.succeed(false as const))),
  error: Schema.String
}

export class Unauthorized extends Schema.Error<Unauthorized>("Unauthorized")(fields, { httpApiStatus: 401 }) {
  static readonly missingOrInvalid = () => new Unauthorized({ error: "Missing or invalid API key." })
}

export type Cli = "miniplan" | "postplan"

export const cliOf = (userAgent: string | undefined): Cli =>
  userAgent?.startsWith("postplan/") ? "postplan" : "miniplan"

export class UploadUnauthorized
  extends Schema.Error<UploadUnauthorized>("UploadUnauthorized")(fields, { httpApiStatus: 401 })
{
  static readonly noKey = (cli: Cli) =>
    new UploadUnauthorized({ error: `Uploads need an account. Run \`${cli} auth login\`, then try again.` })
  static readonly rejected = (cli: Cli) =>
    new UploadUnauthorized({ error: `API key was rejected. Run \`${cli} auth login\` for a new key.` })
}

export class BadRequest extends Schema.Error<BadRequest>("BadRequest")(fields, { httpApiStatus: 400 }) {}

export class Forbidden extends Schema.Error<Forbidden>("Forbidden")(fields, { httpApiStatus: 403 }) {}

export class NotFound extends Schema.Error<NotFound>("NotFound")(fields, { httpApiStatus: 404 }) {}

export class Conflict extends Schema.Error<Conflict>("Conflict")(fields, { httpApiStatus: 409 }) {}

export class Unprocessable extends Schema.Error<Unprocessable>("Unprocessable")(fields, { httpApiStatus: 422 }) {}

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

export const internal = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.tapError((error) => Effect.logError("request failed", error)),
    Effect.mapError(() => new InternalServerError({ error: "Internal server error." }))
  )
