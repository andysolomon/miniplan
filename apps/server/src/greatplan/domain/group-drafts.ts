import * as Effect from "effect/Effect"
import { SqlClient } from "effect/sql"

export const maxNoteLength = 200

export const noteText = (value: string): string => value.replace(/[\s\p{Cc}]+/gu, " ").trim()

interface ShareTarget {
  readonly group_id: string
  readonly group_slug: string
  readonly group_name: string
  readonly by_slug: boolean
  readonly draft_id: string
  readonly draft_title: string
  readonly disabled: boolean
}

const shareTarget = Effect.fn("shareTarget")(function*(accountId: string, groupRef: string, draftRef: string) {
  const sql = yield* SqlClient.SqlClient
  const ref = draftRef.toLowerCase()
  const found = yield* sql<ShareTarget>`
    SELECT g.id AS group_id, g.slug AS group_slug, g.name AS group_name,
      g.slug = lower(${groupRef}::text) AS by_slug,
      d.id AS draft_id, d.title AS draft_title, d.disabled_at IS NOT NULL AS disabled
    FROM group_members m
    JOIN groups g ON g.id = m.group_id
    JOIN drafts d ON d.account_id = m.account_id
    WHERE m.account_id = ${accountId}
      AND (g.slug = lower(${groupRef}::text) OR lower(g.name) = lower(${groupRef}::text))
      AND (d.id = ${ref} OR d.slug = ${ref})
      AND d.deleted_at IS NULL
  `
  return found.find((target) => target.by_slug) ?? (found.length === 1 ? found[0] : undefined)
})

export const shareDraft = Effect.fn("shareDraft")(
  function*(accountId: string, groupRef: string, draftRef: string, note?: string) {
    const sql = yield* SqlClient.SqlClient
    const target = yield* shareTarget(accountId, groupRef, draftRef)
    if (target === undefined || target.disabled) return undefined
    yield* sql`
      INSERT INTO group_drafts (group_id, draft_id, note, shared_by_account_id)
      VALUES (${target.group_id}, ${target.draft_id}, ${note || null}, ${accountId})
      ON CONFLICT (group_id, draft_id) ${
      note === undefined ? sql`DO NOTHING` : sql`DO UPDATE SET note = EXCLUDED.note`
    }
    `
    return {
      group: { slug: target.group_slug, name: target.group_name },
      draft: { draftId: target.draft_id, title: target.draft_title }
    }
  }
)

export const unshareDraft = Effect.fn("unshareDraft")(
  function*(accountId: string, groupRef: string, draftRef: string) {
    const sql = yield* SqlClient.SqlClient
    const target = yield* shareTarget(accountId, groupRef, draftRef)
    if (target === undefined) return false
    yield* sql`DELETE FROM group_drafts WHERE group_id = ${target.group_id} AND draft_id = ${target.draft_id}`
    return true
  }
)

export interface GroupDraft {
  readonly draft_id: string
  readonly slug: string | null
  readonly title: string
  readonly note: string | null
  readonly shared_by: string
  readonly api_key_name: string
  readonly version_number: number
  readonly version_at: Date
}

export const groupDrafts = Effect.fn("groupDrafts")(function*(groupId: string) {
  const sql = yield* SqlClient.SqlClient
  return yield* sql<GroupDraft>`
    SELECT d.id AS draft_id, d.slug, d.title, s.note, m.name AS shared_by, k.name AS api_key_name,
      v.version_number, v.created_at AS version_at
    FROM group_drafts s
    JOIN group_members m ON m.group_id = s.group_id AND m.account_id = s.shared_by_account_id
    JOIN drafts d ON d.id = s.draft_id
    JOIN draft_versions v ON v.id = d.current_version_id
    JOIN api_keys k ON k.id = v.created_by_api_key_id
    WHERE s.group_id = ${groupId} AND d.deleted_at IS NULL AND d.disabled_at IS NULL
    ORDER BY GREATEST(v.created_at, s.shared_at) DESC, d.id
  `
})
