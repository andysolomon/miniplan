import * as ByteSize from "effect/ByteSize"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { HttpIncomingMessage, HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { SqlClient } from "effect/sql"
import { keyPage, publicBaseUrl } from "../config.ts"
import { bootstrapAccountId, cleanText } from "../domain/api-keys.ts"
import { groupDrafts } from "../domain/group-drafts.ts"
import {
  accountGroups,
  cancelInvite,
  createGroup,
  createInvite,
  findInvite,
  groupForMember,
  groupMembers,
  groupSlug,
  joinWithInvite,
  maxNameLength,
  openInvites
} from "../domain/groups.ts"
import { getRequestBaseUrl } from "../domain/public-url.ts"
import { endSession, sessionAccountId, sessionDays, startSession } from "../domain/web-sessions.ts"
import {
  groupNotFoundPage,
  groupPage,
  groupsPage,
  inviteGonePage,
  joinPage,
  newInvitePage,
  signInPage,
  type Viewer
} from "./group-pages.ts"
import { forbidden, html, isSameOrigin, isTrustedHost, serverError, unavailable } from "./web.ts"

type Request = HttpServerRequest.HttpServerRequest

export const sessionCookie = "miniplan_session"

const maxFormBytes = 8 * 1024

export const groupRoutes = [
  ["GET", "/groups"],
  ["POST", "/groups"],
  ["POST", "/groups/sign-out"],
  ["GET", "/groups/:slug"],
  ["POST", "/groups/:slug/invites"],
  ["POST", "/groups/:slug/invites/:inviteId/cancel"],
  ["GET", "/join/:token"],
  ["POST", "/join/:token"]
] as const

const page = (body: string, status: number) => HttpServerResponse.setStatus(html(body), status)

const pageHeaders = HttpServerResponse.setHeaders({
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "x-frame-options": "DENY",
  "referrer-policy": "same-origin"
})

const seeOther = (location: string) => HttpServerResponse.redirect(location, { status: 303 })

const readForm = (request: Request) =>
  request.text.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(maxFormBytes)),
    Effect.map((text) => new URLSearchParams(text)),
    Effect.orElseSucceed(() => new URLSearchParams())
  )

const nameFrom = (form: URLSearchParams, field: string) =>
  cleanText(form.get(field)?.replace(/\s+/g, " "), maxNameLength)

const onLoopback = (request: Request) =>
  isTrustedHost(request.headers["host"], undefined) &&
  request.headers["x-forwarded-for"] === undefined &&
  request.headers["x-forwarded-host"] === undefined

export const viewerOf = Effect.fn("viewerOf")(function*(request: Request) {
  const token = request.cookies[sessionCookie]
  const accountId = token ? yield* sessionAccountId(token) : undefined
  if (accountId !== undefined) return { accountId, signedIn: true } satisfies Viewer
  if (onLoopback(request)) return { accountId: bootstrapAccountId, signedIn: false } satisfies Viewer
  return undefined
})

