import * as Effect from "effect/Effect"
import { SqlClient } from "effect/sql"

const statements = [
  `CREATE TABLE group_drafts (
    group_id TEXT NOT NULL REFERENCES groups(id),
    draft_id TEXT NOT NULL REFERENCES drafts(id),
    note TEXT,
    shared_by_account_id TEXT NOT NULL REFERENCES accounts(id),
    shared_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (group_id, draft_id)
  )`
]

export default Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  for (const statement of statements) {
    yield* sql.unsafe(statement)
  }
})
