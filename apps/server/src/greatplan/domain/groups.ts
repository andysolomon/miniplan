import * as Effect from "effect/Effect"
import { SqlClient } from "effect/sql"
import { randomToken, sha256 } from "../../domain/hash.ts"
import { newDraftId, newInternalId } from "../../domain/ids.ts"

export const inviteDays = 7
export const maxNameLength = 60

export const groupSlug = (name: string): string =>
  name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") ||
  newDraftId()

export interface GroupRow {
  readonly id: string
  readonly slug: string
  readonly name: string
  readonly owner_account_id: string
}

export interface MemberRow {
  readonly account_id: string
  readonly name: string
}

export interface InviteRow {
  readonly id: string
  readonly invitee_name: string
  readonly expires_at: Date
}

export const createGroup = Effect.fn("createGroup")(
  function*(accountId: string, name: string, slug: string, ownerName: string) {
    const sql = yield* SqlClient.SqlClient
    return yield* sql.withTransaction(Effect.gen(function*() {
      const id = newInternalId()
      const created = yield* sql<{ readonly id: string }>`
        INSERT INTO groups (id, slug, name, owner_account_id)
        VALUES (${id}, ${slug}, ${name}, ${accountId})
        ON CONFLICT (slug) DO NOTHING
        RETURNING id
      `
      if (created.length === 0) return false
      yield* sql`INSERT INTO group_members (group_id, account_id, name) VALUES (${id}, ${accountId}, ${ownerName})`
      return true
    }))
  }
)

export const accountGroups = Effect.fn("accountGroups")(function*(accountId: string) {
  const sql = yield* SqlClient.SqlClient
  return yield* sql<GroupRow & { readonly member_count: number }>`
    SELECT g.id, g.slug, g.name, g.owner_account_id,
      (SELECT count(*)::int FROM group_members c WHERE c.group_id = g.id) AS member_count
    FROM groups g
    JOIN group_members m ON m.group_id = g.id
    WHERE m.account_id = ${accountId}
    ORDER BY lower(g.name), g.id
  `
})

export const groupForMember = Effect.fn("groupForMember")(function*(slug: string, accountId: string) {
  const sql = yield* SqlClient.SqlClient
  const [group] = yield* sql<GroupRow & { readonly member_name: string }>`
    SELECT g.id, g.slug, g.name, g.owner_account_id, m.name AS member_name
    FROM groups g
    JOIN group_members m ON m.group_id = g.id
    WHERE g.slug = ${slug} AND m.account_id = ${accountId}
  `
  return group
})

export const groupMembers = Effect.fn("groupMembers")(function*(groupId: string) {
  const sql = yield* SqlClient.SqlClient
  return yield* sql<MemberRow>`
    SELECT account_id, name FROM group_members WHERE group_id = ${groupId} ORDER BY joined_at, account_id
  `
})

export const openInvites = Effect.fn("openInvites")(function*(groupId: string) {
  const sql = yield* SqlClient.SqlClient
  return yield* sql<InviteRow>`
    SELECT id, invitee_name, expires_at FROM group_invites
    WHERE group_id = ${groupId} AND used_at IS NULL AND cancelled_at IS NULL AND expires_at > now()
    ORDER BY created_at, id
  `
})

export const createInvite = Effect.fn("createInvite")(function*(groupId: string, inviteeName: string) {
  const sql = yield* SqlClient.SqlClient
  const token = randomToken(32)
  yield* sql`
    INSERT INTO group_invites (id, group_id, invitee_name, token_hash, expires_at)
    VALUES (${newInternalId()}, ${groupId}, ${inviteeName}, ${sha256(token)}, now() + make_interval(days => ${inviteDays}))
  `
  return token
})

export const cancelInvite = Effect.fn("cancelInvite")(function*(groupId: string, inviteId: string) {
  const sql = yield* SqlClient.SqlClient
  yield* sql`
    UPDATE group_invites SET cancelled_at = now()
    WHERE id = ${inviteId} AND group_id = ${groupId} AND used_at IS NULL AND cancelled_at IS NULL
  `
})

export const findInvite = Effect.fn("findInvite")(function*(token: string) {
  const sql = yield* SqlClient.SqlClient
  const [invite] = yield* sql<{
    readonly invitee_name: string
    readonly group_name: string
    readonly group_slug: string
    readonly open: boolean
  }>`
    SELECT i.invitee_name, g.name AS group_name, g.slug AS group_slug,
      (i.used_at IS NULL AND i.cancelled_at IS NULL AND i.expires_at > now()) AS open
    FROM group_invites i
    JOIN groups g ON g.id = i.group_id
    WHERE i.token_hash = ${sha256(token)}
  `
  return invite
})

export const joinWithInvite = Effect.fn("joinWithInvite")(
  function*(token: string, name: string, signedInAccountId: string | undefined) {
    const sql = yield* SqlClient.SqlClient
    return yield* sql.withTransaction(Effect.gen(function*() {
      const [spent] = yield* sql<{ readonly group_id: string }>`
        UPDATE group_invites SET used_at = now()
        WHERE token_hash = ${sha256(token)}
          AND used_at IS NULL AND cancelled_at IS NULL AND expires_at > now()
        RETURNING group_id
      `
      if (spent === undefined) return undefined
      const accountId = signedInAccountId ?? `acct_${newInternalId()}`
      if (signedInAccountId === undefined) {
        yield* sql`INSERT INTO accounts (id, name) VALUES (${accountId}, ${name})`
      }
      yield* sql`
        INSERT INTO group_members (group_id, account_id, name)
        VALUES (${spent.group_id}, ${accountId}, ${name})
        ON CONFLICT (group_id, account_id) DO UPDATE SET name = EXCLUDED.name
      `
      const [group] = yield* sql<{ readonly slug: string }>`SELECT slug FROM groups WHERE id = ${spent.group_id}`
      return { accountId, slug: group!.slug }
    }))
  }
)