export const GroupRoutes = HttpRouter.use(
  Effect.fn(function*(router) {
    const sql = yield* SqlClient.SqlClient
    const configuredBase = Option.getOrUndefined(yield* publicBaseUrl)?.trim().replace(/\/+$/, "") || undefined

    if (!(yield* keyPage)) {
      for (const [method, path] of groupRoutes) yield* router.add(method, path, unavailable)
      return
    }

    const isHttps = (request: Request) => getRequestBaseUrl(request.headers).startsWith("https:")

    const withCookie = (response: HttpServerResponse.HttpServerResponse, request: Request, token: string) =>
      HttpServerResponse.setCookie(response, sessionCookie, token, {
        path: "/",
        httpOnly: true,
        sameSite: "lax",
        secure: isHttps(request),
        maxAge: token === "" ? 0 : `${sessionDays} days`
      })

    const add = <E>(
      method: "GET" | "POST",
      path: (typeof groupRoutes)[number][1],
      handle: (request: Request) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, SqlClient.SqlClient | HttpRouter.RouteContext>
    ) =>
      router.add(method, path, (request) => {
        const allowed = method === "GET"
          ? isTrustedHost(request.headers["host"], configuredBase)
          : isSameOrigin(request.headers, configuredBase)
        return (allowed ? handle(request) : Effect.succeed(forbidden)).pipe(
          Effect.catch((error) => Effect.logError("a Group page failed", error).pipe(Effect.as(serverError))),
          Effect.map(pageHeaders),
          Effect.provideService(SqlClient.SqlClient, sql)
        )
      })

    const withViewer = <E, R>(
      handle: (viewer: Viewer, request: Request) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
    ) =>
    (request: Request) =>
      Effect.gen(function*() {
        const viewer = yield* viewerOf(request)
        return viewer === undefined ? page(signInPage, 401) : yield* handle(viewer, request)
      })

    const withGroup = <E, R>(
      handle: (
        viewer: Viewer,
        group: NonNullable<Effect.Success<ReturnType<typeof groupForMember>>>,
        request: Request
      ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
    ) =>
      withViewer((viewer, request) =>
        Effect.gen(function*() {
          const { slug } = yield* HttpRouter.params
          const group = yield* groupForMember(slug ?? "", viewer.accountId)
          return group === undefined ? page(groupNotFoundPage, 404) : yield* handle(viewer, group, request)
        })
      )

    const canCreate = (viewer: Viewer) => viewer.accountId === bootstrapAccountId

    yield* add(
      "GET",
      "/groups",
      withViewer((viewer) =>
        accountGroups(viewer.accountId).pipe(
          Effect.map((groups) => html(groupsPage(viewer, groups, canCreate(viewer))))
        )
      )
    )

    yield* add(
      "POST",
      "/groups",
      withViewer((viewer, request) =>
        Effect.gen(function*() {
          if (!canCreate(viewer)) return forbidden
          const form = yield* readForm(request)
          const name = nameFrom(form, "name")
          const ownerName = nameFrom(form, "ownerName")
          const again = (problem: string, status: number) =>
            accountGroups(viewer.accountId).pipe(
              Effect.map((groups) =>
                page(
                  groupsPage(viewer, groups, true, {
                    problem,
                    ...(name === undefined ? {} : { name }),
                    ...(ownerName === undefined ? {} : { ownerName })
                  }),
                  status
                )
              )
            )
          if (name === undefined || ownerName === undefined) return yield* again("Fill in both names.", 400)
          const slug = groupSlug(name)
          if (!(yield* createGroup(viewer.accountId, name, slug, ownerName))) {
            return yield* again(`The name "${name}" is taken. Choose another.`, 409)
          }
          return seeOther(`/groups/${slug}`)
        })
      )
    )

    yield* add("POST", "/groups/sign-out", (request) =>
      Effect.gen(function*() {
        const token = request.cookies[sessionCookie]
        if (token) yield* endSession(token)
        return yield* withCookie(seeOther("/groups"), request, "")
      }))

    yield* add(
      "GET",
      "/groups/:slug",
      withGroup((viewer, group) =>
        Effect.gen(function*() {
          const invites = group.owner_account_id === viewer.accountId ? yield* openInvites(group.id) : []
          const drafts = yield* groupDrafts(group.id)
          return html(groupPage(viewer, group, yield* groupMembers(group.id), invites, undefined, drafts))
        })
      )
    )

    yield* add(
      "POST",
      "/groups/:slug/invites",
      withGroup((viewer, group, request) =>
        Effect.gen(function*() {
          if (group.owner_account_id !== viewer.accountId) return forbidden
          const name = nameFrom(yield* readForm(request), "name")
          if (name === undefined) {
            return page(
              groupPage(viewer, group, yield* groupMembers(group.id), yield* openInvites(group.id), "Say who the invite is for."),
              400
            )
          }
          const token = yield* createInvite(group.id, name)
          const base = configuredBase ?? getRequestBaseUrl(request.headers)
          return html(newInvitePage(viewer, group, name, `${base}/join/${token}`))
        })
      )
    )

    yield* add(
      "POST",
      "/groups/:slug/invites/:inviteId/cancel",
      withGroup((viewer, group) =>
        Effect.gen(function*() {
          if (group.owner_account_id !== viewer.accountId) return forbidden
          const { inviteId } = yield* HttpRouter.params
          yield* cancelInvite(group.id, inviteId ?? "")
          return seeOther(`/groups/${group.slug}`)
        })
      )
    )

    const signedInAccount = (request: Request) =>
      viewerOf(request).pipe(Effect.map((viewer) => viewer?.signedIn ? viewer.accountId : undefined))

    const withInvite = <E, R>(
      handle: (
        token: string,
        invite: NonNullable<Effect.Success<ReturnType<typeof findInvite>>>,
        accountId: string | undefined,
        request: Request
      ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
    ) =>
    (request: Request) =>
      Effect.gen(function*() {
        const token = (yield* HttpRouter.params)["token"] ?? ""
        const invite = yield* findInvite(token)
        if (invite === undefined) return page(inviteGonePage, 410)
        const accountId = yield* signedInAccount(request)
        if (accountId !== undefined && (yield* groupForMember(invite.group_slug, accountId)) !== undefined) {
          return seeOther(`/groups/${invite.group_slug}`)
        }
        if (!invite.open) return page(inviteGonePage, 410)
        return yield* handle(token, invite, accountId, request)
      })

    yield* add(
      "GET",
      "/join/:token",
      withInvite((token, invite) => Effect.succeed(html(joinPage(token, invite.group_name, invite.invitee_name))))
    )

    yield* add(
      "POST",
      "/join/:token",
      withInvite((token, invite, accountId, request) =>
        Effect.gen(function*() {
          const name = nameFrom(yield* readForm(request), "name")
          if (name === undefined) return page(joinPage(token, invite.group_name, "", "Type your name."), 400)
          const joined = yield* sql.withTransaction(Effect.gen(function*() {
            const member = yield* joinWithInvite(token, name, accountId)
            if (member === undefined) return undefined
            return { ...member, session: accountId === undefined ? yield* startSession(member.accountId) : undefined }
          }))
          if (joined === undefined) return page(inviteGonePage, 410)
          const response = seeOther(`/groups/${joined.slug}`)
          return joined.session === undefined ? response : yield* withCookie(response, request, joined.session)
        })
      )
    )
  })
)
