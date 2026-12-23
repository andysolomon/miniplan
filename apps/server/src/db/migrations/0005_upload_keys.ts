import * as Effect from "effect/Effect"
import { SqlClient } from "effect/sql"

const statements = [
  `ALTER TABLE drafts ADD COLUMN upload_key TEXT`,
  `CREATE UNIQUE INDEX drafts_upload_key_idx ON drafts(account_id, upload_key)
    WHERE upload_key IS NOT NULL AND deleted_at IS NULL`
]

export default Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  for (const statement of statements) {
    yield* sql.unsafe(statement)
  }
})
