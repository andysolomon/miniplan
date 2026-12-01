import { NodeHttpServer } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { HttpClient, HttpRouter } from "effect/http"
import { describe } from "vitest"
import { latestMigration } from "../src/db/migrations.ts"
import { AppRoutes } from "../src/http/app.ts"
import { DraftStorage } from "../src/storage/DraftStorage.ts"
import { hasTestDatabase, TestDatabase, TestDatabaseLive } from "./helpers/database.ts"

// A real server on an ephemeral port, with a client already pointed at it,
// backed by this file's own database and an in-memory bucket.
const TestServer = HttpRouter.serve(AppRoutes, { disableLogger: true, disableListenLog: true }).pipe(
  Layer.provideMerge(NodeHttpServer.layerTest),
  Layer.provide(DraftStorage.layerMemory),
  Layer.provideMerge(TestDatabaseLive)
)

const getJson = (path: string) =>
  Effect.gen(function*() {
    const response = yield* HttpClient.get(path)
    return { status: response.status, body: yield* response.json }
  })

describe.skipIf(!hasTestDatabase)("health routes", () => {
  // Tests run in order; the last ones stop the database.
  layer(TestServer)((it) => {
    it.effect("GET /livez returns {\"ok\":true}", () =>
      Effect.gen(function*() {
        const { body, status } = yield* getJson("/livez")
        assert.strictEqual(status, 200)
        assert.deepStrictEqual(body, { ok: true })
      }))

    it.effect("GET /healthz runs SELECT 1 and returns {\"ok\":true}", () =>
      Effect.gen(function*() {
        const { body, status } = yield* getJson("/healthz")
        assert.strictEqual(status, 200)
        assert.deepStrictEqual(body, { ok: true })
      }))

    it.effect("GET /readyz reports the database, the bucket and the migration version", () =>
      Effect.gen(function*() {
        const { body, status } = yield* getJson("/readyz")
        assert.strictEqual(status, 200)
        assert.deepStrictEqual(body, { ok: true, database: "ok", bucket: "ok", migration: latestMigration })
      }))

    it.effect("an unknown path returns 404", () =>
      Effect.gen(function*() {
        const response = yield* HttpClient.get("/nope")
        assert.strictEqual(response.status, 404)
      }))

    it.effect("with the database stopped, /healthz and /readyz are 503 and /livez is 200", () =>
      Effect.gen(function*() {
        yield* (yield* TestDatabase).stop

        const healthz = yield* getJson("/healthz")
        assert.strictEqual(healthz.status, 503)
        assert.strictEqual((healthz.body as { ok: boolean }).ok, false)

        const readyz = yield* getJson("/readyz")
        assert.strictEqual(readyz.status, 503)
        const ready = readyz.body as { ok: boolean; database: string; bucket: string; migration: number | null }
        assert.strictEqual(ready.ok, false)
        assert.notStrictEqual(ready.database, "ok")
        assert.strictEqual(ready.bucket, "ok")
        assert.strictEqual(ready.migration, null)

        const livez = yield* getJson("/livez")
        assert.strictEqual(livez.status, 200)
      }))
  })
})
