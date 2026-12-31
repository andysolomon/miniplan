import * as Effect from "effect/Effect"
import type { HttpServerRequest } from "effect/http"
import { sessionAccountId } from "../domain/web-sessions.ts"
import { readWebSession } from "./web-auth.ts"

export const sessionCookie = "miniplan_session"

export const sessionOf = Effect.fn("sessionOf")(function*(request: HttpServerRequest.HttpServerRequest) {
  const token = request.cookies[sessionCookie]
  return token === undefined ? undefined : { accountId: yield* sessionAccountId(token) }
})

export const webOrInviteSessionOf = Effect.fn("webOrInviteSessionOf")(function*(
  request: HttpServerRequest.HttpServerRequest,
  secret: string | undefined
) {
  const web = readWebSession(request, secret)
  if (web !== null) return { accountId: web.accountId, web }
  const invite = yield* sessionOf(request)
  if (invite?.accountId !== undefined) return { accountId: invite.accountId, web: null }
  return undefined
})
