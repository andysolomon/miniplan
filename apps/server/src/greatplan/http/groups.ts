import * as ByteSize from "effect/ByteSize"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import { HttpIncomingMessage, HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { SqlClient } from "effect/sql"
import { keyPage, publicBaseUrl, sessionSecret } from "../../config.ts"
import { bootstrapAccountId, cleanText } from "../../domain/api-keys.ts"
import { changesBetween } from "../../domain/changes.ts"
import { getDraftPublicUrl, getDraftRefFromHost, getHomeUrl, getRequestBaseUrl } from "../../domain/public-url.ts"
import { endSession, sessionDays, startSession } from "../../domain/web-sessions.ts"
import { serveDraftSafely } from "../../http/serve.ts"
import { sessionCookie, webOrInviteSessionOf } from "../../http/session.ts"
import { signInPage } from "../../http/sign-in-pages.ts"
import { forbidden, html, isSameOrigin, isTrustedHost, onLoopback, serverError, unavailable } from "../../http/web.ts"
import { DraftStorage } from "../../storage/service.ts"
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
import { markRead, nextUnread, type ReaderDraft, readerDrafts } from "../domain/readings.ts"
import {
  groupNotFoundPage,
  groupsPage,
  inviteGonePage,
  joinPage,
  newInvitePage,
  peoplePage,
  type Viewer
} from "./group-pages.ts"
import { draftGonePage, emptyReaderPage, readerPage, readerParts, type ReaderView } from "./reader-pages.ts"

type Request = HttpServerRequest.HttpServerRequest
type OpenGroup = NonNullable<Effect.Success<ReturnType<typeof groupForMember>>>

const maxFormBytes = 8 * 1024

export const groupRoutes = [
  ["GET", "/groups"],
  ["POST", "/groups"],
  ["POST", "/groups/sign-out"],
  ["GET", "/groups/:slug"],
  ["GET", "/groups/:slug/d/:draftId"],
  ["POST", "/groups/:slug/d/:draftId/read"],
  ["GET", "/groups/:slug/list"],
  ["GET", "/groups/:slug/people"],
  ["POST", "/groups/:slug/invites"],
  ["POST", "/groups/:slug/invites/:inviteId/cancel"],
  ["GET", "/join/:token"],
  ["POST", "/join/:token"]
] as const

const page = (body: string, status: number) => HttpServerResponse.setStatus(html(body), status)

const pageHeaders = HttpServerResponse.setHeaders({
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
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

interface GroupViewer extends Viewer {
  readonly isWebSignedIn: boolean
}

export const viewerOf = Effect.fn("viewerOf")(function*(request: Request, secret?: string) {
  const session = yield* webOrInviteSessionOf(request, secret)
  if (session !== undefined) {
    return { accountId: session.accountId, signedIn: true, isWebSignedIn: session.web !== null } satisfies GroupViewer
  }
  if (onLoopback(request.headers)) {
    return { accountId: bootstrapAccountId, signedIn: false, isWebSignedIn: false } satisfies GroupViewer
  }
  return undefined
})

export const GroupRoutes = HttpRouter.use(
  Effect.fn(function*(router) {
    const sql = yield* SqlClient.SqlClient
    const storage = yield* DraftStorage
    const configuredBase = Option.getOrUndefined(yield* publicBaseUrl)?.trim().replace(/\/+$/, "") || undefined
    const secret = Option.map(yield* sessionSecret, Redacted.value).pipe(Option.getOrUndefined)
    const open = (yield* keyPage) || secret !== undefined

    if (!open) {
      for (const [method, path] of groupRoutes) {
        yield* router.add(method, path, (request) =>
          getDraftRefFromHost(configuredBase, request.headers["host"]) !== null
            ? serveDraftSafely(request, configuredBase, sql, storage)
            : Effect.succeed(unavailable))
      }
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
        if (getDraftRefFromHost(configuredBase, request.headers["host"]) !== null) {
          return serveDraftSafely(request, configuredBase, sql, storage)
        }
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
      handle: (viewer: GroupViewer, request: Request) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
    ) =>
    (request: Request) =>
      Effect.gen(function*() {
        const viewer = yield* viewerOf(request, secret)
        return viewer === undefined ? page(signInPage, 401) : yield* handle(viewer, request)
      })

    const withGroup = <E, R>(
      handle: (
        viewer: GroupViewer,
        group: OpenGroup,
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

    const canCreate = (viewer: GroupViewer) => viewer.accountId === bootstrapAccountId || viewer.isWebSignedIn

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
          return seeOther(`/groups/${slug}/people`)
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
        readerDrafts(group.id, viewer.accountId).pipe(
          Effect.map(([first]) =>
            first === undefined
              ? html(emptyReaderPage(viewer, group))
              : seeOther(`/groups/${group.slug}/d/${first.draft_id}`)
          )
        )
      )
    )

    const withOpenDraft = <E, R>(
      handle: (
        viewer: Viewer,
        group: OpenGroup,
        drafts: ReadonlyArray<ReaderDraft>,
        open: ReaderDraft,
        request: Request
      ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
    ) =>
      withGroup((viewer, group, request) =>
        Effect.gen(function*() {
          const { draftId } = yield* HttpRouter.params
          const drafts = yield* readerDrafts(group.id, viewer.accountId)
          const open = drafts.find((draft) => draft.draft_id === draftId)
          return open === undefined
            ? page(draftGonePage(viewer, group, drafts), 404)
            : yield* handle(viewer, group, drafts, open, request)
        })
      )

    yield* add(
      "GET",
      "/groups/:slug/d/:draftId",
      withOpenDraft((viewer, group, drafts, open, request) =>
        Effect.gen(function*() {
          const link = getDraftPublicUrl(open.slug ?? open.draft_id, {
            publicBaseUrl: configuredBase,
            requestBaseUrl: getRequestBaseUrl(request.headers)
          })
          const show = (view: ReaderView) => html(readerPage(viewer, group, drafts, open, link, view))
          if (!open.unread || open.readVersion === undefined) return show("only-draft")
          if (new URLSearchParams(request.url.split("?")[1]).get("view") === "draft") return show("draft")
          const from = open.readVersion
          const to = open.version_number
          const comparison = yield* changesBetween(open.draft_id, from, to).pipe(
            Effect.provideService(DraftStorage, storage)
          )
          return show({ draftId: open.draft_id, from, to, comparison })
        })
      )
    )

    yield* add(
      "POST",
      "/groups/:slug/d/:draftId/read",
      withOpenDraft((viewer, group, drafts, open, request) =>
        Effect.gen(function*() {
          const version = (yield* readForm(request)).get("version") ?? ""
          if (!/^[1-9]\d{0,8}$/.test(version)) return page("Bad request.", 400)
          yield* markRead(viewer.accountId, open.draft_id, Number(version))
          return seeOther(`/groups/${group.slug}/d/${(nextUnread(drafts, open.draft_id) ?? open).draft_id}`)
        })
      )
    )

    yield* add(
      "GET",
      "/groups/:slug/list",
      withGroup((viewer, group, request) =>
        Effect.gen(function*() {
          const asked = new URL(request.url, "http://localhost").searchParams
          const drafts = yield* readerDrafts(group.id, viewer.accountId)
          const version = Number(asked.get("version")) || 0
          const parts = readerParts(viewer, group, drafts, asked.get("open") ?? undefined, version)
          return yield* HttpServerResponse.json(parts, { headers: { "cache-control": "no-store" } })
        })
      )
    )

    yield* add(
      "GET",
      "/groups/:slug/people",
      withGroup((viewer, group) =>
        Effect.gen(function*() {
          const invites = group.owner_account_id === viewer.accountId ? yield* openInvites(group.id) : []
          return html(peoplePage(viewer, group, yield* groupMembers(group.id), invites))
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
              peoplePage(viewer, group, yield* groupMembers(group.id), yield* openInvites(group.id), "Say who the invite is for."),
              400
            )
          }
          const token = yield* createInvite(group.id, name)
          const base = getHomeUrl({ publicBaseUrl: configuredBase, requestBaseUrl: getRequestBaseUrl(request.headers) })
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
          return seeOther(`/groups/${group.slug}/people`)
        })
      )
    )

    const signedInAccount = (request: Request) =>
      viewerOf(request, secret).pipe(Effect.map((viewer) => viewer?.signedIn ? viewer.accountId : undefined))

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
