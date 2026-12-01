import { NodeHttpServer } from "@effect/platform-node"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpRouter } from "effect/http"
import { prepareDatabase } from "../../src/db/startup.ts"
import { randomToken } from "../../src/domain/hash.ts"
import { AppRoutes } from "../../src/http/app.ts"
import { DraftStorage, StorageError } from "../../src/storage/DraftStorage.ts"
import { TestDatabaseLive } from "./database.ts"

/**
 * A `DraftStorage` in memory whose objects a test can read. A put of HTML
 * that contains `failPutMarker` fails, so a test can break storage mid-Upload.
 */
export const failPutMarker = "<!-- fail this put -->"

export const memoryStorage = () => {
  const objects = new Map<string, string>()
  const layer = Layer.succeed(
    DraftStorage,
    DraftStorage.of({
      put: (key, html) =>
        html.includes(failPutMarker)
          ? Effect.fail(new StorageError({ operation: "put", key, cause: new Error("put refused by the test") }))
          : Effect.sync(() => void objects.set(key, html)),
      get: (key) => Effect.sync(() => Option.fromNullishOr(objects.get(key))),
      check: Effect.void
    })
  )
  return { objects, layer }
}

/**
 * The whole app on a random port, against this file's throwaway database and
 * `storage`, with the Bootstrap Key inserted before the first test. `env` is
 * the configuration the routes read, in place of `process.env`.
 */
export const testServer = (storage: Layer.Layer<DraftStorage>, env?: Record<string, string>) => {
  const bootstrapKey = randomToken(32)
  const start = Layer.effectDiscard(prepareDatabase).pipe(
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { POSTPLAN_BOOTSTRAP_API_KEY: bootstrapKey } })))
  )
  const routes = env === undefined
    ? AppRoutes
    : AppRoutes.pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))))
  const layer = HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }).pipe(
    Layer.provideMerge(NodeHttpServer.layerTest),
    Layer.provide(storage),
    Layer.merge(start),
    Layer.provideMerge(TestDatabaseLive)
  )
  return { bootstrapKey, layer }
}

/** POSTs `body` as JSON to `/api/uploads` with `key`. */
export const postUpload = (body: unknown, key: string) =>
  Effect.gen(function*() {
    const request = HttpClientRequest.post("/api/uploads").pipe(
      HttpClientRequest.bodyText(JSON.stringify(body), "application/json"),
      HttpClientRequest.bearerToken(key)
    )
    const response = yield* HttpClient.execute(request)
    return { status: response.status, body: (yield* response.json) as Record<string, any> }
  })

/** GETs `path` without following redirects. */
export const get = (path: string) =>
  Effect.gen(function*() {
    const response = yield* HttpClient.execute(HttpClientRequest.get(path))
    return { status: response.status, headers: response.headers, text: yield* response.text }
  }).pipe(Effect.provideService(FetchHttpClient.RequestInit, { keepalive: false, redirect: "manual" }))

/** A small valid page. */
export const page = (title: string, body = "<p>fine</p>") =>
  `<!doctype html>\n<html>\n<head><title>${title}</title></head>\n<body>\n${body}\n</body>\n</html>\n`
