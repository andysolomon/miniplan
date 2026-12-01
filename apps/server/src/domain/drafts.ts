import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { SqlClient } from "effect/sql"
import { DraftStorage } from "../storage/DraftStorage.ts"

/**
 * Draft management, ported from upstream's `src/drafts.js` and the
 * `/api/drafts` routes in `src/api.js`. Every write is scoped to the caller's
 * Account, so another Account's Draft looks the same as a missing one.
 */

export interface DraftRow {
  readonly id: string
  readonly account_id: string
  readonly slug: string | null
  readonly title: string
  readonly current_version_id: string | null
}

/** The fields a Page is served from, on a Version row (its index.html) or a `draft_pages` row. */
export interface PageRow {
  readonly object_key: string
  readonly has_inline_script: boolean | null
}

export interface VersionRow extends PageRow {
  readonly id: string
  readonly version_number: number
  readonly page_count: number | null
}

/**
 * Upstream's `findPublicDraftVersion`. `ref` is a Draft id or a Slug; the
 * formats never overlap. Deleted and Disabled Drafts are not found. Without
 * `versionNumber`, the Current Version.
 */
export const findPublicDraftVersion = Effect.fn("findPublicDraftVersion")(
  function*(ref: string, versionNumber?: number) {
    const sql = yield* SqlClient.SqlClient
    const [draft] = yield* sql<DraftRow>`
      SELECT * FROM drafts
      WHERE (id = ${ref} OR slug = ${ref}) AND deleted_at IS NULL AND disabled_at IS NULL
      LIMIT 1
    `
    if (draft === undefined) return undefined
    const [version] = versionNumber === undefined
      ? yield* sql<VersionRow>`SELECT * FROM draft_versions WHERE id = ${draft.current_version_id} LIMIT 1`
      : yield* sql<VersionRow>`
          SELECT * FROM draft_versions WHERE draft_id = ${draft.id} AND version_number = ${versionNumber} LIMIT 1
        `
    return version === undefined ? undefined : { draft, version }
  }
)

/** One row of upstream's `listAccountDrafts` query, before its URLs are added. */
export interface ListedDraft {
  readonly draftId: string
  readonly slug: string | null
  readonly title: string
  readonly description: string | null
  readonly repoOrg: string | null
  readonly repoName: string | null
  readonly repoHost: string | null
  readonly latestVersionNumber: number | null
  readonly versionCount: number
  readonly createdAt: Date
  readonly updatedAt: Date
  readonly latestVersionAt: Date | null
  readonly disabled: boolean
  readonly favorite: boolean
}

/**
 * Upstream's `listAccountDrafts`: every Draft of the Account that is not
 * deleted, Favorites first, then the most recently updated. Disabled Drafts
 * stay in the list, marked.
 */
export const listAccountDrafts = Effect.fn("listAccountDrafts")(function*(accountId: string) {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<{
    readonly id: string
    readonly slug: string | null
    readonly title: string
    readonly description: string | null
    readonly repo_org: string | null
    readonly repo_name: string | null
    readonly repo_host: string | null
    readonly created_at: Date
    readonly updated_at: Date
    readonly disabled_at: Date | null
    readonly favorited_at: Date | null
    readonly latest_version_number: number | null
    readonly latest_version_at: Date | null
    readonly version_count: number
  }>`
    SELECT
      d.id,
      d.slug,
      d.title,
      d.description,
      d.repo_org,
      d.repo_name,
      d.repo_host,
      d.created_at,
      d.updated_at,
      d.disabled_at,
      d.favorited_at,
      cv.version_number AS latest_version_number,
      cv.created_at AS latest_version_at,
      COALESCE(vc.version_count, 0) AS version_count
    FROM drafts d
    LEFT JOIN draft_versions cv ON cv.id = d.current_version_id
    LEFT JOIN (
      SELECT draft_id, COUNT(*)::int AS version_count
      FROM draft_versions
      GROUP BY draft_id
    ) vc ON vc.draft_id = d.id
    WHERE d.account_id = ${accountId}
      AND d.deleted_at IS NULL
    ORDER BY d.favorited_at IS NULL, d.updated_at DESC
  `
  return rows.map((row): ListedDraft => ({
    draftId: row.id,
    slug: row.slug ?? null,
    title: row.title,
    description: row.description,
    repoOrg: row.repo_org,
    repoName: row.repo_name,
    repoHost: row.repo_host,
    latestVersionNumber: row.latest_version_number === null ? null : Number(row.latest_version_number),
    versionCount: Number(row.version_count),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    latestVersionAt: row.latest_version_at,
    disabled: row.disabled_at !== null,
    favorite: row.favorited_at !== null
  }))
})

