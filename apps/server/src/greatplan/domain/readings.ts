import * as Effect from "effect/Effect"
import { SqlClient } from "effect/sql"
import { type GroupDraft, groupDrafts } from "./group-drafts.ts"

export interface ReaderDraft extends GroupDraft {
  readonly readVersion: number | undefined
  readonly unread: boolean
}

export const readerDrafts = Effect.fn("readerDrafts")(function*(groupId: string, accountId: string) {
  const sql = yield* SqlClient.SqlClient
  const drafts = yield* groupDrafts(groupId)
  const readings = yield* sql<{ readonly draft_id: string; readonly version_number: number }>`
    SELECT r.draft_id, r.version_number
    FROM draft_readings r
    JOIN group_drafts s ON s.draft_id = r.draft_id
    WHERE s.group_id = ${groupId} AND r.account_id = ${accountId}
  `
  const readVersions = new Map(readings.map((row) => [row.draft_id, Number(row.version_number)]))
  const listed = drafts.map((draft): ReaderDraft => {
    const readVersion = readVersions.get(draft.draft_id)
    return { ...draft, readVersion, unread: (readVersion ?? 0) < draft.version_number }
  })
  return [...listed.filter((draft) => draft.unread), ...listed.filter((draft) => !draft.unread)]
})

export const nextUnread = (drafts: ReadonlyArray<ReaderDraft>, draftId: string): ReaderDraft | undefined => {
  const at = drafts.findIndex((draft) => draft.draft_id === draftId)
  return [...drafts.slice(at + 1), ...drafts.slice(0, Math.max(at, 0))].find((draft) => draft.unread)
}

export const markRead = Effect.fn("markRead")(function*(accountId: string, draftId: string, versionNumber: number) {
  const sql = yield* SqlClient.SqlClient
  yield* sql`
    INSERT INTO draft_readings (account_id, draft_id, version_number)
    SELECT ${accountId}, v.draft_id, v.version_number
    FROM draft_versions v
    WHERE v.draft_id = ${draftId} AND v.version_number = ${versionNumber}
    ON CONFLICT (account_id, draft_id) DO UPDATE
      SET version_number = EXCLUDED.version_number, read_at = now()
      WHERE draft_readings.version_number < EXCLUDED.version_number
  `
})
