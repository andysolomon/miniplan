import * as Effect from "effect/Effect"
import type { HttpServerRequest } from "effect/http"
import { sessionAccountId } from "../domain/web-sessions.ts"

export const sessionCookie = "miniplan_session"

export const sessionOf = Effect.fn("sessionOf")(function*(request: HttpServerRequest.HttpServerRequest) {
  const token = request.cookies[sessionCookie]
  return token === undefined ? undefined : { accountId: yield* sessionAccountId(token) }
})
