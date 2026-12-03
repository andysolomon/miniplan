import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"
import { SqlClient } from "effect/sql"
import { randomToken, sha256 } from "./hash.ts"
import { newInternalId } from "./ids.ts"

export interface AuthenticatedKey {
  readonly id: string
  readonly name: string
  readonly accountId: string
  readonly accountName: string
  readonly flags: ReadonlyArray<string>
}

export const bootstrapAccountId = "acct_bootstrap"
export const bootstrapApiKeyId = "key_bootstrap"

export const defaultApiKeyName = "CLI API Key"

export const ensureBootstrapApiKey = Effect.fn("ensureBootstrapApiKey")(function*(key: Redacted.Redacted<string>) {
  const sql = yield* SqlClient.SqlClient
  const keyHash = sha256(Redacted.value(key))
  yield* sql.withTransaction(Effect.gen(function*() {
    yield* sql`
      INSERT INTO accounts (id, name)
      VALUES (${bootstrapAccountId}, ${"Bootstrap Account"})
      ON CONFLICT (id) DO UPDATE SET updated_at = now()
    `
    yield* sql`
      INSERT INTO api_keys (id, account_id, name, key_hash)
      VALUES (${bootstrapApiKeyId}, ${bootstrapAccountId}, ${"Bootstrap API Key"}, ${keyHash})
      ON CONFLICT (id) DO UPDATE
        SET key_hash = EXCLUDED.key_hash,
            name = EXCLUDED.name,
            revoked_at = NULL
    `
  }))
})

export const accountName = Effect.fn("accountName")(function*(accountId: string) {
  const sql = yield* SqlClient.SqlClient
  const [row] = yield* sql<{ readonly name: string }>`SELECT name FROM accounts WHERE id = ${accountId}`
  return row?.name ?? ""
})

export const findApiKeyByToken = Effect.fn("findApiKeyByToken")(function*(token: string) {
  const sql = yield* SqlClient.SqlClient
  const [row] = yield* sql<{
    readonly id: string
    readonly name: string
    readonly account_id: string
    readonly account_name: string
    readonly flags: ReadonlyArray<string> | null
  }>`
    SELECT api_keys.id, api_keys.name, api_keys.account_id, accounts.name AS account_name, accounts.flags
    FROM api_keys
    JOIN accounts ON accounts.id = api_keys.account_id
    WHERE api_keys.key_hash = ${sha256(token)}
      AND api_keys.revoked_at IS NULL
    LIMIT 1
  `
  if (row === undefined) return undefined
  yield* sql`UPDATE api_keys SET last_used_at = now() WHERE id = ${row.id}`
  return {
    id: row.id,
    name: row.name,
    accountId: row.account_id,
    accountName: row.account_name,
    flags: row.flags ?? []
  } satisfies AuthenticatedKey
})

export const cleanText = (value: unknown, maxLength = 255): string | undefined => {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed === "" ? undefined : trimmed.slice(0, maxLength)
}

export const mintApiKey = Effect.fn("mintApiKey")(function*(accountId: string, name: string) {
  const sql = yield* SqlClient.SqlClient
  const token = `pp_${randomToken(32)}`
  const id = newInternalId()
  yield* sql`
    INSERT INTO api_keys (id, account_id, name, key_hash)
    VALUES (${id}, ${accountId}, ${name}, ${sha256(token)})
  `
  return { id, name, token }
})

export const revokeApiKey = Effect.fn("revokeApiKey")(function*(accountId: string, apiKeyId: string) {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<{ readonly id: string }>`
    UPDATE api_keys
    SET revoked_at = now()
    WHERE id = ${apiKeyId}
      AND account_id = ${accountId}
      AND revoked_at IS NULL
    RETURNING id
  `
  return rows.length > 0
})

export interface ListedApiKey {
  readonly id: string
  readonly name: string
  readonly created_at: Date
  readonly last_used_at: Date | null
}

export const listApiKeys = Effect.fn("listApiKeys")(function*(accountId: string) {
  const sql = yield* SqlClient.SqlClient
  return yield* sql<ListedApiKey>`
    SELECT id, name, created_at, last_used_at
    FROM api_keys
    WHERE account_id = ${accountId}
      AND revoked_at IS NULL
      AND id <> ${bootstrapApiKeyId}
    ORDER BY created_at DESC
  `
})
