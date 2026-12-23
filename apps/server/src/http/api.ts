import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { type HttpServerRequest, HttpServerResponse } from "effect/http"
import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import { SqlClient } from "effect/sql"
import { publicBaseUrl, uploadLimits } from "../config.ts"
import { cleanText, defaultApiKeyName, findApiKeyByToken, mintApiKey, revokeApiKey } from "../domain/api-keys.ts"
import { uploadCapabilities } from "../domain/capabilities.ts"
import { checkReport, requestPages } from "../domain/check.ts"
import {
  defaultDisabledReason,
  deleteDraft,
  disableDraft,
  draftSource,
  listAccountDrafts,
  setDraftFavorite
} from "../domain/drafts.ts"
import { maxNoteLength, noteText, shareDraft, unshareDraft } from "../greatplan/domain/group-drafts.ts"
import { accountGroups } from "../greatplan/domain/groups.ts"
import { getDraftPublicUrl, getDraftRawUrl, getDraftVersionUrl, getRequestBaseUrl } from "../domain/public-url.ts"
import { normalizeSlug } from "../domain/slug.ts"
import { slugRequestProblem, storeUpload, uploadFields, UploadRefused } from "../domain/uploads.ts"
import { validateUpload } from "../policy/html-policy.ts"
import { DraftStorage } from "../storage/DraftStorage.ts"
import {
  Authorization,
  AuthorizationLive,
  CurrentApiKey,
  UploadAuthorization,
  UploadAuthorizationLive
} from "./auth.ts"
import {
  BadRequest,
  Conflict,
  Forbidden,
  internal,
  InternalServerError,
  NotFound,
  PayloadTooLarge,
  Unprocessable
} from "./errors.ts"
import { readUploadJson } from "./upload-body.ts"

const Me = Schema.Struct({
  accountId: Schema.String,
  accountName: Schema.String,
  apiKeyId: Schema.String,
  apiKeyName: Schema.String,
  flags: Schema.Array(Schema.String)
})

const CreateApiKeyPayload = [Schema.Struct({ name: Schema.optional(Schema.Unknown) }), Schema.Null] as const

