import * as Effect from "effect/Effect"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import { SqlClient, SqlError } from "effect/sql"
import type { UploadValidation, ValidatedPage } from "../policy/html-policy.ts"
import { DraftStorage } from "../storage/DraftStorage.ts"
import { type AuthenticatedKey, cleanText } from "./api-keys.ts"
import type { UploadCapabilities } from "./capabilities.ts"
import { sha256 } from "./hash.ts"
import { newDraftId, newInternalId } from "./ids.ts"
import { slugProblem } from "./slug.ts"

export class UploadRefused extends Schema.TaggedError<UploadRefused>()("UploadRefused", {
  status: Schema.Literals([403, 404, 409, 422]),
  error: Schema.String
}) {}

export const slugRequestProblem = (slug: string, capabilities: UploadCapabilities): UploadRefused | null => {
  if (!capabilities.customUrls) {
    return new UploadRefused({
      status: 403,
      error: "Custom URLs are not enabled for this account. Upload without --slug."
    })
  }
  const problem = slugProblem(slug)
  return problem === null ? null : new UploadRefused({ status: 422, error: problem })
}

export interface UploadOrigin {
  readonly sourceIp: string | null
  readonly userAgent: string | null
  readonly requestId: string | null
}

export interface UploadFields {
  readonly draftId: string | null
  readonly slug: string | null
  readonly uploadKey: string | null
  readonly filename: unknown
  readonly description: unknown
  readonly metadata: Record<string, unknown>
}

export const uploadFields = (
  body: Record<string, unknown>,
  slug: string | null,
  uploadKey: string | null
): UploadFields => ({
  draftId: body.draftId ? String(body.draftId) : null,
  slug,
  uploadKey,
  filename: body.filename,
  description: body.description,
  metadata: Predicate.isObject(body.metadata) && !Array.isArray(body.metadata)
    ? body.metadata as Record<string, unknown>
    : {}
})

export interface StoredUpload {
  readonly created: boolean
  readonly unchanged: boolean
  readonly draftId: string
  readonly slug: string | null
  readonly versionId: string
  readonly versionNumber: number
  readonly title: string
}

interface DraftRow {
  readonly id: string
  readonly account_id: string
  readonly title: string
  readonly slug: string | null
  readonly upload_key: string | null
  readonly current_version_id: string | null
}

const text = (value: unknown, maxLength?: number): string | null => cleanText(value, maxLength) ?? null

const raceRetries = 3

const lostRaceFor = (index: string) => (error: unknown): boolean =>
  SqlError.isSqlError(error) && error.reason._tag === "UniqueViolation" && error.reason.constraint === index

const lostSlugRace = lostRaceFor("drafts_slug_idx")
const lostUploadKeyRace = lostRaceFor("drafts_upload_key_idx")
const lostRace = (error: unknown): boolean => lostSlugRace(error) || lostUploadKeyRace(error)

