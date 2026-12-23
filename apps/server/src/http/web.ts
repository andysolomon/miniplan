import * as ByteSize from "effect/ByteSize"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { HttpIncomingMessage, HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { SqlClient } from "effect/sql"
import { keyPage, publicBaseUrl } from "../config.ts"
import {
  accountName,
  bootstrapAccountId,
  bootstrapApiKeyId,
  cleanText,
  listApiKeys,
  mintApiKey,
  revokeApiKey
} from "../domain/api-keys.ts"
import { accountDraftWithVersions, listAccountDrafts, setDraftFavorite } from "../domain/drafts.ts"
import { getDraftPublicUrl, getRequestBaseUrl } from "../domain/public-url.ts"
import { ownerOnlyPage, signInPage } from "../greatplan/http/group-pages.ts"
import { htmlType, notFound } from "./serve.ts"
import { sessionOf } from "./session.ts"
import {
  cliAuthPage,
  dashboardPage,
  draftDetailPage,
  homePage,
  type KeyMaker,
  maxKeyNameLength,
  newKeyPage,
  signInProblemPage
} from "./web-pages.ts"

export const unavailable = HttpServerResponse.text(signInProblemPage, { status: 503, contentType: htmlType })

const ownerPageRoutes: ReadonlyArray<readonly ["GET" | "POST", HttpRouter.PathInput]> = [
  ["GET", "/dashboard"],
  ["GET", "/dashboard/drafts/:draftId"],
  ["POST", "/dashboard/drafts/:draftId/favorite"],
  ["POST", "/dashboard/drafts/:draftId/unfavorite"],
  ["GET", "/cli/auth"],
  ["POST", "/cli/auth/keys"],
  ["POST", "/cli/auth/keys/:apiKeyId/revoke"]
]

export const webRoutes: ReadonlyArray<readonly ["GET" | "POST", HttpRouter.PathInput]> = [
  ["GET", "/auth/sign-in"],
  ["GET", "/auth/callback"],
  ...ownerPageRoutes
]

const clearSessionCookie = [
  "postplan_session=",
  "Path=/",
  "HttpOnly",
  "SameSite=Lax",
  "Max-Age=0",
  ...(process.env.NODE_ENV === "development" ? [] : ["Secure"])
].join("; ")

export const forbidden = HttpServerResponse.text("Cross-site request refused.", { status: 403 })

const hostOf = (url: string): string | undefined => {
  try {
    return new URL(url).host
  } catch {
    return undefined
  }
}

export const isTrustedHost = (host: string | undefined, configuredBase: string | undefined): boolean => {
  if (host === undefined) return false
  const name = hostOf(`http://${host}`)
  if (name === undefined) return false
  const bare = name.replace(/:\d+$/, "")
  if (bare === "127.0.0.1" || bare === "localhost" || bare === "[::1]") return true
  return configuredBase !== undefined && name === hostOf(configuredBase)
}

export const onLoopback = (headers: Readonly<Record<string, string | undefined>>): boolean =>
  isTrustedHost(headers["host"], undefined) &&
  headers["x-forwarded-for"] === undefined &&
  headers["x-forwarded-host"] === undefined &&
  headers["x-real-ip"] === undefined &&
  headers["forwarded"] === undefined

export const isSameOrigin = (
  headers: Readonly<Record<string, string | undefined>>,
  configuredBase: string | undefined
): boolean => {
  if (!isTrustedHost(headers["host"], configuredBase)) return false
  if (headers["sec-fetch-site"] === "cross-site") return false
  const origin = headers["origin"]
  if (origin === undefined) return true
  const host = hostOf(origin)
  return host !== undefined && isTrustedHost(host, configuredBase)
}

const noFraming = HttpServerResponse.setHeaders({
  "content-security-policy": "frame-ancestors 'none'",
  "x-frame-options": "DENY"
})

export const html = (body: string) => HttpServerResponse.text(body, { contentType: htmlType })

export const serverError = HttpServerResponse.text("Internal server error.", { status: 500 })

const signInNeeded = HttpServerResponse.setStatus(html(signInPage), 401)

const ownerOnly = HttpServerResponse.setStatus(html(ownerOnlyPage), 403)

const maxKeyFormBytes = 8 * 1024

const keyNameFrom = (request: HttpServerRequest.HttpServerRequest) =>
  request.text.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(maxKeyFormBytes)),
    Effect.map((text) => cleanText(new URLSearchParams(text).get("name")?.replace(/\s+/g, " "), maxKeyNameLength)),
    Effect.orElseSucceed(() => undefined),
    Effect.map((name) => name ?? `CLI · ${new Date().toISOString().slice(0, 10)}`)
  )