const CreatedApiKey = Schema.Struct({
  ok: Schema.Literal(true),
  apiKey: Schema.Struct({ id: Schema.String, name: Schema.String }),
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

const Issue = Schema.Struct({
  path: Schema.optionalKey(Schema.String),
  level: Schema.Literals(["error", "warning"]),
  code: Schema.String,
  message: Schema.String,
  fix: Schema.optionalKey(Schema.String),
  line: Schema.optionalKey(Schema.Number),
  column: Schema.optionalKey(Schema.Number),
  count: Schema.Number
})

const CheckReport = Schema.Struct({
  ok: Schema.Boolean,
  account: Schema.Struct({ id: Schema.String, name: Schema.String, apiKeyName: Schema.String }),
  flags: Schema.Array(Schema.String),
  limits: Schema.Struct({ maxBytes: Schema.Number, maxPages: Schema.Number }),
  capabilities: Schema.Struct({
    inlineScripts: Schema.Literal(true),
    multiPage: Schema.Boolean,
    customUrls: Schema.Boolean,
    externalAssets: Schema.String,
    blockedInSandbox: Schema.Array(Schema.String)
  }),
  totalBytes: Schema.optionalKey(Schema.Number),
  pages: Schema.optionalKey(Schema.Array(Schema.Struct({
    path: Schema.String,
    bytes: Schema.Number,
    title: Schema.NullOr(Schema.String),
    hasScripts: Schema.Boolean
  }))),
  issues: Schema.optionalKey(Schema.Array(Issue)),
  errors: Schema.optionalKey(Schema.Array(Schema.String)),
  warnings: Schema.optionalKey(Schema.Array(Schema.String)),
  slug: Schema.optionalKey(Schema.Struct({
    slug: Schema.String,
    status: Schema.Literals(["available", "yours", "taken", "unavailable"]),
    message: Schema.optionalKey(Schema.String)
  }))
})

export class UploadRejected extends Schema.Error<UploadRejected>("UploadRejected")({
  ok: Schema.Literal(false).pipe(Schema.withConstructorDefault(Effect.succeed(false as const))),
  errors: Schema.Array(Schema.String),
  warnings: Schema.Array(Schema.String),
  issues: Schema.Array(Issue)
}, { httpApiStatus: 422 }) {}

const Receipt = Schema.Struct({
  ok: Schema.Literal(true),
  created: Schema.Boolean,
  unchanged: Schema.Boolean,
  draftId: Schema.String,
  slug: Schema.NullOr(Schema.String),
  versionId: Schema.String,
  versionNumber: Schema.Number,
  title: Schema.String,
  requestId: Schema.NullOr(Schema.String),
  contentHash: Schema.String,
  totalBytes: Schema.Number,
  account: Schema.Struct({ id: Schema.String, name: Schema.String }),
  publicUrl: Schema.String,
  rawUrl: Schema.String,
  versionUrl: Schema.String,
  pages: Schema.optionalKey(Schema.Array(Schema.Struct({ path: Schema.String, url: Schema.String }))),
  warnings: Schema.Array(Schema.String)
})

export class UploadsGroup extends HttpApiGroup.make("uploads")
  .add(
    HttpApiEndpoint.post("check", "/check", {
      success: CheckReport,
      error: [BadRequest, PayloadTooLarge, InternalServerError]
    }),
    HttpApiEndpoint.post("upload", "/uploads", {
      success: Receipt,
      error: [
        BadRequest,
        Forbidden,
        NotFound,
        Conflict,
        PayloadTooLarge,
        UploadRejected,
        Unprocessable,
        InternalServerError
      ]
    })
  )
  .middleware(UploadAuthorization)
  .prefix("/api")
{}

const ListedDraft = Schema.Struct({
  draftId: Schema.String,
  slug: Schema.NullOr(Schema.String),
  title: Schema.String,
  description: Schema.NullOr(Schema.String),
  repoOrg: Schema.NullOr(Schema.String),
  repoName: Schema.NullOr(Schema.String),
  repoHost: Schema.NullOr(Schema.String),
  latestVersionNumber: Schema.NullOr(Schema.Number),
  versionCount: Schema.Number,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  latestVersionAt: Schema.NullOr(Schema.String),
  disabled: Schema.Boolean,
  favorite: Schema.Boolean,
  publicUrl: Schema.String,
  rawUrl: Schema.String
})

const FavoritePayload = [Schema.Struct({ favorite: Schema.optional(Schema.Unknown) }), Schema.Null] as const

const DisablePayload = [Schema.Struct({ reason: Schema.optional(Schema.Unknown) }), Schema.Null] as const

export class DraftsGroup extends HttpApiGroup.make("drafts")
  .add(
    HttpApiEndpoint.get("listDrafts", "/drafts", {
      success: Schema.Struct({ ok: Schema.Literal(true), drafts: Schema.Array(ListedDraft) }),
      error: InternalServerError
    }),
    HttpApiEndpoint.delete("deleteDraft", "/drafts/:draftId", {
      params: { draftId: Schema.String },
      success: Ok,
      error: [NotFound, InternalServerError]
    }),
    HttpApiEndpoint.post("disableDraft", "/drafts/:draftId/disable", {
      params: { draftId: Schema.String },
      payload: DisablePayload,
      success: Ok,
      error: [NotFound, InternalServerError]
    }),
    HttpApiEndpoint.post("favoriteDraft", "/drafts/:ref/favorite", {
      params: { ref: Schema.String },
      payload: FavoritePayload,
      success: Schema.Struct({ ok: Schema.Literal(true), draftId: Schema.String, favorite: Schema.Boolean }),
      error: [BadRequest, NotFound, InternalServerError]
    })
  )
  .middleware(Authorization)
  .prefix("/api")
{}

export class DraftSourceGroup extends HttpApiGroup.make("draftSource")
  .add(
    HttpApiEndpoint.get("draftSource", "/drafts/:ref/source", {
      params: { ref: Schema.String },
      success: Schema.Struct({
        ok: Schema.Literal(true),
        draftId: Schema.String,
        slug: Schema.NullOr(Schema.String),
        title: Schema.String,
        versionNumber: Schema.Number,
        owned: Schema.Boolean,
        pages: Schema.Array(Schema.Struct({ path: Schema.String, html: Schema.String }))
      }),
      error: [NotFound, InternalServerError]
    })
  )
  .prefix("/api")
{}

const GroupName = Schema.Struct({ slug: Schema.String, name: Schema.String })

const SharePayload = [
  Schema.Struct({ draft: Schema.optional(Schema.Unknown), note: Schema.optional(Schema.Unknown) }),
  Schema.Null
] as const

export class GroupsApi extends HttpApiGroup.make("groups")
  .add(
    HttpApiEndpoint.get("listGroups", "/groups", {
      success: Schema.Struct({ groups: Schema.Array(GroupName) }),
      error: InternalServerError
    }),
    HttpApiEndpoint.post("shareDraft", "/groups/:group/drafts", {
      params: { group: Schema.String },
      payload: SharePayload,
      success: Schema.Struct({
        ok: Schema.Literal(true),
        group: GroupName,
        draft: Schema.Struct({ draftId: Schema.String, title: Schema.String }),
        groupUrl: Schema.String
      }),
      error: [BadRequest, NotFound, InternalServerError]
    }),
    HttpApiEndpoint.delete("unshareDraft", "/groups/:group/drafts/:draft", {
      params: { group: Schema.String, draft: Schema.String },
      success: Ok,
      error: [NotFound, InternalServerError]
    })
  )
  .middleware(Authorization)
  .prefix("/api")
{}

export class Api extends HttpApi.make("miniplan").add(ApiKeysGroup).add(UploadsGroup).add(DraftsGroup).add(
  DraftSourceGroup
).add(GroupsApi) {}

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

const refusedError = ({ error, status }: UploadRefused) => {
  switch (status) {
    case 403:
      return new Forbidden({ error })
    case 404:
      return new NotFound({ error })
    case 409:
      return new Conflict({ error })
    case 422:
      return new Unprocessable({ error })
  }
}

const clientIp = (request: HttpServerRequest.HttpServerRequest): string | null =>
  cleanText(request.headers["x-real-ip"]) ?? Option.getOrNull(request.remoteAddress)

const UploadsHandlers = HttpApiBuilder.group(
  Api,
  "uploads",
  Effect.fn(function*(handlers) {
    const sql = yield* SqlClient.SqlClient
    const storage = yield* DraftStorage
    const limits = yield* uploadLimits
    const baseUrl = Option.getOrUndefined(yield* publicBaseUrl)

    return handlers
      .handleRaw(
        "check",
        Effect.fn(function*({ request }) {
          const key = yield* CurrentApiKey
          const capabilities = uploadCapabilities(key.flags, limits)
          const body = yield* readUploadJson(request, capabilities.maxBytes)
          return yield* checkReport(body, key, capabilities).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            internal
          )
        })
      )
      .handleRaw(
        "upload",
        Effect.fn(function*({ request }) {
          const key = yield* CurrentApiKey
          const capabilities = uploadCapabilities(key.flags, limits)
          const body = yield* readUploadJson(request, capabilities.maxBytes)

          const validation = validateUpload(requestPages(body), capabilities)
          if (!validation.ok) {
            return yield* new UploadRejected({
              errors: validation.errors,
              warnings: validation.warnings,
              issues: validation.issues
            })
          }

          const slug = normalizeSlug(body.slug)
          const slugError = slug === null ? null : slugRequestProblem(slug, capabilities)
          if (slugError !== null) return yield* refusedError(slugError)

          const origin = {
            sourceIp: clientIp(request),
            userAgent: request.headers["user-agent"] || null,
            requestId: cleanText(request.headers["x-railway-request-id"]) ?? null
          }
          const stored = yield* storeUpload(validation, uploadFields(body, slug), key, origin).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.provideService(DraftStorage, storage),
            Effect.catchTag("UploadRefused", Effect.succeed),
            internal
          )
          if (stored instanceof UploadRefused) return yield* refusedError(stored)

          const base = { publicBaseUrl: baseUrl, requestBaseUrl: getRequestBaseUrl(request.headers) }
          const ref = stored.slug || stored.draftId
          const publicUrl = getDraftPublicUrl(ref, base)
          const multiPage = validation.pages.length > 1
          return HttpServerResponse.jsonUnsafe({
            ok: true,
            ...stored,
            requestId: origin.requestId,
            contentHash: validation.contentHash,
            totalBytes: validation.totalBytes,
            account: { id: key.accountId, name: key.accountName },
            publicUrl,
            rawUrl: getDraftRawUrl(ref, base),
            versionUrl: getDraftVersionUrl(stored.draftId, stored.versionNumber, multiPage, base),
            pages: multiPage
              ? validation.pages.map((page) => ({ path: page.path, url: `${publicUrl}/${page.path}` }))
              : undefined,
            warnings: validation.warnings
          }, { status: stored.created ? 201 : 200 })
        })
      )
  })
)