/**
 * Upstream's `setDraftFavorite`. `ref` is a Draft id or a Slug. Returns the
 * Draft id, or `undefined` when the Account has no such Draft. It leaves
 * `updated_at` alone: a Favorite is not an edit.
 */
export const setDraftFavorite = Effect.fn("setDraftFavorite")(
  function*(accountId: string, ref: string, favorite: boolean) {
    const sql = yield* SqlClient.SqlClient
    const [row] = yield* sql<{ readonly id: string }>`
      UPDATE drafts
      SET favorited_at = ${favorite ? new Date() : null}
      WHERE (id = ${ref} OR slug = ${ref})
        AND account_id = ${accountId}
        AND deleted_at IS NULL
      RETURNING id
    `
    return row?.id
  }
)

/**
 * Upstream's delete: a soft delete that also frees the Slug. False when the
 * Account has no such Draft, or it is already deleted.
 */
export const deleteDraft = Effect.fn("deleteDraft")(function*(accountId: string, draftId: string) {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<{ readonly id: string }>`
    UPDATE drafts
    SET deleted_at = now(), slug = NULL, updated_at = now()
    WHERE id = ${draftId}
      AND account_id = ${accountId}
      AND deleted_at IS NULL
    RETURNING id
  `
  return rows.length > 0
})

/** Upstream's default when a disable request gives no reason. */
export const defaultDisabledReason = "Disabled by owner."

/**
 * Upstream's disable: the Draft stops serving and keeps its row and
 * Versions. Disabling again replaces the reason. False when the Account has
 * no such Draft, or it is deleted.
 */
export const disableDraft = Effect.fn("disableDraft")(function*(accountId: string, draftId: string, reason: string) {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<{ readonly id: string }>`
    UPDATE drafts
    SET disabled_at = now(), disabled_reason = ${reason}, updated_at = now()
    WHERE id = ${draftId}
      AND account_id = ${accountId}
      AND deleted_at IS NULL
    RETURNING id
  `
  return rows.length > 0
})

/**
 * Every Page of a public Draft's Current Version, index.html first and the
 * rest by path, for `postplan download`. `undefined` when the Draft is not
 * served. `owned` says whether `accountId` may upload edits back to it.
 */
export const draftSource = Effect.fn("draftSource")(function*(ref: string, accountId: string | undefined) {
  const sql = yield* SqlClient.SqlClient
  const storage = yield* DraftStorage
  const found = yield* findPublicDraftVersion(ref)
  if (found === undefined) return undefined
  const { draft, version } = found
  const otherPages = Number(version.page_count || 1) > 1
    ? yield* sql<{ readonly path: string; readonly object_key: string }>`
        SELECT path, object_key FROM draft_pages WHERE draft_version_id = ${version.id} ORDER BY path
      `
    : []
  const pages = yield* Effect.forEach(
    [{ path: "index.html", object_key: version.object_key }, ...otherPages],
    (page) =>
      storage.get(page.object_key).pipe(
        Effect.flatMap(Option.match({
          onNone: () => Effect.die(new Error(`object ${page.object_key} is missing`)),
          onSome: (html) => Effect.succeed({ path: page.path, html })
        }))
      ),
    { concurrency: 8 }
  )
  return {
    ok: true as const,
    draftId: draft.id,
    slug: draft.slug ?? null,
    title: draft.title,
    versionNumber: Number(version.version_number),
    owned: draft.account_id === accountId,
    pages
  }
})