export const WebRoutes = HttpRouter.use(
  Effect.fn(function*(router) {
    const sql = yield* SqlClient.SqlClient
    const configuredBase = Option.getOrUndefined(yield* publicBaseUrl)?.trim().replace(/\/+$/, "") || undefined
    const pagesOpen = yield* keyPage
    const baseUrlOf = (request: HttpServerRequest.HttpServerRequest) =>
      configuredBase ?? getRequestBaseUrl(request.headers)
    const withSql = Effect.provideService(SqlClient.SqlClient, sql)
    const internal = <A extends HttpServerResponse.HttpServerResponse, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.catch((error) => Effect.logError("an owner page failed", error).pipe(Effect.as(serverError))),
        Effect.map(noFraming)
      )
    const guarded = <E, R>(
      request: HttpServerRequest.HttpServerRequest,
      check: (headers: Readonly<Record<string, string | undefined>>, base: string | undefined) => boolean,
      handle: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
    ) => check(request.headers, configuredBase) ? internal(handle) : Effect.succeed(noFraming(forbidden))
    const trustedHost = (headers: Readonly<Record<string, string | undefined>>, base: string | undefined) =>
      isTrustedHost(headers["host"], base)
    const ownerPage = <E, R>(
      request: HttpServerRequest.HttpServerRequest,
      check: (headers: Readonly<Record<string, string | undefined>>, base: string | undefined) => boolean,
      handle: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
    ) => guarded(request, check, onLoopback(request.headers) ? handle : Effect.succeed(ownerOnly))

    yield* router.add("GET", "/", (request) =>
      Effect.succeed(html(homePage(
        baseUrlOf(request),
        !pagesOpen ? "closed" : onLoopback(request.headers) ? "owner" : "visitor"
      ))))

    for (const [method, path] of webRoutes) {
      if (pagesOpen && ownerPageRoutes.some(([m, p]) => m === method && p === path)) continue
      yield* router.add(method, path, unavailable)
    }

    if (pagesOpen) {
      const publicUrl = (request: HttpServerRequest.HttpServerRequest, ref: string) =>
        getDraftPublicUrl(ref, { publicBaseUrl: configuredBase, requestBaseUrl: getRequestBaseUrl(request.headers) })

      yield* router.add("GET", "/dashboard", (request) =>
        ownerPage(
          request,
          trustedHost,
          Effect.all([accountName(bootstrapAccountId), listAccountDrafts(bootstrapAccountId)]).pipe(
            Effect.map(([name, drafts]) =>
              html(dashboardPage(
                name,
                drafts.map((draft) => ({ ...draft, publicUrl: publicUrl(request, draft.slug || draft.draftId) }))
              ))
            ),
            withSql
          )
        ))

      yield* router.add("GET", "/dashboard/drafts/:draftId", (request) =>
        ownerPage(
          request,
          trustedHost,
          Effect.gen(function*() {
            const { draftId } = yield* HttpRouter.params
            const found = yield* accountDraftWithVersions(bootstrapAccountId, draftId ?? "")
            if (found === undefined) return notFound
            return html(draftDetailPage(
              yield* accountName(bootstrapAccountId),
              {
                title: found.draft.title,
                description: found.draft.description,
                publicUrl: publicUrl(request, found.draft.slug || found.draft.id),
                versionBaseUrl: publicUrl(request, found.draft.id)
              },
              found.versions
            ))
          }).pipe(withSql)
        ))

      for (const [action, favorite] of [["favorite", true], ["unfavorite", false]] as const) {
        yield* router.add("POST", `/dashboard/drafts/:draftId/${action}`, (request) =>
          ownerPage(
            request,
            isSameOrigin,
            Effect.gen(function*() {
              const { draftId } = yield* HttpRouter.params
              yield* setDraftFavorite(bootstrapAccountId, draftId ?? "", favorite)
              return HttpServerResponse.redirect("/dashboard", { status: 302 })
            }).pipe(withSql)
          ))
      }

      const withKeyMaker = <E, R>(
        request: HttpServerRequest.HttpServerRequest,
        handle: (accountId: string, maker: KeyMaker) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
      ) =>
        Effect.gen(function*() {
          const session = yield* sessionOf(request)
          if (session === undefined && !onLoopback(request.headers)) return signInNeeded
          const accountId = session === undefined ? bootstrapAccountId : session.accountId
          if (accountId === undefined) return signInNeeded
          return yield* handle(accountId, { name: yield* accountName(accountId), isMember: session !== undefined })
        }).pipe(withSql)

      yield* router.add("GET", "/cli/auth", (request) =>
        guarded(
          request,
          trustedHost,
          withKeyMaker(request, (accountId, maker) =>
            listApiKeys(accountId).pipe(Effect.map((keys) => html(cliAuthPage(maker, baseUrlOf(request), keys)))))
        ))

      yield* router.add("POST", "/cli/auth/keys", (request) =>
        guarded(
          request,
          isSameOrigin,
          withKeyMaker(request, (accountId, maker) =>
            Effect.gen(function*() {
              const minted = yield* mintApiKey(accountId, yield* keyNameFrom(request))
              return html(newKeyPage(maker, baseUrlOf(request), minted.token, minted.name))
            }))
        ))

      yield* router.add("POST", "/cli/auth/keys/:apiKeyId/revoke", (request) =>
        guarded(
          request,
          isSameOrigin,
          withKeyMaker(request, (accountId) =>
            Effect.gen(function*() {
              const { apiKeyId } = yield* HttpRouter.params
              if (apiKeyId !== undefined && apiKeyId !== bootstrapApiKeyId) {
                yield* revokeApiKey(accountId, apiKeyId)
              }
              return HttpServerResponse.redirect("/cli/auth", { status: 302 })
            }))
        ))
    }

    yield* router.add(
      "POST",
      "/auth/sign-out",
      HttpServerResponse.redirect("/", { status: 302, headers: { "set-cookie": clearSessionCookie } })
    )
  })
)