const optionalAccountId = Effect.fn("optionalAccountId")(function*(request: HttpServerRequest.HttpServerRequest) {
  const match = /^Bearer\s+(.+)$/i.exec(request.headers.authorization ?? "")
  if (match === null) return undefined
  const token = match[1]!.trim()
  if (token === "") return undefined
  return (yield* findApiKeyByToken(token))?.accountId
})

const DraftsHandlers = HttpApiBuilder.group(
  Api,
  "drafts",
  Effect.fn(function*(handlers) {
    const sql = yield* SqlClient.SqlClient
    const baseUrl = Option.getOrUndefined(yield* publicBaseUrl)
    const withSql = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
      Effect.provideService(effect, SqlClient.SqlClient, sql)
    const draftNotFound = () => new NotFound({ error: "Draft not found." })

    return handlers
      .handleRaw(
        "listDrafts",
        Effect.fn(function*({ request }) {
          const key = yield* CurrentApiKey
          const rows = yield* listAccountDrafts(key.accountId).pipe(withSql, internal)
          const base = { publicBaseUrl: baseUrl, requestBaseUrl: getRequestBaseUrl(request.headers) }
          const drafts = rows.map((draft) => ({
            ...draft,
            publicUrl: getDraftPublicUrl(draft.slug || draft.draftId, base),
            rawUrl: getDraftRawUrl(draft.slug || draft.draftId, base)
          }))
          return HttpServerResponse.jsonUnsafe({ ok: true, drafts })
        })
      )
      .handle(
        "deleteDraft",
        Effect.fn(function*({ params }) {
          const key = yield* CurrentApiKey
          const deleted = yield* deleteDraft(key.accountId, params.draftId).pipe(withSql, internal)
          if (!deleted) return yield* draftNotFound()
          return { ok: true as const }
        })
      )
      .handle(
        "disableDraft",
        Effect.fn(function*({ params, payload }) {
          const key = yield* CurrentApiKey
          const reason = cleanText(payload?.reason) ?? defaultDisabledReason
          const disabled = yield* disableDraft(key.accountId, params.draftId, reason).pipe(withSql, internal)
          if (!disabled) return yield* draftNotFound()
          return { ok: true as const }
        })
      )
      .handle(
        "favoriteDraft",
        Effect.fn(function*({ params, payload }) {
          const key = yield* CurrentApiKey
          const favorite = payload?.favorite
          if (typeof favorite !== "boolean") {
            return yield* new BadRequest({ error: "favorite must be true or false." })
          }
          const draftId = yield* setDraftFavorite(key.accountId, params.ref.toLowerCase(), favorite).pipe(
            withSql,
            internal
          )
          if (draftId === undefined) return yield* new NotFound({ error: "Draft not found on your account." })
          return { ok: true as const, draftId, favorite }
        })
      )
  })
)