export const storeUpload = Effect.fn("storeUpload")(function*(
  validation: UploadValidation,
  fields: UploadFields,
  key: AuthenticatedKey,
  origin: UploadOrigin
) {
  const sql = yield* SqlClient.SqlClient
  const storage = yield* DraftStorage
  const { draftId, metadata, slug } = fields
  const uploadKey = draftId === null ? fields.uploadKey : null
  const description = text(fields.description, 1000)

  const findDraftBySlug = (slug: string) =>
    sql<DraftRow>`
      SELECT * FROM drafts
      WHERE slug = ${slug} AND deleted_at IS NULL
      LIMIT 1
      FOR UPDATE
    `.pipe(Effect.map((rows) => rows[0]))
  const findOwnedDraft = (id: string) =>
    sql<DraftRow>`
      SELECT * FROM drafts
      WHERE id = ${id} AND account_id = ${key.accountId} AND deleted_at IS NULL
      LIMIT 1
      FOR UPDATE
    `.pipe(Effect.map((rows) => rows[0]))
  const findDraftByUploadKey = (uploadKey: string) =>
    sql<DraftRow>`
      SELECT * FROM drafts
      WHERE upload_key = ${uploadKey} AND account_id = ${key.accountId} AND deleted_at IS NULL
      LIMIT 1
      FOR UPDATE
    `.pipe(Effect.map((rows) => rows[0]))

  const store = Effect.gen(function*() {
    const slugDraft = slug === null ? undefined : yield* findDraftBySlug(slug)
    if (slugDraft !== undefined && slugDraft.account_id !== key.accountId) {
      return yield* new UploadRefused({ status: 409, error: `The custom URL "${slug}" belongs to another account.` })
    }
    if (slugDraft !== undefined && draftId !== null && slugDraft.id !== draftId) {
      return yield* new UploadRefused({
        status: 409,
        error: `The custom URL "${slug}" already names draft ${slugDraft.id}. Upload with --slug alone to update it.`
      })
    }

    const existing = slugDraft
      ?? (draftId === null ? undefined : yield* findOwnedDraft(draftId))
      ?? (uploadKey === null ? undefined : yield* findDraftByUploadKey(uploadKey))
    if (draftId !== null && existing === undefined) {
      return yield* new UploadRefused({ status: 404, error: "Draft not found." })
    }

    const [current] = existing?.current_version_id
      ? yield* sql<{ readonly id: string; readonly version_number: number; readonly content_hash: string }>`
          SELECT id, version_number, content_hash FROM draft_versions WHERE id = ${existing.current_version_id}
        `
      : []
    const unchanged = current !== undefined && current.content_hash === validation.contentHash
    const repeatsFirstUpload = unchanged && uploadKey !== null && existing?.upload_key === uploadKey
      && Number(current.version_number) === 1

    const id = existing?.id ?? newDraftId()
    const filename = typeof fields.filename === "string" && fields.filename !== "" ? fields.filename : undefined
    const title = validation.title || existing?.title || filename || "Untitled Draft"
    let versionId = current?.id ?? ""
    let versionNumber = Number(current?.version_number)

    if (!unchanged) {
      if (existing === undefined) {
        versionNumber = 1
      } else {
        const [next] = yield* sql<{ readonly next_version: number }>`
          SELECT COALESCE(MAX(version_number), 0) + 1 AS next_version FROM draft_versions WHERE draft_id = ${id}
        `
        versionNumber = Number(next!.next_version)
      }
      versionId = newInternalId()
      yield* insertVersion({ id, existing, versionId, versionNumber, title, description })
    }

    yield* sql`
      UPDATE drafts
      SET current_version_id = ${versionId},
          title = ${title},
          description = COALESCE(${description}, description),
          repo_org = COALESCE(${text(metadata.repoOrg)}, repo_org),
          repo_name = COALESCE(${text(metadata.repoName)}, repo_name),
          repo_host = COALESCE(${text(metadata.repoHost)}, repo_host),
          slug = COALESCE(${slug}, slug),
          updated_at = CASE WHEN ${unchanged}::boolean THEN updated_at ELSE now() END
      WHERE id = ${id}
    `

    return {
      created: existing === undefined || repeatsFirstUpload,
      unchanged: unchanged && !repeatsFirstUpload,
      draftId: id,
      slug: slug ?? existing?.slug ?? null,
      versionId,
      versionNumber,
      title
    } satisfies StoredUpload
  })

  const insertVersion = Effect.fn("insertVersion")(function*({ description, existing, id, title, versionId, versionNumber }: {
    readonly id: string
    readonly existing: DraftRow | undefined
    readonly versionId: string
    readonly versionNumber: number
    readonly title: string
    readonly description: string | null
  }) {
    const { pages } = validation
    const index = pages.find((page) => page.path === "index.html")!
    const extraPages = pages.filter((page) => page !== index)
    const objectKey = `drafts/${id}/versions/${versionId}.html`
    const pageObjectKey = (page: ValidatedPage) => `drafts/${id}/versions/${versionId}/${page.path}`

    yield* Effect.all([
      storage.put(objectKey, index.html as string),
      ...extraPages.map((page) => storage.put(pageObjectKey(page), page.html as string))
    ], { concurrency: "unbounded", discard: true })

    if (existing === undefined) {
      yield* sql`
        INSERT INTO drafts (id, account_id, title, description, repo_org, repo_name, repo_host, slug, upload_key)
        VALUES (${id}, ${key.accountId}, ${title}, ${description}, ${text(metadata.repoOrg)},
                ${text(metadata.repoName)}, ${text(metadata.repoHost)}, ${slug}, ${uploadKey})
      `
    }

    const externalImageHosts = [...new Set(pages.flatMap((page) => page.stats.externalImageHosts))].sort()
    yield* sql`
      INSERT INTO draft_versions (
        id, draft_id, version_number, object_key, content_hash, file_size,
        created_by_api_key_id, source_ip, user_agent, cli_version,
        git_branch, git_commit_sha, original_filename,
        git_commit_subject, git_dirty, request_id, has_inline_script,
        external_image_hosts, ci_run_url, ci_actor, page_count
      )
      VALUES (
        ${versionId}, ${id}, ${versionNumber}, ${objectKey}, ${validation.contentHash}, ${validation.totalBytes},
        ${key.id}, ${origin.sourceIp}, ${origin.userAgent}, ${text(metadata.cliVersion)},
        ${text(metadata.gitBranch)}, ${text(metadata.gitCommitSha)}, ${text(fields.filename)},
        ${text(metadata.gitCommitSubject)}, ${typeof metadata.gitDirty === "boolean" ? metadata.gitDirty : null},
        ${origin.requestId}, ${index.hasScripts},
        ${JSON.stringify(externalImageHosts)}::jsonb, ${text(metadata.ciRunUrl)}, ${text(metadata.ciActor)},
        ${pages.length}
      )
    `

    for (const page of extraPages) {
      yield* sql`
        INSERT INTO draft_pages (
          draft_version_id, path, object_key, content_hash, file_size, title, has_inline_script
        )
        VALUES (${versionId}, ${page.path}, ${pageObjectKey(page)}, ${sha256(page.html as string)}, ${page.bytes},
                ${page.title}, ${page.hasScripts})
      `
    }

    yield* sql`
      INSERT INTO upload_events (
        id, draft_id, draft_version_id, api_key_id, event_type, source_ip, user_agent, metadata_json
      )
      VALUES (
        ${newInternalId()}, ${id}, ${versionId}, ${key.id}, ${existing === undefined ? "draft.created" : "draft.updated"},
        ${origin.sourceIp}, ${origin.userAgent}, ${JSON.stringify(metadata)}::jsonb
      )
    `
  })

  return yield* sql.withTransaction(store).pipe(
    Effect.retry({ times: raceRetries, while: lostRace }),
    Effect.catchTag("SqlError", (error): Effect.Effect<never, SqlError.SqlError | UploadRefused> =>
      lostSlugRace(error)
        ? Effect.fail(new UploadRefused({ status: 409, error: "That custom URL was just taken. Pick another." }))
        : Effect.fail(error))
  )
})
