import { NodeHttpServer } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { HttpClient, HttpClientRequest, HttpRouter } from "effect/http"
import { SqlClient } from "effect/sql"
import { describe } from "vitest"
import { mintApiKey } from "../src/domain/api-keys.ts"
import { randomToken } from "../src/domain/hash.ts"
import { prepareDatabase } from "../src/db/startup.ts"
import { AppRoutes } from "../src/http/app.ts"
import { DraftStorage } from "../src/storage/DraftStorage.ts"
import { hasTestDatabase, TestDatabaseLive } from "./helpers/database.ts"

const bootstrapKey = randomToken(32)

/** One server start's database work, with this file's Bootstrap Key in the environment. */
const start = prepareDatabase.pipe(
  Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { POSTPLAN_BOOTSTRAP_API_KEY: bootstrapKey } })))
)

const TestServer = HttpRouter.serve(AppRoutes, { disableLogger: true, disableListenLog: true }).pipe(
  Layer.provideMerge(NodeHttpServer.layerTest),
  Layer.provide(DraftStorage.layerMemory),
  Layer.provideMerge(TestDatabaseLive)
)

const send = (request: HttpClientRequest.HttpClientRequest, key?: string) =>
  Effect.gen(function*() {
    const response = yield* HttpClient.execute(
      key === undefined ? request : HttpClientRequest.bearerToken(request, key)
    )
    return { status: response.status, body: (yield* response.json) as Record<string, unknown> }
  })

const me = (key?: string) => send(HttpClientRequest.get("/api/me"), key)

const mint = (key: string, name?: string) =>
  send(HttpClientRequest.post("/api/api-keys").pipe(HttpClientRequest.bodyJsonUnsafe({ name })), key)

const revoke = (key: string, apiKeyId: string) =>
  send(HttpClientRequest.post(`/api/api-keys/${apiKeyId}/revoke`), key)

const unauthorized = { ok: false, error: "Missing or invalid API key." }