const DraftSourceHandlers = HttpApiBuilder.group(
  Api,
  "draftSource",
  Effect.fn(function*(handlers) {
    const sql = yield* SqlClient.SqlClient
    const storage = yield* DraftStorage

    return handlers.handleRaw(
      "draftSource",
      Effect.fn(function*({ params, request }) {
        const source = yield* Effect.gen(function*() {
          const accountId = yield* optionalAccountId(request)
          return yield* draftSource(params.ref.toLowerCase(), accountId)
        }).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.provideService(DraftStorage, storage),
          internal
        )
        if (source === undefined) return yield* new NotFound({ error: "Draft not found." })
        return HttpServerResponse.jsonUnsafe(source)
      })
    )
  })
)

const GroupsHandlers = HttpApiBuilder.group(
  Api,
  "groups",
  Effect.fn(function*(handlers) {
    const sql = yield* SqlClient.SqlClient
    const configuredBase = Option.getOrUndefined(yield* publicBaseUrl)?.trim().replace(/\/+$/, "") || undefined
    const withSql = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
      Effect.provideService(effect, SqlClient.SqlClient, sql)
    const shareNotFound = () => new NotFound({ error: "Draft or Group not found." })

    return handlers.handleAll({
      listGroups: Effect.fn(function*() {
        const key = yield* CurrentApiKey
        const groups = yield* accountGroups(key.accountId).pipe(withSql, internal)
        return { groups: groups.map(({ name, slug }) => ({ slug, name })) }
      }),
      shareDraft: Effect.fn(function*({ params, payload, request }) {
        const key = yield* CurrentApiKey
        const draft = cleanText(payload?.draft)
        if (draft === undefined) return yield* new BadRequest({ error: "draft must be a Draft id or Slug." })
        const given = payload?.note ?? undefined
        if (given !== undefined && typeof given !== "string") {
          return yield* new BadRequest({ error: "note must be text." })
        }
        const note = given === undefined ? undefined : noteText(given)
        if (note !== undefined && [...note].length > maxNoteLength) {
          return yield* new BadRequest({ error: `A note is at most ${maxNoteLength} characters.` })
        }
        const shared = yield* shareDraft(key.accountId, params.group, draft, note).pipe(withSql, internal)
        if (shared === undefined) return yield* shareNotFound()
        const base = configuredBase ?? getRequestBaseUrl(request.headers)
        return { ok: true as const, ...shared, groupUrl: `${base}/groups/${shared.group.slug}` }
      }),
      unshareDraft: Effect.fn(function*({ params }) {
        const key = yield* CurrentApiKey
        const found = yield* unshareDraft(key.accountId, params.group, params.draft).pipe(withSql, internal)
        if (!found) return yield* shareNotFound()
        return { ok: true as const }
      })
    })
  })
)

export const ApiRoutes = HttpApiBuilder.layer(Api).pipe(
  Layer.provide([ApiKeysHandlers, UploadsHandlers, DraftsHandlers, DraftSourceHandlers, GroupsHandlers]),
  Layer.provide([AuthorizationLive, UploadAuthorizationLive])
)
