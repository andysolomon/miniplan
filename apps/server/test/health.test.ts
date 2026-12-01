import { NodeHttpServer } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { HttpClient, HttpRouter } from "effect/http"
import { AppRoutes } from "../src/http/app.ts"

// A real server on an ephemeral port, with a client already pointed at it.
const TestServer = HttpRouter.serve(AppRoutes, { disableLogger: true, disableListenLog: true }).pipe(
  Layer.provideMerge(NodeHttpServer.layerTest)
)

layer(TestServer)("health routes", (it) => {
  for (const path of ["/livez", "/healthz", "/readyz"]) {
    it.effect(`GET ${path} returns {"ok":true}`, () =>
      Effect.gen(function*() {
        const response = yield* HttpClient.get(path)
        assert.strictEqual(response.status, 200)
        assert.deepStrictEqual(yield* response.json, { ok: true })
      }))
  }

  it.effect("an unknown path returns 404", () =>
    Effect.gen(function*() {
      const response = yield* HttpClient.get("/nope")
      assert.strictEqual(response.status, 404)
    }))
})
