import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiGroup } from "effect/http-api"
import { SqlClient } from "effect/sql"
import { publicBaseUrl } from "../../config.ts"
import { cleanText } from "../../domain/api-keys.ts"
import { getRequestBaseUrl } from "../../domain/public-url.ts"
import { Authorization, AuthorizationLive, CurrentApiKey } from "../../http/auth.ts"
import { BadRequest, internal, InternalServerError, NotFound } from "../../http/errors.ts"
import { maxNoteLength, noteText, shareDraft, unshareDraft } from "../domain/group-drafts.ts"
import { accountGroups } from "../domain/groups.ts"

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
      success: Schema.Struct({ ok: Schema.Literal(true) }),
      error: [NotFound, InternalServerError]
    })
  )
  .middleware(Authorization)
  .prefix("/api")
{}

export class GreatplanApi extends HttpApi.make("greatplan").add(GroupsApi) {}

const GroupsHandlers = HttpApiBuilder.group(
  GreatplanApi,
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

export const GroupApiRoutes = HttpApiBuilder.layer(GreatplanApi).pipe(
  Layer.provide(GroupsHandlers),
  Layer.provide(AuthorizationLive)
)
