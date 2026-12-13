import * as Effect from "effect/Effect"
import { SqlClient } from "effect/sql"
import { randomToken, sha256 } from "./hash.ts"

export const sessionDays = 365

export const startSession = Effect.fn("startSession")(function*(accountId: string) {
  const sql = yield* SqlClient.SqlClient
  const token = randomToken(32)
  yield* sql`DELETE FROM web_sessions WHERE expires_at <= now()`
  yield* sql`
    INSERT INTO web_sessions (token_hash, account_id, expires_at)
    VALUES (${sha256(token)}, ${accountId}, now() + make_interval(days => ${sessionDays}))
  `
  return token
})

export const sessionAccountId = Effect.fn("sessionAccountId")(function*(token: string) {
  const sql = yield* SqlClient.SqlClient
  const [row] = yield* sql<{ readonly account_id: string }>`
    SELECT account_id FROM web_sessions WHERE token_hash = ${sha256(token)} AND expires_at > now()
  `
  return row?.account_id
})

export const endSession = Effect.fn("endSession")(function*(token: string) {
  const sql = yield* SqlClient.SqlClient
  yield* sql`DELETE FROM web_sessions WHERE token_hash = ${sha256(token)}`
})
