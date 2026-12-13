import * as Effect from "effect/Effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* sql.unsafe(`CREATE TABLE draft_readings (
    account_id TEXT NOT NULL REFERENCES accounts(id),
    draft_id TEXT NOT NULL REFERENCES drafts(id),
    version_number INTEGER NOT NULL,
    read_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (account_id, draft_id)
  )`)
})
