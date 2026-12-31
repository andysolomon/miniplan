import * as ByteSize from "effect/ByteSize"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import { HttpIncomingMessage, HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { SqlClient } from "effect/sql"
import { keyPage, publicBaseUrl, rateLimitOptions, sessionSecret, shooBaseUrl } from "../config.ts"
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
import { findOrCreateAccountForIdentity } from "../domain/identities.ts"
import { getDraftPublicUrl, getDraftRefFromHost, getHomeUrl, getRequestBaseUrl } from "../domain/public-url.ts"
import { buildAuthorizeUrl, buildPkce, exchangeCode, verifyIdToken } from "../domain/shoo.ts"
import { DraftStorage } from "../storage/service.ts"
import { clientIp, createRateLimiter, tooManyRequestsResponse } from "./rate-limit.ts"
import { htmlType, notFound, serveDraftSafely } from "./serve.ts"
import { sessionOf } from "./session.ts"
import { ownerOnlyPage, signInPage } from "./sign-in-pages.ts"
import {
  clearAuthStateCookie,
  clearSessionCookie,
  createAuthStateCookie,
  createSessionCookie,
  readAuthState,
  readWebSession,
  type WebSession
} from "./web-auth.ts"
import {
  authErrorPage,
  cliAuthPage,
  dashboardPage,
  draftDetailPage,
  homePage,
  type KeyMaker,
  maxKeyNameLength,
  newKeyPage,
  signInProblemPage,
  signInPromptPage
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

export const forbidden = HttpServerResponse.text("Cross-site request refused.", { status: 403 })

const hostOf = (url: string): string | undefined => {
  try {
    return new URL(url).host
  } catch {
    return undefined
  }
}

const apexHostOf = (configuredBase: string | undefined): string | undefined => {
  if (configuredBase === undefined) return undefined
  const home = getHomeUrl({ publicBaseUrl: configuredBase, requestBaseUrl: "" })
  return home ? hostOf(home) : undefined
}

export const isTrustedHost = (host: string | undefined, configuredBase: string | undefined): boolean => {
  if (host === undefined) return false
  const name = hostOf(`http://${host}`)
  if (name === undefined) return false
  const bare = name.replace(/:\d+$/, "")
  if (bare === "127.0.0.1" || bare === "localhost" || bare === "[::1]") return true
  const apex = apexHostOf(configuredBase)
  return apex !== undefined && name === apex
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

const safeNextPath = (value: string | null): string =>
  value !== null && value.startsWith("/") && !value.startsWith("//") ? value : "/dashboard"

const claimText = (value: unknown): string | null => {
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  return trimmed === "" ? null : trimmed
}

const queryParams = (request: HttpServerRequest.HttpServerRequest): URLSearchParams => {
  const index = request.url.indexOf("?")
  return new URLSearchParams(index === -1 ? "" : request.url.slice(index + 1))
}

export const WebRoutes = HttpRouter.use(
  Effect.fn(function*(router) {
    const sql = yield* SqlClient.SqlClient
    const storage = yield* DraftStorage
    const configuredBase = Option.getOrUndefined(yield* publicBaseUrl)?.trim().replace(/\/+$/, "") || undefined
    const pagesOpen = yield* keyPage
    const secret = Option.map(yield* sessionSecret, Redacted.value).pipe(Option.getOrUndefined)
    const shoo = yield* shooBaseUrl
    const limits = yield* rateLimitOptions
    const keyMintRateLimit = createRateLimiter({
      windowMs: limits.keyMintWindowMs,
      max: limits.keyMintMax,
      keyPrefix: "key-mint"
    })

    const baseUrlOf = (request: HttpServerRequest.HttpServerRequest) =>
      getHomeUrl({ publicBaseUrl: configuredBase, requestBaseUrl: getRequestBaseUrl(request.headers) })
    const withSql = Effect.provideService(SqlClient.SqlClient, sql)
    const internal = <A extends HttpServerResponse.HttpServerResponse, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.catch((error) => Effect.logError("an owner page failed", error).pipe(Effect.as(serverError))),
        Effect.map(noFraming)
      )
    const onlyApex = <E, R>(
      request: HttpServerRequest.HttpServerRequest,
      handle: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
    ) =>
      getDraftRefFromHost(configuredBase, request.headers["host"]) !== null
        ? serveDraftSafely(request, configuredBase, sql, storage)
        : handle
    const guarded = <E, R>(
      request: HttpServerRequest.HttpServerRequest,
      check: (headers: Readonly<Record<string, string | undefined>>, base: string | undefined) => boolean,
      handle: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
    ) =>
      onlyApex(
        request,
        check(request.headers, configuredBase) ? internal(handle) : Effect.succeed(noFraming(forbidden))
      )
    const trustedHost = (headers: Readonly<Record<string, string | undefined>>, base: string | undefined) =>
      isTrustedHost(headers["host"], base)

    const withDashboardAccount = <E, R>(
      request: HttpServerRequest.HttpServerRequest,
      handle: (accountId: string, name: string, session: WebSession | null) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
    ) =>
      Effect.gen(function*() {
        const webSession = readWebSession(request, secret)
        if (webSession !== null) {
          return yield* handle(webSession.accountId, webSession.accountName, webSession)
        }
        if (pagesOpen && onLoopback(request.headers)) {
          return yield* handle(bootstrapAccountId, yield* accountName(bootstrapAccountId), null)
        }
        if (secret !== undefined) {
          const path = request.url.split("?")[0] || "/dashboard"
          return html(signInPromptPage(path))
        }
        return ownerOnly
      }).pipe(withSql)

    yield* router.add("GET", "/", (request) =>
      onlyApex(
        request,
        Effect.succeed(html(homePage(
          baseUrlOf(request),
          secret !== undefined
            ? "owner"
            : !pagesOpen
            ? "closed"
            : onLoopback(request.headers)
            ? "owner"
            : "visitor"
        )))
      ))

    if (secret !== undefined) {
      yield* router.add("GET", "/auth/sign-in", (request) =>
        onlyApex(
          request,
          Effect.sync(() => {
            const origin = baseUrlOf(request)
            const callbackUrl = `${origin}/auth/callback`
            const { challenge, state, verifier } = buildPkce()
            const next = safeNextPath(queryParams(request).get("next"))
            const location = buildAuthorizeUrl({ shooBaseUrl: shoo, redirectUri: callbackUrl, state, challenge })
            return HttpServerResponse.redirect(location, {
              status: 302,
              headers: { "set-cookie": createAuthStateCookie({ state, verifier, next }, secret) }
            })
          })
        ))

      yield* router.add("GET", "/auth/callback", (request) =>
        onlyApex(
          request,
          internal(
            Effect.gen(function*() {
              const params = queryParams(request)
              const clearState = clearAuthStateCookie()
              const withClearedState = (response: HttpServerResponse.HttpServerResponse) =>
                HttpServerResponse.setHeader(response, "set-cookie", clearState)

              if (params.get("error") === "access_denied") {
                return withClearedState(HttpServerResponse.setStatus(
                  html(authErrorPage(
                    "Sign-in was cancelled or consent was declined. miniplan uses your email and profile picture to identify your account — retry and approve to continue."
                  )),
                  403
                ))
              }

              const authState = readAuthState(request, secret)
              const code = params.get("code")
              const state = params.get("state")
              if (authState === null || state === null || state !== authState.state) {
                return withClearedState(HttpServerResponse.setStatus(
                  html(authErrorPage("Sign-in expired or state mismatch. Please retry.")),
                  400
                ))
              }
              if (code === null || code === "") {
                return withClearedState(HttpServerResponse.setStatus(
                  html(authErrorPage("Missing authorization code.")),
                  400
                ))
              }

              const origin = baseUrlOf(request)
              const callbackUrl = `${origin}/auth/callback`
              const claimsResult = yield* Effect.tryPromise({
                try: async () => {
                  const tokens = await exchangeCode({
                    shooBaseUrl: shoo,
                    code,
                    verifier: authState.verifier,
                    redirectUri: callbackUrl
                  })
                  return await verifyIdToken(tokens.id_token, { shooBaseUrl: shoo, audOrigin: origin })
                },
                catch: (error) => error instanceof Error ? error : new Error(String(error))
              }).pipe(
                Effect.tapError((error) => Effect.logError("shoo sign-in failed", error)),
                Effect.option
              )

              if (Option.isNone(claimsResult)) {
                return withClearedState(HttpServerResponse.setStatus(
                  html(authErrorPage("Sign-in could not be completed. Please retry.")),
                  502
                ))
              }

              const claims = claimsResult.value
              const account = yield* findOrCreateAccountForIdentity({
                provider: "shoo",
                subject: claims.pairwise_sub,
                profile: {
                  email: claimText(claims.email),
                  emailVerified: typeof claims.email_verified === "boolean" ? claims.email_verified : null,
                  displayName: claimText(claims.name),
                  pictureUrl: claimText(claims.picture),
                  piiSubject: claimText(claims.pii_sub)
                }
              }).pipe(withSql)

              return HttpServerResponse.redirect(safeNextPath(authState.next), {
                status: 302,
                headers: { "set-cookie": [clearState, createSessionCookie(account, secret)] }
              })
            })
          )
        ))
    } else {
      for (const [method, path] of [["GET", "/auth/sign-in"], ["GET", "/auth/callback"]] as const) {
        yield* router.add(method, path, (request) => onlyApex(request, Effect.succeed(unavailable)))
      }
    }

    if (pagesOpen || secret !== undefined) {
      const publicUrl = (request: HttpServerRequest.HttpServerRequest, ref: string) =>
        getDraftPublicUrl(ref, { publicBaseUrl: configuredBase, requestBaseUrl: getRequestBaseUrl(request.headers) })

      yield* router.add("GET", "/dashboard", (request) =>
        guarded(
          request,
          trustedHost,
          withDashboardAccount(request, (accountId, name, webSession) =>
            listAccountDrafts(accountId).pipe(
              Effect.map((drafts) =>
                html(dashboardPage(
                  name,
                  drafts.map((draft) => ({ ...draft, publicUrl: publicUrl(request, draft.slug || draft.draftId) })),
                  webSession
                ))
              ),
              withSql
            ))
        ))

      yield* router.add("GET", "/dashboard/drafts/:draftId", (request) =>
        guarded(
          request,
          trustedHost,
          withDashboardAccount(request, (accountId, name, webSession) =>
            Effect.gen(function*() {
              const { draftId } = yield* HttpRouter.params
              const found = yield* accountDraftWithVersions(accountId, draftId ?? "")
              if (found === undefined) return notFound
              return html(draftDetailPage(
                name,
                {
                  title: found.draft.title,
                  description: found.draft.description,
                  publicUrl: publicUrl(request, found.draft.slug || found.draft.id),
                  versionBaseUrl: publicUrl(request, found.draft.id)
                },
                found.versions,
                webSession
              ))
            }).pipe(withSql))
        ))

      for (const [action, favorite] of [["favorite", true], ["unfavorite", false]] as const) {
        yield* router.add("POST", `/dashboard/drafts/:draftId/${action}`, (request) =>
          guarded(
            request,
            isSameOrigin,
            withDashboardAccount(request, (accountId) =>
              Effect.gen(function*() {
                const { draftId } = yield* HttpRouter.params
                yield* setDraftFavorite(accountId, draftId ?? "", favorite)
                return HttpServerResponse.redirect("/dashboard", { status: 302 })
              }).pipe(withSql))
          ))
      }

      const withKeyMaker = <E, R>(
        request: HttpServerRequest.HttpServerRequest,
        handle: (accountId: string, maker: KeyMaker) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
      ) =>
        Effect.gen(function*() {
          const webSession = readWebSession(request, secret)
          if (webSession !== null) {
            return yield* handle(webSession.accountId, {
              name: webSession.accountName || (yield* accountName(webSession.accountId)),
              isMember: false,
              webSession
            })
          }
          const session = yield* sessionOf(request)
          if (session !== undefined) {
            if (session.accountId === undefined) {
              return secret !== undefined ? html(signInPromptPage("/cli/auth")) : signInNeeded
            }
            return yield* handle(session.accountId, { name: yield* accountName(session.accountId), isMember: true })
          }
          if (pagesOpen && onLoopback(request.headers)) {
            return yield* handle(bootstrapAccountId, { name: yield* accountName(bootstrapAccountId), isMember: false })
          }
          return secret !== undefined ? html(signInPromptPage("/cli/auth")) : signInNeeded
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
              const identity = maker.webSession?.accountId ?? accountId ?? clientIp(request) ?? "anonymous"
              const limit = keyMintRateLimit.check(identity)
              if (!limit.ok) return tooManyRequestsResponse(limit.retryAfter)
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
    } else {
      for (const [method, path] of ownerPageRoutes) {
        yield* router.add(method, path, (request) => onlyApex(request, Effect.succeed(unavailable)))
      }
    }

    yield* router.add(
      "POST",
      "/auth/sign-out",
      (request) =>
        onlyApex(
          request,
          Effect.succeed(
            HttpServerResponse.redirect("/", { status: 302, headers: { "set-cookie": clearSessionCookie() } })
          )
        )
    )
  })
)
