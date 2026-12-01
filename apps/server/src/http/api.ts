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

/** `GET /api/me`, read by `postplan whoami` and `postplan auth login`. */
const Me = Schema.Struct({
  accountId: Schema.String,
  accountName: Schema.String,
  apiKeyId: Schema.String,
  apiKeyName: Schema.String,
  flags: Schema.Array(Schema.String)
})

/**
 * Upstream reads `req.body?.name` with no other checks: the body may be
 * missing, and a name that is not a non-empty string falls back to the default.
 * The `Null` member is what lets an empty body through: HttpApi decodes an
 * empty JSON body as `null` only when a payload schema encodes to `null`.
 */
const CreateApiKeyPayload = [Schema.Struct({ name: Schema.optional(Schema.Unknown) }), Schema.Null] as const

const CreatedApiKey = Schema.Struct({
  ok: Schema.Literal(true),
  apiKey: Schema.Struct({ id: Schema.String, name: Schema.String }),
  /** The secret. It is shown here once and never stored. */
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

/** One finding of the HTML Policy. Key order follows upstream's objects. */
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

/** `POST /api/check`, read by `postplan check`. Upstream's `handleCheck` report. */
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

/** An Upload that fails the HTML Policy: 422 with every Issue, as upstream's `handleUpload` answers. */
export class UploadRejected extends Schema.Error<UploadRejected>("UploadRejected")({
  ok: Schema.Literal(false).pipe(Schema.withConstructorDefault(Effect.succeed(false as const))),
  errors: Schema.Array(Schema.String),
  warnings: Schema.Array(Schema.String),
  issues: Schema.Array(Issue)
}, { httpApiStatus: 422 }) {}

/**
 * `POST /api/uploads`, read by `postplan upload`. Upstream's Receipt: 201 for
 * a new Draft, 200 for a new or unchanged Version of an existing one.
 */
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

/**
 * Check and Upload. The body is read by the handler, not by HttpApi, so its
 * size limit can follow the caller's HTML budget and a request without a key
 * is refused before its body is read.
 */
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

/** One Draft of `GET /api/drafts`, as upstream's `listAccountDrafts` returns it. Timestamps are ISO strings. */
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

/** Upstream reads `req.body?.favorite` and answers 400 unless it is a boolean, so the handler checks the type. */
const FavoritePayload = [Schema.Struct({ favorite: Schema.optional(Schema.Unknown) }), Schema.Null] as const

/** Upstream reads `req.body?.reason`; anything but a non-empty string gets the default reason. */
const DisablePayload = [Schema.Struct({ reason: Schema.optional(Schema.Unknown) }), Schema.Null] as const

/**
 * Draft management, read by `postplan list`, `favorite` and `unfavorite`.
 * Delete and disable have no CLI command in 0.0.6. A Draft of another
 * Account answers 404, as a missing one does.
 */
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

/**
 * `GET /api/drafts/:ref/source`, read by `postplan download`. Drafts are
 * public, so it needs no key; a key only decides `owned`, whether the caller
 * can upload edits back to the same Draft.
 */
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

/** Postplan's JSON API, as far as miniplan has ported it. */
export class Api extends HttpApi.make("miniplan").add(ApiKeysGroup).add(UploadsGroup).add(DraftsGroup).add(
  DraftSourceGroup
) {}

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

/** The HTTP error for a refused Upload, with upstream's status. */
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

/**
 * The client's address. Upstream prefers `X-Real-IP`, which Railway's edge
 * sets, over the socket address.
 */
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

/** Upstream's `optionalAuth`: the Account behind a Bearer header, or `undefined` for none or a key that does not authenticate. */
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

/** The API's routes, with handlers and the Bearer middleware. Needs `SqlClient` and `DraftStorage`. */
export const ApiRoutes = HttpApiBuilder.layer(Api).pipe(
  Layer.provide([ApiKeysHandlers, UploadsHandlers, DraftsHandlers, DraftSourceHandlers]),
  Layer.provide([AuthorizationLive, UploadAuthorizationLive])
)