describe.skipIf(!hasTestDatabase)("API Keys", () => {
  // Tests run in order; the first one inserts the Bootstrap Key.
  layer(TestServer)((it) => {
    it.effect("the Bootstrap Key is inserted once, and only its hash is stored", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        yield* start
        yield* start

        const accounts = yield* sql<{ readonly id: string; readonly name: string }>`SELECT id, name FROM accounts`
        assert.deepStrictEqual(accounts, [{ id: "acct_bootstrap", name: "Bootstrap Account" }])

        const keys = yield* sql<{ readonly id: string; readonly key_hash: string }>`SELECT id, key_hash FROM api_keys`
        assert.strictEqual(keys.length, 1)
        assert.strictEqual(keys[0]!.id, "key_bootstrap")
        assert.notStrictEqual(keys[0]!.key_hash, bootstrapKey)
        assert.match(keys[0]!.key_hash, /^[0-9a-f]{64}$/)
      }))

    it.effect("GET /api/me returns the Account in upstream's shape", () =>
      Effect.gen(function*() {
        const { body, status } = yield* me(bootstrapKey)
        assert.strictEqual(status, 200)
        assert.deepStrictEqual(body, {
          accountId: "acct_bootstrap",
          accountName: "Bootstrap Account",
          apiKeyId: "key_bootstrap",
          apiKeyName: "Bootstrap API Key",
          flags: []
        })

        const sql = yield* SqlClient.SqlClient
        const [row] = yield* sql<{ readonly used: boolean }>`
          SELECT last_used_at IS NOT NULL AS used FROM api_keys WHERE id = 'key_bootstrap'
        `
        assert.strictEqual(row!.used, true)
      }))

    it.effect("no key, an unknown key and a revoked key all get 401 with a JSON error", () =>
      Effect.gen(function*() {
        const none = yield* me()
        assert.strictEqual(none.status, 401)
        assert.deepStrictEqual(none.body, unauthorized)

        const unknown = yield* me(randomToken(32))
        assert.strictEqual(unknown.status, 401)
        assert.deepStrictEqual(unknown.body, unauthorized)

        const minted = yield* mint(bootstrapKey, "to revoke")
        const { apiKey, token } = minted.body as { apiKey: { id: string }; token: string }
        assert.strictEqual((yield* revoke(bootstrapKey, apiKey.id)).status, 200)

        const revoked = yield* me(token)
        assert.strictEqual(revoked.status, 401)
        assert.deepStrictEqual(revoked.body, unauthorized)

        const mintWithoutKey = yield* send(HttpClientRequest.post("/api/api-keys"))
        assert.strictEqual(mintWithoutKey.status, 401)
      }))

    it.effect("POST /api/api-keys mints a named key, returns its secret once, and the key works", () =>
      Effect.gen(function*() {
        const { body, status } = yield* mint(bootstrapKey, "  laptop  ")
        assert.strictEqual(status, 201)
        const created = body as { ok: boolean; apiKey: { id: string; name: string }; token: string }
        assert.strictEqual(created.ok, true)
        assert.strictEqual(created.apiKey.name, "laptop")
        assert.match(created.apiKey.id, /^[0-9a-zA-Z]{20}$/)
        assert.match(created.token, /^pp_[A-Za-z0-9_-]{43}$/)
        assert.deepStrictEqual(Object.keys(body).sort(), ["apiKey", "ok", "token"])

        const sql = yield* SqlClient.SqlClient
        const stored = yield* sql<{ readonly found: number }>`
          SELECT count(*)::int AS found FROM api_keys WHERE key_hash = ${created.token}
        `
        assert.strictEqual(stored[0]!.found, 0)

        const whoami = yield* me(created.token)
        assert.strictEqual(whoami.status, 200)
        assert.strictEqual(whoami.body.accountId, "acct_bootstrap")
        assert.strictEqual(whoami.body.apiKeyId, created.apiKey.id)
        assert.strictEqual(whoami.body.apiKeyName, "laptop")
      }))

    it.effect("a key minted without a usable name, or without a body, is called \"CLI API Key\"", () =>
      Effect.gen(function*() {
        const blank = yield* mint(bootstrapKey, "   ")
        assert.strictEqual(blank.status, 201)
        assert.strictEqual((blank.body.apiKey as { name: string }).name, "CLI API Key")

        const empty = yield* send(HttpClientRequest.post("/api/api-keys"), bootstrapKey)
        assert.strictEqual(empty.status, 201)
        assert.strictEqual((empty.body.apiKey as { name: string }).name, "CLI API Key")
      }))

    it.effect("revoking refuses another Account's key with 404 and leaves it working", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        yield* sql`INSERT INTO accounts (id, name) VALUES ('acct_other', 'Other Account')`
        const other = yield* mintApiKey("acct_other", "other")

        const refused = yield* revoke(bootstrapKey, other.id)
        assert.strictEqual(refused.status, 404)
        assert.deepStrictEqual(refused.body, { ok: false, error: "API key not found." })
        assert.strictEqual((yield* me(other.token)).status, 200)

        const missing = yield* revoke(bootstrapKey, "no-such-key")
        assert.strictEqual(missing.status, 404)
      }))

    it.effect("a revoked key gets 401, and revoking it again is 404", () =>
      Effect.gen(function*() {
        const minted = yield* mint(bootstrapKey, "short-lived")
        const { apiKey, token } = minted.body as { apiKey: { id: string }; token: string }
        assert.strictEqual((yield* me(token)).status, 200)

        const revoked = yield* revoke(token, apiKey.id)
        assert.strictEqual(revoked.status, 200)
        assert.deepStrictEqual(revoked.body, { ok: true })
        assert.strictEqual((yield* me(token)).status, 401)
        assert.strictEqual((yield* revoke(bootstrapKey, apiKey.id)).status, 404)
      }))

    it.effect("a restart restores a revoked Bootstrap Key, as upstream's upsert does", () =>
      Effect.gen(function*() {
        assert.strictEqual((yield* revoke(bootstrapKey, "key_bootstrap")).status, 200)
        assert.strictEqual((yield* me(bootstrapKey)).status, 401)
        yield* start
        assert.strictEqual((yield* me(bootstrapKey)).status, 200)
      }))
  })
})
